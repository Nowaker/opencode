import { describe, expect, spyOn } from "bun:test"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { ModelV2 } from "@opencode-ai/core/model"
import { Npm } from "@opencode-ai/core/npm"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { BackgroundActivityEvent } from "@opencode-ai/schema/background-activity"
import { SessionStatusEvent } from "@opencode-ai/schema/session-status-event"
import { ShellBackgroundEvent } from "@opencode-ai/schema/shell-background-event"
import { Effect, Layer } from "effect"
import { mkdir, rm } from "fs/promises"
import path from "path"
import { pathToFileURL } from "url"
import { Account } from "../../src/account/account"
import { Auth } from "../../src/auth"
import { BackgroundActivity } from "../../src/background/activity"
import { BackgroundJob } from "../../src/background/job"
import { RuntimeFlags } from "../../src/effect/runtime-flags"
import { EventV2Bridge } from "../../src/event-v2-bridge"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { SessionPrompt } from "../../src/session/prompt"
import { SessionRunState } from "../../src/session/run-state"
import { MessageID, PartID, SessionID } from "../../src/session/schema"
import { Session } from "../../src/session/session"
import { ToolBackground } from "../../src/tool/background"
import { ShellJobRecord } from "../../src/tool/shell/job-record"
import { AccountTest } from "../fake/account"
import { AuthTest } from "../fake/auth"
import { NpmTest } from "../fake/npm"
import { TestInstance } from "../fixture/fixture"
import { pollWithTimeout, testEffect } from "../lib/effect"

// What sending now answers; the turn itself is SessionPrompt's own business.
const sent: (MessageID | undefined)[] = []
let refusal: "empty" | "paused" | undefined
const sendNow = Layer.mock(SessionPrompt.Service)({
  sendNow: (sessionID, messageID) =>
    Effect.suspend(() => {
      sent.push(messageID)
      if (refusal) return Effect.fail(new SessionPrompt.SendNowRefusedError({ sessionID, reason: refusal }))
      return Effect.succeed([])
    }),
})

// The run each subagent's session is in.
const runs = new Map<string, string>()
const runState = Layer.mock(SessionRunState.Service)({ current: (id) => Effect.sync(() => runs.get(id)) })
const named = (ids: readonly string[]) => new Map(ids.map((id) => [id, undefined]))

const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([
      BackgroundActivity.node,
      BackgroundJob.node,
      CrossSpawnSpawner.node,
      EventV2Bridge.node,
      Session.node,
      SessionProjector.node,
    ]),
    [
      [SessionPrompt.node, sendNow],
      [SessionRunState.node, runState],
      [Auth.node, AuthTest.empty],
      [Account.node, AccountTest.empty],
      [Npm.node, NpmTest.noop],
      [RuntimeFlags.node, RuntimeFlags.layer({ disableDefaultPlugins: true })],
    ],
  ),
)

const sessionID = SessionID.make("ses_activity")
const other = SessionID.make("ses_other")

const withPlugin = <A, E, R>(source: string, self: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const test = yield* TestInstance
    const file = path.join(test.directory, "plugin.ts")
    yield* Effect.promise(async () => {
      await Bun.write(file, source)
      await Bun.write(path.join(test.directory, "opencode.json"), JSON.stringify({ plugin: [pathToFileURL(file).href] }))
    })
    return yield* self
  })

const startShell = Effect.fnUntraced(function* (id: string, input: { parent: SessionID; background: boolean }) {
  const jobs = yield* BackgroundJob.Service
  return yield* jobs.start({
    id,
    type: "bash",
    title: `sleep ${id}`,
    metadata: { parentSessionId: input.parent, ...(input.background ? { background: true } : {}) },
    run: Effect.never,
  })
})

const owner = `export default { id: "owner", async server() {
  const task = { id: "bg_1", tool: "task", title: "Explore", startedAt: 5, status: "running", wake: "queue" }
  return {
    "background.list": async (input, output) => {
      for (const item of output.items) if (item.tool === "bash") item.wake = "turn"
      if (input.sessionID === "ses_activity") output.items.push({ ...task }, { id: "broken" })
    },
    "background.wake": async (input, output) => {
      if (input.id === "bg_late") { output.wake = "turn"; output.late = true }
      if (input.id !== task.id) return
      task.wake = input.wake
      output.wake = task.wake
    },
  }
} }`

