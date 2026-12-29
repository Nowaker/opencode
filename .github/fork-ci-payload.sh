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
s=s[:i]+b+s[j:]
open(p,'w').write(s)
P
git diff --stat
for k in 1 2 3 4 5 6; do (cd packages/opencode && bun run ../../script/test.ts --timeout 30000 ./test/cli/serve/prompt-origin.test.ts -t 'attributes only') > "$OUT/origin-$k.log" 2>&1; echo "run $k exit=$?"; grep -E 'MARK|STUCK|^\((pass|fail)' "$OUT/origin-$k.log" | tail -14; done
grep -hE '^(HIT|ROW)' "$OUT"/origin-*.log | cut -c1-600 | head -60
