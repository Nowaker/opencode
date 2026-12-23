import { expect } from "bun:test"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { AppProcess } from "@opencode-ai/core/process"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { Deferred, Effect, Layer } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process"
import path from "path"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { SessionPrompt } from "@/session/prompt"
import { SessionRevert } from "@/session/revert"
import { Session } from "@/session/session"
import { Snapshot } from "@/snapshot"
import { provideTmpdirServer } from "../fixture/fixture"
import { testEffect } from "../lib/effect"
import { reply, TestLLMServer } from "../lib/llm-server"
import { testProviderConfig } from "../lib/test-provider"

/*
 * A step asks for a tree twice: when it starts and when it ends, so request 2n is step n's end and 2n + 1 the start
 * of the step after it. `between` runs an edit after step n's end tree is read and before the next start tree is,
 * and holds step n's patch until that start tree is read, which is the order the store gives them under load.
 */
const run: {
  request: number
  scans: number
  checks: number
  done: Map<number, Deferred.Deferred<void>>
  between: Map<number, Effect.Effect<void>>
  fail: Set<number>
} = { request: 0, scans: 0, checks: 0, done: new Map(), between: new Map(), fail: new Set() }

const reset = Effect.sync(() => {
  run.request = 0
  run.scans = 0
  run.checks = 0
  run.done.clear()
  run.between.clear()
  run.fail.clear()
})

const done = (request: number) => {
  const existing = run.done.get(request)
  if (existing) return existing
  const next = Deferred.makeUnsafe<void>()
  run.done.set(request, next)
  return next
}

const flags = RuntimeFlags.layer({ pure: true, disableDefaultPlugins: true, experimentalEventSystem: true })
const spawner = Layer.effect(
  ChildProcessSpawner.ChildProcessSpawner,
  Effect.map(ChildProcessSpawner.ChildProcessSpawner, (real) =>
    ChildProcessSpawner.make((command) => {
      if (ChildProcess.isStandardCommand(command) && command.args.includes("--work-tree")) {
        if (command.args.includes("diff-files")) run.scans++
        if (command.args.includes("diff-index")) run.checks++
      }
      return real.spawn(command)
    }),
  ),
).pipe(Layer.provide(LayerNode.compile(CrossSpawnSpawner.node)))
const processLayer = LayerNode.compile(AppProcess.node, [[CrossSpawnSpawner.node, spawner]])
const snapshot = Layer.effect(
  Snapshot.Service,
  Effect.gen(function* () {
    const real = yield* Snapshot.Service
    return Snapshot.Service.of({
      ...real,
      track: (...args) =>
        Effect.gen(function* () {
          const request = ++run.request
          const edit = run.between.get(request - 1)
          if (edit) yield* Deferred.await(done(request - 1)).pipe(Effect.andThen(edit))
          const tree = run.fail.has(request) ? "" : yield* real.track(...args)
          yield* Deferred.succeed(done(request), undefined)
          return tree
        }),
      patch: (...args) =>
        Effect.gen(function* () {
          const ended = run.request - (run.request % 2)
          if (run.between.has(ended)) yield* Deferred.await(done(ended + 1))
          return yield* real.patch(...args)
        }),
    })
  }),
).pipe(
  Layer.provide(
    AppNodeBuilder.build(Snapshot.node, [
      [RuntimeFlags.node, flags],
      [AppProcess.node, processLayer],
    ]),
  ),
)

const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([
      SessionPrompt.node,
      SessionRevert.node,
      Session.node,
      SessionProjector.node,
      CrossSpawnSpawner.node,
      LayerNode.make({ service: TestLLMServer, layer: TestLLMServer.layer, deps: [] }),
    ]),
    [
      [RuntimeFlags.node, flags],
      [Snapshot.node, snapshot],
    ],
  ),
)

const config = (url: string) => ({ ...testProviderConfig(url), model: "test/test-model", shell: "bash" })

