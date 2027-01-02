import { describe, expect } from "bun:test"
import { Effect, Exit } from "effect"
import { BackgroundJob } from "@/background/job"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Database } from "@opencode-ai/core/database/database"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { Session } from "@/session/session"
import { MessageV2 } from "@/session/message-v2"
import { SessionRevert } from "@/session/revert"
import { resolveResubmittedText } from "@/session/resubmitted-text"
import { MessageID, PartID, SessionID } from "@/session/schema"
import { testEffect } from "../lib/effect"

const it = testEffect(
  LayerNode.compile(LayerNode.group([Session.node, SessionProjector.node, Database.node, BackgroundJob.node, SessionRevert.node])),
)

const model = { providerID: ProviderV2.ID.make("test"), modelID: ModelV2.ID.make("test") }

const user = Effect.fn("test.user")(function* (sessionID: SessionID, text: string) {
  const sessions = yield* Session.Service
  const message = yield* sessions.updateMessage({
    id: MessageID.ascending(),
    sessionID,
    role: "user",
    time: { created: Date.now() },
    agent: "build",
    model,
  })
  yield* sessions.updatePart({ id: PartID.ascending(), messageID: message.id, sessionID, type: "text", text })
  return message
})

const assistant = Effect.fn("test.assistant")(function* (
  sessionID: SessionID,
  parentID: MessageID,
  done: boolean,
  extra: Record<string, unknown> = {},
) {
  const sessions = yield* Session.Service
  const id = MessageID.ascending()
  yield* sessions.updateMessage({
    id,
    sessionID,
    role: "assistant",
    time: done ? { created: Date.now(), completed: Date.now() } : { created: Date.now() },
    parentID,
    modelID: model.modelID,
    providerID: model.providerID,
    mode: "",
    agent: "build",
    path: { cwd: "/", root: "/" },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    ...(done && { finish: "stop" }),
    ...extra,
  } as unknown as SessionV1.Info)
  return id
})

const part = Effect.fn("test.part")(function* (
  sessionID: SessionID,
  messageID: MessageID,
  value: Record<string, unknown>,
) {
  const sessions = yield* Session.Service
  yield* sessions.updatePart({ id: PartID.ascending(), messageID, sessionID, ...value } as SessionV1.Part)
})

// A session caught mid-turn: a settled exchange, then a streaming answer with a running tool, a tool whose
// call is still arriving, a finished tool and unfinished text, then a prompt queued behind it.
const midTurn = Effect.fn("test.midTurn")(function* () {
  const sessions = yield* Session.Service
  const source = yield* sessions.create({})
  const first = yield* user(source.id, "first")
  yield* part(source.id, yield* assistant(source.id, first.id, true), { type: "text", text: "first answer" })
  const second = yield* user(source.id, "second")
  const streaming = yield* assistant(source.id, second.id, false)
  yield* part(source.id, streaming, { type: "text", text: "working", time: { start: 5 } })
  yield* part(source.id, streaming, {
    type: "tool",
    callID: "running",
    tool: "bash",
    state: { status: "running", input: { command: "make" }, metadata: { output: "half" }, time: { start: 6 } },
  })
  yield* part(source.id, streaming, {
    type: "tool",
    callID: "pending",
    tool: "read",
    state: { status: "pending", input: {}, raw: "{" },
  })
  yield* part(source.id, streaming, {
    type: "tool",
    callID: "done",
    tool: "glob",
    state: {
      status: "completed",
      input: {},
      output: "a.ts",
      title: "glob",
      metadata: {},
      time: { start: 3, end: 4 },
    },
  })
  const queued = yield* user(source.id, "third")
  return { source, first, second, queued }
})

// A session that was compacted once: an old exchange, the compaction prompt and its summary, then a newer exchange.
// With `tail`, the compaction kept the old exchange's answer as its tail.
const compacted = Effect.fn("test.compacted")(function* (tail: boolean) {
  const sessions = yield* Session.Service
  const source = yield* sessions.create({})
  const old = yield* user(source.id, "old")
  const oldAnswer = yield* assistant(source.id, old.id, true)
  yield* part(source.id, oldAnswer, { type: "text", text: "old answer" })
  const compaction = yield* user(source.id, "compact")
  yield* part(source.id, compaction.id, { type: "compaction", auto: true, ...(tail && { tail_start_id: oldAnswer }) })
  const summary = yield* assistant(source.id, compaction.id, true, { summary: true })
  yield* part(source.id, summary, { type: "text", text: "summary" })
  const fresh = yield* user(source.id, "new")
  yield* part(source.id, yield* assistant(source.id, fresh.id, true), { type: "text", text: "new answer" })
  return source
})

