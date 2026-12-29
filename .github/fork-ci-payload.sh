#!/bin/bash
# Where does cli/serve/prompt-origin hang? Marks every step and prints the requests seen when a wait takes too long.
set -uo pipefail
git config --global user.email bot@opencode.ai; git config --global user.name opencode
python3 - <<'P'
import re
p='packages/opencode/test/cli/serve/prompt-origin.test.ts'
s=open(p).read()
i=s.index('cliIt.live("attributes only'); j=s.index('cliIt.live("public part edits')
b=s[i:j]
b=b.replace('    const client = yield* HttpClient.HttpClient\n','''    const client = yield* HttpClient.HttpClient
    const began = Date.now()
    const at = (what: string) => console.error("MARK", Date.now() - began, what)
    const seen = (n: number) => Effect.gen(function* () {
      at("waiting for request " + n)
      yield* llm.wait(n).pipe(Effect.timeout("15 seconds"), Effect.catch(() => Effect.gen(function* () {
        const hits = yield* llm.hits
        at("STUCK at " + n + " with " + hits.length)
        for (const hit of hits) console.error("HIT", hit.headers["x-meridian-purpose"], JSON.stringify((hit.body as any).messages?.slice(-2)).slice(0, 400), "tools", ((hit.body as any).tools ?? []).length)
        const db = new Database(dbPath, { readonly: true })
        for (const row of db.query("SELECT id, time_created, data FROM message ORDER BY id").all() as any[]) console.error("ROW", row.id, row.time_created, String(row.data).slice(0, 500))
        db.close()
        return yield* Effect.fail(new Error("stuck at " + n))
      })))
      at("have request " + n)
    })
''',1)
b=re.sub(r'yield\* llm\.wait\((\d)\)(?!\.)',r'yield* seen(\1)',b)
b=b.replace('      step.resolve()\n','      at("release the first step")\n      step.resolve()\n').replace('    const restarted = yield*','    at("restart")\n    const restarted = yield*').replace('    const sent = yield*','    at("send now")\n    const sent = yield*').replace('    expect(sent.status).toBe(200)\n','    at("sent " + sent.status + " " + (yield* sent.text))\n    expect(sent.status).toBe(200)\n')
b=b.replace('      expect(deferred.status).toBe(204)\n','      expect(deferred.status).toBe(204)\n      at("deferred stored, scope closes now")\n')
b=b.replace('        "the async turn never ended",\n      )\n','        "the async turn never ended",\n      )\n      at("idle")\n')
s=s[:i]+b+s[j:]
c='packages/opencode/test/lib/cli-process.ts'
t=open(c).read()
a='''            p.kill()
            return p.exited
          }).pipe(Effect.ignore),'''
assert t.count(a)>=1
t=t.replace(a,'''            console.error("MARK kill", new Date().toISOString(), p.pid, "alive", p.exitCode, p.signalCode)
            p.kill()
            return p.exited.then((code) => (console.error("MARK exited", new Date().toISOString(), p.pid, code, p.signalCode), code))
          }).pipe(Effect.ignore),''')
open(c,'w').write(t)
open(p,'w').write(s)
P
git diff --stat
nproc
for k in 1 2 3 4 5 6; do
if [ $k -gt 2 ]; then for x in $(seq $((k-2)) ); do timeout 58 sh -c 'while :; do :; done' & done; fi
( sleep 35; echo "--- processes at 35 s, run $k"; ps -eo pid,ppid,stat,etimes,wchan:30,args | grep -E 'src/index|serve --port|prompt-origin' | grep -v grep | cut -c1-200; for q in $(pgrep -f 'serve --port'); do echo "pid $q"; grep -E 'State|SigQ|SigPnd|ShdPnd|SigBlk|SigIgn|SigCgt|Threads' /proc/$q/status; ls -l /proc/$q/fd 2>/dev/null | wc -l; kill -TERM $q; sleep 3; kill -0 $q 2>/dev/null && echo "survives another SIGTERM" || echo "gone after another SIGTERM"; done ) > "$OUT/ps-$k.txt" 2>&1 &
 (cd packages/opencode && bun run ../../script/test.ts --timeout 30000 ./test/cli/serve/prompt-origin.test.ts -t 'attributes only') > "$OUT/origin-$k.log" 2>&1; echo "run $k exit=$?"; grep -E 'MARK|STUCK|^\((pass|fail)' "$OUT/origin-$k.log" | tail -11; wait; cat "$OUT/ps-$k.txt"; done
grep -hE '^(HIT|ROW)' "$OUT"/origin-*.log | cut -c1-600 | head -60
