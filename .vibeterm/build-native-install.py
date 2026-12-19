# /// script
# requires-python = ">=3.8"
# dependencies = []
# ///
# Internal to build.sh; run by that wrapper with python3 -I (no dependencies).

from __future__ import annotations

import fcntl
import hashlib
import os
import signal
import stat
import subprocess
import sys
import time
from collections.abc import Generator
from contextlib import ExitStack, contextmanager, suppress
from types import FrameType
from typing import Final, NamedTuple
from uuid import uuid4


DIRECTORY: Final = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
FILE: Final = os.O_NOFOLLOW | os.O_NONBLOCK
CANDIDATE: Final = "opencode"
STAGE_PREFIX: Final = ".opencode-native-"
TERMINATION_GRACE: Final = 5


class InstallError(Exception):
    pass


class Interruption:
    """Defer signals outside child waits so resource names are recorded before unwinding."""

    received: int = 0

    def record(self, signum: int, _frame: FrameType | None) -> None:
        self.received = self.received or signum

    def check(self) -> None:
        if self.received:
            raise SystemExit(128 + self.received)

    def run(self, command: list[str], *, capture: bool = False) -> bytes:
        self.check()
        with subprocess.Popen(command, start_new_session=True, stdout=subprocess.PIPE if capture else None) as child:
            while True:
                if self.received:
                    with suppress(ProcessLookupError):
                        os.killpg(child.pid, signal.SIGTERM)
                    try:
                        _ = child.communicate(timeout=TERMINATION_GRACE)
                    except subprocess.TimeoutExpired:
                        with suppress(ProcessLookupError):
                            os.killpg(child.pid, signal.SIGKILL)
                        _ = child.communicate()
                    self.check()
                try:
                    stdout, _ = child.communicate(timeout=0.25)
                except subprocess.TimeoutExpired:
                    continue
                self.check()
                if child.returncode:
                    raise SystemExit(child.returncode if child.returncode > 0 else 128 - child.returncode)
                return stdout or b""


class Request(NamedTuple):
    requested: str
    built: str
    protected: str
    callback: list[str]


class Destination(NamedTuple):
    path: str
    requested_parent: str
    parent: int
    lock: int

    @property
    def leaf(self) -> str:
        return os.path.basename(self.path)

    def assert_current(self) -> None:
        parent_id = os.fstat(self.parent)
        if (not same_inode(os.stat(self.requested_parent), parent_id)
                or not same_inode(os.lstat(os.path.dirname(self.path)), parent_id)
                or not same_inode(entry(self.parent, self.leaf + ".artifact-install.lock"), os.fstat(self.lock))):
            raise InstallError(f"native install directory or lock changed: {self.path}")

    def publish(self, candidate: Candidate, old: os.stat_result | None, stop: Interruption) -> str | None:
        archive = None
        archived = None
        current = None
        published = False
        try:
            if old is not None:
                archive = archive_original(self.parent, self.leaf)
                archived = entry(self.parent, archive)
                os.fsync(self.parent)
                # Linking changes ctime; all other snapshot fields must still match.
                current = stamp(archived) if archived is not None else None
                if current is None or current[:-1] != stamp(old)[:-1] or entry_stamp(self.parent, self.leaf) != current:
                    raise InstallError(f"native install destination changed while archiving: {self.path}")
            self.assert_current()
            candidate.assert_current()
            if archive is not None and (entry_stamp(self.parent, archive) != current
                    or entry_stamp(self.parent, self.leaf) != current):
                raise InstallError(f"native install destination or archive changed: {self.path}")
            stop.check()
            if old is None:
                os.link(CANDIDATE, self.leaf, src_dir_fd=candidate.stage, dst_dir_fd=self.parent, follow_symlinks=False)
            else:
                os.replace(CANDIDATE, self.leaf, src_dir_fd=candidate.stage, dst_dir_fd=self.parent)
            published = True
            try:
                os.fsync(self.parent)
                os.fsync(candidate.stage)
            except OSError as error:
                raise InstallError(f"published {self.path}, but durability could not be confirmed; not reverting: {error}") from error
            return archive
        finally:
            if not published and archive is not None and archived is not None and same_inode(entry(self.parent, archive), archived):
                os.unlink(archive, dir_fd=self.parent)


class Candidate(NamedTuple):
    path: str
    stage: int
    stamp: tuple[int, ...]

    def assert_current(self) -> None:
        if (not same_inode(os.lstat(os.path.dirname(self.path)), os.fstat(self.stage))
                or entry_stamp(self.stage, CANDIDATE) != self.stamp):
            raise InstallError(f"staged native executable changed: {self.path}")


