#!/bin/bash
# When does the --prompt box appear, and when the reply, on a loaded runner? ses_d68025cadffe, Dec 30.
set -uo pipefail
export TIMING="$OUT/timing.log"
python3 -I - <<'EOF'
p='packages/opencode/test/cli/tui/startup-title.test.ts'
s=open(p).read()
def r(a,b):
    global s
    assert s.count(a)==1,(s.count(a),a); s=s.replace(a,b)
r('"30 seconds"','"150 seconds"')
r('    90_000,','    600_000,')
r('''  let output = ""
''','''  let output = ""
  const began = Date.now()
  const seen = new Set<string>()
  const note = (what: string) => {
    if (seen.has(what)) return
    seen.add(what)
    require("node:fs").appendFileSync(process.env.TIMING!, `${input.sessionID ? "resumed" : "fresh"} ${what} ${((Date.now() - began) / 1000).toFixed(1)}\\n`)
  }
  setTimeout(() => note(`at-30s box=${output.includes("Say hello")} model=${output.includes("Test Model")} reply=${output.includes("tui-startup-reply")} noted`), 30_000).unref()
''')
r('''            output += decoder.decode(bytes, { stream: true })
''','''            output += decoder.decode(bytes, { stream: true })
            if (output.includes("Say hello")) note("box")
            if (output.includes("tui-startup-reply")) note("reply")
''')
open(p,'w').write(s)
EOF
cores=$(nproc); echo "cores $cores"
for round in $(seq 1 12); do
  load=$(( cores * 2 + round % 4 * cores / 2 ))
  pids=""; for i in $(seq 1 $load); do (while :; do :; done) & pids="$pids $!"; done
  echo "== round $round load $load" >> "$TIMING"
  rc=0; (cd packages/opencode && timeout 620 bun test --timeout 600000 ./test/cli/tui/startup-title.test.ts) > "$OUT/round-$round.log" 2>&1 || rc=$?
  kill $pids 2>/dev/null; wait $pids 2>/dev/null
  echo "round $round load $load exit=$rc" | tee -a "$TIMING"
done
cat "$TIMING"
