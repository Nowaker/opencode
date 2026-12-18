# /// script
# requires-python = ">=3.8"
# dependencies = []
# ///
# Internal to build.sh; invoked with python3 -I, using only the standard library.

from __future__ import annotations

import base64
import fcntl
import hashlib
import os
import re
import stat
import subprocess
import sys
from collections.abc import Generator, Mapping
from contextlib import contextmanager, suppress
from itertools import islice
from pathlib import Path
from typing import Final, NamedTuple
from uuid import UUID, uuid4
from xml.etree import ElementTree


NAMESPACE: Final = ".opencode-scratch-v1"
JOB_NAME: Final = re.compile(r"job-[a-f0-9]{32}")
DIGEST: Final = rb"[a-f0-9]{64}"
LEASE_RECORD: Final = re.compile(
    rb"((?:darwin:|linux:)" + DIGEST + rb"|-) ([1-9][0-9]{0,9}) ([1-9][0-9]{0,19})"
    + rb" (?:(" + DIGEST + rb") (" + DIGEST + rb")|- -)\n",
)
PRIVATE_DIR: Final = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
READ_LEASE: Final = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
SCAN_LIMIT: Final = 256


class ScratchError(Exception):
    """The scratch path or ownership record did not meet the lifecycle contract."""


class Provenance(NamedTuple):
    view: str
    host: str = "-"
    location: str = "-"


class Lease(NamedTuple):
    provenance: Provenance
    group: int
    inode: int


def local_output(command: tuple[str, ...]) -> bytes:
    return subprocess.check_output(command, stderr=subprocess.DEVNULL, timeout=2)


def process_view() -> str | None:
    """Identify the current kernel boot and the PID view used by killpg."""
    try:
        if sys.platform == "darwin":
            boot = local_output(("/usr/sbin/sysctl", "-n", "kern.bootsessionuuid")).decode("ascii").strip()
            if not (boot_uuid := UUID(boot)).int:
                return None
            identity = str(boot_uuid)
        elif sys.platform == "linux":
            proc = Path("/proc")
            if os.readlink(proc / "self") != str(os.getpid()):
                return None
            pid_namespace = os.readlink(proc / "self/ns/pid")
            if re.fullmatch(r"pid:\[[1-9][0-9]*\]", pid_namespace) is None:
                return None
            init_stat = (proc / "1/stat").read_text().rpartition(") ")[2].split()
            boot = (proc / "sys/kernel/random/boot_id").read_text().strip()
            identity = f"{UUID(boot)}:{pid_namespace}:{int(init_stat[19])}"
        else:
            return None
    except (OSError, ValueError, IndexError, subprocess.SubprocessError):
        return None
    return f"{sys.platform}:{hashlib.sha256(identity.encode('ascii')).hexdigest()}"


def plist_fields(node: ElementTree.Element | None) -> Mapping[str, ElementTree.Element]:
    if node is None or node.tag != "dict":
        raise ScratchError("native storage probe did not return a plist dictionary")
    children = iter(node)
    fields = {key.text: value for key, value in zip(children, children) if key.tag == "key" and key.text is not None}
    if len(fields) * 2 != len(node):
        raise ScratchError("native storage probe returned a malformed plist dictionary")
    return fields


def disk_fields(device: str) -> Mapping[str, ElementTree.Element]:
    return plist_fields(ElementTree.fromstring(local_output(("/usr/sbin/diskutil", "info", "-plist", device))).find("dict"))


def darwin_native_provenance(path: Path, fd: int, view: str) -> Provenance:
    """A physical Mac and internal APFS must be witnessed at both boots."""
    try:
        device = local_output(("/bin/df", "-P", str(path))).decode().splitlines()[1].split()[0]
        if re.fullmatch(r"/dev/disk[0-9]+s[0-9]+", device) is None:
            return Provenance(view)
        directory = os.fstat(fd)
        block = os.stat(device, follow_symlinks=False)
        if not stat.S_ISBLK(block.st_mode) or block.st_rdev != directory.st_dev:
            return Provenance(view)
        volume = disk_fields(device)
        if volume["FilesystemType"].text != "apfs" or volume["DeviceNode"].text != device:
            return Provenance(view)
        store, = volume["APFSPhysicalStores"]
        backing = plist_fields(store)["APFSPhysicalStore"].text
        if backing is None or re.fullmatch(r"disk[0-9]+s[0-9]+", backing) is None:
            return Provenance(view)
        disk = disk_fields(f"/dev/{backing}")
        if (disk["DeviceIdentifier"].text != backing or disk["Internal"].tag != "true" or disk["RemovableMedia"].tag != "false"
                or disk["BusProtocol"].text not in ("Apple Fabric", "PCI-Express", "SATA", "NVMe")):
            return Provenance(view)
        ioreg = local_output(("/usr/sbin/ioreg", "-a", "-r", "-d", "1", "-c", "IOPlatformExpertDevice"))
        hardware, = ElementTree.fromstring(ioreg).findall("array/dict")
        platform = plist_fields(hardware)
        model = base64.b64decode(platform["model"].text or "")
        if re.fullmatch(rb"(?:Mac(?:Book(?:Air|Pro)?|mini|Pro)?|iMac(?:Pro)?)[0-9]+,[0-9]+\x00?", model) is None:
            return Provenance(view)
        host, disk_uuid = UUID(platform["IOPlatformUUID"].text or ""), UUID(volume["VolumeUUID"].text or "")
        if host.int and disk_uuid.int:
            identity = os.fsencode(f"{disk_uuid}:{directory.st_ino}:{path}")
            return Provenance(view, hashlib.sha256(host.bytes).hexdigest(), hashlib.sha256(identity).hexdigest())
    except (OSError, ValueError, IndexError, KeyError, ElementTree.ParseError, ScratchError, subprocess.SubprocessError):
        return Provenance(view)
    return Provenance(view)


