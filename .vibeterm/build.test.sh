#!/usr/bin/env bash
set -euo pipefail

SCRIPT="${1:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/build.sh}"
HERE="$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
mkdir -p "$HERE/tmp"
ROOT="$(mktemp -d "$HERE/tmp/build-test.XXXXXX")"
trap 'rm -rf "$ROOT"' EXIT
export GIT_MASTER=1 GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
export GIT_AUTHOR_NAME='Build test' GIT_AUTHOR_EMAIL=build-test@example.invalid
export GIT_COMMITTER_NAME="$GIT_AUTHOR_NAME" GIT_COMMITTER_EMAIL="$GIT_AUTHOR_EMAIL"
SOURCE="$ROOT/source"
MANAGED="$SOURCE/.vibeterm/worktrees/v2-nowaker"
INSTALL_ROOT="$ROOT/opencode-build/bin"
mkdir -p "$SOURCE/.vibeterm" "$SOURCE/packages/opencode/src/session" "$SOURCE/packages/opencode/script" "$ROOT/bin" "$INSTALL_ROOT"
RETRY="$SOURCE/packages/opencode/src/session/retry.ts"
RETRY_TEST="$SOURCE/packages/opencode/test/session/retry.test.ts"
mkdir -p "$(dirname "$RETRY_TEST")"
printf 'export const RETRY = 1\n' > "$RETRY"
printf 'original retry test\n' > "$RETRY_TEST"
printf 'original v1 lock\n' > "$SOURCE/bun.lock"
touch "$SOURCE/packages/opencode/script/build.ts"
cp "$SCRIPT" "$SOURCE/.vibeterm/build.sh"
if [ -f "$HERE/build-native-install.py" ]; then cp "$HERE/build-native-install.py" "$SOURCE/.vibeterm/"; fi
if [ -f "$HERE/build-stage-scratch.py" ]; then cp "$HERE/build-stage-scratch.py" "$SOURCE/.vibeterm/"; fi
git init -q "$SOURCE"
git -C "$SOURCE" add -- .vibeterm bun.lock packages
TREE="$(git -C "$SOURCE" write-tree)"
commit() { git -C "$SOURCE" commit-tree "$TREE" -m "$1" "${@:2}"; }
FIRST="$(commit first)"
UPSTREAM="$(commit upstream -p "$FIRST")"
RELEASE="$(commit release -p "$UPSTREAM")"
FORK="$(commit fork -p "$UPSTREAM")"
HEAD="$(commit second-fork -p "$FORK")"
UNRELATED="$(commit unrelated)"
FUTURE="$(commit future -p "$UNRELATED")"
git -C "$SOURCE" update-ref refs/heads/fork "$HEAD"
git -C "$SOURCE" symbolic-ref HEAD refs/heads/fork
git -C "$SOURCE" update-ref refs/heads/dev "$UPSTREAM"
git -C "$SOURCE" update-ref refs/heads/v1 "$UPSTREAM"
git -C "$SOURCE" remote add github "$SOURCE"
git -C "$SOURCE" update-ref refs/tags/v2.2.6 "$FIRST"
git -C "$SOURCE" update-ref refs/tags/v2.2.7 "$RELEASE"
git -C "$SOURCE" update-ref refs/tags/v2.99.0 "$FUTURE"
git -C "$SOURCE" update-ref refs/tags/v2.100.0-rc "$RELEASE"
git -C "$SOURCE" update-ref refs/tags/v9.99.0 "$RELEASE"
git -C "$SOURCE" update-ref refs/tags/v1.99.0 "$HEAD"
git -C "$SOURCE" worktree add --quiet --detach "$MANAGED" "$HEAD"
mkdir -p "$MANAGED/packages/cli" "$SOURCE/packages/cli"
printf 'export const RETRY = 1\nexport const OPENCODE_RETRY_MAX_HEADER_DELAY_MS = 1\n' > "$RETRY"
printf 'original lock\n' > "$MANAGED/bun.lock"
printf 'v1 sentinel\n' > "$INSTALL_ROOT/opencode"
inode() { node -e 'process.stdout.write(String(require("node:fs").statSync(process.argv[1]).ino))' "$1"; }
digest() { node -e 'process.stdout.write(require("node:crypto").createHash("sha256").update(require("node:fs").readFileSync(process.argv[1])).digest("hex"))' "$1"; }
V1_INODE="$(inode "$INSTALL_ROOT/opencode")"

cat > "$ROOT/bin/bun" <<'BUN'
#!/usr/bin/env bash
set -euo pipefail
if [[ "$HOME" != */.vibeterm/tmp/build-v2.*/home ]] && [ "$*" = 'install --frozen-lockfile' ]; then
  [ "$(<bun.lock)" = 'original v1 lock' ]
  [ ! -L node_modules ] && [ ! -e node_modules/build-test ]
  [ "${BUILD_TEST_FAIL_INSTALL-}" != 1 ] || exit 48
  mkdir -p node_modules
  printf 'fresh install\n' > node_modules/build-test
  exit 0
fi
if [[ "$PWD" == */packages/opencode ]]; then
  [ "$#" = 2 ] && [ "$1" = ./script/build.ts ] || exit 39
  if [ -n "${BUILD_TEST_HOLD_DIR-}" ]; then
    if [ -f "$BUILD_TEST_HOLD_DIR/close-lease" ]; then
      for fd in {19..63}; do eval "exec $fd<&-"; done
    fi
    if [ -p "$BUILD_TEST_HOLD_DIR/exited" ]; then exec 5>"$BUILD_TEST_HOLD_DIR/exited"; fi
    printf '%s\n' "$PWD" > "$BUILD_TEST_HOLD_DIR/ready"
    read -r -t 60 release < "$BUILD_TEST_HOLD_DIR/release"
  fi
  case "$2" in
    --single)
      rm -rf dist
      artifact=dist/opencode-native/bin/opencode
      mkdir -p "$(dirname "$artifact")"
      printf '#!/usr/bin/env bash\nprintf "%s\\n"\n' "${BUILD_TEST_NATIVE_PAYLOAD:-fixture-v1}" > "$artifact"
      ;;
    --target=darwin-arm64 | --target=linux-x64)
      [ "$(<test/session/retry.test.ts)" = 'patched retry test' ]
      if [ -n "${BUILD_TEST_PATCH_REPLACEMENT-}" ]; then
        /bin/cp "$BUILD_TEST_PATCH_REPLACEMENT" "$OPENCODE_RETRY_CAP_PATCH"
      fi
      target="${2#--target=}"
      if [ "${BUILD_TEST_WRONG_TARGET-}" = 1 ]; then target=linux-x64; fi
      rm -rf dist
      artifact="dist/opencode-$target/bin/opencode"
      mkdir -p "$(dirname "$artifact")"
      printf '%s %s\n' "$target" "$OPENCODE_VERSION" > "$artifact"
      if [ -n "${OPENCODE_RELEASE-}" ]; then printf 'release mode\n' >> "$artifact"; fi
      printf 'target build changed lock\n' > ../../bun.lock
      mkdir -p ../../node_modules ../app/dist
      printf 'build wrote dependencies\n' > ../../node_modules/build-test
      printf 'build wrote web output\n' > ../app/dist/build-test
      ;;
    *) exit 39 ;;
  esac
  if grep -q OPENCODE_RETRY_MAX_HEADER_DELAY_MS src/session/retry.ts \
    && [ ! -f ../../drop-marker ] && [ "${BUILD_TEST_DROP_MARKER-}" != 1 ]; then
    printf '# OPENCODE_RETRY_MAX_HEADER_DELAY_MS\n' >> "$artifact"
  fi
  if [ -n "${OPENCODE_RELEASE-}" ]; then touch ../../release-mode-seen; fi
  exit 0
