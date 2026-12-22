import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Busy } from "@/busy"
import { Database } from "@opencode-ai/core/database/database"
import { OwnerQuiescence } from "@/owner/quiescence"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { ConfigV1 } from "@opencode-ai/core/v1/config/config"
import { Session } from "./session"
import { SessionID, MessageID, PartID } from "./schema"
import { Provider } from "@/provider/provider"
import { MessageV2 } from "./message-v2"
import { MachineProvenance } from "./machine-provenance"
import { Token } from "@/util/token"
import { SessionProcessor } from "./processor"
import { SessionRunState } from "./run-state"
import { Agent } from "@/agent/agent"
import { Plugin } from "@/plugin"
import { Config } from "@/config/config"
import { NotFoundError } from "@/storage/storage"

import { Effect, Layer, Context, Option, Schema } from "effect"
import { InstanceState } from "@/effect/instance-state"
import { isOverflow as overflow, usable } from "./overflow"
import { serviceUse } from "@opencode-ai/core/effect/service-use"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { EventV2Bridge } from "@/event-v2-bridge"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { buildPrompt } from "@opencode-ai/core/session/compaction"
import { SessionCompactionEvent } from "@opencode-ai/schema/session-compaction-event"

export const Event = SessionCompactionEvent

export const PRUNE_MINIMUM = 20_000
export const PRUNE_PROTECT = 40_000
const TOOL_OUTPUT_MAX_CHARS = 2_000
const PRUNE_PROTECTED_TOOLS = ["skill"]
const MIN_PRESERVE_RECENT_TOKENS = 2_000
const MAX_PRESERVE_RECENT_TOKENS = 15_000
type Turn = {
  start: number
  end: number
  id: MessageID
}

type Tail = {
  start: number
  id: MessageID
}

type CompletedCompaction = {
  userIndex: number
  assistantIndex: number
  summary: string | undefined
}

const truncate = (value: string) =>
  value.length <= TOOL_OUTPUT_MAX_CHARS ? value : `${value.slice(0, TOOL_OUTPUT_MAX_CHARS)}\n[truncated]`

const serialize = (message: SessionV1.WithParts) => {
  if (message.info.role === "user") {
    const text = message.parts
      .filter((part): part is SessionV1.TextPart => part.type === "text" && !part.ignored)
      .map((part) => part.text)
      .filter(Boolean)
      .join("\n")
    const files = message.parts.flatMap((part) =>
      part.type === "file" ? [`[Attached ${part.mime}: ${part.filename ?? "file"}]`] : [],
    )
    return [...(text ? [`[User]: ${text}`] : []), ...files].join("\n")
  }
  return message.parts
    .flatMap((part) => {
      if (part.type === "text") return part.text ? [`[Assistant]: ${part.text}`] : []
      if (part.type === "reasoning") return part.text ? [`[Assistant reasoning]: ${part.text}`] : []
      if (part.type !== "tool") return []
      const call = `[Assistant tool call]: ${part.tool}(${JSON.stringify(part.state.input)})`
      if (part.state.status === "completed") {
        const attachments = (part.state.attachments ?? []).map(
          (item) => `[Attached ${item.mime}: ${item.filename ?? "file"}]`,
        )
        const output = part.state.time.compacted
          ? "[Old tool result content cleared]"
          : truncate([part.state.output, ...attachments].join("\n"))
        return [call, `[Tool result]: ${output}`]
      }
      if (part.state.status === "error") return [call, `[Tool error]: ${part.state.error}`]
      return [call]
    })
    .join("\n")
}

/** An instant in this machine's own time, in the form Vibeterm's metadata gives every datetime beside its UTC one. */
function localInstant(at: number) {
  const offset = -new Date(at).getTimezoneOffset()
  const pad = (value: number) => String(value).padStart(2, "0")
  const zone = `${offset < 0 ? "-" : "+"}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`
  const local = new Date(at + offset * 60_000).toISOString().slice(0, -1)
  return `${local}${zone} (${Intl.DateTimeFormat().resolvedOptions().timeZone})`
}