type Fixture = {
  readonly file: (name: string) => string
  readonly write: (name: string, text: string) => Effect.Effect<void>
  readonly read: (name: string) => Effect.Effect<string | undefined>
  /** One turn whose steps each run one tool, ended by a step that only answers. Returns its assistant messages. */
  readonly turn: (
    ...steps: Array<string | { readonly read: string }>
  ) => Effect.Effect<SessionV1.WithParts[]>
  readonly shell: (command: string) => Effect.Effect<void>
  readonly undoTurn: Effect.Effect<void>
  readonly undoFrom: (step: SessionV1.WithParts | undefined) => Effect.Effect<void>
}

const scenario = (check: (fixture: Fixture) => Effect.Effect<void, unknown>) =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ dir, llm }) {
      yield* reset
      const sessions = yield* Session.Service
      const prompt = yield* SessionPrompt.Service
      const revert = yield* SessionRevert.Service
      const session = yield* sessions.create({
        title: "Step snapshots",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      const messages = sessions.messages({ sessionID: session.id }).pipe(Effect.orDie)
      const file = (name: string) => path.join(dir, name)
      yield* check({
        file,
        write: (name, text) => Effect.promise(() => Bun.write(file(name), text)).pipe(Effect.asVoid),
        read: (name) =>
          Effect.promise(async () => ((await Bun.file(file(name)).exists()) ? await Bun.file(file(name)).text() : undefined)),
        turn: (...steps) =>
          Effect.gen(function* () {
            const before = new Set((yield* messages).map((message) => message.info.id))
            for (const step of steps)
              yield* llm.push(
                typeof step === "string"
                  ? reply().tool("bash", { command: step, workdir: dir })
                  : reply().tool("read", { filePath: file(step.read) }),
              )
            yield* llm.text("done")
            yield* prompt.prompt({ sessionID: session.id, agent: "build", parts: [{ type: "text", text: "go" }] })
            return (yield* messages).filter(
              (message) => message.info.role === "assistant" && !before.has(message.info.id),
            )
          }).pipe(Effect.orDie),
        shell: (command) =>
          prompt.shell({ sessionID: session.id, agent: "build", command }).pipe(Effect.orDie, Effect.asVoid),
        undoTurn: Effect.gen(function* () {
          const user = (yield* messages).findLast((message) => message.info.role === "user")
          if (!user) throw new Error("no prompt to undo")
          yield* revert.revert({ sessionID: session.id, messageID: user.info.id })
        }).pipe(Effect.orDie),
        undoFrom: (step) =>
          Effect.gen(function* () {
            if (!step) throw new Error("no such step")
            yield* revert.revert({ sessionID: session.id, messageID: step.info.id, exact: true })
          }).pipe(Effect.orDie),
      })
    }),
    { git: true, config },
  )

const hash = (message: SessionV1.WithParts | undefined, type: "step-start" | "step-finish") =>
  message?.parts.flatMap((part) => (part.type === type ? [part.snapshot] : []))[0]
const changed = (message: SessionV1.WithParts | undefined) =>
  message?.parts.flatMap((part) => (part.type === "patch" ? part.files : [])).toSorted()

it.live(
  "a turn scans the worktree once, and once more for each step that changed it",
  () =>
    scenario((fixture) =>
      Effect.gen(function* () {
        yield* fixture.write("a.txt", "one\n")
        const steps = yield* fixture.turn("echo two >> a.txt", { read: "a.txt" }, "echo b > b.txt")

        expect(steps).toHaveLength(4)
        expect(steps.map(changed)).toEqual([[fixture.file("a.txt")], [], [fixture.file("b.txt")], []])
        for (const [index, step] of steps.slice(1).entries())
          expect(hash(step, "step-start")).toBe(hash(steps[index], "step-finish"))
        // Start; end of the first and the third step. Every other tree is confirmed by the cheaper check.
        expect({ scans: run.scans, checks: run.checks }).toEqual({ scans: 3, checks: 6 })

        yield* fixture.undoTurn
        expect(yield* fixture.read("a.txt")).toBe("one\n")
        expect(yield* fixture.read("b.txt")).toBeUndefined()
      }),
    ),
  30_000,
)