fi
case "$HOME" in */.vibeterm/tmp/build-v2.*/home) ;; *) exit 40 ;; esac
ROOT="${HOME%/home}"
for key in XDG_DATA_HOME XDG_CONFIG_HOME XDG_CACHE_HOME XDG_STATE_HOME \
  OPENCODE_DB OPENCODE_CONFIG_DIR OPENCODE_TOOLS_DATA_DIR OPENCODE_PLUGINS_DATA_DIR TMPDIR; do
  case "${!key}" in "$ROOT"/*) ;; *) exit 41 ;; esac
done
[ -z "${BUILD_TEST_LIVE_SENTINEL-}${OPENCODE_CONFIG-}${OPENCODE_CONFIG_CONTENT-}${OPENCODE_TEST_HOME-}" ]
[ "$OPENCODE_CONFIG_PROJECT_DISABLE" = 1 ]
if [ "$1" = install ]; then
  [ "$2" = --frozen-lockfile ]
  printf '%s\n' "${BUN_INSTALL_CACHE_DIR-unset}" > install-cache-seen
  exit 0
fi
[ "$*" = './script/build.ts --single' ]
printf '%s\n' "${BUN_INSTALL_CACHE_DIR-unset}" > ../../build-cache-seen
printf 'build changed lock\n' > ../../bun.lock
[ ! -f ../../fail-build ] || exit 42
mkdir -p dist/cli-native/bin
cat > dist/cli-native/bin/opencode <<'BIN'
#!/usr/bin/env bash
set -euo pipefail
case "$HOME" in */.vibeterm/tmp/build-v2.*/home) ;; *) exit 43 ;; esac
ROOT="${HOME%/home}"
for key in XDG_DATA_HOME XDG_CONFIG_HOME XDG_CACHE_HOME XDG_STATE_HOME \
  OPENCODE_DB OPENCODE_CONFIG_DIR OPENCODE_TOOLS_DATA_DIR OPENCODE_PLUGINS_DATA_DIR TMPDIR; do
  case "${!key}" in "$ROOT"/*) ;; *) exit 44 ;; esac
done
[ -z "${BUILD_TEST_LIVE_SENTINEL-}${OPENCODE_CONFIG-}${OPENCODE_CONFIG_CONTENT-}${OPENCODE_TEST_HOME-}" ]
[ "$OPENCODE_CONFIG_PROJECT_DISABLE" = 1 ]
[ "$1" = --version ]
printf 'fixture-v2\n'
BIN
chmod +x dist/cli-native/bin/opencode
dist/cli-native/bin/opencode --version
BUN
chmod +x "$ROOT/bin/bun"
cat > "$ROOT/bin/cp" <<'CP'
#!/usr/bin/env bash
set -euo pipefail
if [[ "$1" = */dist/opencode-darwin-arm64/bin/opencode ]]; then
  if [ -n "${BUILD_TEST_FAIL_COPY_DIR-}" ]; then
    printf 'partial payload\n' > "$2"
    if [ -e "$BUILD_TEST_FAIL_COPY_DIR" ]; then touch "$BUILD_TEST_FAIL_COPY_DIR/visible-during-copy"; fi
    exit 47
  fi
  if [ -n "${BUILD_TEST_RACE_DEST-}" ]; then
    mkdir -p "$BUILD_TEST_RACE_DEST"
    node -e 'process.stdout.write(String(require("node:fs").statSync(process.argv[1]).ino))' \
      "$BUILD_TEST_RACE_DEST" > "$BUILD_TEST_RACE_DEST.inode"
  fi
  if [ "${BUILD_TEST_INTERRUPT_COPY-}" = 1 ]; then
    /bin/cp "$@"
    kill -TERM "$PPID"
    exit 0
  fi
fi
if [[ "$1" = */.bun.lock.before-build.* && -n "${BUILD_TEST_FAIL_NATIVE_RESTORE-}" ]]; then
  printf 'fixture cp: native lockfile restore failed\n' >&2
  exit 47