@contextmanager
def descriptor(name: str, flags: int, *, at: int | None = None, mode: int = 0o600) -> Generator[int, None, None]:
    fd = os.open(name, flags, mode, dir_fd=at)
    try:
        yield fd
    finally:
        os.close(fd)


def entry(directory: int, name: str) -> os.stat_result | None:
    try:
        return os.lstat(name, dir_fd=directory)
    except FileNotFoundError:
        return None


def same_inode(left: os.stat_result | None, right: os.stat_result) -> bool:
    return left is not None and os.path.samestat(left, right)


def regular(current: os.stat_result | None, name: str) -> None:
    if current is not None and not stat.S_ISREG(current.st_mode):
        raise InstallError(f"not a regular file: {name}")


def stamp(info: os.stat_result) -> tuple[int, ...]:
    return (info.st_dev, info.st_ino, info.st_mode, info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def entry_stamp(directory: int, name: str) -> tuple[int, ...] | None:
    current = entry(directory, name)
    return None if current is None else stamp(current)


def snapshot(stage: int, fd: int) -> tuple[tuple[int, ...], bytes]:
    before = stamp(os.fstat(fd))
    digest = hashlib.sha256()
    with open(fd, "rb", closefd=False) as binary:
        _ = binary.seek(0)
        for chunk in iter(lambda: binary.read(1024 * 1024), b""):
            digest.update(chunk)
    if before != stamp(os.fstat(fd)) or before != entry_stamp(stage, CANDIDATE):
        raise InstallError("staged native executable changed while reading")
    return before, digest.digest()


def empty_stage(directory: int, owner: os.stat_result) -> None:
    with os.scandir(directory) as children:
        for child in children:
            info = child.stat(follow_symlinks=False)
            if info.st_uid != owner.st_uid or info.st_dev != owner.st_dev:
                raise InstallError(f"foreign owner or filesystem in native stage: {child.name}")
            if stat.S_ISDIR(info.st_mode):
                with descriptor(child.name, DIRECTORY, at=directory) as nested:
                    if not same_inode(os.fstat(nested), info):
                        raise InstallError(f"native stage directory changed: {child.name}")
                    empty_stage(nested, owner)
                    if same_inode(entry(directory, child.name), info):
                        os.rmdir(child.name, dir_fd=directory)
            else:
                os.unlink(child.name, dir_fd=directory)


def sweep_stages(parent: int) -> None:
    device = os.fstat(parent).st_dev
    owner = os.geteuid()
    with os.scandir(parent) as stages:
        for stage in stages:
            if not stage.name.startswith(STAGE_PREFIX):
                continue
            suffix = stage.name[len(STAGE_PREFIX):]
            if len(suffix) != 32 or any(char not in "0123456789abcdef" for char in suffix):
                continue
            try:
                info = stage.stat(follow_symlinks=False)
                if not stat.S_ISDIR(info.st_mode) or info.st_uid != owner or info.st_dev != device:
                    continue
                with descriptor(stage.name, DIRECTORY, at=parent) as directory:
                    if not same_inode(os.fstat(directory), info):
                        continue
                    fcntl.flock(directory, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    empty_stage(directory, info)
                    if same_inode(entry(parent, stage.name), info):
                        os.rmdir(stage.name, dir_fd=parent)
            except (FileNotFoundError, BlockingIOError):
                continue
            except (InstallError, OSError) as error:
                # One stage we cannot empty must not block every later install into this directory.
                print(f"warning: leaving abandoned native stage {stage.name}: {error}", file=sys.stderr)


@contextmanager
def stage_in(dest: Destination, name: str) -> Generator[int, None, None]:
    parent = dest.parent
    with ExitStack() as scope:
        # Different destination locks can share this parent. Don't expose an unlocked stage to another sweep.
        fcntl.flock(parent, fcntl.LOCK_EX)
        try:
            dest.assert_current()
            sweep_stages(parent)
            os.mkdir(name, 0o700, dir_fd=parent)
            stage = scope.enter_context(descriptor(name, DIRECTORY, at=parent))
            fcntl.flock(stage, fcntl.LOCK_EX)
        finally:
            fcntl.flock(parent, fcntl.LOCK_UN)
        stage_id = os.fstat(stage)
        try:
            yield stage
        finally:
            with suppress(FileNotFoundError):
                os.unlink(CANDIDATE, dir_fd=stage)
            if same_inode(entry(parent, name), stage_id):
                os.rmdir(name, dir_fd=parent)


def archive_original(parent: int, leaf: str) -> str:
    epoch = int(time.time())
    # Preserve the archive cleaner's <binary>.prev[digits]-<epoch> format.
    serial = 1
    while True:
        archive = f"{leaf}.prev{serial if serial > 1 else ''}-{epoch}"
        try:
            os.link(leaf, archive, src_dir_fd=parent, dst_dir_fd=parent, follow_symlinks=False)
        except FileExistsError:
            serial += 1
            continue
        return archive


def assert_distinct_install(path: str, protected: str, old: os.stat_result | None) -> None:
    if not protected:
        return
    if path == os.path.realpath(protected):
        raise InstallError(f"v2 install target aliases the v1 binary: {path}")
    with suppress(FileNotFoundError):
        if same_inode(old, os.stat(protected)):
            raise InstallError(f"v2 install target aliases the v1 binary: {path}")


def install(request: Request, stop: Interruption) -> None:
    requested_parent, leaf = os.path.split(request.requested)
    if leaf in ("", ".", ".."):
        raise InstallError(f"expected an executable name: {request.requested}")
    requested_parent = requested_parent or "."
    os.makedirs(requested_parent, exist_ok=True)
    canonical = os.path.realpath(requested_parent)
    path = os.path.join(canonical, leaf)
    lock_name = leaf + ".artifact-install.lock"
    with descriptor(canonical, DIRECTORY) as parent:
        regular(entry(parent, lock_name), os.path.join(canonical, lock_name))
        with descriptor(lock_name, FILE | os.O_WRONLY | os.O_APPEND | os.O_CREAT, at=parent) as lock:
            regular(os.fstat(lock), lock_name)
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise InstallError(f"another installer already holds the destination lock: {path}") from None
            with_destination_lock(Destination(path, requested_parent, parent, lock), request, stop)


def with_destination_lock(dest: Destination, request: Request, stop: Interruption) -> None:
    canonical, leaf = os.path.split(dest.path)
    dest.assert_current()
    old = entry(dest.parent, leaf)
    regular(old, dest.path)
    assert_distinct_install(dest.path, request.protected, old)
    stage_name = STAGE_PREFIX + uuid4().hex
    staged_path = os.path.join(canonical, stage_name, CANDIDATE)
    with stage_in(dest, stage_name) as stage:
        built = os.path.join(os.getcwd(), request.built)
        with descriptor(".", DIRECTORY) as caller:
            os.fchdir(stage)
            try:
                _ = stop.run(["cp", built, CANDIDATE])
            finally:
                os.fchdir(caller)
        with descriptor(CANDIDATE, FILE | os.O_RDONLY, at=stage) as binary:
            file = os.fstat(binary)
            regular(file, staged_path)
            mask = os.umask(0)
            _ = os.umask(mask)
            os.fchmod(binary, stat.S_IMODE(file.st_mode) | (0o111 & ~mask))
            checked = snapshot(stage, binary)
            candidate = Candidate(staged_path, stage, checked[0])
            dest.assert_current()
            candidate.assert_current()
            _ = stop.run([*request.callback, "gate", staged_path])
            candidate.assert_current()
            version = stop.run([*request.callback, "version", staged_path], capture=True)
            if snapshot(stage, binary) != checked:
                raise InstallError(f"staged native executable changed: {staged_path}")
            os.fsync(binary)
            dest.assert_current()
            if entry_stamp(dest.parent, leaf) != (None if old is None else stamp(old)):
                raise InstallError(f"native install destination changed: {dest.path}")
            assert_distinct_install(dest.path, request.protected, old)
            archive = dest.publish(candidate, old, stop)

    try:
        if archive is not None:
            print(f"archived previous binary to {os.path.join(canonical, archive)}")
        print("\n=== installed ===", flush=True)
        _ = sys.stdout.buffer.write(version)
        print(f"path: {dest.path if request.protected else request.requested}", flush=True)
    except OSError as error:
        # The binary is already published; a lost report (EPIPE/EIO after a hangup) must not fail the install.
        devnull = os.open(os.devnull, os.O_WRONLY)
        os.dup2(devnull, sys.stdout.fileno())
        os.close(devnull)
        with suppress(OSError):
            print(f"Installed {request.requested}, but could not report it: {error}", file=sys.stderr)


def main() -> None:
    requested, built, protected, *callback = sys.argv[1:]
    stop = Interruption()
    for signum in (signal.SIGHUP, signal.SIGINT, signal.SIGTERM):
        _ = signal.signal(signum, stop.record)
    try:
        install(Request(requested, built, protected, callback), stop)
    except (InstallError, OSError) as error:
        sys.exit(f"error: {error}")
    if stop.received:
        with suppress(OSError):
            print(f"Installed {requested}, then interrupted.", file=sys.stderr)


if __name__ == "__main__":
    main()