function cutNote(input: { at: number; held: SessionV1.WithParts[]; failed: number }) {
  return [
    "[vibeterm_metadata]",
    "call: compaction_cut",
    `compacted_at: ${new Date(input.at).toISOString()}`,
    `compacted_at_local: ${localInstant(input.at)}`,
    `held_back_messages: ${input.held.length}`,
    `first_held_back: ${input.held[0].info.id}`,
    `last_held_back: ${input.held.at(-1)!.info.id}`,
    ...(input.failed ? [`failed_compactions_left_out: ${input.failed}`] : []),
    "[/vibeterm_metadata]",
    "",
    "---",
    "",
    "This conversation was compacted at a chosen message. The summary above covers everything before it. " +
      (input.held.length === 1
        ? "The message there was held back from the summary and follows below, unchanged. "
        : `The ${input.held.length} messages from there on were held back from the summary and follow below, unchanged. `) +
      "Treat what follows as the live conversation and carry on from the end of it.",
  ].join("\n")
}

function summaryText(message: SessionV1.WithParts) {
  const text = message.parts
    .filter((part): part is SessionV1.TextPart => part.type === "text")
    .map((part) => part.text.trim())
    .filter(Boolean)
    .join("\n\n")
    .trim()
  return text || undefined
}

function completedCompactions(messages: SessionV1.WithParts[]) {
  const users = new Map<MessageID, number>()
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i]
    if (msg.info.role !== "user") continue
    if (!msg.parts.some((part) => part.type === "compaction")) continue
    users.set(msg.info.id, i)
  }

  return messages.flatMap((msg, assistantIndex): CompletedCompaction[] => {
    if (msg.info.role !== "assistant") return []
    if (!msg.info.summary || !msg.info.finish || msg.info.error) return []
    const userIndex = users.get(msg.info.parentID)
    if (userIndex === undefined) return []
    return [{ userIndex, assistantIndex, summary: summaryText(msg) }]
  })
}

/*
 * A /compact sent while a turn is running lands between two steps of that turn, and prompts the user typed
 * meanwhile sit around it - before the compaction message when they were sent first, after it otherwise.
 * Neither is history: each is the next thing the user wants answered. They are the user messages nobody has
 * replied to yet that arrived after the newest assistant message, and carry something the user wrote (a
 * synthetic-only message is a plugin's note, which no turn was ever meant to answer).
 */
function queuedPrompts(messages: SessionV1.WithParts[], parentID: MessageID) {
  const replied = new Set(messages.flatMap((msg) => (msg.info.role === "assistant" ? [msg.info.parentID] : [])))
  const newestAssistant = Math.max(
    0,
    ...messages.flatMap((msg) => (msg.info.role === "assistant" ? [msg.info.time.created] : [])),
  )
  return messages.filter(
    (msg) =>
      msg.info.role === "user" &&
      msg.info.id !== parentID &&
      msg.info.time.created > newestAssistant &&
      !replied.has(msg.info.id) &&
      !msg.parts.some((part) => part.type === "compaction") &&
      msg.parts.some((part) => (part.type === "text" && !part.synthetic) || part.type === "file"),
  )
}

function hookModel(model: Provider.Model) {
  return {
    providerID: model.providerID,
    modelID: model.id,
    limit: { context: model.limit.context, input: model.limit.input, output: model.limit.output },
  }
}

function preserveRecentBudget(input: { cfg: ConfigV1.Info; model: Provider.Model }) {
  return (
    input.cfg.compaction?.preserve_recent_tokens ??
    Math.min(MAX_PRESERVE_RECENT_TOKENS, Math.max(MIN_PRESERVE_RECENT_TOKENS, Math.floor(usable(input) * 0.25)))
  )
}

function turns(messages: SessionV1.WithParts[]) {
  const result: Turn[] = []
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i]
    if (msg.info.role !== "user") continue
    if (msg.parts.some((part) => part.type === "compaction")) continue
    result.push({
      start: i,
      end: messages.length,
      id: msg.info.id,
    })
  }
  for (let i = 0; i < result.length - 1; i++) {
    result[i].end = result[i + 1].start
  }
  return result
}