fi
if [[ "$1" = */dist/opencode-native/bin/opencode && -n "${BUILD_TEST_NATIVE_COPY-}" ]]; then
  exec 5>"$2"
  dd if="$1" bs=1 count=8 status=none >&5
  printf '%s\n' "$$" > "$BUILD_TEST_NATIVE_COPY/copy-pid"
  case "$2" in /*) printf '%s\n' "$2" ;; *) printf '%s/%s\n' "$PWD" "$2" ;; esac > "$BUILD_TEST_NATIVE_COPY/copy-path"
  printf 'partial\n' > "$BUILD_TEST_NATIVE_COPY/ready"
  read -r -t 60 release < "$BUILD_TEST_NATIVE_COPY/release"
  dd if="$1" bs=1 skip=8 status=none >&5
  exit 0
fi
exec /bin/cp "$@"
CP
chmod +x "$ROOT/bin/cp"
printf '#!/usr/bin/env bash\nexit 23\n' > "$ROOT/bin/guard"
chmod +x "$ROOT/bin/guard"
cat > "$ROOT/bin/probe" <<'PROBE'
#!/usr/bin/env bash
set -euo pipefail
[ "$#" = 3 ]
[ "$1" = --binary ]
[ ! "$2" -ef "$BUILD_TEST_EXPECTED_BINARY" ]
cmp -s "$2" "$BUILD_TEST_EXPECTED_BINARY"
[ -x "$2" ]
[ "$3" = --text ]
[ ! -f "$BUILD_TEST_PROBE_FAILURE" ] || exit 17
PROBE
chmod +x "$ROOT/bin/probe"
PROBE_OVERRIDE="$ROOT/bin/probe"
GUARD_OVERRIDE="$ROOT/bin/guard"
# The caller's PATH may hold opencode-tools' bin; the lookup cases must not find it there.
TEST_PATH="$(printf '%s\n' "$PATH" | tr ':' '\n' | while IFS= read -r dir; do
  [ -e "$dir/vibeterm-v2-guard" ] || [ -e "$dir/vibeterm-v2-probe" ] || printf '%s:' "$dir"
done)"
TEST_PATH="${TEST_PATH%:}"
SRC_OVERRIDE=""
INSTALL_OVERRIDE=""
VERSION_OVERRIDE=""
CACHE_OVERRIDE=""
RETRY_PATCH_OVERRIDE=""
ALLOW_MISSING_CAP=""
RELEASE_OVERRIDE=""
FAIL_COPY_DIR=""
INTERRUPT_COPY=""
FAIL_NATIVE_RESTORE=""
FAIL_INSTALL=""
WRONG_TARGET=""
DROP_MARKER=""
HOLD_DIR=""
RACE_DEST=""
PATCH_REPLACEMENT=""
TAG_REMOTE_OVERRIDE=""
ERROR_FILE="$ROOT/error"
invoke() {
  cd "$HERE"
  exec env -i PATH="$ROOT/bin:$TEST_PATH" HOME="$ROOT/live-home" \
    GIT_MASTER=1 GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null GIT_ALLOW_PROTOCOL=file \
    OPENCODE_SRC="$SRC_OVERRIDE" OPENCODE_INSTALL="$INSTALL_OVERRIDE" \
    OPENCODE_VERSION="$VERSION_OVERRIDE" OPENCODE_RELEASE="$RELEASE_OVERRIDE" VIBETERM_V2_GUARD="$GUARD_OVERRIDE" \
    BUILD_TEST_FAIL_COPY_DIR="$FAIL_COPY_DIR" BUILD_TEST_INTERRUPT_COPY="$INTERRUPT_COPY" \
    BUILD_TEST_NATIVE_COPY="${NATIVE_COPY-}" BUILD_TEST_NATIVE_PAYLOAD="${NATIVE_PAYLOAD-}" \
    BUILD_TEST_FAIL_NATIVE_RESTORE="$FAIL_NATIVE_RESTORE" BUILD_TEST_HOLD_DIR="$HOLD_DIR" \
    BUILD_TEST_RACE_DEST="$RACE_DEST" BUILD_TEST_PATCH_REPLACEMENT="$PATCH_REPLACEMENT" \
    BUILD_TEST_FAIL_INSTALL="$FAIL_INSTALL" BUILD_TEST_WRONG_TARGET="$WRONG_TARGET" BUILD_TEST_DROP_MARKER="$DROP_MARKER" \
    BUN_INSTALL_CACHE_DIR="$CACHE_OVERRIDE" \
    OPENCODE_RETRY_CAP_PATCH="$RETRY_PATCH_OVERRIDE" OPENCODE_ALLOW_MISSING_RETRY_CAP="$ALLOW_MISSING_CAP" OPENCODE_TAG_REMOTE="$TAG_REMOTE_OVERRIDE" \
    OPENCODE_UPSTREAM_REF="${UPSTREAM_REF_OVERRIDE-}" \
    VIBETERM_V2_PROBE="$PROBE_OVERRIDE" BUILD_TEST_PROBE_FAILURE="$ROOT/fail-probe" \
    BUILD_TEST_EXPECTED_BINARY="${SRC_OVERRIDE:-$MANAGED}/packages/cli/dist/cli-native/bin/opencode" \
    XDG_DATA_HOME="$ROOT/live-data" XDG_CONFIG_HOME="$ROOT/live-config" \
    XDG_CACHE_HOME="$ROOT/live-cache" XDG_STATE_HOME="$ROOT/live-state" \
    OPENCODE_DB="$ROOT/live.db" OPENCODE_CONFIG_DIR="$ROOT/live-config" \
    OPENCODE_TOOLS_DATA_DIR="$ROOT/live-tools" OPENCODE_PLUGINS_DATA_DIR="$ROOT/live-plugins" \
    OPENCODE_CONFIG="$ROOT/live.json" OPENCODE_CONFIG_CONTENT='{"plugin":["live-plugin"]}' \
    OPENCODE_TEST_HOME="$ROOT/live-home" BUILD_TEST_LIVE_SENTINEL=live \
    bash "$SOURCE/.vibeterm/build.sh" "$@" 2>"$ERROR_FILE"
}
run() {
  STATUS=0
  OUT="$(invoke "$@")" || STATUS=$?
}
status() {
  if [ "$STATUS" != "$1" ]; then
    printf 'FAIL: expected exit %s, got %s\n%s\n%s\n' "$1" "$STATUS" "$OUT" "$(<"$ERROR_FILE")" >&2
    exit 1
  fi
}
equal() { [ "$1" = "$2" ] || { printf 'FAIL: %s != %s\n' "$1" "$2" >&2; exit 1; }; }

for args in '--v2 --print-version' '--print-version --v2'; do
  read -r -a argv <<< "$args"
  run "${argv[@]}"
  status 0
  equal "$OUT" "2.2.7-vt-2-${UPSTREAM:0:10}"
done
printf 'PASS: v2 selects reachable v2 release and github/dev fork count in either option order\n'

for args in '--v2 --v2' '--print-version --print-version' '--bogus' '--v2 extra' \
  '--help extra' '--v2 --help' '--print-version --v2 extra'; do
  read -r -a argv <<< "$args"
  run "${argv[@]}"
  status 2
done
run ''
status 2
run --help
status 0
[[ "$OUT" == *'Usage: build.sh [--v2] [--print-version]'* ]]
printf 'PASS: parser rejects duplicates, unknown flags, extras and empty arguments\n'

git -C "$MANAGED" update-ref HEAD "$RELEASE"
SRC_OVERRIDE="$MANAGED"
run --v2 --print-version
status 0
equal "$OUT" "2.2.7-vt-1-${UPSTREAM:0:10}"
git -C "$MANAGED" update-ref HEAD "$HEAD"
VERSION_OVERRIDE=2.2.7-vt-test
run --v2 --print-version
status 0
equal "$OUT" "$VERSION_OVERRIDE"
VERSION_OVERRIDE=""
SRC_OVERRIDE=""
run --print-version
status 0
equal "$OUT" 1.99.0
git -C "$SOURCE" update-ref -d refs/tags/v1.99.0
run --print-version
status 0
equal "$OUT" "9.99.0-vt-2-${UPSTREAM:0:10}"
git -C "$SOURCE" update-ref refs/tags/v1.99.0 "$HEAD"
printf 'PASS: exact v2 releases keep the fork stamp; explicit and v1 exact-tag/fork versions retain precedence\n'

ln -s "$INSTALL_ROOT/opencode" "$ROOT/symlink"
ln "$INSTALL_ROOT/opencode" "$ROOT/hardlink"
ln -s "$INSTALL_ROOT" "$ROOT/alias-dir"
for INSTALL_OVERRIDE in "$INSTALL_ROOT/opencode" "$ROOT/symlink" "$ROOT/hardlink" \
  "$ROOT/alias-dir/opencode" "$INSTALL_ROOT/../bin/opencode"; do
  run --v2 --print-version
  status 1
  [[ "$(<"$ROOT/error")" == *'aliases the v1 binary'* ]]
done
INSTALL_OVERRIDE=""
mkdir -p "$ROOT/other-source/packages/cli"
git init -q "$ROOT/other-source"
SRC_OVERRIDE="$ROOT/other-source"
VERSION_OVERRIDE=2.2.7-vt-test
INSTALL_OVERRIDE="$INSTALL_ROOT/opencode"
run --v2 --print-version
status 1
[[ "$(<"$ROOT/error")" == *'aliases the v1 binary'* ]]
INSTALL_OVERRIDE=""
run --v2
status 0
[[ "$OUT" == *"path: $INSTALL_ROOT/opencode2"* ]]
SRC_OVERRIDE=""
VERSION_OVERRIDE=""
run --v2
status 0
[[ "$OUT" == *"path: $INSTALL_ROOT/opencode2"* ]]
[[ "$OUT" == *fixture-v2* ]]
equal "$(inode "$INSTALL_ROOT/opencode")" "$V1_INODE"
equal "$(<"$INSTALL_ROOT/opencode")" 'v1 sentinel'
equal "$(<"$MANAGED/bun.lock")" 'original lock'
PREVIOUS_INODE="$(inode "$INSTALL_ROOT/opencode2")"
run --v2
status 0
[ "$(inode "$INSTALL_ROOT/opencode2")" != "$PREVIOUS_INODE" ]
printf 'PASS: default v2 install uses isolated build/probes, restores lockfile and swaps only opencode2 inode\n'

equal "$(<"$MANAGED/install-cache-seen")" "$ROOT/live-home/.bun/install/cache"
equal "$(<"$MANAGED/build-cache-seen")" "$ROOT/live-home/.bun/install/cache"
CACHE_OVERRIDE="$ROOT/shared-bun-cache"
run --v2
status 0
equal "$(<"$MANAGED/install-cache-seen")" "$ROOT/shared-bun-cache"
equal "$(<"$MANAGED/build-cache-seen")" "$ROOT/shared-bun-cache"
CACHE_OVERRIDE=""
printf 'PASS: v2 install and build share the caller bun cache, the explicit one first\n'

PREVIOUS_INODE="$(inode "$INSTALL_ROOT/opencode2")"
PREVIOUS_DIGEST="$(digest "$INSTALL_ROOT/opencode2")"
touch "$ROOT/fail-probe"
run --v2
status 1
[[ "$(<"$ROOT/error")" == *'v2 runtime probes failed'* ]]
equal "$(inode "$INSTALL_ROOT/opencode2")" "$PREVIOUS_INODE"
equal "$(digest "$INSTALL_ROOT/opencode2")" "$PREVIOUS_DIGEST"
rm "$ROOT/fail-probe"
PROBE_OVERRIDE="$ROOT/bin/missing-probe"
run --v2
status 1
[[ "$(<"$ROOT/error")" == *'vibeterm-v2-probe not found'* ]]
equal "$(inode "$INSTALL_ROOT/opencode2")" "$PREVIOUS_INODE"
equal "$(digest "$INSTALL_ROOT/opencode2")" "$PREVIOUS_DIGEST"
PROBE_OVERRIDE="$ROOT/bin/probe"
printf 'PASS: failed or missing v2 runtime probe preserves the installed binary bytes and inode\n'

SRC_OVERRIDE="$MANAGED"
INSTALL_OVERRIDE="tmp/${ROOT##*/}/custom-opencode2"
run --v2
status 0
[ -x "$ROOT/custom-opencode2" ]
INSTALL_OVERRIDE="$ROOT/failed-opencode2"
touch "$MANAGED/fail-build"
run --v2
status 42
[ ! -e "$INSTALL_OVERRIDE" ]
equal "$(<"$MANAGED/bun.lock")" 'original lock'
rm "$MANAGED/fail-build"
printf 'PASS: explicit source/install overrides work; failed build restores lockfile and installs nothing\n'