const texts = (messages: SessionV1.WithParts[]) =>
  messages.map((message) => message.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join(""))

const linked = Effect.fn("test.linked")(function* (sessionID: SessionID, resubmittedFrom: MessageID) {
  const sessions = yield* Session.Service
  return yield* sessions.updateMessage({
    id: MessageID.ascending(), sessionID, role: "user", time: { created: Date.now() }, agent: "build", model, resubmittedFrom,
  })
})

describe("session fork", () => {
  it.instance("preserves hosted search IDs in a full copy but drops the search at a fork cut or applied undo", () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const revert = yield* SessionRevert.Service
      const source = yield* compacted(false)
      const prompt = yield* user(source.id, "find the status tool")
      const answer = yield* assistant(source.id, prompt.id, true)
      const id = PartID.ascending()
      const identity = {
        callID: "tsc_fork_status",
        metadata: { providerExecuted: true, openai: { itemId: "tsc_fork_status" } },
      }
      yield* sessions.updatePart({
        id, messageID: answer, sessionID: source.id, type: "tool", tool: "tool_search", ...identity,
        state: {
          status: "completed",
          input: { query: "status" },
          output: '{"tools":[]}',
          title: "tool_search",
          metadata: { hostedToolSearchOutputId: "tso_fork_status" },
          time: { start: 1, end: 2 },
        },
      })

      const full = yield* sessions.fork({ sessionID: source.id })
      const copy = (yield* MessageV2.filterCompactedEffect(full.id)).at(-1)
      expect(full.id).not.toBe(source.id)
      expect(copy?.info.id).not.toBe(answer)
      expect(copy?.parts[0]?.id).not.toBe(id)
      expect(copy?.parts).toMatchObject([{
        type: "tool", tool: "tool_search", sessionID: full.id, messageID: copy?.info.id, ...identity,
        state: { status: "completed", metadata: { hostedToolSearchOutputId: "tso_fork_status" } },
      }])

      const cut = yield* sessions.fork({ sessionID: source.id, messageID: prompt.id })
      const kept = ["compact", "summary", "new", "new answer"]
      expect(texts(yield* sessions.messages({ sessionID: cut.id }))).toEqual(["old", "old answer", ...kept])
      expect(texts(yield* MessageV2.filterCompactedEffect(cut.id))).toEqual(kept)

      yield* revert.revert({ sessionID: source.id, messageID: prompt.id, files: false })
      expect((yield* revert.apply({ sessionID: source.id })).revert).toBeUndefined()
      expect(texts(yield* MessageV2.filterCompactedEffect(source.id))).toEqual(kept)
    }),
  )

  it.instance("full history remaps a direct prompt link without modifying the source or materializing copied parts", () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const source = yield* sessions.create({ metadata: { parkedChildResubmissions: { receipts: [] }, example: true } })
      const original = yield* user(source.id, "original")
      yield* linked(source.id, original.id)
      const before = yield* sessions.messages({ sessionID: source.id })

      const fork = yield* sessions.fork({ sessionID: source.id })
      const [copiedOriginal, copiedLink] = yield* sessions.messages({ sessionID: fork.id })
      expect(copiedOriginal.info.id).not.toBe(original.id)
      expect(copiedLink.info).toMatchObject({ sessionID: fork.id, resubmittedFrom: copiedOriginal.info.id })
      expect(copiedLink.parts).toEqual([])
      expect(yield* resolveResubmittedText({ sessionID: fork.id, messageID: copiedOriginal.info.id })).toMatchObject([
        { text: "original" },
      ])
      expect(yield* sessions.messages({ sessionID: source.id })).toEqual(before)
      expect(fork.metadata?.parkedChildResubmissions).toBeUndefined()
      expect(fork.metadata?.example).toBe(true)
      expect((yield* sessions.get(source.id)).metadata?.parkedChildResubmissions).toEqual({ receipts: [] })
    }),
  )

  it.instance("context history retains only the omitted original needed for lookup, outside model history", () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const source = yield* compacted(false)
      const [original] = yield* sessions.messages({ sessionID: source.id })
      yield* linked(source.id, original.info.id)

      const fork = yield* sessions.fork({ sessionID: source.id, history: "context" })
      const messages = yield* sessions.messages({ sessionID: fork.id })
      expect(texts(messages)).toEqual(["old", "compact", "summary", "new", "new answer", ""])
      expect(messages.at(-1)?.info).toMatchObject({ resubmittedFrom: messages[0].info.id })
      expect(texts(yield* MessageV2.filterCompactedEffect(fork.id))).toEqual(["compact", "summary", "new", "new answer", ""])
    }),
  )

  it.instance("refuses a foreign prompt dependency before creating the fork", () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const other = yield* sessions.create({})
      const original = yield* user(other.id, "foreign")
      const source = yield* sessions.create({})
      yield* linked(source.id, original.id)
      const id = SessionID.descending()
      const result = yield* Effect.exit(sessions.fork({ sessionID: source.id, id }))
      if (!Exit.isFailure(result)) throw new Error("expected fork refusal")
      expect(String(result.cause)).toContain(`original prompt ${original.id} is not available`)
      expect(Exit.isFailure(yield* Effect.exit(sessions.get(id)))).toBe(true)
    }),
  )

  it.instance("settle copies the streaming answer completed, its unfinished tools interrupted", () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const turn = yield* midTurn()
      const fork = yield* sessions.fork({ sessionID: turn.source.id, unsettled: "settle" })
      const messages = yield* sessions.messages({ sessionID: fork.id })
      expect(texts(messages)).toEqual(["first", "first answer", "second", "working", "third"])

      const copy = messages[3]
      expect(copy.info.role === "assistant" && copy.info.time.completed).toBeGreaterThan(0)
      expect(copy.info.role === "assistant" && copy.info.parentID).toBe(messages[2].info.id)
      const tools = copy.parts.filter((part): part is SessionV1.ToolPart => part.type === "tool")
      expect(tools.map((tool) => [tool.callID, tool.state.status])).toEqual([
        ["running", "error"],
        ["pending", "error"],
        ["done", "completed"],
      ])
      for (const tool of tools.slice(0, 2)) {
        if (tool.state.status !== "error") throw new Error("expected an error state")
        expect(tool.state.error).toContain("the command executed, its result is unknown")
        expect(tool.state.metadata).toMatchObject({ interrupted: true, forked: true })
        expect(tool.state.time.end).toBeGreaterThanOrEqual(tool.state.time.start)
      }
      expect(tools[0].state.status === "error" && tools[0].state.metadata?.output).toBe("half")
      expect(tools[0].state.status === "error" && tools[0].state.time.start).toBe(6)
      const text = copy.parts.find((part) => part.type === "text")
      expect(text?.type === "text" && text.time?.end).toBeGreaterThan(0)

      const original = (yield* sessions.messages({ sessionID: turn.source.id }))[3]
      expect(original.info.role === "assistant" && original.info.time.completed).toBeUndefined()
      expect(original.parts.find((part) => part.type === "tool")).toMatchObject({ state: { status: "running" } })
    }),
  )

  it.instance("exclude leaves the streaming answer out and keeps the settled history around it", () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const turn = yield* midTurn()
      const fork = yield* sessions.fork({ sessionID: turn.source.id, unsettled: "exclude" })
      const messages = yield* sessions.messages({ sessionID: fork.id })
      expect(texts(messages)).toEqual(["first", "first answer", "second", "third"])
      expect(messages.every((message) => message.info.role !== "assistant" || message.info.time.completed)).toBe(true)
    }),
  )

  it.instance("before the last prompt, settles what precedes it and copies nothing after", () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const turn = yield* midTurn()
      const fork = yield* sessions.fork({ sessionID: turn.source.id, messageID: turn.queued.id, unsettled: "settle" })
      const messages = yield* sessions.messages({ sessionID: fork.id })
      expect(texts(messages)).toEqual(["first", "first answer", "second", "working"])
      expect(messages.flatMap((message) => message.parts).some((part) => part.type === "tool" && part.state.status === "running")).toBe(false)
    }),
  )

  it.instance("without unsettled, copies the streaming answer as it is", () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const turn = yield* midTurn()
      const fork = yield* sessions.fork({ sessionID: turn.source.id })
      const copy = (yield* sessions.messages({ sessionID: fork.id }))[3]
      expect(copy.info.role === "assistant" && copy.info.time.completed).toBeUndefined()
      expect(copy.parts.find((part) => part.type === "tool")).toMatchObject({ state: { status: "running" } })
    }),
  )

  it.instance("history context copies from the latest compaction on, as the next turn reads it", () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const source = yield* compacted(false)
      const all = yield* sessions.fork({ sessionID: source.id })
      const context = yield* sessions.fork({ sessionID: source.id, history: "context" })
      expect(texts(yield* sessions.messages({ sessionID: all.id }))).toEqual([
        "old", "old answer", "compact", "summary", "new", "new answer",
      ])
      expect(texts(yield* sessions.messages({ sessionID: context.id }))).toEqual(["compact", "summary", "new", "new answer"])
    }),
  )

  it.instance("history context keeps the compaction's tail and points the copied compaction at it", () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const source = yield* compacted(true)
      const fork = yield* sessions.fork({ sessionID: source.id, history: "context" })
      const messages = yield* sessions.messages({ sessionID: fork.id })
      expect(texts(messages)).toEqual(["old answer", "compact", "summary", "new", "new answer"])
      const compaction = messages.flatMap((message) => message.parts).find((item) => item.type === "compaction")
      expect(compaction?.type === "compaction" && compaction.tail_start_id).toBe(messages[0].info.id)
    }),
  )

  it.instance("zeroes the cost and tokens of copied answers and their steps, so usage is counted once", () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const source = yield* sessions.create({})
      const prompt = yield* user(source.id, "priced")
      const tokens = { input: 1000, output: 200, reasoning: 50, cache: { read: 300, write: 10 } }
      const answer = yield* assistant(source.id, prompt.id, true, { cost: 0.25, tokens })
      yield* part(source.id, answer, { type: "step-finish", reason: "stop", cost: 0.25, tokens })
      expect((yield* sessions.get(source.id)).cost).toBeGreaterThan(0)

      const fork = yield* sessions.fork({ sessionID: source.id })
      const copy = (yield* sessions.messages({ sessionID: fork.id }))[1]
      const zero = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
      expect(copy.info.role === "assistant" && copy.info.cost).toBe(0)
      expect(copy.info.role === "assistant" && copy.info.tokens).toMatchObject(zero)
      const step = copy.parts.find((item) => item.type === "step-finish")
      expect(step?.type === "step-finish" && step.cost).toBe(0)
      expect(step?.type === "step-finish" && step.tokens).toMatchObject(zero)
      expect((yield* sessions.get(fork.id)).cost ?? 0).toBe(0)
    }),
  )

  it.instance("tells the copy not to wait for a call that still runs for the source", () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const jobs = yield* BackgroundJob.Service
      const source = yield* sessions.create({})
      const prompt = yield* user(source.id, "index it")
      const answer = yield* assistant(source.id, prompt.id, true)
      yield* jobs.start({ id: "job_running", type: "tool", run: Effect.never })
      yield* jobs.start({ id: "job_ended", type: "tool", run: Effect.succeed("") })
      yield* jobs.wait({ id: "job_ended" })
      for (const jobId of ["job_running", "job_ended"])
        yield* part(source.id, answer, {
          type: "tool",
          callID: jobId,
          tool: "slow",
          state: {
            status: "completed",
            input: {},
            output: `moved as ${jobId}`,
            title: "slow",
            metadata: { background: true, jobId },
            time: { start: 3, end: 4 },
          },
        })

      const outputs = (messages: readonly SessionV1.WithParts[]) =>
        messages.flatMap((message) =>
          message.parts.flatMap((item) => (item.type === "tool" && item.state.status === "completed" ? [item.state.output] : [])),
        )
      const fork = yield* sessions.fork({ sessionID: source.id })
      const [running, ended] = outputs(yield* sessions.messages({ sessionID: fork.id }))
      expect(running).toStartWith("moved as job_running\n")
      expect(running).toContain("do not wait for it here")
      expect(ended).toBe("moved as job_ended")
      expect(outputs(yield* sessions.messages({ sessionID: source.id }))).toEqual(["moved as job_running", "moved as job_ended"])
    }),
  )

  it.instance("creates the fork under a given ID and refuses one already taken", () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const turn = yield* midTurn()
      const id = SessionID.descending()
      const fork = yield* sessions.fork({ sessionID: turn.source.id, id, unsettled: "exclude" })
      expect(fork.id).toBe(id)
      expect((yield* sessions.get(id)).title).toBe(`${turn.source.title} (fork #1)`)
      const again = yield* Effect.exit(sessions.fork({ sessionID: turn.source.id, id }))
      expect(Exit.isFailure(again)).toBe(true)
      expect((yield* sessions.messages({ sessionID: id })).length).toBe(4)
    }),
  )

  it.instance("with a parent, a title and permissions, makes the copy that session's child under that title", () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const turn = yield* midTurn()
      const fork = yield* sessions.fork({
        sessionID: turn.source.id,
        unsettled: "exclude",
        parentID: turn.source.id,
        title: "review the diff (@build fork)",
        permission: [{ permission: "question", pattern: "*", action: "deny" }],
      })
      const info = yield* sessions.get(fork.id)
      expect(info.permission).toEqual([{ permission: "question", pattern: "*", action: "deny" }])
      expect(info.parentID).toBe(turn.source.id)
      expect(info.title).toBe("review the diff (@build fork)")
      expect((yield* sessions.children(turn.source.id)).map((child) => child.id)).toEqual([fork.id])
      expect(texts(yield* sessions.messages({ sessionID: fork.id }))).toEqual(["first", "first answer", "second", "third"])
    }),
  )
})