const stopping = `export default { id: "owner", async server() {
  const item = (id, tool, more) => ({ id, tool, title: "The " + id, startedAt: 5, status: "running", wake: "turn", ...more })
  let items = [
    item("mon_1", "monitor"),
    item("bg_queued", "task"),
    item("bg_known", "task", { childSessionID: "ses_child" }),
    item("bg_paused", "task", { status: "paused", childSessionID: "ses_paused" }),
    item("bg_done", "task", { status: "completed", endedAt: 6 }),
    item("mon_mute", "monitor"),
    item("mon_ending", "monitor"),
  ]
  const drop = (id) => { items = items.filter((item) => item.id !== id) }
  return {
    "background.list": async (_, output) => { output.items.push(...items) },
    "background.stop": async (input, output) => {
      if (input.sessionID !== "ses_activity") return
      if (input.id === "mon_1") { drop(input.id); output.ended = true }
      if (input.id === "bg_queued") output.ended = false
      // Ends by itself just before it can be stopped.
      if (input.id === "mon_ending") drop(input.id)
    },
  }
} }`

const switching = `export default { id: "owner", async server() {
  return {
    "background.list": async (_, output) => { for (const item of output.items) item.wake = "turn" },
    "background.wake": async (input, output) => { output.wake = input.wake },
  }
} }`

// Starts a turn by default, except for a call a stop left running, and keeps what was chosen.
const choosing = `export default { id: "owner", async server() {
  const chosen = new Map()
  return {
    "background.list": async (input, output) => {
      for (const item of output.items) item.wake = chosen.get(item.id) ?? (input.leftByStop.includes(item.id) ? "queue" : "turn")
    },
    "background.wake": async (input, output) => { chosen.set(input.id, input.wake); output.wake = input.wake },
  }
} }`

const startMoved = Effect.fnUntraced(function* (id: string, parent: SessionID) {
  const jobs = yield* BackgroundJob.Service
  ToolBackground.noteMoved(id, parent, undefined)
  yield* Effect.addFinalizer(() => Effect.sync(() => ToolBackground.noteEnded(id)))
  return yield* jobs.start({
    id,
    type: ToolBackground.JOB_TYPE,
    title: "webfetch https://example.com",
    metadata: { background: true, parentSessionId: parent, tool: "webfetch", command: '{"url":"https://example.com","format":"text"}', title: "https://example.com", startedAt: 5_000 },
    run: Effect.never,
  })
})

// What a command that may outlive its opencode leaves on disk.
const recorded = (id: string) =>
  Effect.acquireRelease(
    Effect.sync(() =>
      ShellJobRecord.create({
        id,
        sessionID,
        messageID: "msg_1",
        callID: "call_1",
        command: "make",
        directory: "/",
        startedAt: 5_000,
        timeoutMs: null,
        notify: [],
      }),
    ),
    (record) => Effect.sync(record.remove),
  )

/** The sessions viewers are told to list again, in order. */
const toldViewers = Effect.gen(function* () {
  const events = yield* EventV2Bridge.Service
  const told: string[] = []
  const unsubscribe = yield* events.listen((event) =>
    Effect.sync(() => {
      if (event.type !== BackgroundActivityEvent.Changed.type) return
      told.push((event.data as { sessionID: string }).sessionID)
    }),
  )
  yield* Effect.addFinalizer(() => unsubscribe)
  return {
    told,
    count: (count: number) =>
      pollWithTimeout(
        Effect.sync(() => (told.length >= count ? true : undefined)),
        `viewers were not told ${count} times`,
      ),
  }
})

const model = { providerID: ProviderV2.ID.make("test"), modelID: ModelV2.ID.make("model") }

// A session holding a prompt and one result after it, as `item.json` names it; `read` adds the step that read the
// result, `older` one that began as late and answers the prompt.
const stored = Effect.fnUntraced(function* (wake: "turn" | "queue") {
  const sessions = yield* Session.Service
  const session = yield* sessions.create({ title: "stored result" })
  const prompt = yield* sessions.updateMessage({
    id: MessageID.ascending(),
    sessionID: session.id,
    role: "user",
    agent: "build",
    model,
    time: { created: Date.now() - 1 },
  })
  const result = yield* sessions.updateMessage({
    id: MessageID.ascending(),
    sessionID: session.id,
    role: "user",
    agent: "build",
    model,
    ...(wake === "queue" ? { noReply: true as const } : {}),
    time: { created: Date.now() },
  })
  const test = yield* TestInstance
  yield* Effect.promise(() =>
    Bun.write(
      path.join(test.directory, "item.json"),
      JSON.stringify({
        id: "bg_1",
        tool: "task",
        title: "Explore",
        startedAt: 5,
        endedAt: 9,
        status: "completed",
        wake,
        wakeFixed: true,
        resultMessageID: result.id,
      }),
    ),
  )
  const step = (parentID: MessageID) =>
    sessions.updateMessage({
      id: MessageID.ascending(),
      sessionID: session.id,
      parentID,
      role: "assistant",
      agent: "build",
      mode: "build",
      ...model,
      path: { cwd: test.directory, root: test.directory },
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: Date.now() },
    })
  return { sessionID: session.id, resultID: result.id, read: step(result.id), older: step(prompt.id) }
})