SRC_OVERRIDE=""
INSTALL_OVERRIDE=""
run
status 1
[[ "$(<"$ROOT/error")" == *'v1 database guard does not hold'* ]]
equal "$(inode "$INSTALL_ROOT/opencode")" "$V1_INODE"
equal "$(<"$INSTALL_ROOT/opencode")" 'v1 sentinel'
printf '#!/usr/bin/env bash\nexit 0\n' > "$ROOT/bin/guard"
RELEASE_OVERRIDE=1
run
status 0
[[ "$OUT" == *"path: $INSTALL_ROOT/opencode"* ]]
[[ "$OUT" == *fixture-v1* ]]
[ -f "$SOURCE/release-mode-seen" ]
rm "$SOURCE/release-mode-seen"
RELEASE_OVERRIDE=""
printf 'PASS: v1 guard failure blocks install; passing guard keeps the v1 default install path\n'

printf 'legacy lock\n' > "$SOURCE/bun.lock"
FAIL_NATIVE_RESTORE=1
run
status 47
equal "$(<"$ROOT/error")" 'fixture cp: native lockfile restore failed'
FAIL_NATIVE_RESTORE=""
printf 'PASS: ordinary native lockfile restoration retains the cp exit status and diagnostic\n'

fake_tool() {
  mkdir -p "$1/vibeterm-opencode-client/bin"
  cat > "$1/vibeterm-opencode-client/bin/$2" <<TOOL
#!/usr/bin/env bash
printf '%s\\n' "\$0 \$1" >> "$ROOT/tool-calls"
TOOL
  chmod +x "$1/vibeterm-opencode-client/bin/$2"
}
last_call() { tail -n 1 "$ROOT/tool-calls"; }
fake_tool "$ROOT/config-tools" vibeterm-v2-guard
fake_tool "$ROOT/opencode-tools" vibeterm-v2-guard
fake_tool "$ROOT/opencode-tools" vibeterm-v2-probe
mkdir -p "$ROOT/live-config/opencode"
printf '{"plugin":["file://%s/opencode-vibeterm-route-plugin/index.ts"]}\n' "$ROOT/config-tools" \
  > "$ROOT/live-config/opencode/tui.json"
printf '{"plugin":["file://%s/opencode-vibeterm-spawn-plugin"]}\n' "$ROOT/config-tools" \
  > "$ROOT/live-config/opencode/opencode.jsonc"
GUARD_OVERRIDE=""
run
status 0
equal "$(last_call)" "$ROOT/config-tools/vibeterm-opencode-client/bin/vibeterm-v2-guard gate"
[[ "$OUT" == *"guard with $ROOT/config-tools/vibeterm-opencode-client/bin/vibeterm-v2-guard against"* ]]
rm "$ROOT/live-config/opencode/tui.json" "$ROOT/live-config/opencode/opencode.jsonc"
run
status 0
[[ "$(last_call)" == */opencode-tools/vibeterm-opencode-client/bin/vibeterm-v2-guard\ gate ]]
PROBE_OVERRIDE=""
run --v2
status 0
[[ "$(last_call)" == */opencode-tools/vibeterm-opencode-client/bin/vibeterm-v2-probe\ --binary ]]
rm -rf "$ROOT/opencode-tools"
PREVIOUS_INODE="$(inode "$INSTALL_ROOT/opencode")"
run
status 1
[[ "$(<"$ROOT/error")" == *'set VIBETERM_V2_GUARD'* ]]
equal "$(inode "$INSTALL_ROOT/opencode")" "$PREVIOUS_INODE"
GUARD_OVERRIDE="$ROOT/bin/guard"
PROBE_OVERRIDE="$ROOT/bin/probe"
printf 'PASS: without VIBETERM_V2_GUARD or PATH, guard and probe come from the config-loaded opencode-tools, then a sibling; none fails closed\n'

# The retry-header cap: applied for the build when the source lacks it, required in the binary.
printf 'export const RETRY = 1\n' > "$RETRY"
cat > "$ROOT/retry-cap.patch" <<'PATCH'
diff --git a/packages/opencode/src/session/retry.ts b/packages/opencode/src/session/retry.ts
--- a/packages/opencode/src/session/retry.ts
+++ b/packages/opencode/src/session/retry.ts
@@ -1 +1,2 @@
 export const RETRY = 1
+export const OPENCODE_RETRY_MAX_HEADER_DELAY_MS = 1
diff --git a/packages/opencode/test/session/retry.test.ts b/packages/opencode/test/session/retry.test.ts
--- a/packages/opencode/test/session/retry.test.ts
+++ b/packages/opencode/test/session/retry.test.ts
@@ -1 +1 @@
-original retry test
+patched retry test
PATCH
PREVIOUS_INODE="$(inode "$INSTALL_ROOT/opencode")"
run
status 1
[[ "$(<"$ROOT/error")" == *'lacks the retry-header cap and its patch was not found'* ]]
equal "$(inode "$INSTALL_ROOT/opencode")" "$PREVIOUS_INODE"
mkdir -p "$ROOT/opencode-tools/docs/opencode-patches"
cp "$ROOT/retry-cap.patch" "$ROOT/opencode-tools/docs/opencode-patches/retry-header-delay-cap.patch"
run
status 0
[[ "$OUT" == *'Applied the retry-header cap for this build'* ]]
grep -q -a OPENCODE_RETRY_MAX_HEADER_DELAY_MS "$INSTALL_ROOT/opencode"
equal "$(<"$RETRY")" 'export const RETRY = 1'
rm -rf "$ROOT/opencode-tools/docs"
RETRY_PATCH_OVERRIDE="$ROOT/retry-cap.patch"
run
status 0
grep -q -a OPENCODE_RETRY_MAX_HEADER_DELAY_MS "$INSTALL_ROOT/opencode"
equal "$(<"$RETRY")" 'export const RETRY = 1'
printf 'export const RETRY = 2\n' > "$RETRY"
PREVIOUS_INODE="$(inode "$INSTALL_ROOT/opencode")"
run
status 1
[[ "$(<"$ROOT/error")" == *'does not apply'* ]]
equal "$(inode "$INSTALL_ROOT/opencode")" "$PREVIOUS_INODE"
RETRY_PATCH_OVERRIDE=""
printf 'export const RETRY = 1\nexport const OPENCODE_RETRY_MAX_HEADER_DELAY_MS = 1\n' > "$RETRY"
touch "$SOURCE/drop-marker"
run
status 1
[[ "$(<"$ROOT/error")" == *'lacks the retry-header cap (OPENCODE_RETRY_MAX_HEADER_DELAY_MS); NOT installing'* ]]
equal "$(inode "$INSTALL_ROOT/opencode")" "$PREVIOUS_INODE"
ALLOW_MISSING_CAP=1
run
status 0
[[ "$(<"$ROOT/error")" == *'OPENCODE_ALLOW_MISSING_RETRY_CAP=1'* ]]
ALLOW_MISSING_CAP=""
rm "$SOURCE/drop-marker"
printf 'PASS: a v1 source without the retry-header cap gets the canonical patch for the build only; a missing or stale patch, or a binary without the marker, installs nothing unless OPENCODE_ALLOW_MISSING_RETRY_CAP=1\n'

printf 'original v1 lock\n' > "$SOURCE/bun.lock"
printf 'export const RETRY = 1\n' > "$RETRY"
RETRY_PATCH_OVERRIDE="$ROOT/retry-cap.patch"
printf '#!/usr/bin/env bash\nexit 23\n' > "$ROOT/bin/guard"
PREVIOUS_INODE="$(inode "$INSTALL_ROOT/opencode")"
PREVIOUS_DIGEST="$(digest "$INSTALL_ROOT/opencode")"
mkdir -p "$MANAGED/packages/opencode/src/session" "$MANAGED/packages/opencode/script"
cp "$SOURCE/packages/opencode/script/build.ts" "$MANAGED/packages/opencode/script/build.ts"
printf 'export const OPENCODE_RETRY_MAX_HEADER_DELAY_MS = 1\n' > "$MANAGED/packages/opencode/src/session/retry.ts"
SRC_OVERRIDE="$MANAGED"
run --build-only --target darwin-arm64 --output-dir "$ROOT/mismatched"
status 1
[[ "$(<"$ROOT/error")" == *'same physical checkout'* ]]
[ ! -e "$ROOT/mismatched" ] && [ ! -e "$MANAGED/packages/opencode/dist" ]
printf 'PASS: wrapper refuses a different source worktree even when it shares git history\n'

