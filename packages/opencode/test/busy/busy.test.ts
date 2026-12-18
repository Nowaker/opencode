import { describe, expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { Effect } from "effect"
import { Busy } from "@/busy"

const session = () => `ses_busy_${Math.random().toString(36).slice(2)}`

describe("Busy", () => {
  test("a session's stage is the path to its newest innermost open work", () => {
    const id = session()
    const turn = Busy.enter("session.turn", { session: id, root: true })
    const step = Busy.enter("session.step", { parent: turn, detail: "1" })
    const snapshot = Busy.enter("snapshot.track", { parent: step, background: true })
    const request = Busy.enter("llm.request", { parent: step, detail: "test/model" })
    const wait = Busy.enter("llm.wait", { parent: request })

    const stage = Busy.stage(id)
    expect(stage?.path.map((node) => node.name)).toEqual(["session.turn", "session.step", "llm.request", "llm.wait"])
    expect(stage?.path[1].detail).toBe("1")
    expect(stage?.also?.map((node) => node.name)).toEqual(["snapshot.track"])

    Busy.exit(wait)
    expect(Busy.stage(id)?.path.at(-1)?.name).toBe("llm.request")
    Busy.exit(request)
    Busy.exit(snapshot)
    Busy.exit(step)
    Busy.exit(turn)
    expect(Busy.stage(id)).toBeUndefined()
    expect(Busy.snapshot().open.some((span) => span.session === id)).toBe(false)
  })

  test("closing a span closes the child it focused, and a swap replaces the previous phase", () => {
    const id = session()
    const turn = Busy.enter("session.turn", { session: id, root: true })
    let step = Busy.swap(undefined, "session.step", { parent: turn, detail: "1" })
    Busy.focus(turn, step)
    step = Busy.swap(step, "session.step", { parent: turn, detail: "2" })
    Busy.focus(turn, step)
    expect(Busy.stage(id)?.path.map((node) => node.detail ?? node.name)).toEqual(["session.turn", "2"])
    Busy.exit(turn, "interrupt")
    expect(step.closed).toBe(true)
    const recent = Busy.snapshot().recent.filter((span) => span.session === id)
    expect(recent.map((span) => [span.name, span.detail, span.outcome])).toEqual([
      ["session.step", "1", "ok"],
      ["session.step", "2", "interrupt"],
      ["session.turn", undefined, "interrupt"],
    ])
  })

  test("track nests under the current span's focus and records the outcome", async () => {
    const id = session()
    const turn = Busy.enter("session.turn", { session: id, root: true })
    const step = Busy.enter("session.step", { parent: turn })
    Busy.focus(turn, step)
    const seen = await Effect.runPromise(
      Effect.gen(function* () {
        const span = yield* Busy.Current
        return Busy.stage(id)?.path.map((node) => node.name).concat(span?.name ?? "")
      }).pipe(Busy.track("session.history"), Effect.provideService(Busy.Current, turn)),
    )
    expect(seen).toEqual(["session.turn", "session.step", "session.history", "session.history"])
    await Effect.runPromiseExit(Effect.fail("boom").pipe(Busy.track("plugin.hook"), Effect.provideService(Busy.Current, step)))
    const last = Busy.snapshot().recent.at(-1)
    expect([last?.name, last?.outcome, last?.parent]).toEqual(["plugin.hook", "error", step.id])
    Busy.exit(turn)
  })

  test("within closes the span when promise work settles and passes other results through", async () => {
    const id = session()
    const parent = Busy.enter("llm.request", { session: id, root: true })
    let release = () => {}
    const pending = Busy.within("tool.run", { parent, detail: "glob" }, () => new Promise<string>((resolve) => (release = () => resolve("ok"))))
    expect(Busy.stage(id)?.path.map((node) => node.name)).toEqual(["llm.request", "tool.run"])
    release()
    expect(await pending).toBe("ok")
    expect(Busy.stage(id)?.path.map((node) => node.name)).toEqual(["llm.request"])
    const iterable = { [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }) }) }
    expect(Busy.within("tool.run", { parent }, () => iterable)).toBe(iterable)
    expect(() => Busy.within("tool.run", { parent }, () => { throw new Error("sync") })).toThrow("sync")
    expect(Busy.snapshot().recent.at(-1)?.outcome).toBe("error")
    Busy.exit(parent)
  })

  test("work without a parent joins its session's newest open work", () => {
    const id = session()
    const turn = Busy.enter("session.turn", { session: id, root: true })
    const tool = Busy.enter("tool.run", { parent: turn, detail: "bash" })
    const ask = Busy.enter("permission.wait", { session: id, detail: "bash" })
    expect(ask.parent).toBe(tool)
    Busy.exit(ask)
    Busy.exit(turn)
  })

  test("listeners hear which sessions changed, quiet work excepted", async () => {
    const quietID = session()
    const id = session()
    const heard: string[] = []
    let notified = () => {}
    const flushed = new Promise<void>((resolve) => (notified = resolve))
    const stop = Busy.listen((sessions) => {
      heard.push(...sessions)
      if (sessions.has(id)) notified()
    })
    Busy.exit(Busy.enter("plugin.event", { session: quietID, quiet: true }))
    const span = Busy.enter("session.turn", { session: id, root: true })
    await flushed
    expect(heard).toContain(id)
    expect(heard).not.toContain(quietID)
    Busy.exit(span)
    stop()
  })

  test("finished work of a millisecond or more goes to the process's log; instant work does not", async () => {
    const id = session()
    const turn = Busy.enter("session.turn", { session: id, root: true })
    Busy.exit(Busy.enter("plugin.hook", { parent: turn, detail: "chat.params · instant" }))
    const hook = Busy.enter("plugin.hook", { parent: turn, detail: "experimental.chat.messages.transform · slow" })
    await new Promise((resolve) => setTimeout(resolve, 5))
    Busy.exit(hook)
    Busy.exit(turn)
    const log = Busy.stateFile().log
    const lines = await new Promise<string[]>((resolve, reject) => {
      const deadline = Date.now() + 5_000
      const poll = () => {
        const found = existsSync(log)
          ? readFileSync(log, "utf8").split("\n").filter((line) => line.includes(id))
          : []
        if (found.some((line) => line.includes("session.turn"))) return resolve(found)
        if (Date.now() > deadline) return reject(new Error("the log never got the turn"))
        setTimeout(poll, 50)
      }
      poll()
    })
    const records = lines.map((line) => JSON.parse(line) as Busy.Finished)
    expect(records.map((record) => [record.name, record.detail])).toEqual([
      ["plugin.hook", "experimental.chat.messages.transform · slow"],
      ["session.turn", undefined],
    ])
    expect(records[0].end - records[0].start).toBeGreaterThanOrEqual(1)
    expect(records[0].parent).toBe(records[1].id)
  })
})