const storing = `import { readFile } from "node:fs/promises"
export default { id: "storing", async server({ directory }) { return {
  "background.list": async (_, output) => { output.items.push(JSON.parse(await readFile(directory + "/item.json", "utf8"))) },
  "background.wake": async () => { throw new Error("a stored result is not its owner's to switch") },
} } }`

describe("background activity", () => {
  it.instance("an ended item stays until the model has read its result", () =>
    withPlugin(
      storing,
      Effect.gen(function* () {
        const activity = yield* BackgroundActivity.Service
        const { sessionID, read } = yield* stored("queue")

        expect(yield* activity.list(sessionID)).toMatchObject([{ id: "bg_1", wake: "queue" }])
        yield* read
        expect(yield* activity.list(sessionID)).toEqual([])
      }),
    ),
  )

  it.instance("viewers are told once when a step begins that may have read a result, when it finishes, and when it is undone", () =>
    withPlugin(
      storing,
      Effect.gen(function* () {
        const activity = yield* BackgroundActivity.Service
        const sessions = yield* Session.Service
        const { sessionID, read } = yield* stored("queue")
        expect(yield* activity.list(sessionID)).toHaveLength(1)
        const viewers = yield* toldViewers

        const step = yield* read
        yield* sessions.updateMessage({ ...step, cost: 1 })
        yield* sessions.updateMessage({ ...step, finish: "stop" })
        yield* viewers.count(2)
        expect(yield* activity.list(sessionID)).toEqual([])

        // Nothing waits any more, so another step tells nobody. The undo does.
        yield* sessions.updateMessage({ ...step, id: MessageID.ascending() })
        yield* sessions.removeMessage({ sessionID, messageID: step.id })
        yield* viewers.count(3)
        expect(viewers.told).toEqual([sessionID, sessionID, sessionID])
      }),
    ),
  )

  it.instance("a step of a session whose results nobody waits for tells no viewer, and the start and end of a command do", () =>
    Effect.gen(function* () {
      const events = yield* EventV2Bridge.Service
      const { read } = yield* stored("queue")
      const viewers = yield* toldViewers
      yield* read
      const command = { sessionID, id: "bash_1", command: "make", outputPath: "/out" }
      yield* events.publish(ShellBackgroundEvent.Started, {
        ...command,
        messageID: "msg_1",
        callID: "call_1",
        reason: "requested",
        timeoutMs: null,
      })
      yield* events.publish(ShellBackgroundEvent.Exited, { ...command, status: "completed", durationMs: 1, output: "" })
      yield* viewers.count(2)
      expect(viewers.told).toEqual([sessionID, sessionID])
    }),
  )

  it.instance("a result whose reading step was undone is listed again", () =>
    withPlugin(
      storing,
      Effect.gen(function* () {
        const activity = yield* BackgroundActivity.Service
        const sessions = yield* Session.Service
        const { sessionID, read } = yield* stored("queue")
        const step = yield* read
        expect(yield* activity.list(sessionID)).toEqual([])
        yield* sessions.removeMessage({ sessionID, messageID: step.id })
        expect(yield* activity.list(sessionID)).toMatchObject([{ id: "bg_1", wake: "queue" }])
      }),
    ),
  )

  it.instance("a summary that failed has read nothing", () =>
    withPlugin(
      storing,
      Effect.gen(function* () {
        const activity = yield* BackgroundActivity.Service
        const sessions = yield* Session.Service
        const { sessionID, older } = yield* stored("queue")
        const step = yield* older
        yield* sessions.updateMessage({ ...step, summary: true, finish: "stop" })
        expect(yield* activity.list(sessionID)).toEqual([])
        yield* sessions.removeMessage({ sessionID, messageID: step.id })
        yield* sessions.updateMessage({ ...step, id: MessageID.ascending(), summary: true })
        expect(yield* activity.list(sessionID)).toMatchObject([{ id: "bg_1", wake: "queue" }])
      }),
    ),
  )

  it.instance("a shell command a person ran has read nothing", () =>
    withPlugin(
      storing,
      Effect.gen(function* () {
        const activity = yield* BackgroundActivity.Service
        const sessions = yield* Session.Service
        const { sessionID, read } = yield* stored("queue")
        const step = yield* read
        yield* sessions.updatePart({
          id: PartID.ascending(),
          messageID: step.id,
          sessionID,
          type: "tool",
          tool: "bash",
          callID: "call_1",
          state: { status: "running", input: { command: "ls" }, time: { start: 1 } },
        })
        expect(yield* activity.list(sessionID)).toMatchObject([{ id: "bg_1", wake: "queue" }])
      }),
    ),
  )

  it.instance("switching a stored result to start a turn sends it now", () =>
    withPlugin(
      storing,
      Effect.gen(function* () {
        const activity = yield* BackgroundActivity.Service
        const { sessionID, resultID } = yield* stored("queue")
        sent.length = 0
        refusal = undefined
        expect(yield* activity.setWake({ sessionID, id: "bg_1", wake: "turn" })).toEqual({ wake: "turn", late: false })
        expect(sent).toEqual([resultID])
      }),
    ),
  )

  it.instance("a stored result a turn is already reading is too late to switch", () =>
    withPlugin(
      storing,
      Effect.gen(function* () {
        const activity = yield* BackgroundActivity.Service
        const { sessionID } = yield* stored("queue")
        refusal = "empty"
        expect(yield* activity.setWake({ sessionID, id: "bg_1", wake: "turn" })).toEqual({ wake: "turn", late: true })
      }),
    ),
  )

  it.instance("a step that began later but answers an older prompt has not read the result", () =>
    withPlugin(
      storing,
      Effect.gen(function* () {
        const activity = yield* BackgroundActivity.Service
        const { sessionID, older } = yield* stored("queue")
        yield* older
        expect(yield* activity.list(sessionID)).toMatchObject([{ id: "bg_1", wake: "queue" }])
      }),
    ),
  )

  it.instance("a fixed choice is answered too late without asking the owner, unless it is a queued result in the session", () =>
    withPlugin(
      storing,
      Effect.gen(function* () {
        const activity = yield* BackgroundActivity.Service
        const test = yield* TestInstance
        const { sessionID } = yield* stored("queue")
        expect((yield* activity.list(sessionID))[0]).not.toHaveProperty("wakeFixed", true)

        const file = Bun.file(path.join(test.directory, "item.json"))
        const { resultMessageID: _stored, ...offered } = yield* Effect.promise(() => file.json())
        yield* Effect.promise(() => Bun.write(file, JSON.stringify(offered)))
        expect(yield* activity.list(sessionID)).toMatchObject([{ id: "bg_1", wake: "queue", wakeFixed: true }])
        expect(yield* activity.setWake({ sessionID, id: "bg_1", wake: "turn" })).toEqual({ wake: "queue", late: true })
        expect(yield* activity.setWake({ sessionID, id: "bg_1", wake: "queue" })).toEqual({ wake: "queue", late: false })
      }),
    ),
  )

  it.instance("a paused session refuses to start the turn", () =>
    withPlugin(
      storing,
      Effect.gen(function* () {
        const activity = yield* BackgroundActivity.Service
        const { sessionID } = yield* stored("queue")
        refusal = "paused"
        const error = yield* activity.setWake({ sessionID, id: "bg_1", wake: "turn" }).pipe(Effect.flip)
        expect(error).toMatchObject({ _tag: "SessionSendNowRefusedError", reason: "paused" })
      }),
    ),
  )

  it.instance("a result already stored to start a turn can no longer be queued", () =>
    withPlugin(
      storing,
      Effect.gen(function* () {
        const activity = yield* BackgroundActivity.Service
        const { sessionID } = yield* stored("turn")
        sent.length = 0
        expect(yield* activity.setWake({ sessionID, id: "bg_1", wake: "queue" })).toEqual({ wake: "turn", late: true })
        expect(sent).toEqual([])
      }),
    ),
  )

  it.instance("lists the session's own background commands, without a toggle when nobody delivers their result", () =>
    Effect.gen(function* () {
      const activity = yield* BackgroundActivity.Service
      const shell = yield* startShell("bash_1", { parent: sessionID, background: true })
      yield* startShell("bash_foreground", { parent: sessionID, background: false })
      yield* startShell("bash_elsewhere", { parent: other, background: true })

      expect(yield* activity.list(sessionID)).toEqual([
        { id: "bash_1", tool: "bash", title: "sleep bash_1", startedAt: shell.started_at, status: "running" },
      ])
    }),
  )

  it.instance("lists any call that moved to the background, under its tool's name and since it was made, and switches its result", () =>
    withPlugin(
      choosing,
      Effect.gen(function* () {
        const activity = yield* BackgroundActivity.Service
        yield* startMoved("job_fetch", sessionID)
        yield* startMoved("job_elsewhere", other)

        expect(yield* activity.list(sessionID)).toEqual([
          { id: "job_fetch", tool: "webfetch", title: "https://example.com", startedAt: 5_000, status: "running", wake: "turn" },
        ])
        expect(yield* activity.setWake({ sessionID, id: "job_fetch", wake: "queue" })).toEqual({ wake: "queue", late: false })
        expect(yield* activity.list(sessionID)).toMatchObject([{ id: "job_fetch", wake: "queue" }])
      }),
    ),
  )

  it.instance("lists a subagent of the engine's own task tool, whose result always starts a turn", () =>
    withPlugin(
      choosing,
      Effect.gen(function* () {
        const activity = yield* BackgroundActivity.Service
        const jobs = yield* BackgroundJob.Service
        const start = (id: string, background: boolean) =>
          jobs.start({ id, type: "task", title: "Explore", metadata: { parentSessionId: sessionID, sessionId: id, background }, run: Effect.never })
        const job = yield* start("ses_child", true)
        yield* start("ses_awaited", false)

        const item = { id: "ses_child", tool: "task", title: "Explore", childSessionID: "ses_child", startedAt: job.started_at, status: "running", wake: "turn", wakeFixed: true }
        expect(yield* activity.list(sessionID)).toEqual([item as BackgroundActivityEvent.Item])
        expect(yield* activity.setWake({ sessionID, id: "ses_child", wake: "queue" })).toEqual({ wake: "turn", late: true })
      }),
    ),
  )

  it.instance("a call a stop left running is queued from then on, unless a person switches it, and until the next turn begins", () =>
    withPlugin(
      choosing,
      Effect.gen(function* () {
        const activity = yield* BackgroundActivity.Service
        const events = yield* EventV2Bridge.Service
        const session = yield* (yield* Session.Service).create({ title: "stopped" })
        const wakes = activity.list(session.id).pipe(Effect.map((items) => items.map(({ id, wake }) => [id, wake])))
        const status = (type: "idle" | "busy") =>
          events.publish(SessionStatusEvent.Status, { sessionID: session.id, status: { type } })
        yield* startMoved("job_left", session.id)
        yield* startMoved("job_chosen", session.id)
        expect(yield* wakes).toEqual([["job_left", "turn"], ["job_chosen", "turn"]])
        const viewers = yield* toldViewers
        yield* status("busy")

        ToolBackground.stopTurn(session.id)
        yield* status("idle")
        yield* viewers.count(1)
        expect(yield* wakes).toEqual([["job_left", "queue"], ["job_chosen", "queue"]])
        yield* activity.setWake({ sessionID: session.id, id: "job_chosen", wake: "turn" })
        yield* viewers.count(2)
        expect(yield* wakes).toEqual([["job_left", "queue"], ["job_chosen", "turn"]])

        yield* status("idle")
        ToolBackground.beginTurn(session.id)
        yield* status("busy")
        yield* viewers.count(3)
        expect(yield* wakes).toEqual([["job_left", "turn"], ["job_chosen", "turn"]])
        yield* status("idle")
        yield* events.publish(BackgroundActivityEvent.Changed, { sessionID: session.id })
        expect(viewers.told).toEqual(Array(4).fill(session.id))
      }),
    ),
  )

  it.instance("a command followed again after a restart keeps its start, and its switch is stored for the next one", () =>
    withPlugin(
      switching,
      Effect.gen(function* () {
        const activity = yield* BackgroundActivity.Service
        const record = yield* recorded("bash_followed")
        record.update({ state: "background" })
        yield* startShell("bash_followed", { parent: sessionID, background: true })

        expect(yield* activity.list(sessionID)).toMatchObject([{ id: "bash_followed", startedAt: 5_000 }])
        yield* activity.setWake({ sessionID, id: "bash_followed", wake: "queue" })
        expect(record.read()?.wake).toBe("queue")

        record.update({ state: "stopping", stopReason: "timeout" })
        expect(yield* activity.list(sessionID)).toMatchObject([{ id: "bash_followed", wakeFixed: true }])
      }),
    ),
  )

  it.instance("a cancelled command stays listed until nothing of it runs", () =>
    Effect.gen(function* () {
      const activity = yield* BackgroundActivity.Service
      const jobs = yield* BackgroundJob.Service
      const record = yield* recorded("bash_stopping")
      yield* startShell("bash_stopping", { parent: sessionID, background: true })
      record.update({ state: "stopping", stopReason: "cancelled" })
      yield* jobs.cancel("bash_stopping")

      expect(yield* activity.list(sessionID)).toMatchObject([{ id: "bash_stopping", status: "running", startedAt: 5_000 }])
      record.update({ state: "ended" })
      expect(yield* activity.list(sessionID)).toEqual([])
    }),
  )

  it.instance("a command whose record cannot be read is listed and switched like one without a record", () =>
    withPlugin(
      switching,
      Effect.gen(function* () {
        const activity = yield* BackgroundActivity.Service
        const record = yield* recorded("bash_unreadable")
        yield* Effect.promise(async () => {
          await rm(path.join(record.dir, "job.json"))
          await mkdir(path.join(record.dir, "job.json"))
        })
        const shell = yield* startShell("bash_unreadable", { parent: sessionID, background: true })

        expect(yield* activity.list(sessionID)).toMatchObject([{ id: "bash_unreadable", startedAt: shell.started_at }])
        expect(yield* activity.setWake({ sessionID, id: "bash_unreadable", wake: "queue" })).toEqual({ wake: "queue", late: false })
      }),
    ),
  )

  it.instance("a command that ended is no longer listed", () =>
    Effect.gen(function* () {
      const activity = yield* BackgroundActivity.Service
      const jobs = yield* BackgroundJob.Service
      yield* startShell("bash_1", { parent: sessionID, background: true })
      yield* jobs.cancel("bash_1")

      expect(yield* activity.list(sessionID)).toEqual([])
    }),
  )

  it.instance("plugins add their items and say what happens to a command's result; a malformed item is left out", () =>
    withPlugin(
      owner,
      Effect.gen(function* () {
        const activity = yield* BackgroundActivity.Service
        yield* startShell("bash_1", { parent: sessionID, background: true })

        expect(yield* activity.list(sessionID)).toMatchObject([
          { id: "bash_1", wake: "turn" },
          { id: "bg_1", tool: "task", wake: "queue" },
        ])
      }),
    ),
  )

  it.instance("a switch answers with what the owner did, and tells viewers", () =>
    withPlugin(
      owner,
      Effect.gen(function* () {
        const activity = yield* BackgroundActivity.Service
        const events = yield* EventV2Bridge.Service
        const changed: unknown[] = []
        const unsubscribe = yield* events.listen((event) =>
          Effect.sync(() => {
            if (event.type === BackgroundActivityEvent.Changed.type) changed.push(event.data)
          }),
        )
        yield* Effect.addFinalizer(() => unsubscribe)

        expect(yield* activity.setWake({ sessionID, id: "bg_1", wake: "turn" })).toEqual({ wake: "turn", late: false })
        expect((yield* activity.list(sessionID)).at(-1)).toMatchObject({ id: "bg_1", wake: "turn" })
        expect(changed).toEqual([{ sessionID }])
      }),
    ),
  )

  it.instance("a switch that came too late says so, and one nobody owns has no answer", () =>
    withPlugin(
      owner,
      Effect.gen(function* () {
        const activity = yield* BackgroundActivity.Service

        expect(yield* activity.setWake({ sessionID, id: "bg_late", wake: "queue" })).toEqual({ wake: "turn", late: true })
        expect(yield* activity.setWake({ sessionID, id: "bg_missing", wake: "queue" })).toBeUndefined()
      }),
    ),
  )

  it.instance("what plugins run is added to what still runs, each subagent once and nothing that has ended", () =>
    withPlugin(
      stopping,
      Effect.gen(function* () {
        const activity = yield* BackgroundActivity.Service
        const child = { id: "ses_child", tool: "task", command: "Pinned", leftByStop: false, childSessionID: "ses_child" }
        const also = yield* activity.running(sessionID, [child])
        expect(also.map((call) => call.id)).toEqual(["mon_1", "bg_queued", "bg_paused", "mon_mute", "mon_ending"])
        expect(also[0]).toEqual({ id: "mon_1", tool: "monitor", command: "The mon_1", leftByStop: false })
        expect(also[2]).toMatchObject({ childSessionID: "ses_paused" })
      }),
    ),
  )

  it.instance("a stop asks the plugins for what opencode does not run, and names an ID nobody knows", () =>
    withPlugin(
      stopping,
      Effect.gen(function* () {
        const activity = yield* BackgroundActivity.Service
        const ids = ["mon_1", "bg_queued", "mon_mute", "mon_ending", "bg_done", "bg_missing"]
        const stopped = yield* activity.stop(sessionID, named(ids))
        expect(stopped.map(({ id, ended, unknown }) => [id, ended, unknown])).toEqual([
          ["mon_1", true, undefined],
          ["bg_queued", false, undefined],
          // Nobody stopped it, and it still runs.
          ["mon_mute", false, undefined],
          ["mon_ending", true, undefined],
          ["bg_done", true, undefined],
          ["bg_missing", false, true],
        ])
        expect(stopped[0]).toEqual({ id: "mon_1", tool: "monitor", command: "The mon_1", leftByStop: false, ended: true })
        expect(yield* activity.stop(sessionID, new Map())).toEqual([])
      }),
    ),
  )

  it.instance("an owner that fails as it stops an item keeps the others' answers, and that item counts as still running", () =>
    withPlugin(
      `export default { id: "owner", async server() {
        const item = (id) => ({ id, tool: "monitor", title: "The " + id, startedAt: 5, status: "running", wake: "turn" })
        let items = [item("mon_fails"), item("mon_1")]
        return {
          "background.list": async (_, output) => { output.items.push(...items) },
          "background.stop": async (input, output) => {
            if (input.id !== "mon_1") throw new Error("disk full")
            items = items.filter((item) => item.id !== input.id)
            output.ended = true
          },
        }
      } }`,
      Effect.gen(function* () {
        const activity = yield* BackgroundActivity.Service
        const stopped = yield* activity.stop(sessionID, named(["mon_fails", "mon_1", "mon_unlisted"]))
        expect(stopped.map(({ id, ended, unknown }) => ({ id, ended, unknown }))).toEqual([
          { id: "mon_fails", ended: false, unknown: undefined },
          { id: "mon_1", ended: true, unknown: undefined },
          { id: "mon_unlisted", ended: false, unknown: undefined },
        ])
      }),
    ),
  )

  it.instance("a stop that names a run leaves a subagent alone that has been continued since", () =>
    withPlugin(
      `export default { id: "owner", async server() { return {
        "background.list": async (_, output) => {
          output.items.push({ id: "bg_1", tool: "task", title: "Explore", childSessionID: "ses_child", startedAt: 5, status: "running" })
        },
        "background.stop": async (input, output) => { if (input.id === "bg_1") output.ended = true },
      } } }`,
      Effect.gen(function* () {
        const activity = yield* BackgroundActivity.Service
        yield* Effect.addFinalizer(() => Effect.sync(() => runs.clear()))
        runs.set("ses_child", "first")
        expect(yield* activity.list(sessionID)).toMatchObject([{ id: "bg_1", run: "first" }])
        expect(yield* activity.running(sessionID, [])).toMatchObject([{ id: "bg_1", run: "first" }])
        runs.set("ses_child", "second")
        const [late] = yield* activity.stop(sessionID, new Map([["bg_1", "first"]]))
        expect(late).toMatchObject({ id: "bg_1", run: "second", ended: false, continued: true })
        for (const run of ["second", undefined]) {
          const [stopped] = yield* activity.stop(sessionID, new Map([["bg_1", run]]))
          expect(stopped).toMatchObject({ id: "bg_1", ended: true })
          expect(stopped).not.toHaveProperty("continued")
        }
        // Paused, or between two turns: no later run goes on, so the stop is meant for what is there.
        runs.clear()
        const [paused] = yield* activity.stop(sessionID, new Map([["bg_1", "first"]]))
        expect(paused).toMatchObject({ id: "bg_1", ended: true })
        expect(paused).not.toHaveProperty("continued")
      }),
    ),
  )

  it.instance("a stop ends a command nobody follows yet after a restart, and says so only once its shell does", () =>
    Effect.gen(function* () {
      const activity = yield* BackgroundActivity.Service
      const handle = (record: ShellJobRecord.Record, stop: string) =>
        Bun.write(
          path.join(record.dir, "handle.json"),
          JSON.stringify({ version: 2, ready: true, attach: ["true"], stop: ["sh", "-c", stop, record.dir] }),
        )
      const result = JSON.stringify({ version: 2, kind: "exit", endedAt: 6_000, stopped: true })
      const [ends, stays] = [yield* recorded("bash_ends"), yield* recorded("bash_stays")]
      yield* Effect.promise(() => handle(ends, `echo '${result}' > "$0/result.json"`))
      yield* Effect.promise(() => handle(stays, "exit 1"))
      for (const record of [ends, stays]) record.update({ state: "background", owner: null })

      const call = { tool: "bash", command: "make", leftByStop: false }
      expect(yield* activity.stop(other, named(["bash_ends"]))).toMatchObject([{ id: "bash_ends", ended: false, unknown: true }])
      expect(ends.read()?.state).toBe("background")
      expect(yield* activity.stop(sessionID, named(["bash_ends", "bash_stays", "../bash_ends"]))).toEqual([
        { ...call, id: "bash_ends", ended: true },
        { ...call, id: "bash_stays", ended: false },
        { id: "../bash_ends", tool: "", command: "", leftByStop: false, ended: false, unknown: true },
      ])
      expect(stays.read()).toMatchObject({ state: "stopping", stopReason: "cancelled" })
    }),
  )

  it.instance("an item a person is about to stop by name is told so, but not one whose later run goes on", () =>
    withPlugin(
      `const told = []
      export default { id: "owner", async server() { return {
        "background.list": async (_, output) => {
          output.items.push({ id: "bg_1", tool: "task", title: told.join(" "), childSessionID: "ses_child", startedAt: 5, status: "running" })
        },
        "background.wake": async (input) => { told.push([input.id, input.wake, input.stop].join(":")) },
      } } }`,
      Effect.gen(function* () {
        const activity = yield* BackgroundActivity.Service
        yield* Effect.addFinalizer(() => Effect.sync(() => runs.clear()))
        const told = activity.list(sessionID).pipe(Effect.map(([item]) => item.title))
        runs.set("ses_child", "second")
        yield* activity.quiet(sessionID, new Map([["bg_1", "first"]]))
        expect(yield* told).toBe("")
        yield* activity.quiet(sessionID, new Map([["bg_1", "second"], ["bash_1", undefined]]))
        expect(yield* told).toBe("bg_1:queue:true bash_1:queue:true")
      }),
    ),
  )

  it.instance("an owner that fails as it is told of a stop keeps nobody from being told, viewers included, nor the stop from going on", () =>
    withPlugin(
      `export default { id: "owner", async server() {
        const told = []
        return {
          "background.list": async (_, output) => {
            if (told.length === 0) throw new Error("disk full")
            output.items.push({ id: "told", tool: "monitor", title: told.join(), startedAt: 5, status: "running", wake: "turn" })
          },
          "background.wake": async (input) => {
            told.push(input.id)
            if (input.id === "bg_1") throw new Error("disk full")
          },
        }
      } }`,
      Effect.gen(function* () {
        const activity = yield* BackgroundActivity.Service
        const viewers = yield* toldViewers
        yield* activity.quiet(sessionID, new Map([["bg_1", "first"], ["bg_2", undefined]]))
        yield* viewers.count(1)
        expect(yield* activity.list(sessionID)).toMatchObject([{ title: "bg_1,bg_2" }])
      }),
    ),
  )

  it.instance("a viewer that cannot be told of a stop does not hold it up", () =>
    Effect.gen(function* () {
      const activity = yield* BackgroundActivity.Service
      const events = yield* EventV2Bridge.Service
      let refused = 0
      const publish = spyOn(events, "publish").mockImplementation(() =>
        Effect.suspend(() => {
          refused++
          return Effect.die(new Error("disk full"))
        }),
      )
      yield* Effect.addFinalizer(() => Effect.sync(() => publish.mockRestore()))
      yield* activity.quiet(sessionID, named(["bg_1"]))
      expect(refused).toBe(1)
    }),
  )

  it.instance("the record of a command a person stops by name keeps a choice they made, and is quiet without one", () =>
    Effect.gen(function* () {
      const activity = yield* BackgroundActivity.Service
      for (const id of ["bash_quiet", "bash_chosen"]) {
        const record = yield* recorded(id)
        record.update({ state: "background", outputPath: "/dev/null" })
        yield* startShell(id, { parent: sessionID, background: true })
      }
      expect(ShellJobRecord.setWake("bash_chosen", "turn")).toBe(true)
      yield* activity.quiet(other, named(["bash_quiet"]))
      expect(ShellJobRecord.open("bash_quiet").read()?.wake).toBeUndefined()
      yield* activity.quiet(sessionID, named(["bash_quiet", "bash_chosen", "../bash_quiet"]))
      expect(ShellJobRecord.open("bash_quiet").read()?.wake).toBe("queue")
      expect(ShellJobRecord.open("bash_chosen").read()?.wake).toBe("turn")
    }),
  )
})