SRC_OVERRIDE=""
git -C "$SOURCE" remote add -t v1 upstream "$SOURCE"
TAG_REMOTE_OVERRIDE=upstream
source_refs="$(git -C "$SOURCE" show-ref)"
cp "$RETRY_PATCH_OVERRIDE" "$ROOT/original.patch"
printf 'replacement patch bytes\n' > "$ROOT/replacement.patch"
PATCH_REPLACEMENT="$ROOT/replacement.patch"
run --build-only --target darwin-arm64 --output-dir "$ROOT/patch-changed"
status 1
PATCH_REPLACEMENT=""
regression_failed=0
retry_unchanged() {
  if [ "$(<"$RETRY")" != 'export const RETRY = 1' ] || [ "$(<"$RETRY_TEST")" != 'original retry test' ]; then
    printf 'FAIL: %s changed the source retry patch footprint:\n' "$1" >&2
    git -C "$SOURCE" diff -- packages/opencode/src/session/retry.ts packages/opencode/test/session/retry.test.ts >&2
    regression_failed=1
    git -C "$SOURCE" restore -- packages/opencode/src/session/retry.ts packages/opencode/test/session/retry.test.ts
  fi
}
[ ! -e "$ROOT/patch-changed" ]
retry_unchanged 'a mid-build patch replacement'
cmp -s "$ROOT/replacement.patch" "$RETRY_PATCH_OVERRIDE"
cp "$ROOT/original.patch" "$RETRY_PATCH_OVERRIDE"
run --build-only --target darwin-arm64 --output-dir "$ROOT/patch-changed"
status 0
[ -x "$ROOT/patch-changed/opencode" ]

wait_for_fixture_exit() {
  local result=0 unexpected
  read -r -t 10 unexpected || result=$?
  if [ "$result" != 1 ]; then
    printf 'FAIL: fixture exit FIFO did not close (read status %s)\n' "$result" >&2
    exit 1
  fi
}

interruptions=(group wrapper)
if [ "$(uname -s)" = Darwin ]; then interruptions+=(prior-boot); fi
for interruption in "${interruptions[@]}"; do
  HOLD_DIR="$ROOT/killed-$interruption-build"
  mkdir "$HOLD_DIR"
  if [ "$interruption" = wrapper ]; then touch "$HOLD_DIR/close-lease"; fi
  output="$ROOT/killed-$interruption"
  mkfifo "$HOLD_DIR/ready" "$HOLD_DIR/release" "$HOLD_DIR/exited"
  exec 5<>"$HOLD_DIR/exited" 7<>"$HOLD_DIR/ready" 8<>"$HOLD_DIR/release"
  # Isolate only fixture processes in a shell job group, never a production build.
  set -m
  invoke --build-only --target darwin-arm64 --output-dir "$output" > "$HOLD_DIR/stdout" 5>&- &
  holder=$!
  ready=""
  read -r -t 15 ready <&7 || true
  exec 6<"$HOLD_DIR/exited" 5>&-
  scratch="${ready%/source/packages/opencode}"
  victim="-$holder"
  if [ "$interruption" = wrapper ] && [ -n "$ready" ]; then
    victim="$holder"
    (
      HOLD_DIR=""
      run --build-only --target darwin-arm64 --output-dir "$ROOT/while-wrapper-live"
      status 0
      [ -d "$scratch" ] && [ ! -e "$output" ]
    ) && live=0 || live=$?
  fi
  if kill -KILL -- "$victim" 2>/dev/null; then killed=0; else killed=$?; fi
  STATUS=0
  wait "$holder" 2>/dev/null || STATUS=$?
  set +m
  if [ "$victim" = "$holder" ]; then
    (
      HOLD_DIR=""
      [ -d "$scratch" ] || exit 1
      python3 -I - "$scratch.lease" <<'PY' || exit 1
import fcntl
import sys

with open(sys.argv[1], "rb") as lease:
    fcntl.flock(lease, fcntl.LOCK_EX | fcntl.LOCK_NB)
PY
      run --build-only --target darwin-arm64 --output-dir "$ROOT/while-compiler-live"
      status 0
      [ -d "$scratch" ] && [ ! -e "$output" ]
    ) && survived=0 || survived=$?
    printf 'release\n' >&8
  fi
  exec 7>&- 8>&-
  wait_for_fixture_exit <&6
  exec 6>&-
  [[ "$ready" = */source/packages/opencode ]]
  equal "$killed" 0
  equal "$STATUS" 137
  [ ! -e "$output" ]
  retry_unchanged 'SIGKILL after patch application'
  HOLD_DIR=""

  if [ "$interruption" = wrapper ]; then
    equal "$live" 0
    equal "$survived" 0
    exec 6<"$scratch.lease"
    python3 -I -c 'import fcntl; fcntl.flock(6, fcntl.LOCK_EX | fcntl.LOCK_NB)'
    run --build-only --target darwin-arm64 --output-dir "$ROOT/while-lease-held"
    exec 6<&-
    status 0
    [ -d "$scratch" ] && [ ! -e "$output" ] || exit 1
    printf 'PASS: an independently held lease prevents removal even after the recorded group exits\n'

    published="$ROOT/killed-group/opencode"
    published_digest="$(digest "$published")"
    IFS=' ' read -r view group job_inode host location < "$scratch.lease"
    printf '%s 1 %s %s %s\n' "$view" "$job_inode" "$host" "$location" > "$scratch.lease"
    run --build-only --target darwin-arm64 --output-dir "$ROOT/pid-one-stage"
    status 0
    [ -d "$scratch" ] && [ ! -e "$output" ] || exit 1
    printf 'linux:%064d %s %s - -\n' 0 "$group" "$job_inode" > "$scratch.lease"
    unrelated="$ROOT/unrelated-scratch"
    mkdir "$unrelated" "$ROOT/.opencode-build.legacy" "$ROOT/.opencode-stage.legacy"
    printf 'keep\n' > "$unrelated/keep"
    namespace="$(dirname "$scratch")"
    linked="$namespace/job-00000000000000000000000000000000"
    malformed="$namespace/job-11111111111111111111111111111111"
    orphan="$namespace/job-22222222222222222222222222222222"
    ln -s "$unrelated" "$linked"
    mkdir -m 700 "$malformed" "$orphan"
    (umask 077; printf '%s %s %s %s %s\n' "$view" "$group" "$(inode "$unrelated")" "$host" "$location" > "$linked.lease"
      printf 'incomplete\n' > "$malformed.lease")

    run --build-only --target darwin-arm64 --output-dir "$ROOT/foreign-domain-stage"
    status 0
    [ -d "$scratch" ] && [ ! -e "$output" ] || exit 1
    [ -L "$linked" ] && [ -f "$linked.lease" ] && [ -d "$malformed" ] && [ -f "$malformed.lease" ] || exit 1
    [ -d "$orphan" ] && [ ! -e "$orphan.lease" ] || exit 1
    [ -d "$ROOT/.opencode-build.legacy" ] && [ -d "$ROOT/.opencode-stage.legacy" ] || exit 1
    equal "$(<"$unrelated/keep")" keep
    equal "$(digest "$published")" "$published_digest"
    printf '%s %s %s %s %s\n' "$view" "$group" "$job_inode" "$host" "$location" > "$scratch.lease"
    printf 'PASS: PID-1 or foreign-domain jobs, malformed or linked jobs, legacy scratch and published output are untouched\n'
  fi
  if [ "$interruption" = prior-boot ]; then
    IFS=' ' read -r view group job_inode host location < "$scratch.lease"
    if [[ "$view" != darwin:* || "${#host}" != 64 || "${#location}" != 64 ]]; then
      printf 'FAIL: prior-boot fixture requires a physical Mac on internal APFS\n' >&2
      exit 1
    fi
    previous_boot="darwin:$(printf '%064d' 1)"
    printf '%s %s %s %064d %s\n' "$previous_boot" "$group" "$job_inode" 0 "$location" > "$scratch.lease"
    run --build-only --target darwin-arm64 --output-dir "$ROOT/foreign-host-stage"
    status 0
    [ -d "$scratch" ] && [ -f "$scratch.lease" ] || exit 1

    printf '%s %s %s %s %s\n' "$previous_boot" "$group" "$job_inode" "$host" "$location" > "$scratch.lease"
    other_parent="$ROOT/other-output-parent"
    namespace="${scratch%/*}"
    other_namespace="$other_parent/${namespace##*/}"
    moved="$other_namespace/${scratch##*/}"
    mkdir -p -m 700 "$other_namespace"
    mv -- "$scratch" "$moved"
    mv -- "$scratch.lease" "$moved.lease"
    run --build-only --target darwin-arm64 --output-dir "$other_parent/staged"
    status 0
    [ -d "$moved" ] && [ -f "$moved.lease" ] || exit 1
    mv -- "$moved" "$scratch"
    mv -- "$moved.lease" "$scratch.lease"

    exec 6<"$scratch.lease"
    python3 -I -c 'import fcntl; fcntl.flock(6, fcntl.LOCK_EX | fcntl.LOCK_NB)'
    run --build-only --target darwin-arm64 --output-dir "$ROOT/prior-boot-lease-held"
    exec 6<&-
    status 0
    [ -d "$scratch" ] && [ -f "$scratch.lease" ] && [ ! -e "$output" ] || exit 1
    printf 'PASS: prior-boot scratch with a foreign host, a moved path or a held lease is retained\n'
  fi

  run --build-only --target darwin-arm64 --output-dir "$output"
  status 0
  [ -x "$output/opencode" ]
  if [ -e "$scratch" ] || [ -e "$scratch.lease" ]; then
    printf 'FAIL: retry left abandoned scratch after %s death: %s\n' "$interruption" "$scratch" >&2
    exit 1
  fi