for (const [name, original] of [
  ["changed", "ours\n"],
  ["created", undefined],
] as const) {
  it.live(
    `a file another session ${name} between two steps is kept when undoing from the second`,
    () =>
      scenario((fixture) =>
        Effect.gen(function* () {
          if (original) yield* fixture.write("shared.txt", original)
          run.between.set(2, fixture.write("shared.txt", "theirs\n"))
          const steps = yield* fixture.turn("echo mine > own.txt", "echo ours again >> shared.txt")
          expect(yield* fixture.read("shared.txt")).toBe("theirs\nours again\n")

          yield* fixture.undoFrom(steps[1])
          expect(yield* fixture.read("shared.txt")).toBe("theirs\n")
          expect(yield* fixture.read("own.txt")).toBe("mine\n")
        }),
      ),
    30_000,
  )
}

it.live(
  "a change between two steps is in the earlier step's patch, so undoing the turn covers it",
  () =>
    scenario((fixture) =>
      Effect.gen(function* () {
        yield* fixture.write("late.txt", "before\n")
        run.between.set(2, fixture.write("late.txt", "after\n"))
        const steps = yield* fixture.turn("echo mine > own.txt", "echo more > more.txt")
        expect(changed(steps[0])).toEqual([fixture.file("late.txt"), fixture.file("own.txt")])
        expect(changed(steps[1])).toEqual([fixture.file("more.txt")])

        yield* fixture.undoTurn
        expect(yield* fixture.read("late.txt")).toBe("before\n")
      }),
    ),
  30_000,
)

for (const [name, edit] of Object.entries<(fixture: Fixture) => Effect.Effect<void>>({
  "another session": (fixture) => fixture.write("shared.txt", "theirs\n"),
  "a ! command": (fixture) => fixture.shell("echo theirs > shared.txt"),
})) {
  it.live(
    `an edit ${name} finished between two turns survives undoing the second turn`,
    () =>
      scenario((fixture) =>
        Effect.gen(function* () {
          yield* fixture.write("shared.txt", "ours\n")
          yield* fixture.turn("echo first >> shared.txt")
          yield* edit(fixture)
          yield* fixture.turn("echo second >> shared.txt")
          expect(yield* fixture.read("shared.txt")).toBe("theirs\nsecond\n")

          yield* fixture.undoTurn
          expect(yield* fixture.read("shared.txt")).toBe("theirs\n")
        }),
      ),
    30_000,
  )
}

it.live(
  "a turn after an undo starts from the files the undo left",
  () =>
    scenario((fixture) =>
      Effect.gen(function* () {
        yield* fixture.write("a.txt", "one\n")
        yield* fixture.turn("echo two >> a.txt")
        yield* fixture.undoTurn
        yield* fixture.turn("echo three >> a.txt")
        expect(yield* fixture.read("a.txt")).toBe("one\nthree\n")

        yield* fixture.undoTurn
        expect(yield* fixture.read("a.txt")).toBe("one\n")
      }),
    ),
  30_000,
)

it.live(
  "a failed end scan stays with its step: the next one starts from a scan of its own and can be undone",
  () =>
    scenario((fixture) =>
      Effect.gen(function* () {
        yield* fixture.write("a.txt", "one\n")
        run.fail.add(2)
        const steps = yield* fixture.turn("echo two >> a.txt", "echo three >> a.txt")
        expect(yield* fixture.read("a.txt")).toBe("one\ntwo\nthree\n")
        expect(hash(steps[0], "step-finish")).toBeUndefined()
        expect(hash(steps[1], "step-start")).toBeTruthy()
        expect(steps.slice(0, 2).map(changed)).toEqual([[fixture.file("a.txt")], [fixture.file("a.txt")]])

        yield* fixture.undoFrom(steps[1])
        expect(yield* fixture.read("a.txt")).toBe("one\ntwo\n")
        yield* fixture.undoTurn
        expect(yield* fixture.read("a.txt")).toBe("one\n")
      }),
    ),
  30_000,
)