function splitTurn(input: {
  messages: SessionV1.WithParts[]
  turn: Turn
  model: Provider.Model
  budget: number
  estimate: (input: { messages: SessionV1.WithParts[]; model: Provider.Model }) => Effect.Effect<number>
}) {
  return Effect.gen(function* () {
    if (input.budget <= 0) return undefined
    if (input.turn.end - input.turn.start <= 1) return undefined
    for (let start = input.turn.start + 1; start < input.turn.end; start++) {
      const size = yield* input.estimate({
        messages: input.messages.slice(start, input.turn.end),
        model: input.model,
      })
      if (size > input.budget) continue
      return {
        start,
        id: input.messages[start]!.info.id,
      } satisfies Tail
    }
    return undefined
  })
}

/** The chosen message is not in the active context, nothing precedes the cut there, or a pending revert hides it. */
export class CutUnavailable extends Schema.TaggedErrorClass<CutUnavailable>()("CompactionCutUnavailable", {
  message: Schema.String,
}) {}

type ProcessInput = {
  readonly messages: SessionV1.WithParts[]
  readonly sessionID: SessionID
  /** The loop was already running a turn: prompts queued behind it are answered after the summary. */
  readonly deferQueued?: boolean
  readonly profileDeferred?: ReadonlySet<MessageID>
  /** Earlier compactions left out of `messages` because they failed; the note of a chosen cut counts them. */
  readonly settled?: readonly SessionV1.WithParts[]
  /** That turn still had work to do: continue it after the summary even though the compaction was manual. */
  readonly resume?: boolean
  /** The session's chosen profile now. An automatic compaction runs and continues on it, not on its request's stamp. */
  readonly route?: Pick<SessionV1.User, "agent" | "model">
} & (
  | { readonly part: SessionV1.CompactionPart }
  | { readonly part?: never; readonly parentID: MessageID; readonly auto: boolean; readonly overflow?: boolean }
)

type CutInput = {
  readonly sessionID: SessionID
  readonly messageID: MessageID
  readonly side: "before" | "after"
}

export interface Interface {
  readonly isOverflow: (input: {
    tokens: SessionV1.Assistant["tokens"]
    model: Provider.Model
  }) => Effect.Effect<boolean>
  readonly prune: (input: { sessionID: SessionID }) => Effect.Effect<void>
  readonly process: (input: ProcessInput) => Effect.Effect<"continue" | "stop", MachineProvenance.ExecutionError>
  readonly create: (input: {
    sessionID: SessionID
    agent: string
    model: { providerID: ProviderV2.ID; modelID: ModelV2.ID }
    auto: boolean
    overflow?: boolean
    continuationMessageID?: MessageID
  }) => Effect.Effect<void, MachineProvenance.ExecutionError>
  /**
   * Requests a compaction cut at a chosen message: everything older is summarized, everything from the cut on stays
   * as it is. `after` cuts right behind the message; behind the newest one nothing is left to hold back, which is an
   * ordinary compaction.
   */
  readonly cut: (
    input: CutInput & { agent: string; model: { providerID: ProviderV2.ID; modelID: ModelV2.ID } },
  ) => Effect.Effect<void, Session.BusyError | CutUnavailable | MachineProvenance.ExecutionError>
  /**
   * Fails exactly when `cut` would, storing nothing. A pending revert counts as applied, so a caller checks before it
   * applies one: a refused cut then leaves the reverted messages restorable.
   */
  readonly checkCut: (input: CutInput) => Effect.Effect<void, Session.BusyError | CutUnavailable>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/SessionCompaction") {}

export const use = serviceUse(Service)

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const config = yield* Config.Service
    const session = yield* Session.Service
    const agents = yield* Agent.Service
    const plugin = yield* Plugin.Service
    const processors = yield* SessionProcessor.Service
    const provider = yield* Provider.Service
    const events = yield* EventV2Bridge.Service
    const flags = yield* RuntimeFlags.Service
    const database = yield* Database.Service
    const state = yield* SessionRunState.Service

    const isOverflow = Effect.fn("SessionCompaction.isOverflow")(function* (input: {
      tokens: SessionV1.Assistant["tokens"]
      model: Provider.Model
    }) {
      return overflow({
        cfg: yield* config.get(),
        tokens: input.tokens,
        model: input.model,
        outputTokenMax: flags.outputTokenMax,
      })
    })

    const estimate = Effect.fn("SessionCompaction.estimate")(function* (input: {
      messages: SessionV1.WithParts[]
      model: Provider.Model
    }) {
      const msgs = yield* MessageV2.toModelMessagesEffect(input.messages, input.model)
      return Token.estimate(JSON.stringify(msgs))
    })