done
if [ "$(uname -s)" = Darwin ]; then printf 'PASS: retry reclaims scratch from a prior boot of the same physical Mac and namespace\n'; fi
equal "$regression_failed" 0
printf 'PASS: a changed patch and SIGKILL never mutate either source file or publish an output; retry reclaims abandoned scratch\n'
printf 'PASS: an unlocked lease with a surviving compiler protects the job until the entire group exits\n'

ln -s "$SOURCE" "$ROOT/source-alias"
SRC_OVERRIDE="$ROOT/source-alias"
RELEASE_OVERRIDE=1
printf 'local working lock\n' > "$SOURCE/bun.lock"
printf 'local dist\n' > "$SOURCE/packages/opencode/dist/opencode-native/bin/opencode"
mkdir -p "$SOURCE/node_modules" "$SOURCE/packages/app/dist"
printf 'local dependencies\n' > "$SOURCE/node_modules/build-test"
printf 'local web dist\n' > "$SOURCE/packages/app/dist/build-test"
touch "$SOURCE/drop-marker"
rm "$SOURCE/packages/opencode/script/build.ts"
for target in darwin-arm64 linux-x64; do
  stage="$ROOT/stage $target"
  run --build-only --target "$target" --output-dir "$stage"
  status 0
  shopt -s nullglob dotglob
  artifacts=("$stage"/*)
  shopt -u nullglob dotglob
  equal "${#artifacts[@]}" 1
  equal "${artifacts[0]}" "$stage/opencode"
  [ -x "$stage/opencode" ]
  equal "$(<"$stage/opencode")" "$target 1.99.0"$'\n# OPENCODE_RETRY_MAX_HEADER_DELAY_MS'
  equal "$(<"$SOURCE/bun.lock")" 'local working lock'
  equal "$(<"$SOURCE/node_modules/build-test")" 'local dependencies'
  equal "$(<"$SOURCE/packages/opencode/dist/opencode-native/bin/opencode")" 'local dist'
  equal "$(<"$SOURCE/packages/app/dist/build-test")" 'local web dist'
  [ ! -e "$SOURCE/packages/opencode/script/build.ts" ]
  equal "$(<"$RETRY")" 'export const RETRY = 1'
  [ ! -e "$SOURCE/release-mode-seen" ]
  equal "$(inode "$INSTALL_ROOT/opencode")" "$PREVIOUS_INODE"
  equal "$(digest "$INSTALL_ROOT/opencode")" "$PREVIOUS_DIGEST"
done
equal "$(git -C "$SOURCE" show-ref)" "$source_refs"
rm "$SOURCE/drop-marker"
git -C "$SOURCE" restore -- packages/opencode/script/build.ts
printf 'original v1 lock\n' > "$SOURCE/bun.lock"
SRC_OVERRIDE=""
RELEASE_OVERRIDE=""
printf 'PASS: source aliases stage exactly one executable per target without reading or modifying dirty and untracked source state\n'

git -C "$SOURCE" update-ref -d refs/tags/v1.99.0
run --build-only --target darwin-arm64 --output-dir "$ROOT/fork-stamp"
status 0
equal "$(<"$ROOT/fork-stamp/opencode")" "darwin-arm64 9.99.0-vt-2-${UPSTREAM:0:10}"$'\n# OPENCODE_RETRY_MAX_HEADER_DELAY_MS'
git -C "$SOURCE" update-ref refs/tags/v1.99.0 "$HEAD"
TAG_REMOTE_OVERRIDE=unavailable-in-guest
VERSION_OVERRIDE=1.99.0-vt-3-0123456789
run --build-only --target linux-x64 --output-dir "$ROOT/guest-stamp"
status 0
equal "$(<"$ROOT/guest-stamp/opencode")" "linux-x64 $VERSION_OVERRIDE"$'\n# OPENCODE_RETRY_MAX_HEADER_DELAY_MS'
TAG_REMOTE_OVERRIDE=""
VERSION_OVERRIDE=""
printf 'PASS: staging keeps registered upstream fork stamps and accepts a supplied guest stamp without fetching\n'

(
  stamp_source="$SOURCE"
  SOURCE="$ROOT/fork-mirrors"
  for mirror in "$ROOT/mirror-origin" "$ROOT/mirror-github"; do
    git init -q --bare "$mirror"
    git -C "$mirror" fetch -q --no-tags -- "$stamp_source" \
      refs/heads/fork:refs/heads/fork refs/heads/v1:refs/tags/v1.98.0
  done
  git init -q "$SOURCE"
  git -C "$SOURCE" remote add -t fork origin "$ROOT/mirror-origin"
  git -C "$SOURCE" remote add -t fork nowaker-github "$ROOT/mirror-github"
  git -C "$SOURCE" fetch -q --tags origin
  git -C "$SOURCE" checkout -q --detach "$HEAD"
  git -C "$SOURCE" update-ref refs/remotes/origin/v1 "$FIRST"
  before_config="$(digest "$SOURCE/.git/config")"
  before_index="$(digest "$SOURCE/.git/index")"
  before_fetch="$(digest "$SOURCE/.git/FETCH_HEAD")"

  for stamp_case in stale missing offline; do
    case "$stamp_case" in
      missing) git -C "$SOURCE" update-ref -d refs/remotes/origin/v1 ;;
      offline) mv "$ROOT/mirror-origin" "$ROOT/offline-origin"; mv "$ROOT/mirror-github" "$ROOT/offline-github" ;;
    esac
    before_refs="$(git -C "$SOURCE" show-ref)"
    stage="$ROOT/mirror-stamp-$stamp_case"
    run --build-only --target darwin-arm64 --output-dir "$stage"
    status 1
    error="$(<"$ERROR_FILE")"
    [[ "$error" == *OPENCODE_VERSION* && "$error" == *OPENCODE_UPSTREAM_REF* ]] || { printf '%s\n' "$error" >&2; exit 1; }
    [ ! -e "$stage" ]
    equal "$(git -C "$SOURCE" show-ref)" "$before_refs"
    if [ "$stamp_case" = missing ]; then
      UPSTREAM_REF_OVERRIDE="$FORK" run --build-only --target darwin-arm64 --output-dir "$ROOT/mirror-explicit-stamp"
      status 0
      equal "$(<"$ROOT/mirror-explicit-stamp/opencode")" "darwin-arm64 1.98.0-vt-1-${FORK:0:10}"$'\n# OPENCODE_RETRY_MAX_HEADER_DELAY_MS'
    fi
  done

  VERSION_OVERRIDE=1.98.0-vt-7-0123456789
  run --build-only --target linux-x64 --output-dir "$ROOT/mirror-supplied-stamp"
  status 0
  equal "$(<"$ROOT/mirror-supplied-stamp/opencode")" "linux-x64 $VERSION_OVERRIDE"$'\n# OPENCODE_RETRY_MAX_HEADER_DELAY_MS'
  VERSION_OVERRIDE=""

  mv "$ROOT/offline-origin" "$ROOT/mirror-origin"
  git -C "$ROOT/mirror-origin" fetch -q --no-tags -- "$stamp_source" refs/heads/fork:refs/tags/v1.99.0
  run --build-only --target darwin-arm64 --output-dir "$ROOT/mirror-release-stamp"
  status 0
  equal "$(<"$ROOT/mirror-release-stamp/opencode")" 'darwin-arm64 1.99.0'$'\n# OPENCODE_RETRY_MAX_HEADER_DELAY_MS'

  equal "$(git -C "$SOURCE" show-ref)" "$before_refs"
  equal "$(digest "$SOURCE/.git/config")" "$before_config"
  equal "$(digest "$SOURCE/.git/index")" "$before_index"
  equal "$(digest "$SOURCE/.git/FETCH_HEAD")" "$before_fetch"
  equal "$(git --no-optional-locks -C "$SOURCE" status --porcelain)" ''
)
printf 'PASS: fork mirrors without v1 refuse implicit fork stamps (stale, absent, or unreachable) without writing source or publishing\n'
printf 'PASS: explicit ref, offline supplied version, and fetched exact tag still stage from fork mirrors without v1\n'

(
  origin="$SOURCE"
  SOURCE="$ROOT/origin-only"
  git init -q "$SOURCE"
  git -C "$SOURCE" fetch -q --no-tags -- "$origin" \
    refs/heads/fork:refs/heads/fork refs/heads/v1:refs/heads/v1 \
    refs/tags/v9.99.0:refs/tags/v1.99.0
  git -C "$SOURCE" checkout -q --detach "$HEAD"
  git -C "$SOURCE" remote add -t fork origin "$SOURCE"
  git -C "$SOURCE" update-ref refs/remotes/origin/v1 "$FIRST"
  before_refs="$(git -C "$SOURCE" show-ref)"
  before_index="$(digest "$SOURCE/.git/index")"
  before_fetch="$(digest "$SOURCE/.git/FETCH_HEAD")"

  run --build-only --target darwin-arm64 --output-dir "$ROOT/origin-stamp"
  status 0
  equal "$(<"$ROOT/origin-stamp/opencode")" "darwin-arm64 1.99.0-vt-2-${UPSTREAM:0:10}"$'\n# OPENCODE_RETRY_MAX_HEADER_DELAY_MS'

  UPSTREAM_REF_OVERRIDE="$FORK" run --build-only --target darwin-arm64 --output-dir "$ROOT/explicit-upstream-stamp"
  status 0
  equal "$(<"$ROOT/explicit-upstream-stamp/opencode")" "darwin-arm64 1.99.0-vt-1-${FORK:0:10}"$'\n# OPENCODE_RETRY_MAX_HEADER_DELAY_MS'

  equal "$(git -C "$SOURCE" show-ref)" "$before_refs"
  equal "$(digest "$SOURCE/.git/index")" "$before_index"
  equal "$(digest "$SOURCE/.git/FETCH_HEAD")" "$before_fetch"
  equal "$(git --no-optional-locks -C "$SOURCE" status --porcelain)" ''
)
printf 'PASS: origin-only staging uses origin/v1 without changing the source checkout\n'
printf 'PASS: origin fallback preserves an explicit upstream ref\n'

(
  origin="$SOURCE"
  SOURCE="$ROOT/moved-tag"
  mirror="$ROOT/moved-tag-mirror"
  git init -q --bare "$mirror"
  git -C "$mirror" fetch -q --no-tags -- "$origin" refs/heads/fork:refs/heads/fork \
    refs/heads/v1:refs/heads/v1 refs/heads/v1:refs/tags/v2.6.7 refs/tags/v2.2.7:refs/tags/v1.98.1
  git init -q "$SOURCE"
  git -C "$SOURCE" remote add -t fork origin "$mirror"
  git -C "$SOURCE" fetch -q --no-tags origin
  git -C "$SOURCE" checkout -q --detach "$HEAD"
  git -C "$SOURCE" update-ref refs/tags/v2.6.7 "$FIRST"
  before_refs="$(git -C "$SOURCE" show-ref)"

  run --build-only --target darwin-arm64 --output-dir "$ROOT/moved-tag-stamp"
  status 0
  equal "$(<"$ROOT/moved-tag-stamp/opencode")" "darwin-arm64 1.98.1-vt-2-${UPSTREAM:0:10}"$'\n# OPENCODE_RETRY_MAX_HEADER_DELAY_MS'

  # A tag whose history the remote cannot send makes the tag fetch die after v1 arrived.
  broken="$(printf 'tree %s\nparent %040d\nauthor a <a@b> 0 +0000\ncommitter a <a@b> 0 +0000\n\nbroken\n' "$TREE" 1 \
    | git -C "$mirror" hash-object -t commit -w --stdin)"
  git -C "$mirror" update-ref refs/tags/v1.98.2 "$broken"
  run --build-only --target darwin-arm64 --output-dir "$ROOT/broken-tag-stamp"
  status 1
  [[ "$(<"$ERROR_FILE")" == *'could not fetch version tags'* ]]
  [ ! -e "$ROOT/broken-tag-stamp" ]
  equal "$(git -C "$SOURCE" show-ref)" "$before_refs"
)
printf 'PASS: a tag moved upstream keeps its local commit and does not block the fork stamp; a failed tag fetch does\n'

for args in '--build-only' '--target darwin-arm64' '--output-dir nowhere' \
  '--build-only --output-dir nowhere' '--build-only --target darwin-arm64' \
  '--build-only --target nope --output-dir nowhere' \
  '--build-only --target linux-x64-musl --output-dir nowhere' \
  '--build-only --target darwin-arm64 --target linux-x64 --output-dir nowhere' \
  '--build-only --target darwin-arm64 --output-dir nowhere --output-dir elsewhere' \
  '--build-only --target darwin-arm64 --output-dir nowhere --v2' \
  '--print-version --build-only --target darwin-arm64 --output-dir nowhere'; do
  read -r -a argv <<< "$args"
  run "${argv[@]}"
  status 2
done
INSTALL_OVERRIDE="$INSTALL_ROOT/opencode"
run --build-only --target darwin-arm64 --output-dir "$ROOT/install-override"
status 2
[[ "$(<"$ROOT/error")" == *'OPENCODE_INSTALL'* ]]
[ ! -e "$ROOT/install-override" ]
INSTALL_OVERRIDE=""
ln -s "$ROOT/missing" "$ROOT/dangling"
for stage in "$ROOT/stage darwin-arm64" "$INSTALL_ROOT/opencode" "$INSTALL_ROOT/unused" "$ROOT/dangling" "$SOURCE/new-output"; do
  run --build-only --target darwin-arm64 --output-dir "$stage"
  status 1
done
equal "$(inode "$INSTALL_ROOT/opencode")" "$PREVIOUS_INODE"
equal "$(digest "$INSTALL_ROOT/opencode")" "$PREVIOUS_DIGEST"
printf 'PASS: invalid mode combinations and occupied or install paths are refused\n'

mkdir "$ROOT/unsafe-stage-parent" "$ROOT/untouched-namespace-target"
ln -s "$ROOT/untouched-namespace-target" "$ROOT/unsafe-stage-parent/.opencode-scratch-v1"
run --build-only --target darwin-arm64 --output-dir "$ROOT/unsafe-stage-parent/publish"
status 1
[ ! -e "$ROOT/unsafe-stage-parent/publish" ]
equal "$(ls -A "$ROOT/untouched-namespace-target")" ''
run --build-only --target darwin-arm64 --output-dir "$ROOT/.opencode-scratch-v1/reserved"
status 1
[ ! -e "$ROOT/.opencode-scratch-v1/reserved" ]
printf 'PASS: refuses a namespace symlink and never publishes into the scratch namespace\n'

mkdir "$ROOT/reserved-name-parent"
run --build-only --target darwin-arm64 --output-dir "$ROOT/reserved-name-parent/.opencode-scratch-v1"
status 1
[ ! -e "$ROOT/reserved-name-parent/.opencode-scratch-v1" ]

mkdir "$ROOT/ancestor-output-parent"
job="$(python3 -I "$SOURCE/.vibeterm/build-stage-scratch.py" allocate "$ROOT/ancestor-output-parent/staged")"
mkdir -p "$job/work/nested"
case_alias="$ROOT/ancestor-output-parent/.OPENCODE-SCRATCH-V1/${job##*/}/work/nested"
if [[ "$case_alias" -ef "$job/work/nested" ]]; then
  run --build-only --target darwin-arm64 --output-dir "$case_alias/published"
  status 1
  [[ "$(<"$ROOT/error")" == *'staging destination is inside the reserved scratch namespace'* ]]
  [ ! -e "$job/work/nested/published" ]
  [ ! -e "$job/work/nested/.opencode-scratch-v1" ]
  printf 'PASS: a case alias of a scratch ancestor cannot receive staged output\n'

  for protected in source install git; do
    checkout="$SOURCE"
    case "$protected" in
      source) physical="$SOURCE"; alias_root="$ROOT/SOURCE" ;;
      install) physical="${INSTALL_ROOT%/bin}"; alias_root="$ROOT/OPENCODE-BUILD" ;;
      git) physical="$SOURCE/.git"; alias_root="$SOURCE/.GIT"; checkout="$MANAGED" ;;
    esac
    parent="$physical/placement-fixture/nested"
    mkdir -p "$parent"
    printf 'protected directory\n' > "$parent/sentinel"
    alias_parent="$alias_root/placement-fixture/nested"
    [[ "$alias_parent" -ef "$parent" ]]
    SOURCE="$checkout" run --build-only --target darwin-arm64 --output-dir "$alias_parent/published"
    status 1
    [[ "$(<"$ROOT/error")" == *'staging directory must be outside source, install and build output paths'* ]]
    equal "$(ls -A "$parent")" sentinel
    equal "$(<"$parent/sentinel")" 'protected directory'
  done
  printf 'PASS: case aliases of the source checkout, install root and shared Git directory cannot receive staged output\n'
