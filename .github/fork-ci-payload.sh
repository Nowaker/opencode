#!/bin/bash
# Which order of two running calls and a stop raises the uncaught error through the whole engine, without the fix?
set -uo pipefail
src=packages/opencode/src/session/llm.ts; t=packages/opencode/test/session/prompt.test.ts
cp $src "$OUT/llm.fixed.ts"
cat >> $t <<'T'

describe("late variants", () => {
  for (const [listen, before, after] of [[true, 150, 150], [false, 150, 150], [false, 0, 150], [false, 150, 0], [true, 0, 0], [false, 0, 0], [false, 0, 1000]] as const) {
      const first = "abort" as string, second = "later" as string, unwritten = false
      it.instance(
        `listener ${listen}, ${before} ms before, ${after} ms after`,
        () =>
          Effect.gen(function* () {
            const uncaught: string[] = []
            const note = (error: unknown) => void uncaught.push(String(error).slice(0, 90))
            if (listen) process.on("unhandledRejection", note)
            yield* Effect.addFinalizer(() => Effect.sync(() => process.off("unhandledRejection", note)))
            const { directory } = yield* TestInstance
            const key = `test.late.${directory}`
            const calls = new Map<string, { context: any; finish: (value: any) => void; fail: (error: Error) => void }>()
            const holder = globalThis as unknown as Record<string, unknown>
            holder[key] = { call: (name: string, context: any) => new Promise((finish, fail) => void calls.set(name, { context, finish, fail })) }
            yield* writeText(
              path.join(directory, ".opencode", "tool", "late.ts"),
              `const late = globalThis[${JSON.stringify(key)}]
export const call = { description: "late", args: { name: { type: "string" } }, async execute(args, context) { return late.call(args.name, context) } }`,
            )
            const { llm } = yield* useServerConfig(twoModelCfg)
            const step = reply().tool("late_call", { name: "first" }).tool("late_call", { name: "second" })
            yield* llm.push((unwritten ? step.pendingTool("late_call", { name: "third" }) : step).hang())
            const prompt = yield* SessionPrompt.Service
            const chat = yield* (yield* Session.Service).create({ title: "Pinned", permission: allowAll })
            const turn = yield* prompt.prompt(queuedPrompt(chat.id, MessageID.ascending(), "do the work")).pipe(Effect.forkChild)
            const held = (name: string) => pollWithTimeout(Effect.sync(() => calls.get(name)), `${name} never ran`, "10 seconds")
            const one = yield* held("first")
            const two = yield* held("second")
            const at = (call: typeof one, when: string, end: () => void) =>
              when !== "later" &&
              call.context.abort.addEventListener("abort", () => (when === "abort" ? end() : setTimeout(end, parseInt(when))))
            at(one, first, () => one.fail(new Error("stopped")))
            at(two, second, () => two.finish("done"))
            const began = performance.now()
            yield* prompt.cancel(chat.id, { requester: "tui", endsTurn: true })
            yield* awaitWithTimeout(Fiber.join(turn), "the turn did not end", "10 seconds")
            const took = Math.round(performance.now() - began)
            const wait = (ms: number) => Effect.promise(async () => { if (ms) return void (await new Promise((resolve) => setTimeout(resolve, ms))); for (let i = 0; i < 50; i++) await new Promise((resolve) => setImmediate(resolve)) })
            if (first === "later") one.fail(new Error("stopped"))
            yield* wait(before)
            if (second === "later") two.finish("done")
            yield* wait(after)
            console.log(`VARIANT listener ${listen} before ${before} after ${after}: first ${first}, second ${second}, ${unwritten ? "third unwritten" : "all written"}: ended after ${took}ms, uncaught ${uncaught.length} ${uncaught.join(" | ")}`)
          }),
        { git: true },
        30_000,
      )
  }
})
T
run() { echo "== $1"; (cd packages/opencode && GITHUB_ACTIONS=false bun test --timeout 60000 ./test/session/prompt.test.ts -t "late variants") > "$OUT/$1.log" 2>&1; echo "exit $?"; grep -E '^VARIANT|\(fail\)|^error|^ *[0-9]+ (pass|fail|error)' "$OUT/$1.log" | sort | uniq -c; }
git show HEAD~3:$src > $src; run without-1; run without-2; i=0; for n in "listener false, 150 ms before, 150" "listener false, 0 ms before, 0" "listener true, 0 ms before, 0"; do i=$((i+1)); (cd packages/opencode && GITHUB_ACTIONS=false bun test --timeout 60000 ./test/session/prompt.test.ts -t "$n") > "$OUT/alone-$i.log" 2>&1; echo "alone: $n: exit $?"; done
cp "$OUT/llm.fixed.ts" $src; run with
exit 0