    const select = Effect.fn("SessionCompaction.select")(function* (input: {
      messages: SessionV1.WithParts[]
      cfg: ConfigV1.Info
      model: Provider.Model
    }) {
      const limit = input.cfg.compaction?.tail_turns
      if (limit !== undefined && limit <= 0) return { head: input.messages, tail_start_id: undefined }
      const budget = preserveRecentBudget({ cfg: input.cfg, model: input.model })
      const all = turns(input.messages)
      if (!all.length) return { head: input.messages, tail_start_id: undefined }
      const recent = limit === undefined ? all : all.slice(-limit)

      let total = 0
      let keep: Tail | undefined
      for (let i = recent.length - 1; i >= 0; i--) {
        const turn = recent[i]!
        // estimate lazily so cost stays proportional to the retained tail, not the whole session
        const size = yield* estimate({
          messages: input.messages.slice(turn.start, turn.end),
          model: input.model,
        })
        if (total + size <= budget) {
          total += size
          keep = { start: turn.start, id: turn.id }
          continue
        }
        const remaining = budget - total
        const split = yield* splitTurn({
          messages: input.messages,
          turn,
          model: input.model,
          budget: remaining,
          estimate,
        })
        if (split) keep = split
        else if (!keep) {
          yield* Effect.logInfo("tail fallback", { budget, size, total })
        }
        break
      }

      if (!keep || keep.start === 0) return { head: input.messages, tail_start_id: undefined }
      return {
        head: input.messages.slice(0, keep.start),
        tail_start_id: keep.id,
      }
    })

    // goes backwards through parts until there are PRUNE_PROTECT tokens worth of tool
    // calls, then erases output of older tool calls to free context space
    const prune = Effect.fn("SessionCompaction.prune")(function* (input: { sessionID: SessionID }) {
      const cfg = yield* config.get()
      if (!cfg.compaction?.prune) return
      yield* Effect.logInfo("pruning")

      const msgs = yield* session
        .messages({ sessionID: input.sessionID })
        .pipe(Effect.catchIf(NotFoundError.isInstance, () => Effect.succeed(undefined)))
      if (!msgs) return

      let total = 0
      let pruned = 0
      const toPrune: SessionV1.ToolPart[] = []
      let turns = 0

      loop: for (let msgIndex = msgs.length - 1; msgIndex >= 0; msgIndex--) {
        const msg = msgs[msgIndex]
        if (msg.info.role === "user") turns++
        if (turns < 2) continue
        if (msg.info.role === "assistant" && msg.info.summary) break loop
        for (let partIndex = msg.parts.length - 1; partIndex >= 0; partIndex--) {
          const part = msg.parts[partIndex]
          if (part.type !== "tool") continue
          if (part.state.status !== "completed") continue
          if (PRUNE_PROTECTED_TOOLS.includes(part.tool)) continue
          if (part.state.time.compacted) break loop
          const estimate = Token.estimate(part.state.output)
          total += estimate
          if (total <= PRUNE_PROTECT) continue
          pruned += estimate
          toPrune.push(part)
        }
      }

      yield* Effect.logInfo("found", { pruned, total })
      if (pruned > PRUNE_MINIMUM) {
        for (const part of toPrune) {
          if (part.state.status === "completed") {
            part.state.time.compacted = Date.now()
            yield* session.updatePart(part)
          }
        }
        yield* Effect.logInfo("pruned", { count: toPrune.length })
      }
    })

