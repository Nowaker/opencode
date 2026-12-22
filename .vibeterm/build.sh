#!/usr/bin/env bash
# Canonical opencode-from-source build + install for this host.
#
# Tracked in the fork at .vibeterm/build.sh on dev-nowaker.
# ~/projekty/webapps/opencode-build/build.sh is a shim that execs the
# primary checkout's copy, so the old path keeps working.
#
# v1 source tree: the checkout this script lives in (the primary
#                 checkout ~/projekty/webapps/opencode, branch
#                 dev-nowaker, when run through the shim).
#                 OPENCODE_SRC overrides it, e.g. to build a worktree.
# v1 install:    opencode-build/bin/opencode beside the primary
#                 checkout (found through the git common dir, so a
#                 worktree installs to the same place):
#                 ~/projekty/webapps/opencode-build/bin/opencode on
#                 Linux, ~/projects/webapps/opencode-build/bin/opencode
#                 on the Macs. OPENCODE_INSTALL overrides it.
#                 This path is what opencode-serve-tailscale.service
#                 ExecStarts from. (opencode-serve-lan.service is off-
#                 limits and must not be restarted by this workflow.)
#
# v1 version: <base>-vt-<seq>-<sha>, e.g. 1.18.32-vt-48-2406400f0a
#   - OPENCODE_VERSION overrides detection when set, verbatim.
#   - Otherwise, version tags are fetched from OPENCODE_TAG_REMOTE
#     (default: the upstream remote, `github`, or `upstream` where a
#     checkout names it that).
#   - If HEAD is exactly on a vX.Y.Z tag, build as plain X.Y.Z: that is
#     an upstream release build, not a fork build.
#   - Otherwise:
#     - base: the newest release HEAD contains - the highest vX.Y.Z tag
#       whose release commit's parent is an ancestor of HEAD. v1 past
#       v1.18.32 has base 1.18.32; a v2.x tag cut from another line is
#       never picked.
#     - seq: fork commits on top of upstream,
#       git rev-list --count $(git merge-base HEAD <upstream>)..HEAD
#     - sha: first 10 hex chars of that merge-base, the upstream commit
#       dev-nowaker is reintegrated onto.
#     <upstream> is OPENCODE_UPSTREAM_REF, default <tag remote>/v1: the
#     upstream v1 maintenance line. Upstream `dev` is the v2 line and no
#     longer has packages/opencode.
#   The stamp is a semver prerelease of <base>, so an upstream release on
#   the system (1.18.33) is detectable as newer than the fork's base.
#   opencode itself strips the suffix (InstallationBaseVersion) wherever a
#   registry pin or semver range needs the release.
#
# The Script module (packages/script/src/index.ts) infers
# OPENCODE_CHANNEL="latest" when OPENCODE_VERSION is set and does NOT
# start with "0.0.0-". Without OPENCODE_VERSION, channel falls back to
# `git branch --show-current` -> a preview/dev build with branch name
# embedded in the version string. We do NOT want that. Always set
# OPENCODE_VERSION to a real semver value.
#
# OPENCODE_INSTALL_METHOD=unknown stamps the binary as unmanaged: it never
# infers an install method from an npm or Homebrew opencode elsewhere on the
# machine, never checks for or offers upstream updates, and never upgrades
# itself. Rebuilding with this script is its only update path.
#
# v1 database guard gate: before installing, the staged binary is handed to
# opencode-tools' `vibeterm-v2-guard gate --v1 <candidate>`. In scratch
# directories it creates a blank v1 database with the built binary and with
# npm's newest opencode-ai 1.x, adds the guard that keeps a vanilla opencode
# v2 from migrating a v1 database, runs npm's newest @opencode/cli on it, and
# requires v2 to fail naming the guard with the database's full logical
# dump unchanged, and the v1 binary to still serve it. A failing gate
# installs nothing. The guard command is VIBETERM_V2_GUARD, else
# `vibeterm-v2-guard` on PATH, else the one in the opencode-tools checkout
# opencode's own config loads its Vibeterm plugins from (`file://` paths in
# opencode.json[c] and tui.json[c]), else in an opencode-tools checkout beside
# this one: a non-interactive shell (ssh -n, a builder session) has no
# opencode-tools bin on PATH. `vibeterm-v2-probe` for --v2 is found the same
# way. OPENCODE_SKIP_V2_GUARD_GATE=1 skips the gate, loudly; it is for a host
# without opencode-tools, never for a failing gate.
#
# Retry-header cap: opencode-tools' docs/opencode-patches/retry-header-delay-cap.patch
# is never committed here and never left applied in a checkout (an applied copy
# only made the primary checkout dirty). Without it every tab waited out a
# provider's retry-after literally (8 h seen), so this script carries it into
# every build: a v1 source whose retry.ts lacks OPENCODE_RETRY_MAX_HEADER_DELAY_MS gets the
# patch applied for the build and reversed afterwards; it is OPENCODE_RETRY_CAP_PATCH,
# else the one in the opencode-tools checkout found like the guard below. A
# built binary without the marker is not installed. OPENCODE_ALLOW_MISSING_RETRY_CAP=1
# skips both, loudly.
#
# Native installs stage and check a private copy under the destination lock,
# back up the old inode by hard link, and publish the new inode atomically.
# Running opencode-serve units keep executing the OLD binary.
# New binary activates on the NEXT service restart (do that yourself;
# this script does not restart the units - that aborts in-flight
# sessions and is bound by the do-not-restart-AI-side rule).
#
# Usage: build.sh [--v2 [--with-web-ui]] [--print-version]
#        build.sh --build-only --target <darwin-arm64|linux-x64> --output-dir <new-directory>
#   --v2             build OPENCODE_SRC, defaulting to the primary checkout's
#                    .vibeterm/worktrees/v2-nowaker; install bin/opencode2.
#                    Use only v2.X.Y tags and <tag remote>/dev for the stamp.
#                    Run the CLI build headless (`--skip-web-ui`: the native
#                    TUI, API and commands, without the Rune web UI bundle) with
#                    a scratch HOME/XDG/database/config for all child processes.
#                    OPENCODE_INSTALL may never alias bin/opencode from v1.
#   --with-web-ui    with --v2 only: embed the Rune web UI. Uses the bundle in
#                    OPENCODE_WEB_DIR when set; otherwise builds it first with
#                    `pwsh scripts/web.ps1 -NoServe` in packages/desktop, which
#                    needs PowerShell 7 (pwsh), rustup's wasm32-unknown-unknown
#                    target, wasm-bindgen-cli at the Cargo.lock version, and
#                    Bun or Node.js 18+ (see packages/desktop/scripts/web.ps1).
#   --print-version  fetch tags, print the stamp this build would use, and
#                    exit without building or installing.
#   --build-only     build exactly one v1 target; stage only <new-directory>/opencode.
#                    The directory must not exist and its parent must exist.
#                    Run the wrapper from the source checkout; build a private
#                    copy of its committed HEAD with a fresh frozen install.
#                    Check at most 256 scratch entries before each build.
#                    Reclaim unlocked jobs with a dead group in this boot and
#                    PID view, or from a prior boot of the same physical Mac
#                    and internal APFS namespace. No cross-boot cleanup for
#                    Linux or shared/unknown storage. Group 1, legacy scratch,
#                    and incomplete leases are never swept.
#                    No install or release. Validate the binary on its target OS.
#                    Incompatible with --v2, --print-version and OPENCODE_INSTALL.
#   -h, --help       show this help (must be used alone).
#   Options may appear in any order; duplicates and extra arguments fail.