else
  printf 'SKIP: fixture filesystem has no case alias for the scratch ancestor\n'
fi

hold="$ROOT/hold"
mkdir "$hold"
mkfifo "$hold/ready" "$hold/release"
exec 7<>"$hold/ready" 8<>"$hold/release"
printf '#!/usr/bin/env bash\nexit 0\n' > "$ROOT/bin/passing-guard"
chmod +x "$ROOT/bin/passing-guard"
(
  HOLD_DIR="$hold"
  ERROR_FILE="$ROOT/holder-error"
  GUARD_OVERRIDE="$ROOT/bin/passing-guard"
  INSTALL_OVERRIDE="$ROOT/native-holder"
  run
  status 0
) &
holder=$!
ready=""
read -r -t 15 ready <&7 || true
SRC_OVERRIDE="$ROOT/source-alias"
INSTALL_OVERRIDE="$ROOT/contender-install"
GUARD_OVERRIDE="$ROOT/bin/passing-guard"
run
contender_status="$STATUS"
contender_error="$(<"$ROOT/error")"
INSTALL_OVERRIDE="$ROOT/contender-v2-install"
run --v2
contender_v2_status="$STATUS"
contender_v2_error="$(<"$ROOT/error")"
SRC_OVERRIDE=""
INSTALL_OVERRIDE=""
GUARD_OVERRIDE="$ROOT/bin/guard"
run --build-only --target darwin-arm64 --output-dir "$ROOT/concurrent-stage"
concurrent_stage_status="$STATUS"
printf 'release\n' >&8
wait "$holder"
exec 7>&- 8>&-
equal "$ready" "$SOURCE/packages/opencode"
equal "$contender_status" 1
[[ "$contender_error" == *'another build already holds the checkout lock'* ]]
equal "$contender_v2_status" 1
[[ "$contender_v2_error" == *'another build already holds the checkout lock'* ]]
[ ! -e "$ROOT/contender-install" ]
[ ! -e "$ROOT/contender-v2-install" ]
[ -x "$ROOT/native-holder" ]
equal "$concurrent_stage_status" 0
[ -x "$ROOT/concurrent-stage/opencode" ]
run --build-only --target darwin-arm64 --output-dir "$ROOT/after-lock"
status 0
printf 'PASS: overlapping native v1 and v2 builds still refuse the same checkout lock; build-only does not need it\n'