@contextmanager
def open_fd(path: Path | str, flags: int, parent: int | None = None) -> Generator[int, None, None]:
    fd = os.open(path, flags, 0o600, dir_fd=parent)
    try:
        yield fd
    finally:
        os.close(fd)


@contextmanager
def namespace(output_parent: Path, *, create: bool = False) -> Generator[int, None, None]:
    with open_fd(output_parent, PRIVATE_DIR) as parent:
        owner = os.fstat(parent)
        if owner.st_uid not in (0, os.geteuid()) or (owner.st_mode & 0o022 and not owner.st_mode & stat.S_ISVTX):
            raise ScratchError(f"untrusted staging parent: {output_parent}")
        if create:
            with suppress(FileExistsError):
                os.mkdir(NAMESPACE, 0o700, dir_fd=parent)
        with open_fd(NAMESPACE, PRIVATE_DIR, parent) as scratch:
            info = os.fstat(scratch)
            if info.st_uid != os.geteuid() or stat.S_IMODE(info.st_mode) != 0o700 or info.st_dev != owner.st_dev:
                raise ScratchError(f"not a private staging namespace on the output filesystem: {output_parent / NAMESPACE}")
            yield scratch


def read_lease(fd: int, namespace_fd: int, name: str) -> Lease:
    info = os.fstat(fd)
    named = os.stat(name, dir_fd=namespace_fd, follow_symlinks=False)
    if (not stat.S_ISREG(info.st_mode) or stat.S_IMODE(info.st_mode) != 0o600 or info.st_nlink != 1
            or info.st_uid != os.geteuid() or info.st_dev != os.fstat(namespace_fd).st_dev
            or not os.path.samestat(info, named)):
        raise ScratchError(f"invalid scratch lease: {name}")
    record = LEASE_RECORD.fullmatch(os.pread(fd, 256, 0))
    if record is None or not 0 < int(record[2]) < 2**31:
        raise ScratchError(f"invalid scratch ownership record: {name}")
    view = record[1].decode("ascii")
    if record[4] is not None and not view.startswith("darwin:"):
        raise ScratchError(f"non-Darwin scratch lease claims native provenance: {name}")
    provenance = Provenance(view, (record[4] or b"-").decode("ascii"), (record[5] or b"-").decode("ascii"))
    return Lease(provenance, int(record[2]), int(record[3]))


def group_gone(group: int) -> bool:
    with suppress(ProcessLookupError):
        os.killpg(group, 0)
        return False
    return True


def remove_tree(parent: int, name: str, expected: os.stat_result) -> None:
    with open_fd(name, PRIVATE_DIR, parent) as directory:
        if not os.path.samestat(os.fstat(directory), expected):
            raise ScratchError(f"scratch directory changed: {name}")
        with os.scandir(directory) as entries:
            for entry in entries:
                info = entry.stat(follow_symlinks=False)
                if info.st_uid != expected.st_uid or info.st_dev != expected.st_dev:
                    raise ScratchError(f"foreign owner or filesystem in scratch: {entry.name}")
                if stat.S_ISDIR(info.st_mode):
                    remove_tree(directory, entry.name, info)
                else:
                    os.unlink(entry.name, dir_fd=directory)
        os.rmdir(name, dir_fd=parent)


def job_directory(namespace_fd: int, job: str, lease: Lease) -> os.stat_result | None:
    try:
        info = os.stat(job, dir_fd=namespace_fd, follow_symlinks=False)
    except FileNotFoundError:
        return None
    if (not stat.S_ISDIR(info.st_mode) or stat.S_IMODE(info.st_mode) != 0o700 or info.st_uid != os.geteuid()
            or info.st_dev != os.fstat(namespace_fd).st_dev or info.st_ino != lease.inode):
        raise ScratchError(f"scratch directory does not match its lease: {job}")
    return info