set -euo pipefail

PRINT_VERSION=0
V2=0
WEB_UI=0
BUILD_ONLY=0
TARGET=""
OUTPUT_DIR=""
ARG_COUNT="$#"
usage_error() {
  echo "error: $1" >&2
  echo "       run with --help for full usage" >&2
  exit 2
}
while [ "$#" -gt 0 ]; do
  ARG="$1"
  shift
  case "$ARG" in
    --print-version) [ "$PRINT_VERSION" = 0 ] && { PRINT_VERSION=1; continue; } ;;
    --v2) [ "$V2" = 0 ] && { V2=1; continue; } ;;
    --with-web-ui) [ "$WEB_UI" = 0 ] && { WEB_UI=1; continue; } ;;
    --build-only) [ "$BUILD_ONLY" = 0 ] && { BUILD_ONLY=1; continue; } ;;
    --target | --output-dir)
      if [[ -z "${1-}" || "$1" = -* ]]; then usage_error "missing value for $ARG"; fi
      case "$ARG" in
        --target) [ -z "$TARGET" ] || usage_error "duplicate option: $ARG"; TARGET="$1" ;;
        --output-dir) [ -z "$OUTPUT_DIR" ] || usage_error "duplicate option: $ARG"; OUTPUT_DIR="$1" ;;
      esac
      shift
      continue
      ;;
    -h | --help)
      if [ "$ARG_COUNT" = 1 ]; then
        sed -n '2,/^$/s/^# \{0,1\}//p' "${BASH_SOURCE[0]}"
        exit 0
      fi
      ;;
  esac
  usage_error "unknown, duplicate or extra argument: $ARG"
done
[ "$WEB_UI" = 0 ] || [ "$V2" = 1 ] || usage_error "--with-web-ui requires --v2"
if [ "$BUILD_ONLY" = 1 ]; then
  [ "$V2:$PRINT_VERSION:${OPENCODE_INSTALL-}" = '0:0:' ] \
    || usage_error "--build-only cannot be combined with --v2, --print-version or OPENCODE_INSTALL"
  case "$TARGET" in
    darwin-arm64 | linux-x64) ;;
    *) usage_error "--build-only requires --target darwin-arm64 or linux-x64" ;;
  esac
  [ -n "$OUTPUT_DIR" ] || usage_error "--build-only requires --output-dir"
elif [ -n "$TARGET$OUTPUT_DIR" ]; then
  usage_error "--target and --output-dir require --build-only"
fi

canonical_path() {
  node -e '
    const fs = require("node:fs");
    const path = require("node:path");
    function canonical(file) {
      if (fs.existsSync(file)) return fs.realpathSync(file);
      if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink())
        throw new Error("Install path contains an unresolved symlink");
      return path.join(canonical(path.dirname(file)), path.basename(file));
    }
    process.stdout.write(canonical(path.resolve(process.argv[1])));
  ' "$1"
}