    const processCompaction = Effect.fn("SessionCompaction.process")(function* (input: ProcessInput) {
      const parentID = input.part ? input.part.messageID : input.parentID
      const { auto, overflow } = input.part ?? input
      const parent = input.messages.findLast((m) => m.info.id === parentID)
      if (!parent || parent.info.role !== "user") {
        throw new Error(`Compaction parent must be a user message: ${parentID}`)
      }
      // An automatic compaction left pending keeps its request's stamp forever otherwise: msg_28dacada3001 (2026-12-19)
      // retried a spent GPT route three times after ses_db3847fb5ffe had moved to Claude.
      const userMessage = auto && input.route
        ? { ...parent.info, agent: input.route.agent, model: input.route.model }
        : parent.info
      const compactionPart = input.part ?? MessageV2.ownedCompactionPart(parent.parts) ??
        parent.parts.find((part) => part.type === "compaction")

      let messages = input.messages
      let replay:
        | {
            info: SessionV1.User
            parts: SessionV1.Part[]
          }
        | undefined
      if (overflow) {
        const idx = input.messages.findIndex((m) => m.info.id === parentID)
        for (let i = idx - 1; i >= 0; i--) {
          const msg = input.messages[i]
          if (msg.info.role === "user" && !msg.parts.some((p) => p.type === "compaction")) {
            replay = { info: msg.info, parts: msg.parts }
            messages = input.messages.slice(0, i)
            break
          }
        }
        const hasContent =
          replay && messages.some((m) => m.info.role === "user" && !m.parts.some((p) => p.type === "compaction"))
        if (!hasContent) {
          replay = undefined
          messages = input.messages
        }
      }

      const agent = yield* agents.get("compaction")
      const model = agent.model
        ? yield* provider.getModel(agent.model.providerID, agent.model.modelID).pipe(Effect.orDie)
        : yield* provider.getModel(userMessage.model.providerID, userMessage.model.modelID).pipe(Effect.orDie)
      const cfg = yield* config.get()
      const deferred = new Set(input.deferQueued ? queuedPrompts(messages, parentID).map((msg) => msg.info.id) : [])
      for (const id of input.profileDeferred ?? []) deferred.add(id)
      const queued = input.messages.filter((msg) => deferred.has(msg.info.id))
      const history = MessageV2.withoutFailedCompactions(messages).filter(
        (msg) => !deferred.has(msg.info.id) && !(compactionPart && msg.info.id === parentID),
      )
      const prior = completedCompactions(history)
      const hidden = new Set(prior.flatMap((item) => [item.userIndex, item.assistantIndex]))
      const previousSummary = prior.at(-1)?.summary
      const visible = history.filter((_, index) => !hidden.has(index))
      // `cut` checked the message; a revert or removal since then leaves nothing to cut at, so the usual tail applies.
      const cutIndex = visible.findIndex((msg) => msg.info.id === compactionPart?.cut)
      const cut = cutIndex > 0 ? compactionPart?.cut : undefined
      const selected = cut
        ? { head: visible.slice(0, cutIndex), tail_start_id: cut }
        : yield* select({
            messages: visible,
            cfg,
            model,
          }).pipe(Busy.track("compaction.select", { detail: `${visible.length} messages` }))
      /*
       * What the conversation keeps verbatim after a successful compaction, in continuation order: the tail
       * past the summarized head (only when the compaction message records where it starts), the overflow
       * replay (re-added only for an auto or resumed compaction), and the queued prompts moved behind the
       * summary. A plugin projecting the prior summary needs this to know which facts survive without it.
       */
      const retained = [
        ...(compactionPart && selected.tail_start_id ? visible.slice(selected.head.length) : []),
        ...(replay && (auto || input.resume) ? [replay] : []),
        ...queued,
      ].flatMap((msg) => {
        const text = serialize(msg)
        if (!text) return []
        const rawText =
          msg.info.role === "user"
            ? msg.parts
                .flatMap((part) =>
                  part.type === "text" && !part.synthetic && !part.ignored && part.text ? [part.text] : [],
                )
                .join("\n\n")
            : ""
        return [{ id: msg.info.id, role: msg.info.role, text, ...(rawText ? { rawText } : {}) }]
      })
      // A manual compaction carries the TUI's model without its variant, so a turn it interrupted continues as
      // that turn's own prompt did.
      const continueAs = auto
        ? userMessage
        : (history
            .flatMap((msg) =>
              msg.info.role === "user" && !MessageV2.isNotice(msg) && !msg.parts.some((part) => part.type === "compaction")
                ? [msg.info]
                : [],
            )
            .reduce<SessionV1.User | undefined>(
              (newest, info) => (!newest || info.time.created >= newest.time.created ? info : newest),
              undefined,
            ) ?? userMessage)
      const continuationID = compactionPart?.continuation_message_id ??
        (!auto && input.resume ? MessageV2.latest(history).assistant?.parentID : undefined)
      // A linked turn's continuation names its linked input, which an earlier summary may have taken out of the messages.
      const continuationMsg = continuationID
        ? input.messages.find((msg) => msg.info.id === continuationID) ?? Option.getOrUndefined(yield* MessageV2.get({
            sessionID: input.sessionID, messageID: continuationID,
          }).pipe(Effect.provideService(Database.Service, database), Effect.option))
        : undefined
      const continuationUser = continuationMsg && !MessageV2.isNotice(continuationMsg) ? continuationMsg.info : undefined
      const continuationOrigin = continuationUser?.role === "user" ? MessageV2.storedPromptOrigin(continuationUser) : undefined
      const conversationModel = yield* provider
        .getModel(continueAs.model.providerID, continueAs.model.modelID)
        .pipe(Effect.catch(() => Effect.succeed(undefined)))
      // Allow plugins to inject context, replace the compaction prompt, or project the prior summary.
      const compacting = yield* plugin.trigger<"experimental.session.compacting">(
        "experimental.session.compacting",
        {
          sessionID: input.sessionID,
          previousSummary,
          model: hookModel(model),
          conversationModel: conversationModel && hookModel(conversationModel),
          retainedMessages: retained,
        },
        { context: [], prompt: undefined, previousSummary, stopSequences: [] },
      )
      const msgs = structuredClone(selected.head)
      yield* plugin.trigger("experimental.chat.messages.transform", {}, { messages: msgs })
      const conversation = msgs.map(serialize).filter(Boolean).join("\n\n")
      const nextPrompt =
        compacting.prompt ??
        [
          buildPrompt({
            previousSummary: compacting.previousSummary,
            context: [conversation],
          }),
          ...compacting.context,
        ]
          .filter(Boolean)
          .join("\n\n")
      const ctx = yield* InstanceState.context
      const msg: SessionV1.Assistant = {
        id: MessageID.ascending(),
        role: "assistant",
        parentID,
        sessionID: input.sessionID,
        mode: "compaction",
        agent: "compaction",
        variant: userMessage.model.variant,
        summary: true,
        path: {
          cwd: ctx.directory,
          root: ctx.worktree,
        },
        cost: 0,
        tokens: {
          output: 0,
          input: 0,
          reasoning: 0,
          cache: { read: 0, write: 0 },
        },
        modelID: model.id,
        providerID: model.providerID,
        time: {
          created: Date.now(),
        },
      }
      yield* session.createMessage(msg)
      const processor = yield* processors.create({
        assistantMessage: msg,
        sessionID: input.sessionID,
        model,
        stopSequences: compacting.stopSequences,
      })
      const result = yield* processor.process({
        user: userMessage,
        agent,
        sessionID: input.sessionID,
        meridianPurpose: "compaction",
        tools: {},
        system: [],
        messages: [
          {
            role: "user",
            content: [
              {
                type: "text",
                text: [
                  nextPrompt,
                  ...(compacting.prompt ? ["The following is the conversation history:", conversation] : []),
                ]
                  .filter(Boolean)
                  .join("\n\n"),
              },
            ],
          },
        ],
        model,
      })

      if (result === "compact") {
        processor.message.error = new SessionV1.ContextOverflowError({
          message: replay
            ? "Conversation history too large to compact - exceeds model context limit"
            : "Session too large to compact - context exceeds model limit even after stripping media",
        }).toObject()
        processor.message.finish = "error"
        yield* session.updateMessage(processor.message)
        return "stop"
      }

      if (compactionPart && selected.tail_start_id && compactionPart.tail_start_id !== selected.tail_start_id) {
        yield* session.updatePart({
          ...compactionPart,
          tail_start_id: selected.tail_start_id,
        })
      }

      if (result === "continue" && cut && !processor.message.error) {
        yield* session.updatePart({
          id: PartID.ascending(),
          messageID: parentID,
          sessionID: input.sessionID,
          type: "text",
          synthetic: true,
          metadata: { compaction_note: true },
          text: cutNote({
            at: Date.now(),
            held: visible.slice(cutIndex),
            failed: [
              ...messages.slice(messages.findIndex((msg) => msg.info.id === cut)),
              ...(input.settled ?? []).filter((msg) => MessageV2.isAfter(msg.info, visible[cutIndex]?.info)),
            ].filter((msg) => msg.info.role === "assistant" && msg.info.summary && msg.info.error).length,
          }),
        })
      }

      if (result === "continue" && (auto || input.resume)) {
        if (replay) {
          const original = replay.info
          const replayID = MessageID.ascending()
          const replayMsg = yield* session.updateMessage({
            id: replayID,
            vibeterm: MachineProvenance.copy(original, replayID),
            role: "user",
            sessionID: input.sessionID,
            time: { created: Date.now() },
            agent: original.agent,
            model: original.model,
            format: original.format,
            tools: original.tools,
            system: original.system,
            promptOrigin: MessageV2.storedPromptOrigin(original),
            ...(original.promptOptions === undefined ? {} : { promptOptions: original.promptOptions }),
          })
          for (const part of replay.parts) {
            if (part.type === "compaction") continue
            const replayPart =
              part.type === "file" && MessageV2.isMedia(part.mime)
                ? { type: "text" as const, text: `[Attached ${part.mime}: ${part.filename ?? "file"}]` }
                : part
            yield* session.updatePart({
              ...replayPart,
              id: PartID.ascending(),
              messageID: replayMsg.id,
              sessionID: input.sessionID,
            })
          }
        }

        // A queued prompt carries the turn on instead of the continuation, unless it waits for a turn of its own or is a
        // notice, which no step reads.
        if (!replay && queued.every((msg) => input.profileDeferred?.has(msg.info.id) || MessageV2.isNotice(msg))) {
          const info = yield* provider.getProvider(continueAs.model.providerID)
          if (
            (yield* plugin.trigger(
              "experimental.compaction.autocontinue",
              {
                sessionID: input.sessionID,
                agent: continueAs.agent,
                model: yield* provider
                  .getModel(continueAs.model.providerID, continueAs.model.modelID)
                  .pipe(Effect.orDie),
                provider: {
                  source: info.source,
                  info,
                  options: info.options,
                },
                message: continueAs,
                overflow: overflow === true,
              },
              { enabled: true },
            )).enabled
          ) {
            const continueMsg = yield* session.createMessage({
              id: MessageID.ascending(),
              role: "user",
              sessionID: input.sessionID,
              time: { created: Date.now() },
              agent: continueAs.agent,
              model: continueAs.model,
              promptOrigin: continuationOrigin,
              ...(continuationUser?.role === "user" && continuationUser.promptOptions !== undefined
                ? { promptOptions: continuationUser.promptOptions }
                : {}),
            })
            const text =
              (overflow
                ? "The previous request exceeded the provider's size limit due to large media attachments. The conversation was compacted and media files were removed from context. If the user was asking about attached images or files, explain that the attachments were too large to process and suggest they try again with smaller or fewer files.\n\n"
                : "") +
              "Continue if you have next steps, or stop and ask for clarification if you are unsure how to proceed."
            yield* session.updatePart({
              id: PartID.ascending(),
              messageID: continueMsg.id,
              sessionID: input.sessionID,
              type: "text",
              // Internal marker for auto-compaction followups so provider plugins
              // can distinguish them from manual post-compaction user prompts.
              // This is not a stable plugin contract and may change or disappear.
              metadata: { compaction_continue: true },
              synthetic: true,
              text,
              time: {
                start: Date.now(),
                end: Date.now(),
              },
            })
          }
        }
      }

      // Messages are ordered by ID, so a queued prompt moves behind the summary by being stored again under a
      // new one; the loop then answers it as the next turn.
      if (result === "continue" && !processor.message.error) {
        for (const msg of queued) {
          const exact = yield* MessageV2.get({ sessionID: input.sessionID, messageID: msg.info.id }).pipe(
            Effect.provideService(Database.Service, database),
            Effect.option,
          )
          if (Option.isNone(exact) || exact.value.info.role !== "user") continue
          const user = exact.value.info
          const movedID = MessageID.ascending()
          const moved = yield* session.updateMessage({
            ...user,
            promptOrigin: MessageV2.storedPromptOrigin(user),
            id: movedID,
            vibeterm: MachineProvenance.copy(user, movedID),
            time: { ...user.time, created: Date.now() },
          })
          for (const part of msg.parts) {
            yield* session.updatePart({ ...part, id: PartID.ascending(), messageID: moved.id })
          }
          yield* session.removeMessage({ sessionID: input.sessionID, messageID: msg.info.id })
        }
      }

      if (processor.message.error) return "stop"
      if (result === "continue") {
        yield* events.publish(Event.Compacted, { sessionID: input.sessionID })
      }
      return result
    })