def remove_job(namespace_fd: int, job: str, info: os.stat_result | None) -> None:
    if info is not None:
        remove_tree(namespace_fd, job, info)
    # A kill or deletion error must leave the lease available to finish the sweep.
    os.unlink(f"{job}.lease", dir_fd=namespace_fd)


def sweep(namespace_fd: int, current: Provenance) -> None:
    with os.scandir(namespace_fd) as entries:
        for entry in islice(entries, SCAN_LIMIT):
            job, extension = os.path.splitext(entry.name)
            if extension != ".lease" or JOB_NAME.fullmatch(job) is None:
                continue
            try:
                with open_fd(entry.name, READ_LEASE, namespace_fd) as fd:
                    lease = read_lease(fd, namespace_fd, entry.name)
                    owner = lease.provenance
                    prior_boot = (owner.view != current.view and owner.view.startswith("darwin:") and current.view.startswith("darwin:")
                                  and current.host != "-" and owner.host == current.host and owner.location == current.location)
                    # A container entrypoint can use group 1; killpg(1, 0) cannot prove it gone.
                    if lease.group == 1 or not (owner == current or prior_boot):
                        continue
                    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    # Descendants may close the inherited lease without leaving this process group.
                    if read_lease(fd, namespace_fd, entry.name) == lease and (prior_boot or group_gone(lease.group)):
                        remove_job(namespace_fd, job, job_directory(namespace_fd, job, lease))
            except (BlockingIOError, FileNotFoundError):
                continue
            except (OSError, ScratchError) as error:
                print(f"WARNING: leaving staging scratch {job}: {error}", file=sys.stderr)


def allocate(output: Path) -> None:
    error = f"staging destination is inside the reserved scratch namespace: {output}"
    if NAMESPACE in output.parts:
        raise ScratchError(error)
    for ancestor in output.parents:
        if ancestor == ancestor.parent:
            break
        info = ancestor.lstat()
        with suppress(FileNotFoundError):
            if os.path.samestat(info, ancestor.with_name(NAMESPACE).lstat()):
                raise ScratchError(error)
    view = process_view()
    path = output.parent / NAMESPACE
    with namespace(output.parent, create=True) as directory:
        owner = darwin_native_provenance(path, directory, view) if view and view.startswith("darwin:") else Provenance(view or "-")
        if view is not None:
            sweep(directory, owner)
        job = f"job-{uuid4().hex}"
        os.mkdir(job, 0o700, dir_fd=directory)
        inode = os.stat(job, dir_fd=directory, follow_symlinks=False).st_ino
        with open_fd(f"{job}.lease", os.O_WRONLY | os.O_CREAT | os.O_EXCL, directory) as fd:
            record = f"{owner.view} {os.getpgrp()} {inode} {owner.host} {owner.location}\n".encode("ascii")
            if os.write(fd, record) != len(record):
                raise ScratchError(f"incomplete scratch ownership record: {job}")
        # The creator's live group covers the hand-off until bash locks the lease.
        print(path / job)


def with_lease(action: str, path: Path, fd: int) -> None:
    job = path.name
    if path.parent.name != NAMESPACE or JOB_NAME.fullmatch(job) is None:
        raise ScratchError(f"invalid scratch job path: {path}")
    with namespace(path.parent.parent) as directory:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        lease = read_lease(fd, directory, f"{job}.lease")
        info = job_directory(directory, job, lease)
        if lease.group != os.getpgrp() or info is None:
            raise ScratchError(f"scratch lease is not owned by this job: {job}")
        if action == "prune":
            with open_fd(job, PRIVATE_DIR, directory) as job_fd:
                if not os.path.samestat(os.fstat(job_fd), info):
                    raise ScratchError(f"scratch directory changed: {job}")
                for name in ("source", "bun-cache"):
                    try:
                        child = os.stat(name, dir_fd=job_fd, follow_symlinks=False)
                    except FileNotFoundError:
                        continue
                    if child.st_uid != info.st_uid or child.st_dev != info.st_dev:
                        raise ScratchError(f"foreign owner or filesystem in scratch: {name}")
                    remove_tree(job_fd, name, child)
        if action == "finish":
            remove_job(directory, job, info)


def main() -> None:
    _ = os.umask(0o077)
    try:
        action = sys.argv[1]
        path = Path(sys.argv[2])
        if len(sys.argv) == 3 and action == "allocate":
            allocate(path)
        elif len(sys.argv) == 4 and action in ("hold", "prune", "finish"):
            with_lease(action, path, int(sys.argv[3]))
        else:
            raise ScratchError("invalid staging scratch operation")
    except (OSError, ScratchError) as error:
        sys.exit(f"error: {error}")


if __name__ == "__main__":
    main()