if [ "$BUILD_ONLY" = 1 ]; then
  for variable in $(git rev-parse --local-env-vars); do unset "$variable"; done
  export GIT_NO_REPLACE_OBJECTS=1 GIT_NO_LAZY_FETCH=1 GIT_GRAFT_FILE=/dev/null
  WRAPPER="$(canonical_path "${BASH_SOURCE[0]}")"
  WRAPPER_SRC="$(dirname "$(dirname "$WRAPPER")")"
  SRC="$(canonical_path "${OPENCODE_SRC:-$WRAPPER_SRC}")"
  if [ "$SRC" != "$WRAPPER_SRC" ] || [ "$WRAPPER" != "$SRC/.vibeterm/build.sh" ] \
    || [ "$(git -C "$SRC" rev-parse --show-toplevel)" != "$SRC" ]; then
    echo "error: --build-only requires the wrapper and source in the same physical checkout" >&2
    exit 1
  fi
else
  SRC="${OPENCODE_SRC:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
fi
PACKAGE=opencode
if [ "$V2" = 1 ]; then
  PRIMARY="$(dirname "$(git -C "$(dirname "${BASH_SOURCE[0]}")" rev-parse --path-format=absolute --git-common-dir)")"
  SRC="${OPENCODE_SRC:-$PRIMARY/.vibeterm/worktrees/v2-nowaker}"
  PACKAGE=cli
fi
if [ "$BUILD_ONLY" = 0 ] && [ ! -d "$SRC/packages/$PACKAGE" ]; then
  echo "error: opencode source not found at $SRC" >&2
  exit 1
fi

GIT_COMMON="$(git -C "$SRC" rev-parse --path-format=absolute --git-common-dir)"
BUILD_ROOT="$(dirname "$(dirname "$GIT_COMMON")")/opencode-build"
[ "$V2" = 0 ] || BUILD_ROOT="$(dirname "$PRIMARY")/opencode-build"
if [ "$BUILD_ONLY" = 1 ]; then
  if ! OUTPUT_PARENT="$(CDPATH= cd -P -- "$(dirname -- "$OUTPUT_DIR")" && pwd -P)"; then
    echo "error: --output-dir must have an existing parent: $OUTPUT_DIR" >&2
    exit 1
  fi
  OUTPUT_DIR="${OUTPUT_PARENT%/}/$(basename -- "$OUTPUT_DIR")"
  for directory in "$SRC/packages/opencode/dist" "$SRC/packages/app/dist" "$BUILD_ROOT" "$BUILD_ROOT/bin" "$SRC" "$GIT_COMMON"; do
    PROTECTED_DIR="$(canonical_path "$directory")"
    ancestor="$OUTPUT_DIR"
    while :; do
      if [[ "$ancestor" == "$PROTECTED_DIR" || "$ancestor" -ef "$PROTECTED_DIR" ]]; then
        echo "error: staging directory must be outside source, install and build output paths: $OUTPUT_DIR" >&2
        exit 1
      fi
      [ "$ancestor" != / ] || break
      ancestor="${ancestor%/*}"
      ancestor="${ancestor:-/}"
    done
  done
  if [ -e "$OUTPUT_DIR" ] || [ -L "$OUTPUT_DIR" ]; then
    echo "error: staging destination already exists: $OUTPUT_DIR" >&2
    exit 1
  fi
fi
INSTALL="${OPENCODE_INSTALL:-$BUILD_ROOT/bin/opencode}"
if [ "$V2" = 1 ]; then
  SRC="$(cd "$SRC" && pwd -P)"
  INSTALL="${OPENCODE_INSTALL:-$BUILD_ROOT/bin/opencode2}"
  if [ "$(canonical_path "$INSTALL")" = "$(canonical_path "$BUILD_ROOT/bin/opencode")" ] \
    || [ "$INSTALL" -ef "$BUILD_ROOT/bin/opencode" ]; then
    echo "error: v2 install target aliases the v1 binary: $INSTALL" >&2
    exit 1
  fi
fi
if [ -z "${OPENCODE_TAG_REMOTE-}" ] && ! git -C "$SRC" remote get-url github >/dev/null 2>&1 \
  && git -C "$SRC" remote get-url upstream >/dev/null 2>&1; then
  OPENCODE_TAG_REMOTE=upstream
fi
TAG_REMOTE="${OPENCODE_TAG_REMOTE:-github}"
LOCKFILE="$SRC/bun.lock"
LOCKFILE_BACKUP=""
V2_SCRATCH=""
RETRY_CAP_MARKER=OPENCODE_RETRY_MAX_HEADER_DELAY_MS
RETRY_CAP_APPLIED=""
BUILD_SCRATCH=""
PATCH_INPUT=""

lock_checkout() {
  local git_dir lock
  if ! command -v python3 >/dev/null 2>&1; then
    echo "error: python3 is required for the nonblocking checkout lock" >&2
    return 1
  fi
  git_dir="$(git -C "$SRC" rev-parse --absolute-git-dir)"
  lock="$git_dir/vibeterm-build.lock"
  if [ -L "$lock" ] || { [ -e "$lock" ] && [ ! -f "$lock" ]; }; then
    echo "error: not a regular checkout lock file: $lock" >&2
    return 1
  fi
  # The parent keeps the descriptor open through restoration; never unlink the lock inode.
  exec 9>>"$lock"
  python3 -I - "$SRC" "$lock" <<'PY'
import fcntl
import os
import stat
import sys

try:
    fcntl.flock(9, fcntl.LOCK_EX | fcntl.LOCK_NB)
except BlockingIOError:
    sys.exit(f"error: another build already holds the checkout lock: {sys.argv[1]}")
opened = os.fstat(9)
named = os.lstat(sys.argv[2])
if not stat.S_ISREG(named.st_mode) or not os.path.samestat(opened, named):
    sys.exit(f"error: checkout lock changed during acquisition: {sys.argv[2]}")
PY
}