RACE_DEST="$ROOT/contested-stage"
run --build-only --target darwin-arm64 --output-dir "$RACE_DEST"
status 1
[[ "$(<"$ROOT/error")" == *'staging destination already exists'* ]]
equal "$(inode "$RACE_DEST")" "$(<"$RACE_DEST.inode")"
[ ! -e "$RACE_DEST/opencode" ]
RACE_DEST=""
printf 'PASS: publication never replaces or writes into an empty directory created by another process\n'

WRONG_TARGET=1
run --build-only --target darwin-arm64 --output-dir "$ROOT/wrong-target"
status 1
[[ "$(<"$ROOT/error")" == *'target build did not produce '*'/opencode-darwin-arm64/bin/opencode'* ]]
[ ! -e "$ROOT/wrong-target" ]
WRONG_TARGET=""
printf 'PASS: a marked payload for the wrong target is not staged\n'

DROP_MARKER=1
run --build-only --target darwin-arm64 --output-dir "$ROOT/rejected"
status 1
[[ "$(<"$ROOT/error")" == *'lacks the retry-header cap (OPENCODE_RETRY_MAX_HEADER_DELAY_MS); NOT staging'* ]]
[ ! -e "$ROOT/rejected" ]
equal "$(<"$RETRY")" 'export const RETRY = 1'
equal "$(<"$SOURCE/bun.lock")" 'original v1 lock'
DROP_MARKER=""
printf 'PASS: stage rejects a missing retry-header marker and leaves the source untouched\n'

FAIL_COPY_DIR="$ROOT/failed-copy"
run --build-only --target darwin-arm64 --output-dir "$FAIL_COPY_DIR"
status 47
[ ! -e "$FAIL_COPY_DIR" ]
equal "$(<"$SOURCE/bun.lock")" 'original v1 lock'
equal "$(<"$RETRY")" 'export const RETRY = 1'
FAIL_COPY_DIR=""
printf 'PASS: a failed payload copy never leaves a partial final artifact\n'

printf 'export const RETRY = 1\nexport const OPENCODE_RETRY_MAX_HEADER_DELAY_MS = 9\n' > "$RETRY"
RETRY_PATCH_OVERRIDE="$ROOT/replacement.patch"
run --build-only --target darwin-arm64 --output-dir "$ROOT/stale-marker"
status 1
[[ "$(<"$ROOT/error")" == *'does not apply'* ]]
[ ! -e "$ROOT/stale-marker" ]
equal "$(<"$RETRY")" $'export const RETRY = 1\nexport const OPENCODE_RETRY_MAX_HEADER_DELAY_MS = 9'
printf 'export const RETRY = 1\n' > "$RETRY"
RETRY_PATCH_OVERRIDE="$ROOT/retry-cap.patch"
printf 'PASS: an uncommitted marker left by an older build cannot bypass the required patch\n'

INTERRUPT_COPY=1
run --build-only --target darwin-arm64 --output-dir "$ROOT/copy-interrupted"
status 143
[ ! -e "$ROOT/copy-interrupted" ]
equal "$(<"$SOURCE/bun.lock")" 'original v1 lock'
equal "$(<"$RETRY")" 'export const RETRY = 1'
INTERRUPT_COPY=""
run --build-only --target darwin-arm64 --output-dir "$ROOT/copy-interrupted"
status 0
printf 'PASS: interruption after the payload copy does not publish the artifact\n'

FAIL_INSTALL=1
run --build-only --target darwin-arm64 --output-dir "$ROOT/deps-failed"
status 48
[ ! -e "$ROOT/deps-failed" ]
equal "$(<"$RETRY")" 'export const RETRY = 1'
equal "$(<"$SOURCE/bun.lock")" 'original v1 lock'
equal "$(inode "$INSTALL_ROOT/opencode")" "$PREVIOUS_INODE"
equal "$(digest "$INSTALL_ROOT/opencode")" "$PREVIOUS_DIGEST"
printf 'PASS: failed frozen dependency install prevents staging and leaves source and native install untouched\n'
source "$HERE/build-native-install.test.sh"
printf 'BUILD SCRIPT TESTS PASSED\n'