    const create = Effect.fn("SessionCompaction.create")(function* (input: {
      sessionID: SessionID
      agent: string
      model: { providerID: ProviderV2.ID; modelID: ModelV2.ID }
      auto: boolean
      overflow?: boolean
      cut?: MessageID
      continuationMessageID?: MessageID
    }) {
      const msg = yield* session.createMessage({
        id: MessageID.ascending(),
        role: "user",
        model: input.model,
        sessionID: input.sessionID,
        agent: input.agent,
        time: { created: Date.now() },
      })
      yield* session.updatePart({
        id: PartID.ascending(),
        messageID: msg.id,
        sessionID: msg.sessionID,
        type: "compaction",
        auto: input.auto,
        overflow: input.overflow,
        ...(input.cut && { cut: input.cut }),
        ...(input.continuationMessageID && { continuation_message_id: input.continuationMessageID }),
      })
    })

    /** The first message a cut holds back, or nothing for a cut behind the newest one. */
    const cutStart = Effect.fnUntraced(function* (input: CutInput) {
      // The cut is a point in the conversation as the user sees it now, which a running turn keeps moving.
      yield* state.assertNotBusy(input.sessionID)
      const { revert } = yield* session.get(input.sessionID).pipe(Effect.orDie)
      const active = MessageV2.withoutFailedCompactions(
        yield* MessageV2.filterCompactedEffect(input.sessionID).pipe(Effect.provideService(Database.Service, database)),
      )
      const hidden = new Set(completedCompactions(active).flatMap((item) => [item.userIndex, item.assistantIndex]))
      const stored = active.filter((_, index) => !hidden.has(index))
      // Applying a revert whose message is gone removes nothing, so the whole conversation stays.
      const target =
        revert &&
        Option.getOrUndefined(
          yield* MessageV2.get({ sessionID: input.sessionID, messageID: revert.messageID }).pipe(
            Effect.provideService(Database.Service, database),
            Effect.option,
          ),
        )
      const reverted = target ? stored.findIndex((msg) => msg.info.id === target.info.id) : stored.length
      if (reverted === -1)
        return yield* new CutUnavailable({
          message: "Cannot compact here while a revert reaches into what is already summarized: redo or apply it first",
        })
      // A revert to a part keeps the start of its message.
      const visible = stored.slice(0, revert?.partID ? reverted + 1 : reverted)
      const index = visible.findIndex((msg) => msg.info.id === input.messageID)
      if (index === -1)
        return yield* new CutUnavailable({
          message: "Cannot compact here: this message is already summarized or no longer in the session",
        })
      const at = input.side === "before" ? index : index + 1
      if (at === 0)
        return yield* new CutUnavailable({ message: "Nothing to compact: no message comes before this one" })
      return visible[at]?.info.id
    })

    const checkCut = Effect.fn("SessionCompaction.checkCut")(function* (input: CutInput) {
      yield* cutStart(input)
    })

    const cut = Effect.fn("SessionCompaction.cut")(function* (input: Parameters<Interface["cut"]>[0]) {
      yield* create({
        sessionID: input.sessionID,
        agent: input.agent,
        model: input.model,
        auto: false,
        cut: yield* cutStart(input),
      })
    })

    return Service.of({
      isOverflow,
      prune: (input) => OwnerQuiescence.activity(prune(input)),
      process: (input) =>
        OwnerQuiescence.activity(processCompaction(input).pipe(Busy.track("compaction.run", { session: input.sessionID }))),
      create: (input) => OwnerQuiescence.activity(create(input)),
      cut: (input) => OwnerQuiescence.activity(cut(input)),
      checkCut,
    })
  }),
)

export const node = LayerNode.make({
  service: Service,
  layer: layer,
  deps: [
    Database.node,
    Config.node,
    Session.node,
    Agent.node,
    Plugin.node,
    SessionProcessor.node,
    Provider.node,
    EventV2Bridge.node,
    RuntimeFlags.node,
    SessionRunState.node,
  ],
})

export * as SessionCompaction from "./compaction"