restore_build_state() {
  if [ -n "$RETRY_CAP_APPLIED" ]; then
    if git -C "$SRC" apply -R "$RETRY_CAP_APPLIED"; then
      RETRY_CAP_APPLIED=""
    else
      echo "WARNING: could not reverse $RETRY_CAP_APPLIED in $SRC" >&2
    fi
  fi
  if [ -n "$LOCKFILE_BACKUP" ] && [ -f "$LOCKFILE_BACKUP" ]; then
    cp "$LOCKFILE_BACKUP" "$LOCKFILE" || return "$?"
    rm -f "$LOCKFILE_BACKUP" || return "$?"
    LOCKFILE_BACKUP=""
  fi
  if [ -n "$V2_SCRATCH" ]; then rm -rf "$V2_SCRATCH" || return "$?"; fi
  return 0
}

finish_native() {
  if [ -n "${NATIVE_INSTALL_PID-}" ]; then
    trap '' HUP INT TERM
    kill -TERM "$NATIVE_INSTALL_PID" 2>/dev/null || true
    wait "$NATIVE_INSTALL_PID" || true
  fi
  restore_build_state || exit "$?"
}

finish_staging() {
  local status=$?
  trap '' HUP INT TERM
  if [ -n "$BUILD_SCRATCH" ]; then
    python3 -I "$SCRATCH_HELPER" finish "$BUILD_SCRATCH" "$SCRATCH_LEASE_FD" || status=1
  fi
  exit "$status"
}

publish_stage() {
  # A plain rename can replace an empty directory; mv can also descend into it.
  python3 -I - "$STAGE_DIR" "$OUTPUT_DIR" <<'PY'
import ctypes
import errno
import os
import sys

source, destination = map(os.fsencode, sys.argv[1:])
libc = ctypes.CDLL(None, use_errno=True)
if sys.platform == "darwin":
    rename = getattr(libc, "renamex_np", None)
    if rename is None:
        sys.exit("error: libc does not provide renamex_np; cannot publish staging directory safely")
    rename.argtypes = (ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint)
    result = rename(source, destination, 0x00000004)  # RENAME_EXCL
elif sys.platform == "linux":
    rename = getattr(libc, "renameat2", None)
    if rename is None:
        sys.exit("error: libc does not provide renameat2; cannot publish staging directory safely")
    rename.argtypes = (ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint)
    result = rename(-100, source, -100, destination, 1)  # AT_FDCWD, RENAME_NOREPLACE
else:
    sys.exit(f"error: no atomic staging publication on {sys.platform}")
if result:
    error = ctypes.get_errno()
    if error in (errno.EEXIST, errno.ENOTEMPTY):
        sys.exit(f"error: staging destination already exists: {sys.argv[2]}")
    sys.exit(f"error: could not publish staging directory {sys.argv[2]}: {os.strerror(error)}")
PY
}

version_from_tag() {
  local tag="$1"
  if [[ "$tag" =~ ^v([0-9]+)\.([0-9]+)\.([0-9]+)$ ]]; then
    [ "$V2" = 0 ] || [ "${BASH_REMATCH[1]}" = 2 ] || return 1
    printf '%s.%s.%s\n' "${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}" "${BASH_REMATCH[3]}"
    return 0
  fi
  return 1
}

fetch_version_tags() {
  if git remote get-url "$TAG_REMOTE" >/dev/null 2>&1; then
    if [ "$V2" = 1 ]; then
      git fetch "$TAG_REMOTE" "refs/heads/dev:refs/remotes/$TAG_REMOTE/dev" 'refs/tags/v2.*:refs/tags/v2.*'
      return
    fi
    git fetch "$TAG_REMOTE" --tags --prune
    return
  fi

  git fetch --tags --prune
}

detect_version() {
  (
    cd "$SRC"
    local upstream_ref="$UPSTREAM_REF"
    if [ "$BUILD_ONLY" = 1 ] && [ -z "${OPENCODE_UPSTREAM_REF-}" ]; then
      upstream_ref=""
      # An optional refspec fetches tags even without v1. Only the exact branch
      # fetched into this fresh namespace counts, regardless of copied refs or refspecs.
      if [ -n "$STAMP_URL" ] \
        && git fetch --tags --refmap= -- "$TAG_REMOTE" 'refs/heads/v1*:refs/vibeterm/stamp/v1*' >&2 \
        && git show-ref --verify --quiet refs/vibeterm/stamp/v1; then
        upstream_ref=refs/vibeterm/stamp/v1
      fi
    elif [ "$BUILD_ONLY" = 0 ] || [ -n "$STAMP_URL" ]; then
      fetch_version_tags
    fi

    local tag
    local version
    if [ "$V2" = 0 ]; then
      while IFS= read -r tag; do
        if version="$(version_from_tag "$tag")"; then
          printf '%s\n' "$version"
          return 0
        fi
      done < <(git describe --tags --exact-match --match 'v[0-9]*.[0-9]*.[0-9]*' HEAD 2>/dev/null || true)
    fi

    if [ -z "$upstream_ref" ]; then
      echo "error: could not verify refs/heads/v1 on staging remote '$TAG_REMOTE'" >&2
      echo "       set OPENCODE_VERSION, set OPENCODE_UPSTREAM_REF to a known v1 baseline, or use OPENCODE_TAG_REMOTE to select an upstream remote that advertises v1" >&2
      return 1
    fi

    # Upstream cuts each release as a single "release: vX.Y.Z" commit on
    # top of dev, so the tag itself is never an ancestor of dev. The
    # release HEAD contains is the highest tag whose parent is an ancestor.
    local base=""
    while IFS= read -r tag; do
      if version="$(version_from_tag "$tag")" \
        && { git merge-base --is-ancestor "$tag^" HEAD 2>/dev/null \
          || { [ "$V2" = 1 ] && git merge-base --is-ancestor "$tag" HEAD 2>/dev/null; }; }; then
        base="$version"
        break
      fi
    done < <(git tag --list 'v*' --sort=-v:refname)

    if [ -z "$base" ]; then
      echo "error: no vX.Y.Z version tags found in $SRC" >&2
      return 1
    fi

    local upstream
    if ! upstream="$(git merge-base HEAD "$upstream_ref")"; then
      echo "error: HEAD shares no history with $UPSTREAM_REF in $SRC" >&2
      return 1
    fi

    local seq
    seq="$(git rev-list --count "$upstream..HEAD")"
    printf '%s-vt-%s-%s\n' "$base" "$seq" "${upstream:0:10}"
  )
}

