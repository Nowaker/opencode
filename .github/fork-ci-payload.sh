#!/bin/bash
# Who catches SIGTERM in `opencode serve`, and what does it wait for? (cli/serve/prompt-origin hangs at its first stop.)
set -uo pipefail
git config --global user.email bot@opencode.ai; git config --global user.name opencode
cat > /tmp/term.ts <<'P'
import { appendFileSync } from "node:fs"
const file = process.env.TERM_LOG!
const log = (text: string) => appendFileSync(file, `${new Date().toISOString()} ${process.pid} ${text}\n`)
for (const name of ["on", "once", "addListener", "prependListener", "prependOnceListener", "off", "removeListener"] as const) {
  const original = (process as any)[name].bind(process)
  ;(process as any)[name] = (event: string, listener: any) => {
    if (event === "SIGTERM") log(`${name} ${event} ${String(listener).replace(/\s+/g, " ").slice(0, 700)}\n${new Error().stack?.split("\n").slice(2, 9).join("\n")}`)
    if (event === "SIGTERM" && !name.startsWith("off") && !name.startsWith("remove")) {
      const wrapped = Object.assign((...args: any[]) => { log("SIGTERM reaches a listener, of " + process.listenerCount("SIGTERM")); const r = listener(...args); log("listener returned " + String(r)); return r }, { listener })
      return original(event, wrapped)
    }
    return original(event, listener)
  }
}
const kill = process.kill.bind(process)
process.kill = ((pid: number, signal: any) => { log(`process.kill ${pid} ${signal}\n${new Error().stack?.split("\n").slice(2, 6).join("\n")}`); return kill(pid, signal) }) as any
const exit = process.exit.bind(process)
process.exit = ((code: any) => { log(`process.exit ${code}\n${new Error().stack?.split("\n").slice(2, 6).join("\n")}`); return exit(code) }) as any
P
python3 - <<'P'
c='packages/opencode/test/lib/cli-process.ts'
t=open(c).read()
i=t.index('const serve = Effect.fn("opencode.serve")')
a='Bun.spawn(["bun", "run", cliEntry, ...argv], {'
k=t.index(a,i)
t=t[:k]+'Bun.spawn(["bun", "run", "--preload", "/tmp/term.ts", cliEntry, ...argv], {'+t[k+len(a):]
a='''            p.kill()
            return p.exited
          }).pipe(Effect.ignore),'''
k=t.index(a,i)
t=t[:k]+'''            console.error("MARK kill", new Date().toISOString(), p.pid)
            p.kill()
            return p.exited.then((code) => (console.error("MARK exited", new Date().toISOString(), p.pid, code), code))
          }).pipe(Effect.ignore),'''+t[k+len(a):]
open(c,'w').write(t)
P
for k in 1 2 3; do
export TERM_LOG="$OUT/term-$k.log"; : > "$TERM_LOG"
( sleep 30; for q in $(pgrep -f 'index.ts serve --port'); do echo "alive at 30 s: $q"; for s in SIGUSR1; do :; done; ls -l /proc/$q/fd | awk '{print $NF}' | sort | uniq -c | sort -rn | head -20; ss -tnp 2>/dev/null | grep "pid=$q" | head; find "${TMPDIR:-/tmp}" -name '*.log' -path '*opencode*' -mmin -2 2>/dev/null | head -3 | while read -r l; do echo "== $l"; tail -15 "$l" | cut -c1-260; done; kill -TERM $q; done ) > "$OUT/alive-$k.txt" 2>&1 &
(cd packages/opencode && bun run ../../script/test.ts --timeout 30000 ./test/cli/serve/prompt-origin.test.ts -t 'attributes only') > "$OUT/origin-$k.log" 2>&1; echo "run $k exit=$?"; grep -E 'MARK|^\((pass|fail)' "$OUT/origin-$k.log"; wait; cat "$OUT/alive-$k.txt"; done
echo ==== first log; cut -c1-900 "$OUT/term-1.log" | head -150
