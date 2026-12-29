#!/bin/bash
# Does the late-calls test see the uncaught error, and what makes it visible?
set -uo pipefail
src=packages/opencode/src/session/llm.ts; t=packages/opencode/test/session/llm.test.ts; name='two calls that end after the stream was stopped'
cp $src "$OUT/llm.fixed.ts"; cp $t "$OUT/test.orig.ts"
python3 - <<'P'
p='packages/opencode/test/session/llm.test.ts';s=open(p).read()
a='''        const names = ["first", "second"]
        const pending = waitStreamingRequest('''
assert s.count(a)==1
s=s.replace(a,'''        const uncaught: string[] = []
        const note = (error: unknown) => void uncaught.push(String(error))
        console.log("LISTENERS BEFORE", process.listenerCount("unhandledRejection"), process.listenerCount("uncaughtException"))
        process.on("unhandledRejection", note)
'''+a)
a='''        calls[1].result.resolve({ output: "late" })
        yield* settled
'''
assert s.count(a)==1
s=s.replace(a,'''        console.log("AFTER FIRST", uncaught.length)
        calls[1].result.resolve({ output: "late" })
        yield* settled
        console.log("AFTER SECOND", uncaught.length, uncaught.join("|"))
        yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 200)))
        console.log("AFTER 200MS", uncaught.length)
        process.off("unhandledRejection", note)
''')
open(p,'w').write(s)
P
cp $t "$OUT/test.listen.ts"
one() { echo "== $1"; (cd packages/opencode && GITHUB_ACTIONS=false bun test --timeout 60000 ./test/session/llm.test.ts -t "$name") > "$OUT/$1.log" 2>&1; echo "exit $?"; grep -E 'LISTENERS|AFTER|already closed|\(fail\)|\(pass\)|^ *[0-9]+ (pass|fail|error)' "$OUT/$1.log"; }
git show HEAD~2:$src > $src; grep -c untilStopped $src
one listen-without
cp "$OUT/test.orig.ts" $t
sed -i 's/for (let turn = 0; turn < 50; turn++) await new Promise((resolve) => setImmediate(resolve))/await new Promise((resolve) => setTimeout(resolve, 200))/' $t; one timer-without
cp "$OUT/llm.fixed.ts" $src; cp "$OUT/test.listen.ts" $t; one listen-with
exit 0