if [ "$BUILD_ONLY" = 1 ]; then
  trap finish_staging EXIT
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 143' TERM
  SOURCE_DIR="$SRC"
  SOURCE_COMMIT="$(git -C "$SOURCE_DIR" rev-parse --verify 'HEAD^{commit}')"
  SCRATCH_HELPER="$WRAPPER_SRC/.vibeterm/build-stage-scratch.py"
  SCRATCH_LEASE_FD=""
  for fd in {19..63}; do
    if ! { true <&"$fd"; } 2>/dev/null; then
      SCRATCH_LEASE_FD="$fd"
      break
    fi
  done
  if [ -z "$SCRATCH_LEASE_FD" ]; then
    echo "error: no free descriptor for the staging scratch lease" >&2
    exit 1
  fi
  RESERVED_SCRATCH="$(python3 -I "$SCRATCH_HELPER" allocate "$OUTPUT_DIR")"
  eval 'exec '"$SCRATCH_LEASE_FD"'<"$RESERVED_SCRATCH.lease"'
  python3 -I "$SCRATCH_HELPER" hold "$RESERVED_SCRATCH" "$SCRATCH_LEASE_FD"
  BUILD_SCRATCH="$RESERVED_SCRATCH"
  SRC="$BUILD_SCRATCH/source"
  git init -q --template= --object-format="$(git -C "$SOURCE_DIR" rev-parse --show-object-format)" "$SRC"
  git -C "$SRC" config maintenance.auto false
  # Read the pinned objects without sharing an index, refs, config or worktree registration.
  printf '%s\n' "$GIT_COMMON/objects" > "$SRC/.git/objects/info/alternates"
  GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null git -C "$SRC" checkout --quiet --detach "$SOURCE_COMMIT"
  LOCKFILE="$SRC/bun.lock"
  BUILD_ENTRY="$SRC/packages/opencode/script/build.ts"
  if [ ! -f "$LOCKFILE" ] || [ -L "$LOCKFILE" ] || [ ! -f "$BUILD_ENTRY" ] \
    || [ "$(canonical_path "$BUILD_ENTRY")" != "$BUILD_ENTRY" ]; then
    echo "error: --build-only requires a tracked regular bun.lock and packages/opencode/script/build.ts at $SOURCE_COMMIT" >&2
    exit 1
  fi
  if [ -z "${OPENCODE_VERSION-}" ]; then
    git -C "$SOURCE_DIR" for-each-ref --format='update %(refname) %(objectname)' refs/heads refs/remotes refs/tags \
      | git -C "$SRC" update-ref --stdin
    STAMP_REMOTE="$TAG_REMOTE"
    if ! git -C "$SOURCE_DIR" remote get-url "$STAMP_REMOTE" >/dev/null 2>&1; then
      STAMP_BRANCH="$(git -C "$SOURCE_DIR" symbolic-ref --quiet --short HEAD || true)"
      STAMP_REMOTE="$(git -C "$SOURCE_DIR" config --get "branch.$STAMP_BRANCH.remote" || printf origin)"
      TAG_REMOTE="$STAMP_REMOTE"
    fi
    if STAMP_URL="$(git -C "$SOURCE_DIR" remote get-url "$STAMP_REMOTE" 2>/dev/null)"; then
      git -C "$SRC" config "remote.$STAMP_REMOTE.url" "$STAMP_URL"
      while IFS= read -r refspec; do
        git -C "$SRC" config --add "remote.$STAMP_REMOTE.fetch" "$refspec"
      done < <(git -C "$SOURCE_DIR" config --get-all "remote.$STAMP_REMOTE.fetch")
    fi
  fi
  export OPENCODE_SRC="$SRC" BUN_INSTALL_CACHE_DIR="$BUILD_SCRATCH/bun-cache"
elif [ "$PRINT_VERSION" = 0 ]; then
  lock_checkout
fi
UPSTREAM_REF="${OPENCODE_UPSTREAM_REF:-$TAG_REMOTE/v1}"
[ "$V2" = 0 ] || UPSTREAM_REF="${OPENCODE_UPSTREAM_REF:-$TAG_REMOTE/dev}"
VERSION="${OPENCODE_VERSION:-$(detect_version)}"

