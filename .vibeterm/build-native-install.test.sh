# Sourced by build.test.sh after the shared wrapper fixtures have run.
(
  race="$ROOT/native-race"
  other="$ROOT/second-native-source"
  mkdir -p "$race/bin"
  git init -q "$other"
  git -C "$other" fetch -q --no-tags "$SOURCE" refs/heads/fork
  git -C "$other" checkout -q --detach "$HEAD"
  cp "$RETRY" "$other/packages/opencode/src/session/retry.ts"
  ln -s "$race/bin" "$race/alias"
  live="$race/bin/opencode"
  alias="$race/alias/opencode"
  lock="$live.artifact-install.lock"
  # A real executable keeps running from this inode across a replacement.
  shell="$(command -v bash)"
  cp "$shell" "$live"
  before="$(inode "$live")"
  before_digest="$(digest "$live")"
  mkfifo "$race/keeper-ready" "$race/keeper-release" "$race/ready" "$race/release"
  exec 3<>"$race/keeper-ready" 4<>"$race/keeper-release" 7<>"$race/ready" 8<>"$race/release"
  holder="" keeper=""
  trap 'for child in "$holder" "$keeper"; do
    if [ -n "$child" ]; then kill -TERM -- "-$child" 2>/dev/null || true; wait "$child" 2>/dev/null || true; fi
  done' EXIT
  set -m
  "$live" -c 'printf "running\n" >&3; read -r -t 60 release <&4; printf "old instance survived\n"' > "$race/keeper-log" &
  keeper=$!
  read -r -t 15 keeper_ready <&3
  equal "$keeper_ready" running

  GUARD_OVERRIDE="$ROOT/bin/passing-guard"
  VERSION_OVERRIDE=1.99.0
  SRC_OVERRIDE="$SOURCE" INSTALL_OVERRIDE="$live" NATIVE_COPY="$race" NATIVE_PAYLOAD=from-first \
    ERROR_FILE="$race/first-error" invoke > "$race/first-output" &
  holder=$!
  read -r -t 15 ready <&7 || { printf 'FAIL: first native copy did not pause\n%s\n' "$(<"$race/first-error")" >&2; exit 1; }
  equal "$ready" partial
  copy_path="$(<"$race/copy-path")"
  equal "$(<"$copy_path")" '#!/usr/b'
  during=old
  if ! cmp -s "$live" "$shell"; then during="$(dd if="$live" bs=1 count=8 status=none)"; fi
  during_digest="$(digest "$live")"
  during_inode="$(inode "$live")"
  SRC_OVERRIDE="$other" INSTALL_OVERRIDE="$alias" NATIVE_PAYLOAD=from-second run
  contender_status="$STATUS"
  contender_error="$(<"$ERROR_FILE")"
  contender_bytes=old
  if ! cmp -s "$live" "$shell"; then contender_bytes="$(dd if="$live" bs=1 count=128 status=none)"; fi
  shopt -s nullglob
  in_flight_archives=("$live".prev*-*)
  printf 'release\n' >&8
  first_status=0
  wait "$holder" || first_status=$?
  holder=""
  printf 'release\n' >&4
  wait "$keeper"
  keeper=""
  if [ "$during" != old ]; then
    printf 'FAIL: live executable exposed partial bytes while copy was paused: %q; second checkout exit=%s, live after second=%q\n' \
      "$during" "$contender_status" "$contender_bytes" >&2
    exit 1
  fi
  equal "$during_digest" "$before_digest"
  equal "$during_inode" "$before"
  equal "${#in_flight_archives[@]}" 0
  equal "$(node -e 'process.stdout.write((require("node:fs").lstatSync(process.argv[1]).mode & 0o777).toString(8))' "$lock")" 600
  equal "$contender_bytes" old
  equal "$contender_status" 1
  [[ "$contender_error" == *'another installer already holds the destination lock'* ]]
  if [ "$first_status" != 0 ]; then printf '%s\n' "$(<"$race/first-error")" >&2; fi
  equal "$first_status" 0
  equal "$("$live" --version)" from-first
  archives=("$live".prev*-*)
  equal "${#archives[@]}" 1
  equal "$(inode "${archives[0]}")" "$before"
  cmp -s "${archives[0]}" "$shell"
  equal "$(<"$race/keeper-log")" 'old instance survived'
  printf 'PASS: paused copy leaves the old executable readable; an aliased second checkout is refused; the new binary and running predecessor both work\n'

  exec 6>>"$lock"
  python3 -I -c 'import fcntl; fcntl.flock(6, fcntl.LOCK_EX | fcntl.LOCK_NB)'
  SRC_OVERRIDE="$other" INSTALL_OVERRIDE="$alias" NATIVE_PAYLOAD=from-second run
  status 1
  [[ "$(<"$ERROR_FILE")" == *'another installer already holds the destination lock'* ]]
  equal "$("$live" --version)" from-first
  exec 6>&-
  SRC_OVERRIDE="$other" INSTALL_OVERRIDE="$alias" NATIVE_PAYLOAD=from-second run
  status 0
  equal "$("$live" --version)" from-second
  printf 'PASS: independent kernel flock on the Tools lock inode refuses native publication, then the second checkout can publish\n'

  before="$(inode "$live")"
  SRC_OVERRIDE="$SOURCE" INSTALL_OVERRIDE="$live" NATIVE_COPY="$race" NATIVE_PAYLOAD=interrupted \
    ERROR_FILE="$race/interrupted-error" invoke > "$race/interrupted-output" &
  holder=$!
  read -r -t 15 ready <&7 || { printf 'FAIL: interrupt fixture did not reach the copy\n' >&2; exit 1; }
  equal "$ready" partial
  copy_pid="$(<"$race/copy-pid")"
  archives=("$live".prev*-*)
  kill -TERM "$holder"
  interrupted=0
  wait "$holder" 2>/dev/null || interrupted=$?
  wait_for_group_exit "$holder"
  holder=""
  equal "$interrupted" 143
  if kill -0 "$copy_pid" 2>/dev/null; then printf 'FAIL: interrupted copy is still running\n' >&2; exit 1; fi
  equal "$("$live" --version)" from-second
  equal "$(inode "$live")" "$before"
  after_archives=("$live".prev*-*)
  equal "${#after_archives[@]}" "${#archives[@]}"
  scratch=("$race/bin"/.opencode-native-*)
  equal "${#scratch[@]}" 0
  SRC_OVERRIDE="$other" INSTALL_OVERRIDE="$live" NATIVE_PAYLOAD=after-interruption run
  status 0
  equal "$("$live" --version)" after-interruption
  printf 'PASS: terminating the wrapper during copy preserves the live inode, cleans its stage and releases the lock for a retry\n'

  built="$SOURCE/packages/opencode/dist/opencode-native/bin/opencode"
  cat > "$race/change-build-guard" <<GUARD
#!/usr/bin/env bash
set -euo pipefail
cmp -s "\$3" "$built"
printf 'unverified build output\n' > "$built"
GUARD
  chmod +x "$race/change-build-guard"
  GUARD_OVERRIDE="$race/change-build-guard" SRC_OVERRIDE="$SOURCE" INSTALL_OVERRIDE="$live" NATIVE_PAYLOAD=guarded run
  status 0
  equal "$(<"$built")" 'unverified build output'
  equal "$("$live" --version)" guarded
  printf 'PASS: changing the compiler output after the guard checked the staged bytes cannot change the installed binary\n'

  before="$(inode "$live")"
  printf '#!/usr/bin/env bash\nprintf "changed candidate\\n" > "$3"\n' > "$race/change-candidate-guard"
  chmod +x "$race/change-candidate-guard"
  GUARD_OVERRIDE="$race/change-candidate-guard" SRC_OVERRIDE="$SOURCE" INSTALL_OVERRIDE="$live" NATIVE_PAYLOAD=rejected run
  status 1
  [[ "$(<"$ERROR_FILE")" == *'staged native executable changed'* ]]
  equal "$(inode "$live")" "$before"
  equal "$("$live" --version)" guarded
  printf 'PASS: a staged candidate changed by the guard is refused before replacing the installed inode\n'

  ln -s "$live" "$race/final-link"
  ln -s "$lock" "$race/linked-lock.artifact-install.lock"
  for override in "$race/final-link" "$race/linked-lock"; do
    SRC_OVERRIDE="$SOURCE" INSTALL_OVERRIDE="$override" NATIVE_PAYLOAD=refused run
    status 1
    [[ "$(<"$ERROR_FILE")" == *'not a regular'* ]]
  done
  [ -L "$race/final-link" ] && [ -L "$race/linked-lock.artifact-install.lock" ] && [ ! -e "$race/linked-lock" ]
  equal "$(inode "$live")" "$before"
  printf 'PASS: final-file and lock-file symlinks are refused without replacing or following them\n'

  late="$race/bin/first-install"
  SRC_OVERRIDE="$SOURCE" INSTALL_OVERRIDE="$late" NATIVE_COPY="$race" NATIVE_PAYLOAD=too-late \
    ERROR_FILE="$race/late-error" invoke > "$race/late-output" &
  holder=$!
  read -r -t 15 ready <&7 || { printf 'FAIL: first-install fixture did not reach the copy\n' >&2; exit 1; }
  [ ! -e "$late" ]
  printf 'arrived during copy\n' > "$late"
  late_inode="$(inode "$late")"
  printf 'release\n' >&8
  late_status=0
  wait "$holder" || late_status=$?
  holder=""
  equal "$late_status" 1
  equal "$(inode "$late")" "$late_inode"
  equal "$(<"$late")" 'arrived during copy'
  printf 'PASS: first native publication never replaces a file that arrived during staging\n'

  v2="$INSTALL_ROOT/opencode2"
  before="$(inode "$v2")"
  before_digest="$(digest "$v2")"
  exec 6>>"$v2.artifact-install.lock"
  python3 -I -c 'import fcntl; fcntl.flock(6, fcntl.LOCK_EX | fcntl.LOCK_NB)'
  SRC_OVERRIDE="" INSTALL_OVERRIDE="" VERSION_OVERRIDE=2.2.7-vt-test run --v2
  status 1
  [[ "$(<"$ERROR_FILE")" == *'another installer already holds the destination lock'* ]]
  equal "$(inode "$v2")" "$before"
  equal "$(digest "$v2")" "$before_digest"
  exec 6>&-
  exec 6>>"$INSTALL_ROOT/opencode.artifact-install.lock"
  python3 -I -c 'import fcntl; fcntl.flock(6, fcntl.LOCK_EX | fcntl.LOCK_NB)'
  SRC_OVERRIDE="" INSTALL_OVERRIDE="" VERSION_OVERRIDE=2.2.7-vt-test run --v2
  status 0
  [[ "$OUT" == *fixture-v2* ]]
  [ "$(inode "$v2")" != "$before" ]
  exec 6>&-
  printf 'PASS: native v2 respects its own install lock and does not contend with the v1 install lock\n'
)