if [ "$PRINT_VERSION" = 1 ]; then
  printf '%s\n' "$VERSION"
  exit 0
fi

run_v2() {
  env -i PATH="$PATH" HOME="$V2_SCRATCH/home" USERPROFILE="$V2_SCRATCH/home" \
    XDG_DATA_HOME="$V2_SCRATCH/data" XDG_CONFIG_HOME="$V2_SCRATCH/config" \
    XDG_CACHE_HOME="$V2_SCRATCH/cache" XDG_STATE_HOME="$V2_SCRATCH/state" \
    TMPDIR="$V2_SCRATCH/tmp" OPENCODE_DB="$V2_SCRATCH/opencode.db" \
    OPENCODE_CONFIG_DIR="$V2_SCRATCH/config/opencode" \
    OPENCODE_TOOLS_DATA_DIR="$V2_SCRATCH/tools" \
    OPENCODE_PLUGINS_DATA_DIR="$V2_SCRATCH/plugins" \
    OPENCODE_CONFIG_PROJECT_DISABLE=1 OPENCODE_DISABLE_PROJECT_CONFIG=1 \
    OPENCODE_DISABLE_MODELS_FETCH=1 OPENCODE_VERSION="$VERSION" \
    OPENCODE_INSTALL_METHOD=unknown "$@"
}
# bun's package cache is content-addressed by integrity and holds nothing user-specific, so the v2 install and build (its all-platform native install) share the caller's instead of re-downloading ~12 GB into unshared node_modules.
BUN_CACHE="${BUN_INSTALL_CACHE_DIR:-$HOME/.bun/install/cache}"
if [ "$V2" = 1 ]; then
  mkdir -p "$SRC/.vibeterm/tmp"
  V2_SCRATCH="$(mktemp -d "$SRC/.vibeterm/tmp/build-v2.XXXXXX")"
  mkdir -p "$V2_SCRATCH/home" "$V2_SCRATCH/tmp"
  trap finish_native EXIT
fi
if [ "$BUILD_ONLY" = 0 ] && [ -f "$LOCKFILE" ]; then
  if [ "$V2" = 1 ]; then
    BACKUP_PATH="$V2_SCRATCH/bun.lock"
  else
    mkdir -p "$BUILD_ROOT"
    BACKUP_PATH="$BUILD_ROOT/.bun.lock.before-build.$$"
  fi
  cp "$LOCKFILE" "$BACKUP_PATH"
  LOCKFILE_BACKUP="$BACKUP_PATH"
  trap finish_native EXIT
fi

# opencode-tools checkouts that may hold a command or the retry patch: the ones
# opencode's config loads plugins from, then one beside this checkout.
opencode_tools_dirs() {
  local config="${XDG_CONFIG_HOME:-${HOME-}/.config}/opencode"
  {
    { grep -ho 'file://[^"]*/opencode-vibeterm-[^/"]*' \
        "$config/opencode.json" "$config/opencode.jsonc" "$config/tui.json" "$config/tui.jsonc" 2>/dev/null || true; } |
      sed 's#^file://##; s#/opencode-vibeterm-[^/]*$##'
    printf '%s\n' "$(dirname "$(dirname "$GIT_COMMON")")/opencode-tools"
  } | awk '!seen[$0]++'
}
retry_cap_source() {
  [ "$V2" = 0 ] || return 0
  if [ "${OPENCODE_ALLOW_MISSING_RETRY_CAP-}" = 1 ]; then
    echo "WARNING: OPENCODE_ALLOW_MISSING_RETRY_CAP=1 - building $VERSION without checking for the retry-header cap" >&2
    return 0
  fi
  local retry="$SRC/packages/opencode/src/session/retry.ts" patch="${OPENCODE_RETRY_CAP_PATCH-}" tools
  if grep -q "$RETRY_CAP_MARKER" "$retry" 2>/dev/null; then return 0; fi
  if [ -z "$patch" ]; then
    while IFS= read -r tools; do
      if [ -f "$tools/docs/opencode-patches/retry-header-delay-cap.patch" ]; then
        patch="$tools/docs/opencode-patches/retry-header-delay-cap.patch"
        break
      fi
    done < <(opencode_tools_dirs)
  fi
  if [ -z "$patch" ] || [ ! -f "$patch" ]; then
    echo "error: $retry lacks the retry-header cap and its patch was not found; set OPENCODE_RETRY_CAP_PATCH to" >&2
    echo "       opencode-tools' docs/opencode-patches/retry-header-delay-cap.patch (or OPENCODE_ALLOW_MISSING_RETRY_CAP=1)" >&2
    return 1
  fi
  local patch_bytes="$patch"
  if [ "$BUILD_ONLY" = 1 ]; then
    PATCH_INPUT="$patch"
    patch_bytes="$BUILD_SCRATCH/retry-cap.patch"
    cp -- "$PATCH_INPUT" "$patch_bytes" || return "$?"
  fi
  if ! git -C "$SRC" apply --check "$patch_bytes"; then
    echo "error: $patch does not apply to $SRC; update the patch to the moved seam before building" >&2
    return 1
  fi
  if [ "$BUILD_ONLY" = 0 ]; then RETRY_CAP_APPLIED="$patch"; fi
  if ! git -C "$SRC" apply "$patch_bytes"; then
    RETRY_CAP_APPLIED=""
    return 1
  fi
  if [ "$BUILD_ONLY" = 0 ]; then trap finish_native EXIT; fi
  echo "Applied the retry-header cap for this build: $patch"
}
retry_cap_gate() {
  [ "$V2" = 0 ] || return 0
  [ "${OPENCODE_ALLOW_MISSING_RETRY_CAP-}" = 1 ] && return 0
  if ! grep -q -a "$RETRY_CAP_MARKER" "$BUILT"; then
    local operation=installing
    if [ "$BUILD_ONLY" = 1 ]; then operation=staging; fi
    echo "error: $BUILT lacks the retry-header cap ($RETRY_CAP_MARKER); NOT $operation." >&2
    return 1
  fi
}
retry_cap_source || exit 1

echo "Building opencode @ $VERSION from $SRC ..."
if [ "$V2" = 1 ]; then
  (cd "$SRC" && run_v2 env BUN_INSTALL_CACHE_DIR="$BUN_CACHE" bun install --frozen-lockfile)
  V2_BUILD_ARGS=(--single --skip-web-ui)
  WEB_DIR=""
  if [ "$WEB_UI" = 1 ]; then
    V2_BUILD_ARGS=(--single)
    if [ -n "${OPENCODE_WEB_DIR-}" ]; then
      WEB_DIR="$OPENCODE_WEB_DIR"
    else
      if ! command -v pwsh >/dev/null 2>&1; then
        echo "error: --with-web-ui needs pwsh to build the Rune web UI, or OPENCODE_WEB_DIR naming a prebuilt bundle" >&2
        echo "       (see --help for its dependencies)" >&2
        exit 1
      fi
      # The Rust/wasm build uses the caller's toolchains in HOME, not the scratch HOME of the CLI build.
      (cd "$SRC/packages/desktop" && pwsh -NoProfile -File scripts/web.ps1 -NoServe)
      WEB_DIR="$SRC/packages/desktop/target/web"
    fi
    [ -d "$WEB_DIR" ] || { echo "error: Rune web UI bundle not found: $WEB_DIR" >&2; exit 1; }
  fi
  (cd "$SRC/packages/cli" && run_v2 env BUN_INSTALL_CACHE_DIR="$BUN_CACHE" ${WEB_DIR:+"OPENCODE_WEB_DIR=$WEB_DIR"} \
    bun ./script/build.ts "${V2_BUILD_ARGS[@]}")
elif [ "$BUILD_ONLY" = 1 ]; then
  (cd "$SRC" && exec bun install --frozen-lockfile)
  (cd "$SRC/packages/opencode" && OPENCODE_RELEASE="" OPENCODE_VERSION="$VERSION" OPENCODE_INSTALL_METHOD=unknown \
    exec bun ./script/build.ts "--target=$TARGET")
else
  (cd "$SRC/packages/opencode" && OPENCODE_VERSION="$VERSION" OPENCODE_INSTALL_METHOD=unknown bun ./script/build.ts --single)
fi

shopt -s nullglob
BUILT_CANDIDATES=("$SRC"/packages/"$PACKAGE"/dist/"$PACKAGE"-*/bin/opencode)
shopt -u nullglob
if [ "${#BUILT_CANDIDATES[@]}" -ne 1 ]; then
  BINARY_KIND="native binary"
  if [ "$BUILD_ONLY" = 1 ]; then BINARY_KIND="target binary"; fi
  echo "error: expected one $BINARY_KIND under $SRC/packages/$PACKAGE/dist, found ${#BUILT_CANDIDATES[@]}" >&2
  exit 1
fi
BUILT="${BUILT_CANDIDATES[0]}"

if [ "$BUILD_ONLY" = 1 ]; then
  EXPECTED_BUILT="$SRC/packages/opencode/dist/opencode-$TARGET/bin/opencode"
  if [ "$BUILT" != "$EXPECTED_BUILT" ] || [ ! -f "$BUILT" ] || [ "$(canonical_path "$BUILT")" != "$BUILT" ]; then
    echo "error: target build did not produce $EXPECTED_BUILT" >&2
    exit 1
  fi
  retry_cap_gate || exit 1
  STAGE_DIR="$BUILD_SCRATCH/output"
  mkdir -m 700 -- "$STAGE_DIR"
  cp "$BUILT" "$STAGE_DIR/opencode"
  chmod u+x "$STAGE_DIR/opencode"
  python3 -I "$SCRATCH_HELPER" prune "$BUILD_SCRATCH" "$SCRATCH_LEASE_FD"
  if [ -n "$PATCH_INPUT" ] && ! cmp -s -- "$PATCH_INPUT" "$BUILD_SCRATCH/retry-cap.patch"; then
    echo "error: retry-header cap patch changed during the build: $PATCH_INPUT" >&2
    exit 1
  fi
  rm -f -- "$BUILD_SCRATCH/retry-cap.patch"
  trap '' HUP INT TERM
  publish_stage
  printf 'Staged %s for %s: %s\n' "$VERSION" "$TARGET" "$OUTPUT_DIR/opencode"
  exit 0
fi

# An opencode-tools command (vibeterm-opencode-client/bin/<name>): PATH, the
# checkout opencode's config loads plugins from, or one beside this checkout.
vibeterm_tool() {
  local tools
  if command -v "$1"; then return 0; fi
  while IFS= read -r tools; do
    if [ -x "$tools/vibeterm-opencode-client/bin/$1" ]; then
      printf '%s\n' "$tools/vibeterm-opencode-client/bin/$1"
      return 0
    fi
  done < <(opencode_tools_dirs)
  return 0
}
v2_guard_gate() {
  if [ "${OPENCODE_SKIP_V2_GUARD_GATE-}" = 1 ]; then
    echo "WARNING: OPENCODE_SKIP_V2_GUARD_GATE=1 - installing $VERSION without proving the v1 database guard" >&2
    return 0
  fi
  local guard="${VIBETERM_V2_GUARD:-$(vibeterm_tool vibeterm-v2-guard)}"
  if [ -z "$guard" ] || [ ! -x "$guard" ]; then
    echo "error: vibeterm-v2-guard not found on PATH, in the opencode-tools checkout opencode's config" >&2
    echo "       loads plugins from, or beside this checkout; set VIBETERM_V2_GUARD to opencode-tools'" >&2
    echo "       vibeterm-opencode-client/bin/vibeterm-v2-guard (or OPENCODE_SKIP_V2_GUARD_GATE=1)" >&2
    return 1
  fi
  echo "Proving the v1 database guard with $guard against $BUILT ..."
  if ! "$guard" gate --v1 "$BUILT"; then
    echo "error: the v1 database guard does not hold for $VERSION or the newest opencode releases;" >&2
    echo "       NOT installing. Fix the guard in opencode-tools (_lib/v2-migration-guard) first." >&2
    return 1
  fi
}
v2_probe_gate() {
  local probe="${VIBETERM_V2_PROBE:-$(vibeterm_tool vibeterm-v2-probe)}"
  if [ -z "$probe" ] || [ ! -x "$probe" ]; then
    echo "error: vibeterm-v2-probe not found on PATH, in the opencode-tools checkout opencode's config" >&2
    echo "       loads plugins from, or beside this checkout; set VIBETERM_V2_PROBE to opencode-tools'" >&2
    echo "       vibeterm-opencode-client/bin/vibeterm-v2-probe" >&2
    return 1
  fi
  echo "Proving the v2 runtime contracts against $BUILT ..."
  if ! "$probe" --binary "$BUILT" --text; then
    echo "error: the v2 runtime probes failed for $VERSION; NOT installing." >&2
    echo "       Fix the failed contract before replacing opencode2." >&2
    return 1
  fi
}
native_candidate_check() {
  local BUILT="$2"
  case "$1" in
    gate)
      if [ "$V2" = 1 ]; then v2_probe_gate; else retry_cap_gate && v2_guard_gate; fi
      ;;
    version)
      if [ "$V2" = 1 ]; then (cd "$V2_SCRATCH" && run_v2 "$BUILT" --version); else "$BUILT" --version; fi
      ;;
  esac
}

NATIVE_HELPER="$(python3 -I -c 'import os, sys; print(os.path.join(os.path.dirname(os.path.realpath(sys.argv[1])), "build-native-install.py"))' "${BASH_SOURCE[0]}")"
NATIVE_CHECKS="$(declare -p V2 BUILD_ONLY V2_SCRATCH VERSION RETRY_CAP_MARKER GIT_COMMON
  declare -f native_candidate_check retry_cap_gate v2_guard_gate v2_probe_gate vibeterm_tool opencode_tools_dirs run_v2
  # Keep the callback shell waiting on its foreground gate while the gate handles TERM.
  printf '\ntrap : TERM\nnative_candidate_check "$@"\n')"
PROTECTED_INSTALL=""
if [ "$V2" = 1 ]; then PROTECTED_INSTALL="$BUILD_ROOT/bin/opencode"; fi

native_interrupt() {
  NATIVE_SIGNAL="$1"
  if [ -z "${NATIVE_INSTALL_PID-}" ]; then return; fi
  trap '' HUP INT TERM
  kill -TERM "$NATIVE_INSTALL_PID" 2>/dev/null || true
  local status=0
  wait "$NATIVE_INSTALL_PID" || status=$?
  # 127: the main wait already reaped the installer before this trap ran; report its own status there.
  if [ "$status" = 127 ]; then return; fi
  NATIVE_INSTALL_PID=""
  if [ "$status" = 143 ]; then exit "$NATIVE_SIGNAL"; fi
  exit "$status"
}
NATIVE_SIGNAL=0
trap finish_native EXIT
trap 'native_interrupt 129' HUP
trap 'native_interrupt 130' INT
trap 'native_interrupt 143' TERM
# wait (unlike a foreground command) lets Bash forward interruption before it restores the checkout.
python3 -I "$NATIVE_HELPER" "$INSTALL" "$BUILT" "$PROTECTED_INSTALL" \
  "$BASH" -peuo pipefail -c "$NATIVE_CHECKS" build-native-install <&0 &
NATIVE_INSTALL_PID=$!
[ "$NATIVE_SIGNAL" = 0 ] || native_interrupt "$NATIVE_SIGNAL"
NATIVE_STATUS=0
wait "$NATIVE_INSTALL_PID" || NATIVE_STATUS=$?
NATIVE_INSTALL_PID=""
[ "$NATIVE_STATUS" = 0 ] || exit "$NATIVE_STATUS"
if [ "$NATIVE_SIGNAL" != 0 ]; then
  echo "Installed $INSTALL, then interrupted." >&2
  exit 0
fi
[ "$V2" = 0 ] || exit 0
echo ""
echo "Restart the serve unit yourself when you're ready to pick this up:"
echo "  systemctl --user restart opencode-serve-tailscale.service"
echo ""
echo "Do NOT restart opencode-serve-lan.service from this workflow."
