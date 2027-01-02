import { isDerivedInput, SHELL_INPUT_TEXT } from "@opencode-ai/core/v1/derived-input"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { Global } from "@opencode-ai/core/global"
import { appendFile, mkdir } from "node:fs/promises"
import path from "path"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import os from "os"
import { SessionID, MessageID, PartID } from "./schema"
import { MessageHistoryState } from "@/session/message-history-state"
import { MessageV2 } from "./message-v2"
import { SqlErrorMessage } from "./sql-error"
import { SessionRevert } from "./revert"
import { Session } from "./session"
import { Agent } from "../agent/agent"
import { Provider } from "@/provider/provider"
import { MeridianRouting } from "@/provider/meridian-routing"
import { routeURLs } from "@/provider/meridian-endpoints"
import { AutoSwitch } from "./auto-switch"
import { NextTurn } from "./next-turn"
import { AutoSwitchAdmission } from "./auto-switch-admission"
import { AutoSwitchSchema } from "./auto-switch-schema"
import { AutoSwitchTranscript } from "./auto-switch-transcript"
import { RecoveryPointerProjection } from "./recovery-pointer-projection"
import { CybersecPreservation } from "./cybersec-preservation"

import { type Tool as AITool, tool, jsonSchema } from "ai"
import type { JSONSchema7 } from "@ai-sdk/provider"
import { SessionCompaction } from "./compaction"
import { compactAgainAt, tokenCount, usable } from "./overflow"
import { SummaryRequest } from "./summary-request"
import {
  canceledPart,
  closedPart,
  continuationPart,
  finishedBy,
  isExplicitInput,
  isLinkedContinuation,
  isQueuedInput,
  isRequeueable,
  leftPart,
  owedContinuation,
  pendingCompactions,
  pendingContinuations,
  recoveredHistory,
  settleContinuation,
  waitForPrompt,
  waitsForPrompt,
  withEndedSteps,
  withoutEnded,
  withoutOwed,
} from "./compaction-continuation"
import {
  compareMessageTime,
  isMachineInput,
  queueRule,
  sameProfile,
  sameRoute,
  takerOf,
  type Profile,
  type QueueRule,
  type Route,
} from "./prompt-profile"
import { SystemPrompt } from "./system"
import { Instruction } from "./instruction"
import { Plugin } from "../plugin"
import { MAX_STEPS_PROMPT } from "@opencode-ai/core/session/runner/max-steps"
import { ToolRegistry } from "@/tool/registry"
import { ToolJsonSchema } from "@/tool/json-schema"
import { McpCatalog } from "@/mcp/catalog"
import { MCP } from "../mcp"
import { LSP } from "@/lsp/lsp"
import { ulid } from "ulid"
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import * as Stream from "effect/Stream"
import { Command } from "../command"
import { pathToFileURL, fileURLToPath } from "url"
import { Config } from "@/config/config"
import { ConfigV1 } from "@opencode-ai/core/v1/config/config"
import { ConfigMarkdown } from "@/config/markdown"
import { SessionSummary } from "./summary"
import { SessionTitle } from "./title"
import { SessionTitleGeneration } from "./title-generation"
import { NamedError } from "@opencode-ai/core/util/error"
import { SessionProcessor } from "./processor"
import { SessionRetry } from "./retry"
import { Tool } from "@/tool/tool"
import { Permission } from "@/permission"
import { SessionStatus } from "./status"
import { SessionPause } from "./pause"
import { SessionArchive } from "./archive"
import { Unarchive } from "@opencode-ai/schema/session-archive"
import type { SessionPauseEvent } from "@opencode-ai/schema/session-pause-event"
import { EffectBridge } from "@/effect/bridge"
import { LLM } from "./llm"
import { Shell } from "@opencode-ai/core/shell"
import { ShellID } from "@/tool/shell/id"
import { ToolBackground } from "@/tool/background"
import { BackgroundJob } from "@/background/job"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Truncate } from "@/tool/truncate"
import { Image } from "@/image/image"
import { decodeDataUrl } from "@/util/data-url"
import { isTextAttachment } from "@/util/media"
import { Process } from "@/util/process"
import { Cause, Clock, Deferred, Effect, Exit, Fiber, Latch, Layer, Option, Scope, Semaphore, Context, Schema, Types } from "effect"
import { isSqlError } from "effect/unstable/sql/SqlError"
import { InstanceState } from "@/effect/instance-state"
import { TaskTool, type TaskPromptOps } from "@/tool/task"
import { SessionRunState } from "./run-state"
import { SessionAbort } from "./abort"
import { LeftSelection } from "./left-selection"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { EventV2Bridge } from "@/event-v2-bridge"
import { EventV2 } from "@opencode-ai/core/event"
import { Database } from "@opencode-ai/core/database/database"
import { DatabaseTransaction } from "@opencode-ai/core/database/transaction"
import { LiveEvents } from "./live-events"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { NonNegativeInt } from "@opencode-ai/core/schema"
import { and, count, desc, eq, inArray, max, ne, or, sql } from "drizzle-orm"
import { MovedPromptAliases } from "./moved-prompt-aliases"
import { MessageTable, PartTable, SessionTable } from "@opencode-ai/core/session/sql"
import { SessionReminders } from "./reminders"
import { NotFoundError } from "@/storage/storage"
import { SessionTools } from "./tools"
import { OwnerQuiescence } from "@/owner/quiescence"
import { Engine } from "@/owner/engine"
import { Runner } from "@/effect/runner"
import { ParkedChildResubmission, type ParkedChildResubmissionInput, type ParkedChildResubmissionResult } from "./parked-child-resubmission"
import { ParkedChildRecovery } from "./parked-child-recovery"
import { StepFailure } from "./step-failure"
import { currentFence, writeExactOwner } from "./exact-owner-fence"
import { resolveResubmittedText } from "./resubmitted-text"
import { BackgroundTask } from "./background-task"
import { FileWork } from "./file-work"
import { nobodyTyped } from "./sender"
import type { ApprovedAction, ApprovedActionReceipt, BackgroundItem } from "@opencode-ai/plugin"
import { ApprovedActionReceiptPart } from "./approved-action-receipt"
import { snapshotWorktree, snapshotWriters } from "@/snapshot/writers"
import { MachineProvenance } from "./machine-provenance"
import { Question } from "@/question"
import { isRecord } from "@/util/record"
import { errorMessage } from "@/util/error"
import { Busy } from "@/busy"

export { ParkedChildResubmissionBody, type ParkedChildResubmissionInput, type ParkedChildResubmissionResult } from "./parked-child-resubmission"

// @ts-ignore
globalThis.AI_SDK_LOG_WARNINGS = false

const decodeMessageInfo = Schema.decodeUnknownExit(SessionV1.Info)
const decodeMessagePart = Schema.decodeUnknownExit(SessionV1.Part)
const decodePromptOrigin = Schema.decodeUnknownOption(SessionV1.PromptOrigin)
const decodeArrival = Schema.decodeUnknownOption(
  Schema.Literals(["prompt", "wake_now", "wake_later", "wake_never", "bash_notice"]),
)
const decodeProvenance = Schema.decodeUnknownOption(
  Schema.Struct({
    provenance: Schema.Struct({ entries: Schema.Array(Schema.Struct({ key: Schema.String, value: Schema.Unknown })) }),
  }),
)
// The exit, matching output or stop of a background command, as Vibeterm's bash notices name themselves.
const BASH_NOTICE = /^vibeterm_bash_(exit|lines|stopped)$/

function routeHistory(messages: SessionV1.WithParts[]) {
  return JSON.stringify(messages.map((msg) =>
    msg.info.role === "user" && msg.info.promptOrigin !== undefined
      ? { ...msg, info: { ...msg.info, promptOrigin: undefined } }
      : msg,
  ))
}

const MAX_MCP_RESOURCE_BLOB_BYTES = 10 * 1024 * 1024
const SUPPORTED_MCP_RESOURCE_ATTACHMENT_MIMES = new Set([
  "application/pdf",
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/webp",
])

const STRUCTURED_OUTPUT_DESCRIPTION = `Use this tool to return your final response in the requested structured format.

IMPORTANT:
- You MUST call this tool exactly once at the end of your response
- The input must be valid JSON matching the required schema
- Complete all necessary research and tool calls BEFORE calling this tool
- This tool provides your final answer - no further actions are taken after calling it`

const STRUCTURED_OUTPUT_SYSTEM_PROMPT = `IMPORTANT: The user has requested structured output. You MUST use the StructuredOutput tool to provide your final response. Do NOT respond with plain text - you MUST call the StructuredOutput tool with your answer formatted according to the schema.`

function mcpResourceBase64Size(value: string) {
  const trimmed = value.replace(/\s/g, "")
  const padding = trimmed.endsWith("==") ? 2 : trimmed.endsWith("=") ? 1 : 0
  return Math.max(0, Math.floor((trimmed.length * 3) / 4) - padding)
}

function formatMcpResourceBytes(value: number) {
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${Math.ceil(value / 1024)} KB`
  return `${Math.ceil(value / (1024 * 1024))} MB`
}

const COMPACTION_DEBUG_LOG = path.join(Global.Path.log, "compaction-debug.log")
let compactionDebugDirectory: Promise<string | undefined> | undefined

function compactionDebug(input: {
  event: string
  sessionID: SessionID
  step: number
  payload?: Record<string, unknown>
}) {
  return Effect.tryPromise(async () => {
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      event: input.event,
      sessionID: input.sessionID,
      step: input.step,
      ...(input.payload ?? {}),
    })
    compactionDebugDirectory ??= mkdir(path.dirname(COMPACTION_DEBUG_LOG), { recursive: true })
    await compactionDebugDirectory
    await appendFile(COMPACTION_DEBUG_LOG, line + "\n")
  }).pipe(Effect.ignore)
}

function modelNotFound(err: Provider.ModelNotFoundError) {
  const hint = err.suggestions?.length ? ` Did you mean: ${err.suggestions.join(", ")}?` : ""
  return new NamedError.Unknown({ message: `Model not found: ${err.providerID}/${err.modelID}.${hint}` }).toObject()
}

// The end-of-turn rule lives with the messages, so admission of a resubmission reads it the same way.
const { endsTurn, hasOutstandingTurn, isOrphanedInterruptedTool } = MessageV2

function isLoopTask(msg: SessionV1.WithParts) {
  return msg.parts.some((part) => part.type === "compaction" || part.type === "subtask")
}

/** The reply of a `!` command. It has no finish, like a step a killed engine left, but such a step starts with a step-start. */
function isShellReply({ info, parts }: SessionV1.WithParts) {
  return info.role === "assistant" && !info.finish && !parts.some((part) => part.type === "step-start") &&
    parts.some((part) => part.type === "tool" && part.tool === ShellID.ToolID)
}

/** Whether the turn whose newest step is `step` goes on. A `!` command asks for no answer: the step before it decides. */
function turnGoesOn(msgs: SessionV1.WithParts[], step: SessionV1.WithParts) {
  if (!isShellReply(step)) return hasOutstandingTurn(step)
  const last = newestStep(msgs.filter((msg) => !isShellReply(msg))).assistant
  const before = last && !last.error && msgs.find((msg) => msg.info.id === last.id)
  return !!before && hasOutstandingTurn(before)
}

/*
 * With `queued_prompts: "turn_end"`, a turn still in its tool chain reads no user input stored after its own prompt.
 * Those prompts and notes stay in history and the loop answers them once the turn ends. A compaction or subtask
 * request is the loop's own work rather than input, so it is never held.
 */
function holdForTurnEnd(msgs: SessionV1.WithParts[]) {
  const last = MessageV2.latest(msgs).assistant
  const step = last && msgs.findLast((msg) => msg.info.id === last.id)
  // A step without a finish is one a killed engine left: its prompt has no answer yet, and goes on alone too.
  if (!last || last.error || !step || (last.summary && !last.finish)) return msgs
  if (!turnGoesOn(msgs, step)) return msgs
  const prompt = msgs.find((msg) => msg.info.id === last.parentID)?.info
  if (!prompt) return msgs
  return msgs.filter(
    (msg) =>
      msg.info.role !== "user" ||
      compareMessageTime(msg.info, prompt) <= 0 ||
      isLoopTask(msg),
  )
}

/*
 * Once the held turn has ended, the prompts and notes it held are what the loop answers next, but they are stored
 * where they arrived, between that turn's tool steps. Sent in that order the request ends with the turn's own final
 * answer and the model finds no new input: on 2026-11-11 it answered a held note with "your latest message arrived
 * empty". Every user message stored after the prompt the ended turn answered, and placed before that turn's final
 * step, goes after that step instead, in its stored order. This changes only what the model is sent.
 */
function answerAfterTurn(msgs: SessionV1.WithParts[]) {
  const last = MessageV2.latest(msgs).assistant
  const index = last ? msgs.findLastIndex((msg) => msg.info.id === last.id) : -1
  if (!last?.finish || last.error || index === -1) return msgs
  if (hasOutstandingTurn(msgs[index])) return msgs
  const prompt = msgs.find((msg) => msg.info.id === last.parentID)?.info
  if (!prompt) return msgs
  const held = (msg: SessionV1.WithParts, position: number) =>
    position < index && msg.info.role === "user" && compareMessageTime(msg.info, prompt) > 0
  const moved = msgs.filter(held)
  if (moved.length === 0) return msgs
  const kept = msgs.filter((msg, position) => !held(msg, position))
  const after = kept.findIndex((msg) => msg.info.id === last.id) + 1
  return [...kept.slice(0, after), ...moved, ...kept.slice(after)]
}

/*
 * A prompt is stored where it arrived, but steps can run without it after that: it waits on its profile, or came in
 * while a step was starting. The model gets it after the last such step, as the transcript shows it. The place comes
 * from the steps' parents, so every later request has it there too: moved only while it is unread, a prompt went back
 * among the older steps one step later, which rewrote the history already sent.
 */
function placeWhereRead(msgs: SessionV1.WithParts[]) {
  const users = new Map(msgs.flatMap((msg) => (msg.info.role === "user" ? [[msg.info.id, msg.info] as const] : [])))
  const after = new Map<number, SessionV1.WithParts[]>()
  const moved = new Set<SessionV1.WithParts>()
  for (const [position, msg] of msgs.entries()) {
    if (msg.info.role !== "user" || MessageV2.isNotice(msg) || isLoopTask(msg)) continue
    let missed: number | undefined
    for (let index = position + 1; index < msgs.length; index++) {
      const step = msgs[index].info
      if (step.role !== "assistant" || step.summary) continue
      const answers = users.get(step.parentID)
      if (!answers || compareMessageTime(answers, msg.info) >= 0) break
      missed = index
    }
    if (missed === undefined) continue
    moved.add(msg)
    after.set(missed, [...(after.get(missed) ?? []), msg])
  }
  if (moved.size === 0) return msgs
  return msgs.flatMap((msg, index) => [...(moved.has(msg) ? [] : [msg]), ...(after.get(index) ?? [])])
}

// Raw row order can differ from model order after compaction, so each cohort is selected by its stored chronology. The
// result keeps the stored order; `placeWhereRead` and `answerAfterTurn` order a model request. A turn a person `canceled`
// holds nothing back, though its newest step ended on tool calls.
// A linked turn (`linked`, its input) answers its own waiter first: everything a person, or a machine that chose a
// profile, stored after it waits for it to end, and with `turn_end` all other input does too. Machine input that chose
// none is read on the linked route. No queue rule, model match or prompt behind a continuation steers it.
function projectTurnHistory(
  msgs: SessionV1.WithParts[],
  rule: QueueRule,
  exact?: MessageID,
  chosen?: Profile,
  canceled = false,
  linked?: SessionV1.User,
) {
  const last = MessageV2.latest(msgs).assistant
  const continuation = pendingContinuation(msgs, last)
  const target = exact && msgs.find((msg) => msg.info.id === exact)?.info
  const pinned = target?.role === "user" && !(continuation?.id === target.id && msgs.some((msg) =>
    isExplicitInput(msg) && compareMessageTime(msg.info, continuation) > 0)) ? target : undefined
  const parentMsg = last && msgs.find((msg) => msg.info.id === last.parentID)
  const parent = parentMsg?.info
  const step = last && msgs.find((msg) => msg.info.id === last.id)
  // A pending continuation opens a turn of its own, though the step it was cut off after ended on tool calls.
  const active = !pinned && !canceled && !continuation && parent?.role === "user" && !!step && !last?.error &&
    turnGoesOn(msgs, step)
  if (!pinned && !linked && rule.turnEnd && !canceled && !continuation && (active || !parent || !hasCompactionCohort(msgs, parent))) {
    return holdForTurnEnd(msgs)
  }
  const oldestAfter = (
    after: SessionV1.Info | undefined,
    accept: (user: SessionV1.User, msg: SessionV1.WithParts) => boolean,
  ) => {
    let oldest: SessionV1.User | undefined
    for (const msg of msgs) {
      const user = msg.info
      if (user.role !== "user" || MessageV2.isNotice(msg) || isLoopTask(msg)) continue
      if (after && compareMessageTime(user, after) <= 0) continue
      if ((!oldest || compareMessageTime(user, oldest) < 0) && accept(user, msg)) oldest = user
    }
    return oldest
  }
  // A person's waiting prompt goes first, and machine input waiting with it is answered on its profile
  // (ses_db3847fb5ffejnoEK26vSvBe4c, 2026-12-17: after an abort, notices stamped with an earlier GPT agent ran ahead of
  // three Opus prompts the person had typed since).
  // Otherwise the oldest waiting input runs on its own stamp when its sender chose it: a typed prompt, or a Vibeterm
  // delivery whose explicit agent, model or variant changed the session's chosen profile. Other machine input runs on
  // the session's chosen profile: a plain delivery or a derived notice (OMO, bash) only copies a stamp it saw. Taking
  // the newest typed prompt's profile instead ran every delivery on whatever the person last typed, in both
  // directions (2026-12-19: Claude deliveries ran on GPT in ses_d887e9c9affe and ses_db3847fb5ffe, a GPT wake ran on
  // Claude in ses_ef8235798ffe).
  // A turn that such input opened keeps the profile chosen when it started for every later step of its tool chain;
  // a choice admitted since would switch it mid-turn (ses_db3847fb5ffejnoEK26vSvBe4c, 2026-12-18: an Opus step 0,
  // then GPT). One that a tool chain already running took in opened nothing: that turn keeps the profile of the newest
  // input it has read, not of one still waiting behind it.
  // The turn a compaction interrupted goes on with a prompt a person queued behind it (`takerOf`), on that prompt's
  // profile; until there is one, on its own. A linked turn goes first, and nothing steers it.
  const steer = !active && !pinned && !linked
    ? continuation
      ? takerOf(rule, promptsBehind(msgs, continuation), continuation) ?? continuation
      : oldestAfter(parent, (_, msg) => !isMachineInput(msg))
    : undefined
  const first = active ? parent
    : linked && (!parent || compareMessageTime(parent, linked) < 0) ? linked
    : steer ?? oldestAfter(parent, () => true)
  const firstMsg = !pinned && !steer && first?.role === "user" ? msgs.find((msg) => msg.info.id === first.id) : undefined
  const turnStart = active ? msgs.find((msg) => msg.info.role === "assistant" && msg.info.parentID === parent?.id)?.info : undefined
  const earlier = turnStart && MessageV2.latest(msgs.filter((msg) => compareMessageTime(msg.info, turnStart) < 0)).assistant
  const earlierStep = earlier && !earlier.error && msgs.find((msg) => msg.info.id === earlier.id)
  const takenIn = !!earlierStep && hasOutstandingTurn(earlierStep)
  // What the turn has read so far. A plain delivery in it chose nothing, so an input that did keeps deciding.
  const newestDeciding = () => {
    const opener = turnOpener(msgs, parent)
    const read = (msg: SessionV1.WithParts) =>
      !isDerivedInput(msg.parts) && !!parent && compareMessageTime(msg.info, parent) <= 0
    return newestUser(msgs, (msg) => read(msg) && !!opener && compareMessageTime(msg.info, opener) >= 0 &&
      (!isMachineInput(msg) || choseProfile(msgs, msg))) ?? newestUser(msgs, read)
  }
  const governing: Profile | undefined =
    steer ??
    (firstMsg && isMachineInput(firstMsg) && !choseProfile(msgs, firstMsg)
      ? linked ? linked : active
        ? (takenIn
            ? newestDeciding()
            : newestUser(msgs, (msg) => wroteRow(msg) && !!turnStart && compareMessageTime(msg.info, turnStart) < 0)) ?? chosen
        : chosen ?? newestUser(msgs, wroteRow)
      : undefined)
  const profile: Profile | undefined = governing ?? (first?.role === "user" ? first : undefined)
  // Inputs that chose another profile wait for a turn of their own. A running turn matching by model reads the ones on
  // its model and goes on with the newest one's agent and variant. A person who asked for another model and then sent a
  // prompt on the turn's own again went back to it, so both are read now, on the turn's model.
  const byModel = !linked && (active || !!continuation) && !rule.turnEnd && rule.match === "model"
  const chose = (msg: SessionV1.WithParts) =>
    continuation ? isExplicitInput(msg) : !isMachineInput(msg) || (!steer && choseProfile(msgs, msg))
  const matches = (user: SessionV1.User) =>
    !!profile && (byModel ? sameRoute(user.model, profile.model) : sameProfile(user, profile))
  const returned = active && byModel && first
    ? newestUser(msgs, (msg) =>
        isExplicitInput(msg) && matches(msg.info) && compareMessageTime(msg.info, first) > 0)
    : undefined
  const cutoff = !pinned && first?.role === "user" && profile
    ? linked
      ? oldestAfter(first, (_, msg) => !continuationPart(msg) && (rule.turnEnd || !isMachineInput(msg) || choseProfile(msgs, msg)))
      : oldestAfter(returned ?? first, (user, msg) => !matches(user) && chose(msg))
    : undefined
  const steered = active && byModel && first
    ? newestUser(msgs, (msg) =>
        msg.info.role === "user" && chose(msg) && matches(msg.info) && compareMessageTime(msg.info, first) > 0 &&
        (!cutoff || compareMessageTime(msg.info, cutoff) < 0))
    : undefined
  const kept = pinned || cutoff
    ? msgs.filter((msg) => {
        if (msg.info.role !== "user" || MessageV2.isNotice(msg) || isLoopTask(msg)) return true
        if (pinned) return compareMessageTime(msg.info, pinned) <= 0
        return !cutoff || compareMessageTime(msg.info, cutoff) < 0
      })
    : msgs
  return profile && !pinned
    ? adoptProfile(kept, steered ?? profile, (info) => !!parent && compareMessageTime(info, parent) < (active ? 0 : 1))
    : kept
}

/** What a person typed after a compaction's `continuation`, oldest first. */
function promptsBehind(msgs: SessionV1.WithParts[], continuation: SessionV1.User) {
  return msgs
    .filter(isExplicitInput)
    .map((msg) => msg.info)
    .filter((info) => compareMessageTime(info, continuation) > 0)
    .toSorted(compareMessageTime)
}

// The input that opened the running turn, whose newest step answers `parent`: back through the steps that went on to
// another one.
function turnOpener(msgs: SessionV1.WithParts[], parent?: SessionV1.Info) {
  const steps = msgs
    .filter((msg) => msg.info.role === "assistant" && !msg.info.summary)
    .toSorted((left, right) => compareMessageTime(right.info, left.info))
  let opener = parent
  for (const step of steps.slice(1)) {
    if (step.info.role !== "assistant" || step.info.error || !hasOutstandingTurn(step)) break
    const parentID = step.info.parentID
    opener = msgs.find((msg) => msg.info.id === parentID)?.info ?? opener
  }
  return opener
}

function newestUser(msgs: SessionV1.WithParts[], accept: (msg: SessionV1.WithParts) => boolean) {
  let newest: SessionV1.User | undefined
  for (const msg of msgs) {
    const user = msg.info
    if (user.role !== "user" || MessageV2.isNotice(msg) || isLoopTask(msg) || !accept(msg)) continue
    if (!newest || compareMessageTime(user, newest) > 0) newest = user
  }
  return newest
}

/*
 * How a message reached the session, or undefined for one that never moves a call. Vibeterm names it on its inbox
 * receipt part, the only place that tells wake=later from wake=never (both are stored without starting a turn) and a
 * prompt a person typed in Portal from a notice.
 *
 * A notice about background work moves nothing: the call it moved would send the next one, and so on while the model
 * keeps starting long calls. A Vibeterm that does not name them yet is recognized by the call its provenance
 * binds, which only Vibeterm writes; the text could say anything.
 */
function arrivalOf(msg: SessionV1.WithParts, noReply: boolean): ToolBackground.Arrival | undefined {
  const texts = msg.parts.filter((part) => part.type === "text")
  const receipt = texts.find((part) => part.metadata?.vibetermInboxReceipt !== undefined)
  const named = Option.getOrUndefined(decodeArrival(receipt?.metadata?.vibetermInboxArrival))
  if (named) return named === "bash_notice" ? undefined : named
  const calls = texts.flatMap((part) =>
    Option.toArray(decodeProvenance(part.metadata?.vibeterm)).map(
      ({ provenance }) => provenance.entries.find((entry) => entry.key === "call")?.value,
    ),
  )
  if (calls.length > 0 && calls.every((call) => isRecord(call) && BASH_NOTICE.test(String(call.value)))) return undefined
  if (noReply) return "wake_never"
  // A subagent's result carries no mark of Vibeterm's, but nobody typed it.
  const written = texts.length === 0 || texts.some((part) => !part.synthetic)
  return isMachineInput(msg) || !written ? "wake_now" : "prompt"
}

/*
 * A notice Vibeterm sends on its own (a session's finish, a watcher or outbox notification, an abort reason) names
 * its sender and kind in the part's metadata. Nobody asked for the turn it starts, so it leaves the session's
 * next-turn override for a prompt somebody sent.
 */
function isVibetermNotice(part: PromptInput["parts"][number]) {
  return part.type === "text" && typeof part.metadata?.source === "string" && typeof part.metadata.kind === "string"
}

function profileOf(step: SessionV1.Assistant): Profile {
  return { agent: step.agent, model: { providerID: step.providerID, modelID: step.modelID, variant: step.variant } }
}

// Input whose stamp the session row took when it was admitted: not a derived notice, a one-turn profile, or a linked
// turn's input or continuation, which run on another route than the row's.
function wroteRow(msg: SessionV1.WithParts) {
  return !isDerivedInput(msg.parts) && !MessageV2.isOneTurn(msg.info) &&
    !(msg.info.role === "user" && msg.info.resubmittedFrom) && !isLinkedContinuation(msg)
}

/*
 * Machine input whose sender named its profile. A delivery always arrives stamped: the inbox fills a plain one from the
 * session row, so only a stamp that differs from the row it was admitted over was an explicit agent, model or variant.
 * Admission records that as `profileChosen`. A row from before that mark is compared with the newest input that wrote
 * the row, which a compaction may have taken out of view: then it counts as plain. A one-turn profile
 * (MessageV2.isOneTurn) is always explicit and never wrote the row.
 */
function choseProfile(msgs: SessionV1.WithParts[], msg: SessionV1.WithParts) {
  if (msg.info.role !== "user" || isDerivedInput(msg.parts)) return false
  if (MessageV2.isOneTurn(msg.info) || msg.info.profileChosen) return true
  const info = msg.info
  const previous = newestUser(msgs, (other) => wroteRow(other) && compareMessageTime(other.info, info) < 0)
  return !!previous && !sameProfile(previous, info)
}

// Providers whose sessions never leave the accounts they stand for.
const ACCOUNT_CLASSES: ReadonlySet<string> = new Set(["anthropic-cybersec", "anthropic-restricted"])

// Whether the prompt's own fields, resolved to `profile`, name something other than the session's stored choice.
function namesOtherProfile(input: Pick<PromptInput, "agent" | "model" | "variant">, profile: Profile, session: Session.Info) {
  const own = chosenProfile(session)
  if (!own) return false
  return (input.agent !== undefined && profile.agent !== own.agent) ||
    (input.model !== undefined && !sameRoute(profile.model, own.model)) ||
    (input.variant !== undefined && (profile.model.variant ?? "default") !== (own.model.variant ?? "default"))
}

function chosenProfile(session: Session.Info): Profile | undefined {
  if (!session.agent || !session.model) return undefined
  const variant = session.model.variant && session.model.variant !== "default" ? session.model.variant : undefined
  return {
    agent: session.agent,
    model: {
      providerID: ProviderV2.ID.make(session.model.providerID),
      modelID: ModelV2.ID.make(session.model.id),
      ...(variant ? { variant } : {}),
    },
  }
}

// The turn reads its agent and model from its newest input, so queued machine input answered with other input is
// projected onto that input's profile. Only what the loop reads changes; stored rows keep their own stamp.
function adoptProfile(
  msgs: SessionV1.WithParts[],
  steer: Profile,
  answered: (info: SessionV1.Info) => boolean,
) {
  return msgs.map((msg) => {
    const info = msg.info
    if (info.role !== "user" || !isMachineInput(msg)) return msg
    if (sameProfile(info, steer) && (!steer.promptOptions || info.promptOptions === steer.promptOptions)) return msg
    if (MessageV2.isNotice(msg) || isLoopTask(msg) || answered(info)) return msg
    return { ...msg, info: { ...info, agent: steer.agent, model: steer.model, promptOptions: steer.promptOptions ?? info.promptOptions } }
  })
}

/*
 * What the turn whose newest step is `running` has read: every input after the one answered by the step before that
 * turn. The turn is bounded by its steps, not by when an input came in. A wake can be older than the canceled
 * compaction it is answered after: one that was already waiting, or one a summary moved ahead of the continuation.
 */
function readByTurn(msgs: SessionV1.WithParts[], running: SessionV1.Assistant, canceled: SessionV1.Info) {
  const before = msgs
    .filter((msg) => msg.info.role === "assistant" && !msg.info.summary && compareMessageTime(msg.info, running) < 0)
    .toSorted((left, right) => compareMessageTime(right.info, left.info))
    .find((msg) => compareMessageTime(msg.info, canceled) <= 0 || !hasOutstandingTurn(msg) ||
      (msg.info.role === "assistant" && msg.info.error))?.info
  const input = (step: SessionV1.Info | undefined) =>
    step?.role === "assistant" ? msgs.find((msg) => msg.info.id === step.parentID)?.info : undefined
  const parent = input(running)
  // A summary moves an input to a new ID, which a kept step does not follow. What came after that step is unread too.
  const answered = input(before) ?? before
  if (!parent) return []
  // The step before can have answered `parent` too, when it failed and was tried again.
  return msgs.filter((msg) => msg.info.id === parent.id || (
    msg.info.role === "user" && !MessageV2.isNotice(msg) && !msg.parts.some((part) => part.type === "compaction") &&
    compareMessageTime(msg.info, parent) < 0 && (!answered || compareMessageTime(msg.info, answered) > 0)))
}

// Whether a session at rest still owes work: its last step stopped at a tool call, or a prompt came in that no step
// has read. An interrupted step is finished business: whoever stopped it decides when it goes on. A command's step counts:
// nothing has read its result yet, and a person can have ended the turn there.
function leftUnfinished(msgs: SessionV1.WithParts[]) {
  const { assistant } = newestStep(msgs)
  return (!!assistant && !assistant.error && !endsTurn(assistant) && assistant.finish === "tool-calls") || promptWaits(msgs)
}

/** The input that came in after what `step` answered. */
function unreadAfter(msgs: SessionV1.WithParts[], step: SessionV1.Assistant | undefined) {
  const answered = step && (msgs.find((msg) => msg.info.id === step.parentID)?.info ?? step)
  return msgs.filter((msg) => msg.info.role === "user" && !MessageV2.isNotice(msg) && !isLoopTask(msg) &&
    (!answered || compareMessageTime(msg.info, answered) > 0))
}

// A command's step reads no prompt, so one stored before it can still wait. A command that step answered does not, nor does a
// note admitted with noReply, which asked for no turn. A row from before that mark may be a note or a prompt: it still counts.
function promptWaits(msgs: SessionV1.WithParts[]) {
  const { assistant } = latestWork(msgs)
  const ran = new Set(msgs.flatMap((msg) =>
    msg.info.role === "assistant" && MessageV2.answersSubtask(msg, msgs) ? [msg.info.parentID] : []))
  const { user } = newestStep(msgs.filter(({ info }) => !ran.has(info.id) && (info.role !== "user" || info.noReply !== true)))
  return user !== undefined && MessageV2.isAfter(user, assistant)
}

/**
 * Whether a run whose turn ended at this step stops there, before what waits behind the turn. After a cancel that is meant to
 * stay. A linked turn goes again for it unless it failed; any other goes on in the same run, also past a prompt that never
 * fits, but not past another failure, a rejection or a structured answer.
 */
function stopsBefore({ info }: SessionV1.WithParts, linked: boolean) {
  if (info.role !== "assistant" || MessageV2.isCanceled(info) || info.ended === "cancel") return false
  if (info.error) return linked || !SessionV1.ContextOverflowError.isInstance(info.error)
  return !linked && endsTurn(info)
}

/** The newest step, a command's included, and the newest input: where the session stopped. */
function newestStep(msgs: SessionV1.WithParts[]) {
  // A summary that failed is not a step of the work, nor is one a killed process left with neither an error nor a finish.
  // One that succeeded is: what it interrupted was settled with it.
  return MessageV2.latest(
    msgs.filter(
      ({ info, parts }) =>
        !(info.role === "assistant" && info.summary && (info.error || !info.finish)) &&
        !parts.some((part) => part.type === "compaction"),
    ),
  )
}

// A prompt that asked for a run of its own: not a note, the loop's own request, or one of the session's linked inputs.
function asksForRun(msg: SessionV1.WithParts, linked: ReadonlySet<string>) {
  return msg.info.role === "user" && msg.info.noReply !== true && !linked.has(msg.info.id) && !MessageV2.isNotice(msg) &&
    !isLoopTask(msg) && !continuationPart(msg)
}

/**
 * The newest step of the turn itself. The step that ran a stored subtask command is not one: it has the subtask's agent and
 * model, and answers the command, not the turn.
 */
function latestWork(msgs: SessionV1.WithParts[]) {
  return newestStep(msgs.filter((msg) => !MessageV2.answersSubtask(msg, msgs)))
}

function pendingContinuation(msgs: SessionV1.WithParts[], last: SessionV1.Assistant | undefined) {
  // Use stored chronology: compacted history can place an older retained turn after the summary.
  return newestUser(msgs, (msg) => (!last || compareMessageTime(msg.info, last) > 0) && !!continuationPart(msg))
}

function hasCompactionCohort(msgs: SessionV1.WithParts[], answered: SessionV1.Info) {
  const part = msgs.findLast((msg) => continuationPart(msg))
  const end = part && continuationPart(part)?.metadata?.compaction_queue_end
  const tail = end && msgs.find((msg) => msg.info.id === end)
  return !!tail && compareMessageTime(tail.info, answered) > 0
}

/** Why the prompt a step answered stays unanswered once compacting cannot make the conversation fit. */
function tooLarge(msgs: SessionV1.WithParts[], prompt: MessageID, reason: string) {
  const toolsRan = msgs.some((msg) => msg.info.role === "assistant" && msg.info.parentID === prompt && msg.parts.some(MessageV2.mayHaveRun))
  return new SessionV1.ContextOverflowError({
    message:
      `This prompt was not answered: the conversation no longer fits the model, and ${reason}. ` +
      (toolsRan ? "What its tools did is kept in the conversation. " : "") +
      "Compact before an earlier message or switch to a model with a larger context, then send it again.",
  }).toObject()
}

/** The prompt a step answered. */
function userOf(msgs: SessionV1.WithParts[], step: SessionV1.Assistant) {
  const info = msgs.find((msg) => msg.info.id === step.parentID)?.info
  return info?.role === "user" ? info : undefined
}

/** The last finished step that says how full the conversation is. The count comes last, so a stream that broke has none. */
function lastCountedStep(msgs: SessionV1.WithParts[]) {
  return MessageV2.latest(msgs.filter(({ info }) => info.role === "assistant" && (info.summary || tokenCount(info.tokens) > 0))).finished
}

/**
 * The compaction since the last summary whose tries all failed or were put off for a person's message, with the
 * conversation it was for: the next one would end the same way. A fault of the provider or an account may be over by the
 * next run.
 */
function failedCompaction(stored: SessionV1.WithParts[]) {
  const lasts = ({ error, providerID }: SessionV1.Assistant) =>
    !error || (!SessionV1.AbortedError.isInstance(error) && !SessionRetry.isFault(error, providerID))
  const attempt = stored
    .flatMap(({ info }) =>
      info.role === "assistant" && info.summary && info.finish && lasts(info) ? [info] : [])
    .toSorted(compareMessageTime)
    .at(-1)
  if (!attempt?.error) return
  const messages = MessageV2.withoutFailedCompactions(stored).filter(({ info }) => compareMessageTime(info, attempt) < 0)
  const counted = lastCountedStep(messages)
  return counted && !counted.summary ? { messages, counted, model: { providerID: attempt.providerID, modelID: attempt.modelID } } : undefined
}

/**
 * Whether Meridian left old messages out of this step and a compaction would help the next one on `route`. It would not
 * when the first step there behind the last summary was cut as well: the conversation did not fit even then. What another
 * model or provider was sent says nothing about this one.
 */
function lostHistory(msgs: SessionV1.WithParts[], step: SessionV1.Assistant, route: Route) {
  if (!step.historyOmitted || !sameRoute(step, route)) return false
  const summary = MessageV2.newestSummary(msgs)?.info
  return !summary || msgs.some(({ info }) => info.role === "assistant" && !info.summary && !info.historyOmitted &&
    sameRoute(info, route) && tokenCount(info.tokens) > 0 && compareMessageTime(info, summary) > 0)
}

function turnAt(msgs: SessionV1.WithParts[]) {
  const latest = MessageV2.latest(msgs)
  const assistantMessage = msgs.findLast((msg) => msg.info.id === latest.assistant?.id)
  // A stop with tool calls still needs to send their results back to the model.
  const hasToolCalls =
    assistantMessage?.parts.some(
      (part) => part.type === "tool" && !part.metadata?.providerExecuted && !isOrphanedInterruptedTool(part),
    ) ?? false
  const ended =
    !!latest.assistant?.finish &&
    (endsTurn(latest.assistant) || (!["tool-calls", "unknown"].includes(latest.assistant.finish) && !hasToolCalls))
  const finished = ended && latest.assistant?.parentID === latest.user?.id
  const answered = msgs.find((msg) => msg.info.id === latest.assistant?.parentID)?.info
  // Whatever came in since the prompt this turn answered asked for no turn. A summary answers no prompt.
  const leavesNotes = ended && !finished && !latest.assistant?.summary && !!answered && msgs.every((msg) =>
    msg.info.role !== "user" || msg.info.noReply === true || MessageV2.isNotice(msg) ||
    compareMessageTime(msg.info, answered) <= 0)
  return { latest, assistantMessage, hasToolCalls, finished, leavesNotes }
}

/**
 * What an unpause with a chosen agent and model changes: the newest input first and, when that is a compaction that still
 * waits, also the one the turn goes on with if the compaction fails.
 */
function resumedInputs(msgs: SessionV1.WithParts[]) {
  const { user, tasks } = MessageV2.latest(msgs)
  if (!user) return []
  const waiting = new Set<string>(tasks.flatMap((task) => (task.type === "compaction" ? [task.messageID] : [])))
  if (!waiting.has(user.id)) return [user.id]
  const work = turnAt(msgs.filter(({ info }) => !waiting.has(info.role === "assistant" && info.summary ? info.parentID : info.id)))
  return work.finished || !work.latest.user ? [user.id] : [user.id, work.latest.user.id]
}

/*
 * Which prompts a paused session holds until unpause. Decided 2026-11-14: everything that does not ask to unpause,
 * which is all automated input (other sessions' prompts, schedules, OMO and bash notices); a person's send from the
 * TUI composer or Portal passes `unpause: true` and runs the deferred calls first, then itself.
 */
function heldWhilePaused(input: PromptInput) {
  return input.unpause !== true
}

/*
 * A no-routable-account park refuses one route - a provider and model, which carries the pool, a CVP requirement
 * or a pinned account - not the session. A prompt that names another route is not held by it: the park lifts and
 * that prompt runs (ses_e13fbe595ffeLpn236oxJ7OIZe, 2026-11-19: a prompt pinned to an account with allowance
 * waited behind a park on the cybersec route until a person unpaused it).
 */
function liftedByRoute(session: Session.Info, pause: SessionPause.Info, prompt: SessionV1.User) {
  // A pause that names a route holds only that route: a person who takes a park over takes the route out of it. One over a
  // linked input (a recovery, or a refusal that proves the input unsent) holds that input, whoever set it: lifting it has
  // to send the input, which only an unpause or a resubmission asks for. A park a linked turn waits in is not escaped
  // either: that turn goes first.
  const holdsInput = ParkedChildRecovery.isRecovery(pause) || ParkedChildRecovery.reopensReceipt(session, pause)
  const refused = pause.error?.model
  return !holdsInput && refused !== undefined && pause.root === undefined && !pause.error?.linkedMessageID && !sameRoute(refused, prompt.model)
}

type DeferredToolPart = SessionV1.ToolPart & { state: SessionV1.ToolStatePending }

function isDeferredToolPart(part: SessionV1.Part): part is DeferredToolPart {
  return part.type === "tool" && SessionPause.isDeferred(part)
}

// The deferred call settled as one that never ran and never will.
function discardedPart(part: DeferredToolPart, error: string, at: number): SessionV1.ToolPart {
  return {
    ...part,
    state: {
      status: "error",
      input: part.state.input,
      error,
      metadata: { ...part.state.metadata, discarded: true },
      time: { start: at, end: at },
    },
  }
}

function sourceOf(source: SessionPauseEvent.NoticeSource | undefined): SessionPauseEvent.NoticeSource {
  const value = source ?? { kind: "api" as const }
  // The TUI asks for its own session, so the machine it runs on is this one.
  if (value.kind !== "tui" || value.machine || !process.env.VIBETERM_MACHINE_NAME) return value
  return { ...value, machine: process.env.VIBETERM_MACHINE_NAME }
}

export interface Interface {
  readonly cancel: (sessionID: SessionID, options?: SessionAbort.CancelOptions) => Effect.Effect<void>
  /** Cancels the run `run` (`SessionRunState.current`) and tells whether it did. A later run goes on. */
  readonly cancelRun: (sessionID: SessionID, run: string, options?: SessionAbort.CancelOptions) => Effect.Effect<boolean>
  readonly exactAbort: SessionRunState.Interface["exactAbort"]
  readonly prompt: (
    input: PromptInput,
    admission?: Deferred.Deferred<void, AdmissionError>,
  ) => Effect.Effect<SessionV1.WithParts, PromptError>
  readonly settleApprovedAction: (input: ApprovedActionReceipt) => Effect.Effect<Awaited<ReturnType<ApprovedAction["settle"]>>>
  readonly receiptApprovedAction: (input: ApprovedActionReceipt) => Effect.Effect<Awaited<ReturnType<ApprovedAction["receipt"]>>>
  readonly loop: (input: LoopInput) => Effect.Effect<SessionV1.WithParts, FencedRunError>
  /**
   * Runs the compaction that `request` stores and names. A Stop reaches it from the call on. Told that one came, `request`
   * can store nothing, and then nothing runs.
   */
  readonly compact: <E>(
    sessionID: SessionID,
    request: (stopped: () => boolean) => Effect.Effect<MessageID | undefined, E>,
  ) => Effect.Effect<void, FencedRunError | E>
  readonly shell: (
    input: ShellInput,
  ) => Effect.Effect<
    SessionV1.WithParts,
    Session.BusyError | SessionArchive.Error | FencedRunError | MachineProvenance.ExecutionHomeChangedAfterAdmission
  >
  readonly command: (input: CommandInput) => Effect.Effect<SessionV1.WithParts, PromptError>
  readonly resolvePromptParts: (template: string) => Effect.Effect<PromptInput["parts"]>
  readonly unqueue: (input: {
    sessionID: SessionID
    messageID: MessageID
  }) => Effect.Effect<SessionV1.WithParts, NotQueuedError | NotFoundError | MessageHistoryState.Error>
  /**
   * Starts a turn that reads the queued notes. With `messageID`, that note asks for a turn from now on, also while one
   * runs: the running turn answers it, or goes again as it ends when it had read the history for the last time. A
   * refusal changes nothing; `empty` then means that a step has read the note.
   */
  readonly sendNow: (
    sessionID: SessionID,
    messageID?: MessageID,
  ) => Effect.Effect<MessageID[], SendNowRefusedError | FencedRunError>
  /** After a redo: starts the turn that input stored beside the undo had asked for. Notes among `kept` start none. */
  readonly answerKept: (sessionID: SessionID, kept: readonly MessageID[]) => Effect.Effect<void>
  readonly pause: (input: PauseInput) => Effect.Effect<PauseResult, MessageHistoryState.Error>
  readonly unpause: (input: UnpauseInput) => Effect.Effect<UnpauseResult, SessionPause.ChangedError | FencedRunError>
  readonly resubmitParkedChild: (input: ParkedChildResubmissionInput) => Effect.Effect<ParkedChildResubmissionResult>
  /** Re-parks one child whose resubmission lost its engine; sends nothing. */
  readonly recoverParkedChild: (input: {
    readonly sessionID: SessionID
    readonly fence: ParkedChildResubmissionInput["fence"]
  }) => Effect.Effect<ParkedChildRecovery.Recovered>
  /** Re-parks the children with open receipts whose engine is gone; returns how many it re-parked. */
  readonly recoverParkedChildren: () => Effect.Effect<number>
  readonly discard: (
    input: DiscardInput,
  ) => Effect.Effect<DiscardResult, Session.BusyError | SessionPause.ChangedError | MessageHistoryState.Error>
}

/**
 * Send now was refused. `busy`: a turn is running, and it reads the queued messages itself; for a note asked for by name,
 * the session kept changing while it was checked, so ask again. `empty`: nothing waits after the last assistant message.
 * `paused` and `archived`: the session must be resumed or unarchived first.
 */
export class SendNowRefusedError extends Schema.TaggedErrorClass<SendNowRefusedError>()("SessionSendNowRefusedError", {
  sessionID: SessionID,
  reason: Schema.Literals(["busy", "empty", "paused", "archived"]),
}) {}

/**
 * Unqueue was refused. `idle`: no turn is running that the prompt waits behind. `started`: the running turn has
 * already read it, so the model has it or is about to. `unqueued`: an earlier call has taken it back and still deletes it.
 */
export class NotQueuedError extends Schema.TaggedErrorClass<NotQueuedError>()("SessionPromptNotQueuedError", {
  sessionID: SessionID,
  messageID: MessageID,
  reason: Schema.Literals(["idle", "started", "unqueued"]),
}) {}

export class Service extends Context.Service<Service, Interface>()("@opencode/SessionPrompt") {}

export class AdmissionRejected extends Schema.TaggedErrorClass<AdmissionRejected>()("PromptAdmissionRejected", {
  message: Schema.String,
}) {}

class SupersededPauseNotice extends AdmissionRejected {}
/** The session changed each time between the read of its history and the write lock (`withObservedHistory`). */
export class HistoryMoved extends SessionPause.ChangedError {}
const HISTORY_OBSERVATIONS = 5
const REJECTED_STEP = "another tool call of its step was rejected"
// One wait for the write lock takes up to a minute. The subagents of one unpause share these: how long it goes on
// without releasing any, and how long at all.
const RELEASE_STALL_MS = 60_000
const RELEASE_LIMIT_MS = 5 * 60_000

/** From a cancel on, how long a new run of the session waits for its marks: as long as they are tried to be stored. */
const MARKS_WAIT_MS = 60_000
// A wait whose time came while the session was being written to, or this engine was about to be replaced, tries again
// this much later. A wait looks this often whether another engine ended it.
const RESUME_AGAIN_MS = 60_000
const WAIT_LOOK_MS = 15 * 60_000
type PauseIdentity = Pick<SessionPause.Info, "at" | "source">
type WaitTimer = { readonly pause: SessionPause.Info; fiber?: Fiber.Fiber<void>; ends: boolean; stopped?: true }
// A receipt an unpause reopened and is still handing to a run, and whether a run waited for it then.
type Reopened = { readonly sessionID: SessionID; readonly waiterID: string; readonly waited: boolean }
// The receipts the current unpause or admission reopened and has not passed on to a run it started.
const Reopenings = Context.Reference<Set<Reopened> | undefined>("opencode/Reopenings", { defaultValue: () => undefined })
const RecoverChildWait = Context.Reference<boolean>("opencode/RecoverChildWait", { defaultValue: () => false })

function isPromptRefusal(error: unknown): error is { promptRefusal: true; message: string } {
  return typeof error === "object" && error !== null && Object.hasOwn(error, "promptRefusal") &&
    "promptRefusal" in error && error.promptRefusal === true &&
    "message" in error && typeof error.message === "string" && error.message !== ""
}

type FencedRunError = MessageHistoryState.Error | MachineProvenance.ExecutionError

export type AdmissionError = AdmissionRejected | SessionArchive.Error | FencedRunError
export const InboxPromptAttemptHeader = "x-vibeterm-inbox-prompt-attempt"
export const InboxPromptAttempt = Context.Reference<{
  readonly admission: Deferred.Deferred<void, AdmissionError>
  readonly value: string
} | undefined>("@opencode/SessionPrompt.InboxPromptAttempt", { defaultValue: () => undefined })
export type HumanSubmission = { readonly sessionID: string } & (
  | { readonly messageID: string }
  | {
      readonly pauseAction: SessionPause.Action
      /** Settles after the action was sent: what the TUI measured of its key or click, undefined if nothing. */
      readonly origin: Promise<"human" | "untrusted" | undefined>
    }
)
/**
 * The one submission this process's own TUI proved a person made, or the one pause action it measures. It arrives
 * beside the request over the worker's message port, never in it, so no HTTP client can claim it. A prompt nested in
 * that request inherits the reference but has other IDs.
 */
export const HumanSubmission = Context.Reference<HumanSubmission | undefined>("@opencode/SessionPrompt.HumanSubmission", { defaultValue: () => undefined })
type PromptError = Image.Error | AdmissionError | MachineProvenance.ExecutionHomeChangedAfterAdmission

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const status = yield* SessionStatus.Service
    const pauses = yield* SessionPause.Service
    const sessions = yield* Session.Service
    const agents = yield* Agent.Service
    const provider = yield* Provider.Service
    const processor = yield* SessionProcessor.Service
    const compaction = yield* SessionCompaction.Service
    const plugin = yield* Plugin.Service
    const commands = yield* Command.Service
    const config = yield* Config.Service
    const permission = yield* Permission.Service
    const fsys = yield* FSUtil.Service
    const mcp = yield* MCP.Service
    const lsp = yield* LSP.Service
    const registry = yield* ToolRegistry.Service
    const truncate = yield* Truncate.Service
    const jobs = yield* BackgroundJob.Service
    const image = yield* Image.Service
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const scope = yield* Scope.Scope
    const instruction = yield* Instruction.Service
    const state = yield* SessionRunState.Service
    const revert = yield* SessionRevert.Service
    const summary = yield* SessionSummary.Service
    const sys = yield* SystemPrompt.Service
    const llm = yield* LLM.Service
    const titles = yield* SessionTitleGeneration.make
    const events = yield* EventV2Bridge.Service
    const live = yield* LiveEvents.Service
    const flags = yield* RuntimeFlags.Service
    const database = yield* Database.Service
    const { db } = database

    const assertHistoryWritable = Effect.fnUntraced(function* (sessionID: SessionID) {
      const row = yield* db
        .select({ metadata: SessionTable.metadata })
        .from(SessionTable)
        .where(eq(SessionTable.id, sessionID))
        .get()
        .pipe(Effect.orDie)
      yield* MessageHistoryState.assertWritable({ id: sessionID, metadata: row?.metadata ?? undefined })
    })
    const withWritableHistory = <A, E, R>(sessionID: SessionID, work: Effect.Effect<A, E, R>) =>
      OwnerQuiescence.activity(assertHistoryWritable(sessionID).pipe(Effect.andThen(work))).pipe(
        OwnerQuiescence.subject(sessionID),
      )

    // The v1 projector upserts globally unique IDs without changing their stored owner.
    const assertReferencedHistoryWritable = Effect.fnUntraced(function* (input: {
      readonly sessionID: SessionID
      readonly messageIDs: readonly MessageID[]
      readonly parts?: readonly { readonly id?: PartID }[]
    }) {
      const partIDs = input.parts?.flatMap((part) => part.id === undefined ? [] : [part.id]) ?? []
      const owners = new Set<SessionID>()
      if (input.messageIDs.length) {
        const rows = yield* db
          .selectDistinct({ id: MessageTable.session_id })
          .from(MessageTable)
          .where(and(inArray(MessageTable.id, input.messageIDs), ne(MessageTable.session_id, input.sessionID)))
          .all()
          .pipe(Effect.orDie)
        for (const row of rows) owners.add(row.id)
      }
      if (partIDs.length) {
        const rows = yield* db
          .selectDistinct({ sessionID: PartTable.session_id, messageOwner: MessageTable.session_id })
          .from(PartTable)
          .innerJoin(MessageTable, eq(MessageTable.id, PartTable.message_id))
          .where(inArray(PartTable.id, partIDs))
          .all()
          .pipe(Effect.orDie)
        for (const row of rows) {
          if (row.sessionID !== input.sessionID) owners.add(row.sessionID)
          if (row.messageOwner !== input.sessionID) owners.add(row.messageOwner)
        }
      }
      for (const owner of owners) {
        const session = yield* sessions.requireExecutionHome(owner)
        yield* MessageHistoryState.assertWritable(session)
      }
    })

    // A person's Stops under way. The subagents each one ends are stopped by that person too, but not those of a later turn,
    // which can begin while a Stop still waits for a slow subagent.
    const stops = new Set<{ readonly sessionID: SessionID }>()

    const ops = Effect.fn("SessionPrompt.ops")(function* (parentID: SessionID) {
      const earlier = new Set(stops)
      return {
        cancel: (sessionID: SessionID) =>
          Effect.suspend(() => cancel(sessionID, { endsTurn: [...stops].some((stop) => stop.sessionID === parentID && !earlier.has(stop)) })),
        resolvePromptParts: (template: string) => resolvePromptParts(template),
        prompt: (input: PromptInput) => prompt(input),
      } satisfies TaskPromptOps
    })

    // Admitted prompts and unpauses whose run has not started yet: Stop finds no run to end for them, so it marks them.
    // `idles`: a pause release showed the session as busy, and whoever is left without a run has to end that.
    // `shell`: a `!` command, which a Stop ends without ending a turn that rests beside it.
    // `reached`: who stopped it, a person who ended the work or a program's abort, also once the run has taken `stopped` off.
    // `resumed`: a subagent's turn that an unpause takes up. No job or call of its parent stands for it here, so a Stop of
    // the parent finds only this. `withParent`: it was ended that way, and the parent is told nothing.
    // `subagentsToo`: a Stop also ends the subagents this start still releases. An exact abort ends its one run alone.
    // `lifting`: an unpause that has not ended its pause yet. A Stop ends the turn that rests there instead (`lifts`).
    // `lifted`: the wait to try a failed step again that this start ended. No step tells of it before the run has one
    // (`stepped`), so a Stop ends its turn.
    // `undone`: what it was to go on with was undone since, and a run has left it so. No run of this start follows.
    type Starting = {
      readonly sessionID: SessionID
      readonly shell?: true
      stopped: boolean
      reached: false | "abort" | "end"
      idles: boolean
      resumed?: boolean
      withParent?: true
      subagentsToo?: true
      lifting?: true
      lifted?: SessionPause.Info
      stepped?: boolean
      undone?: true
    }
    const starting = new Set<Starting>()
    const announce = (sessionID: SessionID, kind: Partial<Omit<Starting, "sessionID">> = {}) => {
      const start: Starting = { stopped: false, reached: false, idles: false, ...kind, sessionID }
      starting.add(start)
      return start
    }
    // Without options, an abort that ends no turn.
    const reach = (start: Starting, options: SessionAbort.CancelOptions | undefined) => {
      start.reached = options?.endsTurn || start.reached === "end" ? "end" : "abort"
    }
    const reachWithSubagents = (start: Starting, options: SessionAbort.CancelOptions | undefined) => {
      start.subagentsToo = true
      reach(start, options)
    }
    // The pause of an unpause is gone, and from now on it is a start like any other. A Stop that came before meant the turn
    // that rested, and has ended it. A wait goes on by itself, so that Stop counts for what it was about to try as well.
    const lifts = (start: Starting, pause: SessionPause.Info | undefined) => {
      start.lifting = undefined
      if (SessionPause.waitsOutFailure(pause)) start.lifted = pause
      else Object.assign(start, { stopped: false, reached: false, subagentsToo: undefined })
    }
    // Stops that have not reached the session's run yet. A subagent that waits in a pause must not go on meanwhile.
    const stopping = new Map<SessionID, Deferred.Deferred<void>>()
    const stoppingNow = (sessionID: SessionID) => {
      const reached = Deferred.makeUnsafe<void>()
      stopping.set(sessionID, reached)
      return Effect.suspend(() => {
        if (stopping.get(sessionID) === reached) stopping.delete(sessionID)
        return Deferred.succeed(reached, undefined)
      })
    }
    // Cancels whose marks may still be stored. A run that read the history before them would take the canceled work up.
    // `tried`: marks that cover this cancel's were stored since it came, or at least tried.
    type Marking = NonNullable<SessionAbort.State["canceled"]> & {
      readonly sessionID: SessionID
      readonly run: Run | undefined
      readonly done: Deferred.Deferred<void>
      /** Also ends a turn that rests in a pause. */
      readonly resting: boolean
      tried: boolean
    }
    const marking = new Set<Marking>()
    const marksDone = (which: (entry: Marking) => boolean) =>
      Effect.suspend(() => {
        const ended = [...marking].filter(which)
        for (const entry of ended) marking.delete(entry)
        return Effect.forEach(ended, (entry) => Deferred.succeed(entry.done, undefined), { discard: true })
      })

    // A person's Stop of a run that something else had stopped first, as a program's abort does. The run stores the marks
    // that one asked for, so the Stop stores its own once the run writes no steps any more.
    const outranksRun = ({ endsTurn, run, tried }: Marking) =>
      endsTurn && !tried && !!run && !run.drained && !!run.abort?.metadata && !run.abort.canceled?.endsTurn

    // Asked by a run once it is recorded, before its first read. Its prompt is stored by then, and Stop can end the wait.
    const marksStored = Effect.fnUntraced(function* (sessionID: SessionID) {
      const open = [...marking].filter((entry) => entry.sessionID === sessionID)
      if (!open.length) return
      const now = yield* Clock.currentTimeMillis
      // A clock that was set back since the cancel does not make the wait longer.
      const left = Math.min(MARKS_WAIT_MS, Math.max(...open.map((entry) => entry.at)) + MARKS_WAIT_MS - now)
      yield* Effect.forEach(open, (entry) => Deferred.await(entry.done), { discard: true }).pipe(
        Effect.timeoutOrElse({
          duration: Math.max(0, left),
          orElse: () => Effect.logWarning("run started before the marks of a cancel were stored", { "session.id": sessionID }),
        }),
        Busy.track("cancel.wait", { session: sessionID }),
      )
    })

    type Canceling = {
      readonly entry: Marking
      readonly pause: SessionPause.Info | undefined
      readonly runLift: SessionPause.Info | undefined
      readonly durable: SessionPause.Info | undefined
      readonly starts: number
      /** The starts it found, also those that are over by the time its marks are stored. */
      readonly found: readonly Starting[]
      readonly options: SessionAbort.CancelOptions | undefined
      readonly waits: boolean
    }

    // Notes what a cancel ends. Nothing in it waits, so no later run can begin before it is done.
    // What a lifted pause or a selection left belongs to a run that `waits` behind this one, if there is one.
    const beginCancel = (sessionID: SessionID, options: SessionAbort.CancelOptions | undefined, { done, found, starts, free, paused, durable, waits = false }: {
      readonly done: Deferred.Deferred<void>
      readonly found: readonly Starting[]
      readonly starts: number
      readonly free: boolean
      readonly paused: boolean
      readonly durable: SessionPause.Info | undefined
      readonly waits?: boolean
    }): Canceling => {
      // The run this ends may not have taken its entry yet, and whoever started it may be gone.
      const pause = waits ? undefined : takingUp.get(sessionID)
      const current = runs.get(sessionID)
      // One that is only finishing its snapshots stores no marks any more.
      const run = current?.closing ? undefined : current
      const canceled = SessionAbort.canceledNow({ sessionID, newest: current?.abort?.newest }, options?.endsTurn === true)
      // Busy without an entry in `runs`: a shell command, which the Stop is meant for, or a run that stores its own marks.
      const resting = canceled.endsTurn && (free || !!current)
      // The input a lifted pause was to go on with. Left here, it would hide the next prompt from its own run, which can
      // start as soon as the session is free and so before the canceled run has ended.
      if (!waits) releasedInput.delete(sessionID)
      // Nor does a selection outlive a Stop, which can come before the run it was handed to has read what it is for.
      if (!waits) LeftSelection.drop(sessionID)
      if (current) current.resume = undefined
      // Before the session is free, and only when there may be marks to wait for: a run that ended by itself and is saving
      // its snapshots has none, but it may have stopped for a pause, and behind a canceled one another run may be waiting
      // to begin.
      const entry: Marking = { sessionID, ...canceled, run, done, resting, tried: false }
      if (!current?.closing || current.abort?.metadata || pause || starts || (resting && paused)) marking.add(entry)
      if (canceled.endsTurn) {
        stops.add(entry)
        ToolBackground.stopTurn(sessionID)
      }
      return { entry, pause, runLift: run?.lifted, durable: waits ? undefined : durable, starts, found, options, waits }
    }

    const endCancel = ({ entry }: Canceling) =>
      marksDone((open) => open === entry).pipe(Effect.ensuring(Effect.sync(() => stops.delete(entry))))

    const cancel: Interface["cancel"] = Effect.fn("SessionPrompt.cancel")(function* (sessionID, options) {
      yield* Effect.logInfo("cancel", { "session.id": sessionID })
      const done = yield* Deferred.make<void>()
      const reached = stoppingNow(sessionID)
      const found = new Set<Starting>()
      const reachAll = () => {
        for (const start of starting) if (start.sessionID === sessionID) {
          found.add(start)
          start.stopped = true
          reachWithSubagents(start, options)
        }
      }
      reachAll()
      // To its end: a wait whose time comes now leaves the input it released, and names the run it asked for.
      const timer = waitTimers.get(sessionID)
      if (timer?.fiber) yield* Fiber.interrupt(timer.fiber)
      const idle = yield* state.assertNotBusy(sessionID).pipe(Effect.isSuccess)
      const paused = (yield* status.get(sessionID)).paused !== undefined
      reachAll()
      const durable = yield* pauses.getLifted(sessionID)
      reachAll()
      const all = [...found].filter((start) => starting.has(start))
      const starts = all.filter((start) => !start.shell && !start.lifting).length
      const free = idle && !all.some((start) => start.shell)
      const begun = beginCancel(sessionID, options, { done, found: [...found], starts, free, paused, durable })
      yield* Effect.all([
        state.cancel(sessionID, options, Effect.andThen(reached, markCanceled(sessionID, begun))).pipe(
          Effect.ensuring(reached), Effect.ensuring(endCancel(begun))),
        stopResumed(sessionID, options),
      ], { concurrency: "unbounded", discard: true })
    }, Effect.uninterruptible)

    // The subagents of the session that `resumed` says, as its background jobs end with it.
    const stopResumed = (parentID: SessionID, options?: SessionAbort.CancelOptions): Effect.Effect<void> =>
      Effect.suspend(() => Effect.forEach([...starting].filter((start) => start.resumed), Effect.fnUntraced(function* (start) {
        const child = yield* sessions.get(start.sessionID).pipe(Effect.option)
        if (Option.isNone(child) || child.value.parentID !== parentID) return
        start.withParent = true
        yield* cancel(start.sessionID, options)
      }), { concurrency: "unbounded", discard: true }))

    // A Stop that came while subagents were still being released found only the ones before. Asked before they run.
    const stopReleased = (start: Starting) =>
      Effect.suspend(() => (start.subagentsToo ? stopResumed(start.sessionID, { endsTurn: start.reached === "end" }) : Effect.void))

    // Unlike `cancel` it leaves prompts alone whose run has not begun: that is another run.
    const cancelRun: Interface["cancelRun"] = Effect.fn("SessionPrompt.cancelRun")(function* (sessionID, run, options) {
      yield* Effect.logInfo("cancel", { "session.id": sessionID, run })
      const done = yield* Deferred.make<void>()
      const paused = (yield* status.get(sessionID)).paused !== undefined
      const durable = yield* pauses.getLifted(sessionID)
      let begun: Canceling | undefined
      let reached: Effect.Effect<unknown> = Effect.void
      return yield* state.cancelRun(sessionID, run, {
        ...options,
        taken: (waits) => {
          // The start of the run it ends is still there. One of a run that waits behind it gets an answer of its own.
          const found = [...starting].filter((start) => start.sessionID === sessionID)
          for (const start of found) reachWithSubagents(start, options)
          reached = stoppingNow(sessionID)
          const timer = waitTimers.get(sessionID)
          if (timer && !waits) timer.stopped = true
          begun = beginCancel(sessionID, options, { done, found, starts: 0, free: false, paused, durable, waits })
        },
        stopped: Effect.suspend(() => (begun ? Effect.andThen(reached, markCanceled(sessionID, begun)) : Effect.void)),
      }).pipe(
        Effect.tap((canceled) => (canceled ? stopResumed(sessionID, options) : Effect.void)),
        Effect.ensuring(Effect.suspend(() => reached)),
        Effect.ensuring(Effect.suspend(() => (begun ? endCancel(begun) : Effect.void))),
      )
    }, Effect.uninterruptible)

    // As for `cancel`: a run ended before its first model call has not used up the input a lifted pause left for it.
    const exactAbort: Interface["exactAbort"] = (sessionID, target, fence) =>
      state.exactAbort(sessionID, target, fence, () => {
        releasedInput.delete(sessionID)
        for (const start of starting) if (start.sessionID === sessionID && !start.lifting) reach(start, undefined)
      })

    // As soon as the session's own run has stopped: neither the marks nor the next prompt wait for its subagents to end.
    const markCanceled = (sessionID: SessionID, { entry, pause, runLift, durable, starts, found, options, waits }: Canceling) =>
      Effect.gen(function* () {
        yield* endWait(sessionID, options, () => (SessionPause.waitsOutFailure(runLift) ? runLift : undefined) ?? (waits ? undefined :
          (pause && durableLifts.has(pause) && SessionPause.waitsOutFailure(pause) ? pause : undefined) ??
            [...found, ...starting].find((start) => start.sessionID === sessionID && start.lifted && !start.stepped)?.lifted),
          SessionPause.waitsOutFailure(durable) ? durable : undefined)
        if (!waits) yield* pauses.supersede(sessionID)
        yield* dropTakingUp(sessionID, pause)
        if (entry.run && outranksRun(entry)) {
          // The cleanup of a tool may never end. Marks stored before it does could hit a step the run still writes.
          const closed = yield* Deferred.await(entry.run.closed).pipe(Effect.timeoutOption(MARKS_WAIT_MS))
          if (Option.isNone(closed))
            return yield* Effect.logWarning("canceled work not marked: its run does not end", { "session.id": sessionID })
        }
        // A run stores what the cancel ended as it stops. Before one began, nobody else does, nor for a turn that rests in a
        // pause: what it left would go on with the unpause, or with a prompt that has lifted the pause since.
        else if (entry.run && !entry.run.drained) return
        else if (!pause && !durable && !starts && !(entry.resting && ((yield* pauses.get(sessionID)) || takingUp.has(sessionID)))) return
        // One that was still waiting to be recorded has tried. With a stuck writer, a second try is another minute.
        if (entry.tried) return
        // Its writes share a minute, as the closing writes of a run do. It has logged what it could not store.
        yield* storeCanceled(sessionID, entry, undefined, !waits, durable).pipe(
          Effect.provideService(DatabaseTransaction.Deadline, SessionRunState.runDeadline(() => true)),
          Effect.catchCause(() => Effect.void),
        )
      }).pipe(Effect.ensuring(marksDone((open) => open === entry)))

    const resolvePromptParts = Effect.fn("SessionPrompt.resolvePromptParts")(function* (template: string) {
      const ctx = yield* InstanceState.context
      const parts: Types.DeepMutable<PromptInput["parts"]> = [{ type: "text", text: template }]
      const files = ConfigMarkdown.files(template)
      const seen = new Set<string>()
      yield* Effect.forEach(
        files,
        Effect.fnUntraced(function* (match) {
          const name = match[1]
          if (!name) return
          if (seen.has(name)) return
          seen.add(name)

          const filepath = name.startsWith("~/")
            ? path.join(os.homedir(), name.slice(2))
            : path.resolve(ctx.worktree, name)

          const info = yield* fsys.stat(filepath).pipe(Effect.option)
          if (Option.isNone(info)) {
            const found = yield* agents.get(name)
            if (found) parts.push({ type: "agent", name: found.name })
            return
          }
          const stat = info.value
          parts.push({
            type: "file",
            url: pathToFileURL(filepath).href,
            filename: name,
            mime: stat.type === "Directory" ? "application/x-directory" : "text/plain",
          })
        }),
        { concurrency: "unbounded", discard: true },
      )
      return parts
    })

    const title = Effect.fn("SessionPrompt.ensureTitle")(function* (input: {
      session: Session.Info
      history: SessionV1.WithParts[]
      providerID: ProviderV2.ID
      modelID: ModelV2.ID
    }) {
      if (input.session.parentID) return
      if (!Session.isDefaultTitle(input.session.title)) return

      const real = (m: SessionV1.WithParts) =>
        m.info.role === "user" && !m.parts.every((p) => "synthetic" in p && p.synthetic)
      const history = input.history.filter((message) => !message.parts.some(ApprovedActionReceiptPart.ownsPart))
      const idx = history.findIndex(real)
      if (idx === -1) return
      if (history.filter(real).length !== 1) return

      const context = history.slice(0, idx + 1)
      const firstUser = context[idx]
      if (!firstUser || firstUser.info.role !== "user") return
      const firstInfo = firstUser.info

      const subtasks = firstUser.parts.filter((p): p is SessionV1.SubtaskPart => p.type === "subtask")
      const onlySubtasks = subtasks.length > 0 && firstUser.parts.every((p) => p.type === "subtask")
      const prompt = onlySubtasks
        ? subtasks.map((p) => p.prompt).join("\n")
        : firstUser.parts.flatMap((p) => (p.type === "text" && !p.synthetic && !p.ignored ? [p.text] : [])).join("\n")

      const route = { prompt: { providerID: input.providerID, modelID: input.modelID } }
      const chosen = SessionTitle.chosenModel(input.session.metadata)
      // A model picked for this title that is gone since leaves the title to the configured one.
      const title = yield* titles
        .resolve({ ...route, chosen })
        .pipe(Effect.catchTag("ProviderModelNotFoundError", (error) => (chosen ? titles.resolve(route) : Effect.fail(error))))
      if (!title) return
      const messages = onlySubtasks
        ? [{ role: "user" as const, content: prompt }]
        : yield* MessageV2.toModelMessagesEffect(context, title.model)
      const t = yield* titles.generate({ ...title, user: firstInfo, messages, text: prompt }).pipe(Effect.orDie)
      if (!t) return
      yield* sessions
        .setTitle({ sessionID: input.session.id, title: t, onlyIfDefault: true })
        .pipe(Effect.catchCause((cause) => Effect.logError("failed to generate title", { error: Cause.squash(cause) })))
    })

    /** Settles the call of a command's step that an engine was killed in: it may have done its work. */
    const settleInterrupted = Effect.fnUntraced(function* (info: SessionV1.Assistant, parts: readonly SessionV1.Part[]) {
      const now = Date.now()
      for (const part of parts) {
        if (part.type !== "tool" || part.tool !== TaskTool.id || (part.state.status !== "running" && part.state.status !== "pending")) continue
        yield* sessions.updatePart({ ...part, state: { status: "error", input: part.state.input, error: MessageV2.INTERRUPTED_CALL,
          metadata: { ...(part.state.status === "running" ? part.state.metadata : {}), interrupted: true },
          time: { start: part.state.status === "running" ? part.state.time.start : now, end: now } } })
      }
      yield* sessions.updateMessage({ ...info, finish: "tool-calls", time: { ...info.time, completed: Math.max(now, info.time.created) } })
    })

    /*
     * Gives every task an older engine dropped (`MessageV2.lostTasks`) a final outcome, stored under it as this engine's own
     * would be, so that it never runs, and tells the person in one notice, which starts no turn. The history is read again
     * under the write lock: another process may have settled them since. The outcome carries its task's own time, or it would
     * be the session's newest step and pass for the point where the session stopped.
     */
    const settleLost = Effect.fnUntraced(function* (sessionID: SessionID, withdrawn: ReadonlySet<MessageID>) {
      const ctx = yield* InstanceState.context
      const write = Effect.gen(function* () {
        yield* sessions.requireExecutionHome(sessionID)
        const lines: string[] = []
        const ids: MessageID[] = []
        // Settled last: such a step then hides every task stored before it, also one the next pass still has to find.
        const interrupted = new Map<MessageID, { readonly info: SessionV1.Assistant; readonly parts: readonly SessionV1.Part[] }>()
        // Settling an automatic request can leave the person's one behind that it would have served.
        while (true) {
          const history = (yield* MessageV2.filterCompactedEffect(sessionID).pipe(Effect.provideService(Database.Service, database)))
            .filter((msg) => !withdrawn.has(msg.info.id))
          const lost = MessageV2.lostTasks(history)
          for (const { message, part, started, told } of lost) {
            if (message.info.role !== "user") continue
            const created = message.info.time.created
            const command = part.type === "subtask" ? part : undefined
            const step: SessionV1.Assistant = yield* sessions.createMessage({
              id: MessageID.ascending(), role: "assistant", parentID: message.info.id, sessionID,
              mode: command?.agent ?? "compaction", agent: command?.agent ?? "compaction",
              path: { cwd: ctx.directory, root: ctx.worktree }, cost: 0,
              tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
              modelID: message.info.model.modelID, providerID: message.info.model.providerID,
              time: { created, completed: created },
              ...(command ? { finish: "tool-calls" } : { summary: true, finish: "error",
                error: new NamedError.Unknown({ message: MessageV2.NEVER_RUN_COMPACTION }).toObject() }),
            })
            if (command) yield* sessions.updatePart({
              id: PartID.ascending(), messageID: step.id, sessionID, type: "tool", callID: ulid(), tool: TaskTool.id,
              state: { status: "error", error: started.length > 0 ? MessageV2.MAYBE_RUN_COMMAND : MessageV2.NEVER_RUN_COMMAND,
                input: { prompt: command.prompt, description: command.description, subagent_type: command.agent, command: command.command },
                time: { start: created, end: created } },
            } satisfies SessionV1.ToolPart)
            for (const { info, parts } of started)
              if (info.role === "assistant" && !info.finish) interrupted.set(info.id, { info, parts })
            if (!told) continue
            ids.push(message.info.id)
            const name = !command ? "/compact" : command.command ? `/${command.command}` : command.description
            lines.push(`- ${name}, sent ${new Date(created).toISOString()}: ` +
              (started.length > 0 ? "it may have run. Check before you send it again." : "it was never run. Send it again if you still want it."))
          }
          if (lost.length > 0) continue
          for (const { info, parts } of interrupted.values()) yield* settleInterrupted(info, parts)
          // On the last prompt's selection, as a pause notice is: the composer takes it from the newest message.
          const { user } = MessageV2.latest(history.filter(({ info }) => !MessageV2.isOneTurn(info)))
          if (ids.length === 0 || !user) return
          const notice = yield* sessions.createMessage({
            id: MessageID.ascending(), role: "user", sessionID, agent: user.agent, model: user.model,
            time: { created: yield* MessageV2.nextTime(sessionID).pipe(Effect.provideService(Database.Service, database)) },
          })
          yield* sessions.updatePart({
            id: PartID.ascending(), messageID: notice.id, sessionID, type: "text", ignored: true, metadata: { lost_tasks: ids },
            text: ["An older version of OpenCode dropped work you had sent here. It is not run now:", ...lines].join("\n"),
          })
          return
        }
      })
      yield* live.guard(sessionID, DatabaseTransaction.boundedBatch(db, write).pipe(Effect.catchTag("SqlError", Effect.die)))
    })

    const handleSubtask = Effect.fn("SessionPrompt.handleSubtask")(function* (input: {
      task: SessionV1.SubtaskPart
      model: Provider.Model
      lastUser: SessionV1.User
      sessionID: SessionID
      session: Session.Info
      msgs: SessionV1.WithParts[]
      created: number
      run: Run
    }) {
      const { task, model, lastUser, sessionID, session, msgs, created } = input
      const ctx = yield* InstanceState.context
      const promptOps = yield* ops(sessionID)
      const { task: taskTool } = yield* registry.named()
      const taskModel = task.model ? yield* getModel(task.model.providerID, task.model.modelID, sessionID) : model
      const assistantMessage: SessionV1.Assistant = yield* storeFirst(sessionID, input.run, sessions.createMessage({
        id: MessageID.ascending(),
        role: "assistant",
        parentID: task.messageID,
        sessionID,
        mode: task.agent,
        agent: task.agent,
        variant: lastUser.model.variant,
        path: { cwd: ctx.directory, root: ctx.worktree },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        modelID: taskModel.id,
        providerID: taskModel.providerID,
        time: { created },
      }))
      let part: SessionV1.ToolPart = yield* sessions.updatePart({
        id: PartID.ascending(),
        messageID: assistantMessage.id,
        sessionID: assistantMessage.sessionID,
        type: "tool",
        callID: ulid(),
        tool: TaskTool.id,
        state: {
          status: "running",
          input: {
            prompt: task.prompt,
            description: task.description,
            subagent_type: task.agent,
            command: task.command,
          },
          time: { start: Date.now() },
        },
      })
      const taskArgs = {
        prompt: task.prompt,
        description: task.description,
        subagent_type: task.agent,
        command: task.command,
      }
      yield* plugin.trigger(
        "tool.execute.before",
        { tool: TaskTool.id, sessionID, callID: part.id },
        { args: taskArgs },
      )

      const taskAgent = yield* agents.get(task.agent)
      if (!taskAgent) {
        const available = (yield* agents.list()).filter((a) => !a.hidden).map((a) => a.name)
        const hint = available.length ? ` Available agents: ${available.join(", ")}` : ""
        const error = new NamedError.Unknown({ message: `Agent not found: "${task.agent}".${hint}` })
        yield* events.publish(Session.Event.Error, { sessionID, error: error.toObject() })
        throw error
      }

      let error: Error | undefined
      const taskAbort = new AbortController()
      const result = yield* taskTool
        .execute(taskArgs, {
          agent: task.agent,
          messageID: assistantMessage.id,
          sessionID,
          abort: taskAbort.signal,
          callID: part.callID,
          extra: { bypassAgentCheck: true, promptOps },
          messages: msgs,
          metadata: (val: { title?: string; metadata?: Record<string, any> }) =>
            Effect.gen(function* () {
              part = yield* sessions.updatePart({
                ...part,
                type: "tool",
                state: { ...part.state, ...val },
              } satisfies SessionV1.ToolPart)
            }),
          ask: (req: any) =>
            permission
              .ask({
                ...req,
                sessionID,
                ruleset: Permission.merge(taskAgent.permission, session.permission ?? []),
              })
              .pipe(Effect.orDie),
        })
        .pipe(
          Effect.catchCause((cause) => {
            const defect = Cause.squash(cause)
            error = defect instanceof Error ? defect : new Error(String(defect))
            return Effect.logError("subtask execution failed", {
              error,
              agent: task.agent,
              description: task.description,
            })
          }),
          Effect.onInterrupt(() =>
            Effect.gen(function* () {
              taskAbort.abort()
              assistantMessage.finish = "tool-calls"
              assistantMessage.time.completed = Math.max(Date.now(), created)
              yield* sessions.updateMessage(assistantMessage)
              if (part.state.status === "running") {
                yield* sessions.updatePart({
                  ...part,
                  state: {
                    status: "error",
                    // OMO matches this text exactly to spot a stop by the user (its prompt-message-state.ts); change both together.
                    error: "Cancelled",
                    time: { start: part.state.time.start, end: Date.now() },
                    metadata: part.state.metadata,
                    input: part.state.input,
                  },
                } satisfies SessionV1.ToolPart)
              }
            }),
          ),
        )

      const attachments = result?.attachments?.map((attachment) => ({
        ...attachment,
        id: PartID.ascending(),
        sessionID,
        messageID: assistantMessage.id,
      }))

      yield* plugin.trigger(
        "tool.execute.after",
        { tool: TaskTool.id, sessionID, callID: part.id, args: taskArgs },
        result,
      )

      assistantMessage.finish = "tool-calls"
      assistantMessage.time.completed = Math.max(Date.now(), created)
      yield* sessions.updateMessage(assistantMessage)

      if (result && part.state.status === "running") {
        yield* sessions.updatePart({
          ...part,
          state: {
            status: "completed",
            input: part.state.input,
            title: result.title,
            metadata: result.metadata,
            output: result.output,
            attachments,
            time: { ...part.state.time, end: Date.now() },
          },
        } satisfies SessionV1.ToolPart)
      }

      if (!result) {
        yield* sessions.updatePart({
          ...part,
          state: {
            status: "error",
            error: error ? `Tool execution failed: ${error.message}` : "Tool execution failed",
            time: {
              start: part.state.status === "running" ? part.state.time.start : Date.now(),
              end: Date.now(),
            },
            metadata: part.state.status === "pending" ? undefined : part.state.metadata,
            input: part.state.input,
          },
        } satisfies SessionV1.ToolPart)
      }

      if (!task.command) return

      const summaryUserMsg: SessionV1.User = {
        id: MessageID.ascending(),
        sessionID,
        role: "user",
        time: { created: MessageV2.timeAfter(created) },
        agent: lastUser.agent,
        model: lastUser.model,
      }
      yield* sessions.createMessage(summaryUserMsg)
      yield* sessions.updatePart({
        id: PartID.ascending(),
        messageID: summaryUserMsg.id,
        sessionID,
        type: "text",
        text: "Summarize the task tool output above and continue with your task.",
        synthetic: true,
      } satisfies SessionV1.TextPart)
    })

    const shellImpl = Effect.fn("SessionPrompt.shellImpl")(function* (input: ShellInput, ready: Latch.Latch, start: Starting) {
      return yield* Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const markReady = ready.open.pipe(Effect.asVoid)
          const prepare = Effect.gen(function* () {
            yield* FileWork.over(input.sessionID)
            const ctx = yield* InstanceState.context
            const agent = yield* agents.get(input.agent)
            if (!agent) {
              const available = (yield* agents.list()).filter((a) => !a.hidden).map((a) => a.name)
              const hint = available.length ? ` Available agents: ${available.join(", ")}` : ""
              const error = new NamedError.Unknown({ message: `Agent not found: "${input.agent}".${hint}` })
              yield* events.publish(Session.Event.Error, { sessionID: input.sessionID, error: error.toObject() })
              throw error
            }
            const model = input.model ?? agent.model ?? (yield* currentModel(input.sessionID))
            const persist = Effect.gen(function* () {
              const session = yield* SessionArchive.admit(sessions, input)
              // Stopped while it waited for the undo, it will not run, so it doesn't make the undo permanent either.
              if (start.stopped && session.revert) return yield* Effect.interrupt
              if (input.messageID) {
                yield* assertReferencedHistoryWritable({ sessionID: input.sessionID, messageIDs: [input.messageID] })
                yield* rejectReceiptOverwrite(input.messageID)
              }
              yield* revert.cleanup(session)
              const userMsg: SessionV1.User = {
                id: input.messageID ?? MessageID.ascending(),
                sessionID: input.sessionID,
                time: { created: yield* MessageV2.arrivalTime(input.sessionID).pipe(Effect.provideService(Database.Service, database)) },
                role: "user",
                agent: input.agent,
                model: { providerID: model.providerID, modelID: model.modelID },
              }
              yield* sessions.createMessage(userMsg)
              const userPart: SessionV1.Part = {
                type: "text",
                id: PartID.ascending(),
                messageID: userMsg.id,
                sessionID: input.sessionID,
                text: SHELL_INPUT_TEXT,
                synthetic: true,
                metadata: { shell_command: true },
              }
              yield* sessions.updatePart(userPart)

              const msg: SessionV1.Assistant = {
                id: MessageID.ascending(),
                sessionID: input.sessionID,
                parentID: userMsg.id,
                mode: input.agent,
                agent: input.agent,
                cost: 0,
                path: { cwd: ctx.directory, root: ctx.worktree },
                time: { created: MessageV2.timeAfter(userMsg.time.created) },
                role: "assistant",
                tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
                modelID: model.modelID,
                providerID: model.providerID,
              }
              yield* sessions.createMessage(msg)
              const started = Date.now()
              const part: SessionV1.ToolPart = {
                type: "tool",
                id: PartID.ascending(),
                messageID: msg.id,
                sessionID: input.sessionID,
                tool: ShellID.ToolID,
                callID: ulid(),
                state: {
                  status: "running",
                  time: { start: started },
                  input: { command: input.command },
                },
              }
              yield* sessions.updatePart(part)
              return { msg, part, cwd: ctx.directory, worktree: snapshotWorktree(ctx) }
            })
            return yield* live.guard(input.sessionID, DatabaseTransaction.batch(db, persist)).pipe(
              Effect.catch((error) => MachineProvenance.isExecutionError(error) ? Effect.fail(error) : Effect.die(error)),
            )
          })
          const { msg, part, cwd, worktree } = yield* prepare.pipe(Effect.ensuring(markReady))

          const cfg = yield* config.get()
          const sh = Shell.preferred(cfg.shell)
          const args = Shell.args(sh, input.command, cwd)
          let output = ""
          let aborted = false

          const finish = Effect.uninterruptible(
            Effect.gen(function* () {
              if (aborted) {
                output += "\n\n" + ["<metadata>", "User aborted the command", "</metadata>"].join("\n")
              }
              const completed = Date.now()
              if (!msg.time.completed) {
                msg.time.completed = Math.max(completed, msg.time.created)
                yield* sessions.updateMessage(msg)
              }
              if (part.state.status === "running") {
                part.state = {
                  status: "completed",
                  time: { ...part.state.time, end: Math.max(completed, part.state.time.start) },
                  input: part.state.input,
                  title: "",
                  metadata: { output },
                  output,
                }
                yield* sessions.updatePart(part)
              }
            }),
          )

          const exit = yield* restore(
            Effect.gen(function* () {
              // A Stop came before the runner knew of it, and could not interrupt it.
              if (start.stopped) return yield* Effect.interrupt
              const shellEnv = yield* plugin.trigger(
                "shell.env",
                { cwd, sessionID: input.sessionID, messageID: part.messageID, callID: part.callID, source: "shell" },
                { env: {} },
              )
              const cmd = ChildProcess.make(sh, args, {
                cwd,
                extendEnv: true,
                env: { ...shellEnv.env, TERM: "dumb" },
                stdin: "ignore",
                forceKillAfter: "3 seconds",
              })
              yield* sessions.requireExecutionHome(input.sessionID).pipe(
                Effect.catch((error) => Effect.die(MachineProvenance.afterAdmission(error))),
              )
              const handle = yield* spawner.spawn(cmd)
              yield* Stream.runForEach(Stream.decodeText(handle.all), (chunk) =>
                Effect.gen(function* () {
                  output += chunk
                  if (part.state.status === "running") {
                    part.state.metadata = { output }
                    yield* sessions.updatePart(part)
                  }
                }),
              )
              yield* handle.exitCode
            }).pipe(Effect.scoped, (work) => snapshotWriters.hold(worktree, work), Effect.catchTag("PlatformError", Effect.die)),
          ).pipe(Effect.exit)

          if (Exit.isFailure(exit) && Cause.hasInterrupts(exit.cause) && !Cause.hasDies(exit.cause)) {
            aborted = true
          }
          yield* finish

          if (Exit.isFailure(exit) && !aborted && !Cause.hasInterruptsOnly(exit.cause)) {
            return yield* Effect.failCause(exit.cause)
          }

          return { info: msg, parts: [part] }
        }),
      )
    })

    const getModel = Effect.fn("SessionPrompt.getModel")(function* (
      providerID: ProviderV2.ID,
      modelID: ModelV2.ID,
      sessionID: SessionID,
    ) {
      const exit = yield* provider.getModel(providerID, modelID).pipe(Effect.exit)
      if (Exit.isSuccess(exit)) return exit.value
      const err = Cause.squash(exit.cause)
      if (Provider.ModelNotFoundError.isInstance(err)) {
        yield* events.publish(Session.Event.Error, { sessionID, error: modelNotFound(err) })
      }
      return yield* Effect.die(err)
    })

    const currentModel = Effect.fnUntraced(function* (sessionID: SessionID) {
      const current = yield* db
        .select({ model: SessionTable.model })
        .from(SessionTable)
        .where(eq(SessionTable.id, sessionID))
        .get()
        .pipe(Effect.orDie)
      if (current?.model) {
        return {
          providerID: ProviderV2.ID.make(current.model.providerID),
          modelID: ModelV2.ID.make(current.model.id),
          ...(current.model.variant && current.model.variant !== "default" ? { variant: current.model.variant } : {}),
        }
      }
      const match = yield* sessions
        .findMessage(sessionID, (m) => m.info.role === "user" && !!m.info.model && !MessageV2.isOneTurn(m.info))
        .pipe(Effect.orDie)
      if (Option.isSome(match) && match.value.info.role === "user") return match.value.info.model
      return yield* provider.defaultModel().pipe(Effect.orDie)
    })

    const rejectReceiptOverwrite = Effect.fnUntraced(function* (messageID: MessageID, partIDs: readonly PartID[] = []) {
      const message = eq(PartTable.message_id, messageID)
      const rows = yield* db
        .select({ data: PartTable.data })
        .from(PartTable)
        .where(partIDs.length ? or(message, inArray(PartTable.id, partIDs)) : message)
        .all()
        .pipe(Effect.orDie)
      if (rows.some((row) => ApprovedActionReceiptPart.ownsPart(row.data))) {
        return yield* Effect.die(new AdmissionRejected({ message: "Prompt conflicts with an approved action receipt" }))
      }
    })

    const effectivePrimaryAgent = Effect.fnUntraced(function* (profile: Profile) {
      const counterpart = AutoSwitch.gptCounterpart(profile.agent, profile.model)
      if (!counterpart) return profile.agent
      const agent = (yield* agents.get(counterpart)) ?? (yield* agents.get("hephaestus"))
      if (agent && agent.mode !== "subagent") return agent.name
      throw new NamedError.Unknown({ message: `Agent not found: "${counterpart}". GPT turns from Sisyphus require Hephaestus.` })
    })

    /*
     * The next-turn override an input runs on: the session's pending one for a person's prompt or a delivery that
     * names no profile of its own, while this engine owns the session and nothing holds it. Derived notices (OMO,
     * bash exits), notices, turnless (noReply) input and inputs without text or files never take it. An exact retry
     * of an input that already took one runs on that one again from its receipt.
     */
    const takeNextTurn = Effect.fnUntraced(function* (input: PromptInput) {
      if (MessageV2.isOneTurn({ role: "user", promptOptions: input.promptOptions })) return undefined
      const typed = input.parts.some((part) => (part.type === "text" && !part.ignored && !part.synthetic) || part.type === "file")
      if (!typed || isDerivedInput(input.parts)) return undefined
      if (input.parts.some(isVibetermNotice)) return undefined
      const stored = input.messageID
        ? yield* db.select({ id: MessageTable.id }).from(MessageTable).where(eq(MessageTable.id, input.messageID)).get()
          .pipe(Effect.orDie)
        : undefined
      const applied = stored
        ? yield* NextTurn.receiptFor(input.sessionID, stored.id).pipe(Effect.provideService(Database.Service, database))
        : undefined
      if (applied) return { profile: applied.profile }
      // A turnless input (a queued wake=never/later delivery) starts no turn, so it leaves the override for one that does.
      if (input.noReply === true) return undefined
      // A plain metadata read: Session.get also asserts session maintenance, which every admission must not pay for.
      const row = yield* db
        .select({ metadata: SessionTable.metadata })
        .from(SessionTable)
        .where(eq(SessionTable.id, input.sessionID))
        .get()
        .pipe(Effect.orDie)
      const pending = row && NextTurn.stored({ id: input.sessionID, metadata: row.metadata ?? undefined }).pending
      if (!pending) return undefined
      const session = yield* sessions.get(input.sessionID).pipe(Effect.option)
      if (Option.isNone(session) || !(yield* AutoSwitch.inScope(sessions, session.value)) || (yield* pauses.get(input.sessionID))) {
        return undefined
      }
      return { profile: pending.profile, pending }
    })

    /*
     * The agent's own model, for a prompt whose agent never runs on the model it came with. A model its sender named for
     * this prompt stays, and the agent changes instead (`claudeCounterpart`, `gptCounterpart`). One the prompt only
     * carries over from the session gives way: the agent is what was meant. Work bound to a class of accounts and a
     * coordinator a person keeps on its route (`vibeterm-coordinator-route`) are left as they are.
     */
    const ownModel = Effect.fnUntraced(function* (input: PromptInput, agentName: string | undefined) {
      if (!agentName || isDerivedInput(input.parts) || input.parts.every((part) => part.type === "text" && part.ignored)) return
      const row = yield* db
        .select({ model: SessionTable.model, metadata: SessionTable.metadata })
        .from(SessionTable)
        .where(eq(SessionTable.id, input.sessionID))
        .get()
        .pipe(Effect.orDie)
      if (!row?.model) return
      const current = { providerID: row.model.providerID, modelID: row.model.id }
      if (input.model && !sameRoute(input.model, current)) return
      if (!AutoSwitch.wrongCompany(agentName, current) || ACCOUNT_CLASSES.has(current.providerID)) return
      const vibeterm: unknown = row.metadata?.vibeterm
      const kept: unknown = isRecord(vibeterm) ? vibeterm.coordinatorRoute : undefined
      if (isRecord(kept) && kept.sessionId === input.sessionID && kept.route === "keep") return
      const own = (yield* agents.get(agentName))?.model
      if (!own || AutoSwitch.wrongCompany(agentName, own)) return
      const found = yield* provider.getModel(own.providerID, own.modelID).pipe(Effect.option)
      return Option.isSome(found) ? { model: own, instead: current.modelID } : undefined
    })

    // A prompt that comes again under its ID still names the model it came with, from which the session has moved since.
    const correctedBefore = Effect.fnUntraced(function* (input: PromptInput, agentName: string | undefined) {
      if (!input.messageID || !input.model || !agentName || !AutoSwitch.wrongCompany(agentName, input.model)) return
      const before = yield* MessageV2.get({ sessionID: input.sessionID, messageID: input.messageID }).pipe(
        Effect.provideService(Database.Service, database), Effect.option)
      if (Option.isNone(before) || before.value.info.role !== "user") return
      const { agent, model, profileChosen } = before.value.info
      return agent === agentName && !profileChosen && !AutoSwitch.wrongCompany(agent, model) ? { model } : undefined
    })

    const createUserMessage = Effect.fn("SessionPrompt.createUserMessage")(function* (
      input: PromptInput,
      expectedPause?: PauseIdentity,
      retryID?: MessageID,
      vibetermInboxPromptAttempt?: string,
    ) {
      const promptOrigin = Option.getOrUndefined(decodePromptOrigin(input.promptOrigin))
      const nextTurn = yield* takeNextTurn(input)
      // promptOptions.agent/model/variant run this turn only and win over the prompt's own fields, which stay the
      // session's choice; the stored promptOptions marks the message so selection readers skip it (MessageV2.isOneTurn).
      // The session's next-turn override becomes that profile for an input that names none.
      const once = nextTurn ? { ...input.promptOptions, ...nextTurn.profile } : input.promptOptions
      const requestedAgent = once?.agent ?? input.agent
      const ownAgent = once?.agent === undefined || once.agent === input.agent
      const own = once?.model ? undefined : (yield* correctedBefore(input, requestedAgent)) ?? (yield* ownModel(input, requestedAgent))
      const counterpartModel = once?.model ?? own?.model ?? input.model
      // A model-only delivery to a Hephaestus session inherits Hephaestus, which OMO refuses for a non-GPT model.
      const counterpart = requestedAgent && counterpartModel && AutoSwitch.claudeCounterpart(requestedAgent, counterpartModel)
      const agentName = counterpart && (yield* agents.get(counterpart)) ? counterpart : requestedAgent
      const ag = agentName
        ? (yield* agents.get(agentName)) ??
          (counterpartModel && AutoSwitch.gptCounterpart(agentName, counterpartModel)
            ? yield* agents.get("Sisyphus - ultraworker")
            : undefined)
        : yield* agents.defaultInfo()
      if (!ag) {
        const available = (yield* agents.list()).filter((a) => !a.hidden).map((a) => a.name)
        const hint = available.length ? ` Available agents: ${available.join(", ")}` : ""
        const error = new NamedError.Unknown({ message: `Agent not found: "${agentName}".${hint}` })
        yield* events.publish(Session.Event.Error, { sessionID: input.sessionID, error: error.toObject() })
        throw error
      }

      const askedAgent = nextTurn && requestedAgent ? ((yield* agents.get(requestedAgent))?.name ?? requestedAgent) : ag.name
      const model =
        once?.model ?? own?.model ?? (ownAgent ? (input.model ?? ag.model) : (ag.model ?? input.model)) ?? (yield* currentModel(input.sessionID))
      const same = ag.model && model.providerID === ag.model.providerID && model.modelID === ag.model.modelID
      const keepsInputModel = input.model
        ? model.providerID === input.model.providerID && model.modelID === input.model.modelID
        : once?.model === undefined && ownAgent && !own
      // The sender's "default" is for its own agent: a one-turn agent on the same model keeps the variant it is pinned to.
      const requestedVariant = once?.variant ??
        (keepsInputModel && (ownAgent || input.variant !== "default") ? input.variant : undefined)
      if (once && MessageV2.isOneTurn({ role: "user", promptOptions: once })) {
        yield* Effect.logInfo("applying one-turn prompt profile", {
          "session.id": input.sessionID,
          agent: ag.name,
          model: `${model.providerID}/${model.modelID}`,
        })
      }
      const full =
        !requestedVariant && ag.variant && same
          ? yield* provider
              .getModel(model.providerID, model.modelID)
              .pipe(Effect.catchIf(Provider.ModelNotFoundError.isInstance, () => Effect.succeed(undefined)))
          : undefined
      const variant = requestedVariant ?? (ag.variant && full?.variants?.[ag.variant] ? ag.variant : undefined)

      // A notice says what the engine did, so it comes behind the history like everything else the engine stores.
      const isNotice = input.parts.length > 0 && input.parts.every((part) => part.type === "text" && part.ignored)
      const created = isNotice
        ? yield* MessageV2.nextTime(input.sessionID).pipe(Effect.provideService(Database.Service, database))
        : Date.now()
      const info: SessionV1.User = {
        id: input.messageID ?? MessageID.ascending(),
        role: "user",
        sessionID: input.sessionID,
        time: { created },
        tools: input.tools,
        agent: ag.name,
        model: {
          providerID: model.providerID,
          modelID: model.modelID,
          variant,
        },
        system: input.system,
        format: input.format,
        ...(once === undefined ? {} : { promptOptions: once }),
      }
      const requested: Profile = { agent: info.agent, model: { ...info.model } }

      yield* Effect.addFinalizer(() => instruction.clear(info.id))

      type Draft<T> = T extends SessionV1.Part ? Omit<T, "id"> & { id?: string } : never
      const assign = (part: Draft<SessionV1.Part>): SessionV1.Part => ({
        ...part,
        id: part.id ? PartID.make(part.id) : PartID.ascending(),
      })

      const resolvePart: (part: PromptInput["parts"][number]) => Effect.Effect<Draft<SessionV1.Part>[]> = Effect.fn(
        "SessionPrompt.resolveUserPart",
      )(function* (part) {
        if (part.type === "file") {
          if (part.source?.type === "resource") {
            const { clientName, uri } = part.source
            yield* Effect.logInfo("mcp resource", { clientName, uri, mime: part.mime })
            const pieces: Draft<SessionV1.Part>[] = [
              {
                messageID: info.id,
                sessionID: input.sessionID,
                type: "text",
                synthetic: true,
                text: `Reading MCP resource: ${part.filename} (${uri})`,
              },
            ]
            const exit = yield* mcp.readResource(clientName, uri).pipe(Effect.exit)
            if (Exit.isSuccess(exit)) {
              const content = exit.value
              if (!content) throw new Error(`Resource not found: ${clientName}/${uri}`)
              const items = Array.isArray(content.contents) ? content.contents : [content.contents]
              for (const c of items) {
                if (!c || typeof c !== "object") continue
                if ("text" in c && typeof c.text === "string" && c.text) {
                  pieces.push({
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "text",
                    synthetic: true,
                    text: c.text,
                  })
                } else if ("blob" in c && typeof c.blob === "string" && c.blob) {
                  const mime = "mimeType" in c && typeof c.mimeType === "string" ? c.mimeType : part.mime
                  const filename = "uri" in c && typeof c.uri === "string" ? c.uri : part.filename
                  const size = mcpResourceBase64Size(c.blob)
                  if (!SUPPORTED_MCP_RESOURCE_ATTACHMENT_MIMES.has(mime)) {
                    pieces.push({
                      messageID: info.id,
                      sessionID: input.sessionID,
                      type: "text",
                      synthetic: true,
                      text: `[Binary MCP resource omitted: ${filename ?? uri} (${mime}, ${formatMcpResourceBytes(size)}) is not a supported attachment type]`,
                    })
                    continue
                  }
                  if (size > MAX_MCP_RESOURCE_BLOB_BYTES) {
                    pieces.push({
                      messageID: info.id,
                      sessionID: input.sessionID,
                      type: "text",
                      synthetic: true,
                      text: `[Binary MCP resource omitted: ${filename ?? uri} (${mime}, ${formatMcpResourceBytes(size)}) exceeds ${formatMcpResourceBytes(MAX_MCP_RESOURCE_BLOB_BYTES)}]`,
                    })
                    continue
                  }
                  pieces.push({
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "text",
                    synthetic: true,
                    text: `[Binary MCP resource attached: ${filename ?? uri} (${mime})]`,
                  })
                  pieces.push({
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "file",
                    mime,
                    filename,
                    url: `data:${mime};base64,${c.blob}`,
                  })
                }
              }
            } else {
              const error = Cause.squash(exit.cause)
              yield* Effect.logError("failed to read MCP resource", { error, clientName, uri })
              const message = error instanceof Error ? error.message : String(error)
              pieces.push({
                messageID: info.id,
                sessionID: input.sessionID,
                type: "text",
                synthetic: true,
                text: `Failed to read MCP resource ${part.filename}: ${message}`,
              })
            }
            return pieces
          }
          const url = new URL(part.url)
          switch (url.protocol) {
            case "data:":
              if (isTextAttachment(part.mime)) {
                return [
                  {
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "text",
                    synthetic: true,
                    text: `Called the Read tool with the following input: ${JSON.stringify({ filePath: part.filename })}`,
                  },
                  {
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "text",
                    synthetic: true,
                    text: decodeDataUrl(part.url),
                  },
                  { ...part, messageID: info.id, sessionID: input.sessionID },
                ]
              }
              break
            case "file:": {
              yield* Effect.logInfo("file", { mime: part.mime })
              const filepath = fileURLToPath(part.url)
              const mime = (yield* fsys.isDir(filepath)) ? "application/x-directory" : part.mime

              const { read } = yield* registry.named()
              const execRead = (args: Parameters<typeof read.execute>[0], extra?: Tool.Context["extra"]) => {
                const controller = new AbortController()
                return read
                  .execute(args, {
                    sessionID: input.sessionID,
                    abort: controller.signal,
                    agent: input.agent!,
                    messageID: info.id,
                    extra: { bypassCwdCheck: true, ...extra },
                    messages: [],
                    metadata: () => Effect.void,
                    ask: () => Effect.void,
                  })
                  .pipe(Effect.onInterrupt(() => Effect.sync(() => controller.abort())))
              }

              if (mime === "text/plain") {
                let offset: number | undefined
                let limit: number | undefined
                const range = { start: url.searchParams.get("start"), end: url.searchParams.get("end") }
                if (range.start != null) {
                  const filePathURI = part.url.split("?")[0]
                  let start = parseInt(range.start)
                  let end = range.end ? parseInt(range.end) : undefined
                  if (start === end) {
                    const symbols = yield* lsp.documentSymbol(filePathURI).pipe(Effect.catch(() => Effect.succeed([])))
                    for (const symbol of symbols) {
                      let r: LSP.Range | undefined
                      if ("range" in symbol) r = symbol.range
                      else if ("location" in symbol) r = symbol.location.range
                      if (r?.start?.line && r?.start?.line === start) {
                        start = r.start.line
                        end = r?.end?.line ?? start
                        break
                      }
                    }
                  }
                  offset = Math.max(start, 1)
                  if (end) limit = end - (offset - 1)
                }
                const args = { filePath: filepath, offset, limit }
                const pieces: Draft<SessionV1.Part>[] = [
                  {
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "text",
                    synthetic: true,
                    text: `Called the Read tool with the following input: ${JSON.stringify(args)}`,
                  },
                ]
                const exit = yield* provider.getModel(info.model.providerID, info.model.modelID).pipe(
                  Effect.flatMap((mdl) => execRead(args, { model: mdl })),
                  Effect.exit,
                )
                if (Exit.isSuccess(exit)) {
                  const result = exit.value
                  pieces.push({
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "text",
                    synthetic: true,
                    text: result.output,
                  })
                  if (result.attachments?.length) {
                    pieces.push(
                      ...result.attachments.map((a) => ({
                        ...a,
                        synthetic: true,
                        filename: a.filename ?? part.filename,
                        // Its `@file` label, which a client finds the file by when the prompt comes back to its composer.
                        source: a.source ?? part.source,
                        messageID: info.id,
                        sessionID: input.sessionID,
                      })),
                    )
                  } else {
                    pieces.push({ ...part, mime, messageID: info.id, sessionID: input.sessionID })
                  }
                } else {
                  const error = Cause.squash(exit.cause)
                  yield* Effect.logError("failed to read file", { error, filepath })
                  const message = error instanceof Error ? error.message : String(error)
                  yield* events.publish(Session.Event.Error, {
                    sessionID: input.sessionID,
                    error: new NamedError.Unknown({ message }).toObject(),
                  })
                  pieces.push({
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "text",
                    synthetic: true,
                    text: `Read tool failed to read ${filepath} with the following error: ${message}`,
                  })
                }
                return pieces
              }

              if (mime === "application/x-directory") {
                const args = { filePath: filepath }
                const exit = yield* execRead(args).pipe(Effect.exit)
                if (Exit.isFailure(exit)) {
                  const error = Cause.squash(exit.cause)
                  yield* Effect.logError("failed to read directory", { error, filepath })
                  const message = error instanceof Error ? error.message : String(error)
                  yield* events.publish(Session.Event.Error, {
                    sessionID: input.sessionID,
                    error: new NamedError.Unknown({ message }).toObject(),
                  })
                  return [
                    {
                      messageID: info.id,
                      sessionID: input.sessionID,
                      type: "text",
                      synthetic: true,
                      text: `Read tool failed to read ${filepath} with the following error: ${message}`,
                    },
                  ]
                }
                return [
                  {
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "text",
                    synthetic: true,
                    text: `Called the Read tool with the following input: ${JSON.stringify(args)}`,
                  },
                  {
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "text",
                    synthetic: true,
                    text: exit.value.output,
                  },
                  { ...part, mime, messageID: info.id, sessionID: input.sessionID },
                ]
              }

              return [
                {
                  messageID: info.id,
                  sessionID: input.sessionID,
                  type: "text",
                  synthetic: true,
                  text: `Called the Read tool with the following input: {"filePath":"${filepath}"}`,
                },
                {
                  id: part.id,
                  messageID: info.id,
                  sessionID: input.sessionID,
                  type: "file",
                  url:
                    `data:${mime};base64,` +
                    Buffer.from(yield* fsys.readFile(filepath).pipe(Effect.catch(Effect.die))).toString("base64"),
                  mime,
                  filename: part.filename!,
                  source: part.source,
                },
              ]
            }
          }
        }

        if (part.type === "agent") {
          const perm = Permission.evaluate("task", part.name, ag.permission)
          const hint = perm.action === "deny" ? " . Invoked by user; guaranteed to exist." : ""
          return [
            { ...part, messageID: info.id, sessionID: input.sessionID },
            {
              messageID: info.id,
              sessionID: input.sessionID,
              type: "text",
              synthetic: true,
              text:
                " Use the above message and context to generate a prompt and call the task tool with subagent: " +
                part.name +
                hint,
            },
          ]
        }

        return [{ ...part, messageID: info.id, sessionID: input.sessionID }]
      })

      const resolvedParts = yield* Effect.forEach(input.parts, resolvePart, { concurrency: "unbounded" }).pipe(
        Effect.map((x) => x.flat().map(assign)),
      )
      for (const part of resolvedParts) {
        if (part.type === "text" && "metadata" in part && part.metadata) {
          part.metadata = AutoSwitchAdmission.stripWireStamp(part.metadata)
        }
      }

      // The owner stamps the fresh hook envelope, never prompt input or part metadata.
      const hookOutput = yield* plugin.trigger(
        "chat.message",
        {
          sessionID: input.sessionID,
          agent: agentName,
          model: counterpartModel,
          messageID: input.messageID,
          variant: once?.variant ?? (own ? variant : input.variant),
          ...(vibetermInboxPromptAttempt !== undefined && { vibetermInboxPromptAttempt }),
        },
        { message: info, parts: resolvedParts },
      ).pipe(
        // A hook refuses this one prompt by throwing an error with its own `promptRefusal: true`; its message is
        // what the sender is shown. Anything else a hook throws stays a defect.
        Effect.catchDefect((error) =>
          isPromptRefusal(error) ? new AdmissionRejected({ message: error.message }) : Effect.die(error),
        ),
      )
      const submission = yield* HumanSubmission
      // A hook can report only a machine; a person's own submission is proven beside the request, never by a plugin.
      const hookOrigin =
        "vibetermPausePromptOrigin" in hookOutput && hookOutput.vibetermPausePromptOrigin === "machine"
          ? "machine"
          : undefined
      const origin: SessionPauseEvent.NoticeSource["origin"] =
        submission && "messageID" in submission &&
          submission.sessionID === input.sessionID && submission.messageID === input.messageID
          ? "human"
          : hookOrigin

      // A chat.message hook can replace the requested profile (for example, a typed Vibeterm delivery).
      info.agent = yield* effectivePrimaryAgent(info)

      const parts = yield* Effect.forEach(resolvedParts, (part) =>
        part.type === "file" && part.mime.startsWith("image/")
          ? image.normalize(part).pipe(
              Effect.catchIf(
                (error) => error instanceof Image.ResizerUnavailableError,
                () => Effect.succeed(part),
              ),
            )
          : Effect.succeed(part),
      ).pipe(Effect.map((parts) => parts.map((part) => NextTurn.stripWireStamp(ApprovedActionReceiptPart.stripWireStamp(part)))))

      const admittedInfo = { ...info }
      delete admittedInfo.promptOrigin
      // Only the admission itself marks a note or a chosen profile: a chat.message hook that sees this message cannot.
      delete admittedInfo.profileChosen
      admittedInfo.noReply = input.noReply === true
      const message = { info: admittedInfo, parts }
      const routeGuard = AutoSwitchAdmission.takeRouteGuard(message)
      if (promptOrigin && !MessageV2.isNotice(message)) admittedInfo.promptOrigin = promptOrigin
      const parsed = decodeMessageInfo(admittedInfo, { errors: "all", propertyOrder: "original" })
      if (Exit.isFailure(parsed)) {
        yield* Effect.logError("invalid user message before save", {
          sessionID: input.sessionID,
          messageID: info.id,
          agent: info.agent,
          model: info.model,
          cause: Cause.pretty(parsed.cause),
        })
      }
      for (const [index, part] of parts.entries()) {
        const p = decodeMessagePart(part, { errors: "all", propertyOrder: "original" })
        if (Exit.isSuccess(p)) continue
        yield* Effect.logError("invalid user part before save", {
          sessionID: input.sessionID,
          messageID: info.id,
          partID: part.id,
          partType: part.type,
          index,
          cause: Cause.pretty(p.cause),
          part,
        })
      }

      // Before the admission below, whose refusal rolls back: a prompt must not lift a pause whose input an old home may
      // have sent, and meets the relaunch pause instead.
      if (input.noReply !== true) yield* retireUnsendable(input.sessionID)
      return yield* live.guard(
        input.sessionID,
        Effect.gen(function* () {
          // A move can commit while parts are being prepared; recheck in the admission transaction.
          const moved = retryID && (yield* movedPromptID(input.sessionID, retryID))
          if (moved && !(yield* sessions.requireExecutionHome(input.sessionID)).revert) return { moved } as const
          yield* rejectReceiptOverwrite(info.id, parts.map((part) => part.id))
          // Again, for one unqueued since: its deletion is before this write or after it, never in between.
          yield* rejectWithdrawn(input.sessionID, admittedInfo.id)
          const current = yield* SessionArchive.admit(sessions, input)
          yield* MessageHistoryState.assertWritable(current)
          // A chat.message hook can replace IDs before the row and parts reach the projector.
          yield* assertReferencedHistoryWritable({
            sessionID: input.sessionID,
            messageIDs: [admittedInfo.id, ...parts.map((part) => part.messageID)],
            parts,
          })
          const destinations = new Set([admittedInfo.sessionID, ...parts.map((part) => part.sessionID)])
          destinations.delete(input.sessionID)
          for (const id of destinations) {
            const destination = yield* sessions.requireExecutionHome(id)
            yield* MessageHistoryState.assertWritable(destination)
          }
          if (routeGuard !== undefined && (
            routeGuard === "invalid" || admittedInfo.sessionID !== current.id ||
            !AutoSwitchAdmission.routeMatches(routeGuard, current.metadata)
          )) {
            const paused = routeGuard !== "invalid" && routeGuard.kind === "unpaused" && admittedInfo.sessionID === current.id
            return yield* new AdmissionRejected({
              message: paused ? "Session paused before admission" : "Vibeterm inbox route park changed before admission",
            })
          }
          // The override this input took must still be the owner's, on a session nothing holds; the admission
          // refuses rather than run a profile it can no longer clear.
          const nextTurnRevision = NextTurn.stored(current).revision
          if (nextTurn?.pending && (
            NextTurn.stored(current).pending?.id !== nextTurn.pending.id || (yield* pauses.get(input.sessionID)) !== undefined
          )) {
            return yield* new AdmissionRejected({ message: "The session's next-turn override changed before admission" })
          }
          // Only a turn makes an undo permanent, and only a person's prompt or a subagent's work starts one while it is open.
          // Anything else is stored beside it: the model reads it with the next prompt, or a redo starts its turn. A parent
          // that waits for its subagent's answer would never get one.
          const waits = input.noReply !== true && input.unpause !== true && current.revert !== undefined &&
            !current.parentID && admittedInfo.sessionID === current.id && nobodyTyped(parts)
          const beside = waits || (input.noReply === true && admittedInfo.sessionID === current.id)
          if (!beside) yield* revert.cleanup(current)
          if (moved) {
            const survivor = yield* db.select({ data: MessageTable.data }).from(MessageTable)
              .where(and(eq(MessageTable.id, moved), eq(MessageTable.session_id, input.sessionID))).get()
              .pipe(Effect.orDie)
            if (survivor?.data.role === "user") return { moved, waits } as const
          }
          // Not before: a retry of a note that is stored under another ID stores nothing under this one.
          if (beside) yield* revert.keep(current, admittedInfo.id)
          const left = input.noReply !== true && !waits && input.unpause === true && (yield* leavePromptToWaiter(input.sessionID))
          const cleared = input.noReply === true || waits || left ? undefined : yield* clearPromptPause(input, current, admittedInfo)
          const pauseNotice =
            input.noReply === true &&
            MessageV2.isNotice(message) &&
            parts.some((part) => part.type === "text" && part.metadata?.pause)
          const stamped = {
            agent: info.agent,
            model: { id: info.model.modelID, providerID: info.model.providerID, variant: info.model.variant ?? "default" },
          }
          // Derived input (OMO's own prompts and notices) never moves the session's profile, but fills what the row
          // lacks: a task child whose every prompt comes from OMO otherwise never gets an agent, and a plain delivery
          // to it is refused as a first prompt into a non-empty history.
          const chosen = isDerivedInput(parts)
            ? { agent: current.agent ?? stamped.agent, model: current.model ?? stamped.model }
            : stamped
          const profiled =
            !pauseNotice &&
            // A one-turn profile (promptOptions) runs this turn only; the session keeps its own agent and model.
            !MessageV2.isOneTurn(info) &&
            (current.agent !== chosen.agent ||
              current.model?.providerID !== chosen.model.providerID ||
              current.model?.id !== chosen.model.id ||
              (current.model?.variant === "default" ? undefined : current.model?.variant) !==
                (chosen.model.variant === "default" ? undefined : chosen.model.variant))
          if (profiled) {
            yield* sessions.setAgentModel({
              sessionID: input.sessionID,
              agent: chosen.agent,
              model: chosen.model,
              time: info.time.created,
            })
          }
          if (!isDerivedInput(parts) && !MessageV2.isOneTurn(info)) {
            // Sent again under its ID, the prompt meets a row that already took its profile: the first mark stands.
            const before = yield* MessageV2.get({ sessionID: input.sessionID, messageID: info.id }).pipe(
              Effect.provideService(Database.Service, database), Effect.option)
            const marked = Option.isSome(before) && before.value.info.role === "user" && before.value.info.profileChosen
            if (marked || (!own && namesOtherProfile(input, requested, current))) admittedInfo.profileChosen = true
          }
          // Read here, behind the write lock: another prompt can have come in while this one's files were read.
          if (!isNotice) admittedInfo.time = { created: yield* MessageV2.arrivalTime(input.sessionID, info.time.created).pipe(
            Effect.provideService(Database.Service, database)) }
          yield* sessions.createMessage(admittedInfo)
          for (const part of parts) yield* sessions.updatePart(part)
          // A hook may have named another profile since.
          if (own && "instead" in own && sameRoute(admittedInfo.model, own.model)) {
            const line = yield* sessions.createMessage({
              id: MessageID.ascending(), role: "user", sessionID: input.sessionID, agent: admittedInfo.agent, model: admittedInfo.model,
              time: { created: yield* MessageV2.nextTime(input.sessionID).pipe(Effect.provideService(Database.Service, database)) },
            })
            const { providerID, modelID, variant } = admittedInfo.model
            yield* sessions.updatePart({
              id: PartID.ascending(), messageID: line.id, sessionID: input.sessionID, type: "text", ignored: true,
              text: `Went on with ${modelID} on ${providerID}${variant ? ` (${variant})` : ""}: ` +
                `${admittedInfo.agent} does not run on ${own.instead}, which this session was still set to.`,
            })
          }
          if (nextTurn?.pending) {
            yield* sessions.updateNextTurn({
              sessionID: input.sessionID,
              revision: nextTurnRevision,
              pending: null,
              current: () => Effect.succeed(true),
            })
            const receipt = NextTurn.receipt({ info: admittedInfo, pending: nextTurn.pending, requested: askedAgent })
            yield* sessions.createMessage(receipt.info)
            yield* sessions.updatePart(receipt.part)
          }
          // A pause gets it from the redo: an unpause that ran it now would end the undo.
          const held = input.noReply !== true && !waits && (left || heldWhilePaused(input)) && (yield* hold(input.sessionID, message))
          // Written here rather than after the commit, where a wait for the writer left an accepted prompt with no run
          // to show or stop. A new profile, a pause action or a held prompt has already updated the session's time.
          const permission = Object.entries(input.tools ?? {}).map(
            ([permission, enabled]): PermissionV1.Rule => ({ permission, action: enabled ? "allow" : "deny", pattern: "*" }),
          )
          if (permission.length > 0) yield* sessions.setPermission({ sessionID: input.sessionID, permission })
          else if (!profiled && !cleared && !held && !pauseNotice) yield* sessions.touch(input.sessionID)
          return { message, held, waits, cleared, origin }
        }).pipe((write) =>
          expectedPause
            ? pauses.mutate(
                { sessionID: input.sessionID, expectedPauseAt: expectedPause.at, expectedPauseSource: expectedPause.source },
                () => write,
              ).pipe(
                Effect.catchTag("PauseChangedError", () =>
                  Effect.fail(new SupersededPauseNotice({ message: "The pause no longer owns its notice" })),
                ),
              )
            : DatabaseTransaction.boundedBatch(db, write).pipe(Effect.catchTag("SqlError", Effect.die)),
        ),
      )
    }, Effect.scoped)

    /*
     * A prompt that arrives again with a message ID the session already has is the same prompt, sent again by
     * a client that lost track of the first send. It must not start another run: `loop` only skips the model
     * when that message's last reply finished cleanly, so after a turn that failed or was aborted, a second
     * admission would run the model and its tools again. While the first admission is still in progress the
     * second one waits for it; afterwards a stored reply is returned as it is. A message stored without a
     * reply - an admission that failed before its run started - is admitted again, which completes it.
     */
    const admitting = new Map<string, { done: Latch.Latch; admission: Deferred.Deferred<void, AdmissionError> }>()

    // The running loop of each session, with the prompts it has read and the ones unqueued before it read them.
    // `pickUp` and `unqueue` each check and update these without yielding in between, so a prompt is either read
    // by the loop or withdrawn from it, never both.
    type ResumeSelection = NonNullable<UnpauseInput["selection"]>
    type PendingResume = {
      readonly selection: ResumeSelection
      readonly eligible: ReadonlySet<MessageID>
      readonly committed: Deferred.Deferred<boolean>
    }
    type Run = {
      lifted?: SessionPause.Info
      readonly seen: Set<MessageID>
      /** Handed to a summary that is not written yet. It can hold them back, or fail, and then no step has read them. */
      readonly summarizing: Set<MessageID>
      readonly withdrawn: Set<MessageID>
      continuation?: SessionV1.TextPart
      /** The marks of the compactions it finished, by which another engine waits for the turn. */
      readonly finished: SessionV1.TextPart[]
      /** Another engine goes on with the turn, so a Stop here ends only the wait for it. */
      elsewhere?: boolean
      // The input the next read is held to, although newer ones wait.
      nextInput?: MessageID
      /** The input whose failed step it waited out, until its next read: a Stop in another engine may have ended that turn. */
      waitedFor?: { readonly messageID: MessageID; readonly since: number }
      // Messages stored since the run's last read, and the signal that another one came.
      readonly arrivals: Map<MessageID, ToolBackground.Arrival>
      arrived: Deferred.Deferred<void>
      resume?: PendingResume
      drained?: boolean
      pauseRead?: boolean
      /** Its work is over and any marks of a cancel are stored; only its snapshots are left. `closed` tells when. */
      closing?: boolean
      readonly closed: Deferred.Deferred<void>
      readonly abort: SessionAbort.State | undefined
    }
    const runs = new Map<SessionID, Run>()
    // Notes a person asked a turn for, each with the run that has to read it: the one going then, or the next to start.
    type Request = { readonly messageID: MessageID; run?: Run }
    const requested = new Map<SessionID, Set<Request>>()
    // What the last run of each session that began has read, also once it has ended.
    const latestRun = new Map<SessionID, Pick<Run, "seen" | "summarizing" | "withdrawn">>()
    // Unqueued prompts per session, shared by every run of it. A deletion can commit after the run that accepted
    // it ended, and a read the next run started before that commit still returns the row. And a client that lost the
    // answer to its send repeats it, also after the prompt was taken back. So an ID leaves the set, which holds only
    // what a person unqueued, only when its deletion failed.
    const withdrawals = new Map<SessionID, Set<MessageID>>()
    const withdrawn = (sessionID: SessionID) => {
      const known = withdrawals.get(sessionID)
      if (known) return known
      const fresh = new Set<MessageID>()
      withdrawals.set(sessionID, fresh)
      return fresh
    }

    const rejectWithdrawn = (sessionID: SessionID, messageID: MessageID) =>
      Effect.suspend(() => withdrawals.get(sessionID)?.has(messageID)
        ? new AdmissionRejected({ message: "This prompt was unqueued, so it was not stored again. Send it under a new message ID to run it." })
        : Effect.void)

    // What an unpause has to go on with: prompts unqueued while the pause held them are not among it.
    const withoutWithdrawn = (sessionID: SessionID, { held, ...pause }: SessionPause.Info): SessionPause.Info => {
      const left = held?.filter(({ messageID }) => !withdrawals.get(sessionID)?.has(MessageID.make(messageID)))
      return { ...pause, ...(left?.length && { held: left }) }
    }

    // Whether the marks of `canceled` are also those of an earlier cancel. An abort that does not end the turn stores less
    // than a person's Stop.
    const coveredBy = (sessionID: SessionID, canceled: NonNullable<SessionAbort.State["canceled"]>) => (entry: Marking) =>
      entry.sessionID === sessionID && entry.at <= canceled.at && (canceled.endsTurn || !entry.endsTurn)

    // Marks the work a cancel ended, so that input which comes in later does not bring it back.
    const storeCanceled = Effect.fnUntraced(function* (
      sessionID: SessionID,
      canceled: NonNullable<SessionAbort.State["canceled"]>,
      /** What the run had stored to go on with and no step has read yet. */
      continuation: SessionV1.TextPart | undefined,
      retireLift = false,
      durable?: SessionPause.Info,
    ) {
      for (const entry of marking) if (coveredBy(sessionID, canceled)(entry)) entry.tried = true
      const stored = yield* MessageV2.filterCompactedEffect(sessionID).pipe(Effect.provideService(Database.Service, database))
      // The session was free for a new turn as soon as the cancel came. What that has stored since is not this run's.
      const until = SessionAbort.canceledUntil(canceled, stored.map(({ info }) => info.time))
      const history = stored.filter((msg) => msg.info.time.created <= until)
      // A step that was cut off got its mark with its error. One that ended before the cancel came has nothing, nor does the
      // step of a command that was stopped.
      const last = newestStep(history).assistant
      const cut = canceled.endsTurn && last && !last.error &&
        history.some((msg) => msg.info.id === last.id && hasOutstandingTurn(msg)) ? last : undefined
      // Canceled between two steps, a compaction that was due would still run on the next wake and bring the
      // canceled work back with it. One asked for since the cancel is not part of the canceled turn.
      const resume = leftUnfinished(history)
      const due = pendingCompactions(history, { at: until, endsTurn: canceled.endsTurn })
      // Calls a pause deferred belong to the turn a person ended, wherever in its step the Stop came. Any other abort leaves
      // them to the unpause.
      const deferred = canceled.endsTurn ? history.filter((msg) => msg.parts.some(isDeferredToolPart)) : []
      // A person who ends the turn also ends the work that an earlier cancel left waiting for their next prompt.
      const owed = canceled.endsTurn
        ? owedContinuation(recoveredHistory(MessageV2.withoutSettledCompactions(history))) : undefined
      const debts = owed?.debts.filter((debt) => !debt.ended && !due.some(({ info }) => info.id === debt.info.id)) ?? []
      const waiting = new Map([continuation, ...(canceled.endsTurn ? pendingContinuations(history) : []), ...debts.map((debt) => {
        const msg = debt.waits ? history.find(({ info }) => info.id === debt.info.id) : undefined
        return msg && continuationPart(msg)
      })].flatMap((part) => (part ? [[part.id, part] as const] : [])))
      if (!cut && !due.length && !deferred.length && !debts.length && !waiting.size &&
        !(retireLift && canceled.endsTurn && (durable || (yield* pauses.owed(sessionID))))) return
      yield* live.guard(sessionID, DatabaseTransaction.boundedBatch(db, Effect.gen(function* () {
        // Moved to another machine while this waited for the writer: the marks would only change the copy left here.
        if (Option.isNone(yield* sessions.requireExecutionHome(sessionID).pipe(Effect.option))) return
        // Read again: a run stopped before this one may have ended the step since, or a revert removed it.
        const step = cut && Option.getOrUndefined(yield* MessageV2.get({ sessionID, messageID: cut.id }).pipe(
          Effect.provideService(Database.Service, database),
          Effect.option,
        ))
        const pause = canceled.endsTurn ? yield* pauses.get(sessionID) : undefined
        const stopped = retireLift && pause && pause.at <= canceled.at && (yield* pauses.owed(sessionID)) ? pause : undefined
        if (step?.info.role === "assistant" && !step.info.error && hasOutstandingTurn(step)) {
          yield* sessions.updateMessage({ ...step.info, ended: "cancel" })
          if (!stopped && pause?.stoppedAt !== undefined)
            yield* pauses.write(sessionID, SessionPause.withoutTurn(pause, step.info.parentID))
        }
        if (stopped) {
          const kept = withoutWithdrawn(sessionID, stopped)
          const left = SessionPause.waitsOutFailure(kept) ? SessionPause.afterWait(kept, { kind: "api" })
            : kept.held?.length ? SessionPause.withoutTurn(kept, step?.info.role === "assistant" ? step.info.parentID : kept.error?.retryMessageID ?? "")
            : undefined
          yield* pauses.write(sessionID, left, { replaceLifted: true })
        }
        if (retireLift && canceled.endsTurn && durable && !SessionPause.waitsOutFailure(durable)) {
          const active = yield* pauses.getLifted(sessionID)
          if (active && SessionPause.samePause(active, durable)) {
            const kept = withoutWithdrawn(sessionID, active)
            yield* pauses.write(sessionID, kept.held?.length ? SessionPause.withoutTurn(kept, kept.error?.retryMessageID ?? "") : undefined,
              { replaceLifted: true })
          }
        }
        for (const { info } of deferred)
          for (const part of yield* MessageV2.parts(info.id).pipe(Effect.provideService(Database.Service, database)))
            if (isDeferredToolPart(part)) yield* sessions.updatePart(discardedPart(part, SessionPause.STOPPED_CALL, Date.now()))
        for (const { info } of due)
          yield* sessions.updatePart(canceledPart({ sessionID, messageID: info.id, resume, ended: canceled.endsTurn }))
        for (const debt of debts)
          if (!debt.waits) yield* sessions.updatePart(canceledPart({ sessionID, messageID: debt.info.id, resume: false, ended: true }))
        for (const { messageID, id: partID } of waiting.values()) {
          // Read again: a new run stops waiting for these marks after a minute, and can have taken it up.
          const current = yield* sessions.getPart({ sessionID, messageID, partID })
          if (current?.type === "text") yield* sessions.updatePart(waitForPrompt(current, canceled.endsTurn))
        }
      }))).pipe(Effect.catchTag("SqlError", Effect.die))
    }, (work, sessionID, canceled) => work.pipe(
      Effect.tapCause((cause) =>
        Effect.logWarning("canceled work not marked; the next input can bring it back", {
          "session.id": sessionID, cause: Cause.pretty(cause),
        })),
      Effect.ensuring(marksDone(coveredBy(sessionID, canceled))),
    ))

    // The run is over, so no other engine is to wait for it any more. One that does goes on with the turn, unless a person
    // stopped it or it is paused: then whoever asks for more, or unpauses, starts the next run.
    const leaveFinished = Effect.fnUntraced(function* (sessionID: SessionID, run: Run) {
      if (!run.finished.length) return
      const stopped = (yield* SessionAbort.Current)?.metadata?.cause === "cancel" || (yield* pauses.get(sessionID)) !== undefined
      yield* live.guard(sessionID, Effect.forEach(run.finished, (mark) => Effect.gen(function* () {
        const stored = yield* sessions.getPart({ sessionID, messageID: mark.messageID, partID: mark.id })
        if (stored?.type === "text") yield* sessions.updatePart(stopped ? closedPart(stored) : leftPart(stored))
      }), { discard: true }))
    }, (work, sessionID) => work.pipe(Effect.catchCause((cause) =>
      Effect.logWarning("compaction mark not updated; another engine can wait until this one ends", {
        "session.id": sessionID, cause: Cause.pretty(cause),
      }))))

    class RunsElsewhere extends Error {}
    class NoReleasedWork extends Error {}
    const ranElsewhere = new WeakSet<SessionV1.WithParts>()
    const tracked = (
      sessionID: SessionID,
      work: (run: Run) => Effect.Effect<SessionV1.WithParts, MachineProvenance.ExecutionError>,
    ) =>
      Effect.flatMap(SessionAbort.Current, (abort) => {
        const run: Run = {
          seen: new Set(),
          summarizing: new Set(),
          withdrawn: withdrawn(sessionID),
          finished: [],
          arrivals: new Map(),
          arrived: Deferred.makeUnsafe(),
          closed: Deferred.makeUnsafe(),
          abort,
        }
        runs.set(sessionID, run)
        latestRun.set(sessionID, { seen: run.seen, summarizing: run.summarizing, withdrawn: run.withdrawn })
        for (const request of requested.get(sessionID) ?? []) request.run ??= run
        return pauses.supersede(sessionID).pipe(
          Effect.andThen(work(run)),
          Effect.catchDefect((defect) => defect instanceof RunsElsewhere
            ? lastAssistant(sessionID).pipe(Effect.tap((last) => Effect.sync(() => void ranElsewhere.add(last))))
            : Effect.die(defect)),
          Effect.onInterrupt(() => Effect.gen(function* () {
            const canceled = (yield* SessionAbort.Current)?.canceled
            if (!canceled || run.elsewhere) return
            yield* storeCanceled(sessionID, canceled, run.continuation)
          })),
          Effect.ensuring(Effect.suspend(() => {
            run.closing = true
            return marksDone((entry) => entry.run === run && !outranksRun(entry)).pipe(
              Effect.andThen(Deferred.succeed(run.closed, undefined)))
          })),
          // The session stays busy until its background snapshots are recorded, including after an abort or a failure, so
          // revert and the next turn never see a finished step without its snapshot hashes. That can take seconds, and
          // machine input that comes in then must find the marks above.
          Effect.ensuring(processor.settle(sessionID)),
          Effect.onExit((exit) => Effect.gen(function* () {
            const lifted = run.lifted
            run.lifted = undefined
            // Stop owns the lifted pause until it has stored the stopped reply and any remaining held prompts.
            if (lifted && !abort?.canceled)
              yield* pauses.settle(sessionID, lifted, Exit.isSuccess(exit)
                ? "done" : Cause.hasInterruptsOnly(exit.cause) ? "left" : "failed")
            yield* leaveFinished(sessionID, run)
            if (runs.get(sessionID) === run) runs.delete(sessionID)
            // A run cut short (an abort, a lost owner claim) may leave the handoff it claimed open with nobody to settle it.
            // A sealed owner admits no fork; its replacement's startup scan recovers the child instead.
            const unrecovered = (cause: Cause.Cause<unknown>) =>
              Effect.logWarning("parked child not recovered after its run ended", { "session.id": sessionID, cause: Cause.pretty(cause) })
            if (Exit.isFailure(exit) && !run.elsewhere && !(Cause.squash(exit.cause) instanceof NoReleasedWork))
              yield* reconcileChild(sessionID).pipe(
                Effect.catchCause(unrecovered),
                (work) => OwnerQuiescence.fork(work, scope, false, true),
                Effect.asVoid,
                Effect.catchCause(unrecovered),
              )
          })),
        )
      })

    const storeFirst = <A, E, R>(sessionID: SessionID, run: Run, store: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
      Effect.suspend(() => {
        const pause = run.lifted
        if (!pause) return store
        return live.guard(sessionID, DatabaseTransaction.batch(db, Effect.gen(function* () {
          if (yield* pauses.taken(sessionID, pause)) {
            run.lifted = undefined
            run.elsewhere = true
            return yield* Effect.die(new RunsElsewhere())
          }
          const stored = yield* store
          yield* pauses.begun(sessionID, pause)
          yield* DatabaseTransaction.afterCommit(Effect.sync(() => {
            if (run.lifted === pause) run.lifted = undefined
          }))
          return stored
        }))).pipe(Effect.catch((error) => isSqlError(error) ? Effect.die(error) : Effect.fail(error)))
      })

    // Settles a handoff whose step ran, with no deadline: a lost settle would leave the receipt claimed.
    const settleHandoff = (sessionID: SessionID, receipt: ParkedChildResubmission.Receipt, run: Run) =>
      ParkedChildResubmission.settle({ sessions, sessionID, receipt, current: () => runs.get(sessionID) === run })
        .pipe(Effect.provideService(Database.Service, database))

    /*
     * The linked resubmission whose turn is still running, read from the turn itself, from `from` (the compaction
     * request being processed) or the newest message back. Notices, a compaction's automatic continuations and input
     * no step has taken up are passed over: what a person or a machine stored meanwhile waits for the turn or is read
     * by it (projectTurnHistory). A step that ended a turn, or input a step did take up, means the linked turn is over.
     * A compaction request stands for the message it continues, which a summary may have taken out of `msgs`, so that
     * one is read from the database. Every step, compaction and continuation of the turn runs on the linked route,
     * however many parks, compactions or notes came before.
     */
    const linkedTurn = Effect.fnUntraced(function* (session: Session.Info, msgs: SessionV1.WithParts[], from?: MessageID) {
      const start = from === undefined ? -1 : msgs.findIndex(({ info }) => info.id === from)
      for (let index = start < 0 ? msgs.length - 1 : start; index >= 0; index--) {
        const msg = msgs[index]
        if (msg.info.role === "assistant") {
          if (!msg.info.summary && (msg.info.error || !hasOutstandingTurn(msg))) return undefined
          continue
        }
        if (MessageV2.isNotice(msg) || !!continuationPart(msg)) continue
        const request = msg.parts.find((part) => part.type === "compaction")
        if (!request) {
          if (msg.info.resubmittedFrom) return msg.info
          if (isMachineInput(msg) && !choseProfile(msgs, msg)) continue
          if (msgs.some(({ info }) => info.role === "assistant" && info.parentID === msg.info.id)) return undefined
          continue
        }
        const continued = request.continuation_message_id
        if (!continued) continue
        const target = msgs.find(({ info }) => info.id === continued) ?? Option.getOrUndefined(
          yield* MessageV2.get({ sessionID: session.id, messageID: continued }).pipe(Effect.provideService(Database.Service, database), Effect.option))
        if (target?.info.role !== "user" || MessageV2.isNotice(target) || !!continuationPart(target)) continue
        if (!target.info.resubmittedFrom) return undefined
        // The request leads back to the linked input only while the input's step before it left the turn open: a step that
        // ended the turn (a rejection, a person's ESC, a structured answer) has nothing to go on with. It is found by time,
        // since a finished request stands ahead of the tail it kept, and in the session when a summary has cut it away.
        const earlier = (step: SessionV1.WithParts) =>
          step.info.role === "assistant" && !step.info.summary && compareMessageTime(step.info, msg.info) < 0
        const before = msgs.filter(earlier).toSorted((left, right) => compareMessageTime(left.info, right.info)).at(-1) ??
          Option.getOrUndefined(yield* sessions.findMessage(session.id, earlier).pipe(Effect.orDie))
        if (before?.info.role === "assistant" && compareMessageTime(before.info, target.info) > 0 &&
          (before.info.error || !hasOutstandingTurn(before))) return undefined
        return target.info
      }
      return undefined
    })

    // The linked turn still running in a stored session; only a session with receipts can have one.
    const storedLinkedTurn = Effect.fnUntraced(function* (sessionID: SessionID) {
      const session = yield* sessions.get(sessionID).pipe(Effect.orDie)
      if (!ParkedChildResubmission.receipts(session)?.length) return undefined
      const history = yield* MessageV2.filterCompactedEffect(sessionID).pipe(Effect.provideService(Database.Service, database))
      return yield* linkedTurn(session, MessageV2.withoutSettledCompactions(withEndedSteps(history)))
    })

    const pickUp = (run: Run, msgs: SessionV1.WithParts[]) => {
      for (const msg of msgs) {
        if (msg.info.role !== "user") continue
        run.seen.add(msg.info.id)
        run.arrivals.delete(msg.info.id)
      }
    }

    const claimQueued = (run: Run) => (msgs: SessionV1.WithParts[], commit: boolean) => {
      const pending = msgs.filter((msg) => !run.withdrawn.has(msg.info.id))
      if (commit) pickUp(run, pending)
      return pending
    }

    const announceArrival = (message: SessionV1.WithParts, noReply: boolean) => {
      const run = runs.get(message.info.sessionID)
      const arrival = arrivalOf(message, noReply)
      if (!arrival || !run || run.seen.has(message.info.id) || MessageV2.isNotice(message)) return
      run.arrivals.set(message.info.id, arrival)
      const arrived = run.arrived
      run.arrived = Deferred.makeUnsafe()
      Deferred.doneUnsafe(arrived, Effect.void)
    }

    /*
     * What the next request reads of the stored messages. The loop asks before each step and `waitingMessage` while a
     * step's tools run, so a call is moved only for a message that step is about to read.
     */
    const unreadHistory = (run: Run, stored: SessionV1.WithParts[], owes: boolean) => {
      const unwithdrawn = stored.filter((msg) => !run.withdrawn.has(msg.info.id))
      // Only for reading: whoever settles a step takes it from `unwithdrawn`, or it would be stored with the mark.
      const marked = withEndedSteps(unwithdrawn)
      const filtered = recoveredHistory(MessageV2.withoutSettledCompactions(marked))
      const owed = owes ? owedContinuation(filtered) : undefined
      return { unwithdrawn, marked, filtered, owed, history: withoutEnded(owed ? withoutOwed(filtered, owed) : filtered) }
    }
    const nextRead = (
      sessionID: SessionID,
      run: Run,
      history: SessionV1.WithParts[],
      turn: {
        rule: QueueRule
        chosen?: Profile
        /** A subagent's linked input, and the turn it carries. No other session has either. */
        handoff?: MessageID
        linked?: SessionV1.User
        retry?: MessageID
        canceled?: boolean
      },
    ) =>
      projectTurnHistory(
        history,
        turn.rule,
        turn.handoff ?? releasedInput.get(sessionID) ?? run.nextInput ?? turn.retry,
        turn.chosen,
        turn.canceled,
        turn.linked,
      )

    /*
     * Completes once a stored message should move the running step's calls to the background: its
     * `tool_background.on_message` switch is on and the turn reads it at its next step. One the turn holds back
     * (`queued_prompts: "turn_end"`, no match under `queued_prompts_match`, a pause) would gain nothing from it.
     */
    const waitingMessage = Effect.fn("SessionPrompt.waitingMessage")(function* (sessionID: SessionID) {
      const run = runs.get(sessionID)
      if (!run) return yield* Effect.never
      while (true) {
        const arrived = run.arrived
        const cfg = yield* config.get()
        const rule = queueRule(cfg)
        const enabled = ToolBackground.onMessage(cfg)
        const asking = [...run.arrivals].filter(([id, arrival]) => enabled[arrival] && !run.withdrawn.has(id))
        if (asking.length > 0 && !rule.turnEnd && !(yield* pauses.get(sessionID))) {
          const history = yield* MessageV2.filterCompactedEffect(sessionID).pipe(
            Effect.provideService(Database.Service, database),
            Effect.orDie,
          )
          const chosen = chosenProfile(yield* sessions.get(sessionID).pipe(Effect.orDie))
          const read = new Set(
            nextRead(sessionID, run, unreadHistory(run, history, true).history, { rule, chosen }).map((msg) => msg.info.id),
          )
          const next = asking.find(([id]) => read.has(id))
          if (next) return next[1]
        }
        yield* Deferred.await(arrived)
      }
    })

    // A subagent told not to wait for its call could end its turn, and its parent would get no result.
    const backgroundHost = (session: Session.Info): ToolBackground.Host | undefined =>
      session.parentID ? undefined : { waitingMessage: waitingMessage(session.id), jobs, events }

    const unqueue = Effect.fn("SessionPrompt.unqueue")(function* (input: {
      sessionID: SessionID
      messageID: MessageID
    }) {
      const message = yield* MessageV2.get(input).pipe(Effect.provideService(Database.Service, database))
      if (message.info.role !== "user" || message.parts.some(ApprovedActionReceiptPart.ownsPart))
        return yield* new NotQueuedError({ ...input, reason: "idle" })
      // The history read yields. The run it is checked against must be the one that was running before the read,
      // or a reply a run wrote and ended with could be missing from it while the next run has not read the prompt
      // yet. A run that changed meanwhile means reading again.
      for (let attempt = 0; attempt < 3; attempt++) {
        const run = runs.get(input.sessionID)
        if (!run) return yield* new NotQueuedError({ ...input, reason: "idle" })
        const history = yield* MessageV2.filterCompactedEffect(input.sessionID).pipe(
          Effect.provideService(Database.Service, database),
          Effect.orDie,
        )
        const { metadata } = yield* sessions.get(input.sessionID).pipe(Effect.orDie)
        if (runs.get(input.sessionID) !== run) continue
        if (run.seen.has(input.messageID) || run.summarizing.has(input.messageID))
          return yield* new NotQueuedError({ ...input, reason: "started" })
        if (MessageV2.answered(history, input.messageID)) return yield* new NotQueuedError({ ...input, reason: "idle" })
        // Another call is deleting it. A second deletion could commit after the first one failed and took the mark off again.
        if (run.withdrawn.has(input.messageID)) return yield* new NotQueuedError({ ...input, reason: "unqueued" })
        // Also the IDs it had before a compaction stored it again: its deletion forgets them, and a send repeated under one of
        // them would then run it.
        const ids = [input.messageID, ...MovedPromptAliases.sources(metadata).filter((id) =>
          MovedPromptAliases.resolve(metadata, id) === input.messageID)]
        for (const id of ids) run.withdrawn.add(id)
        // One that is still stored was not taken back: left in the set, it would look queued and never be read.
        yield* sessions.removeMessage(input).pipe(
          Effect.onError(() => MessageV2.get(input).pipe(
            Effect.provideService(Database.Service, database),
            Effect.tap(() => Effect.sync(() => { for (const id of ids) run.withdrawn.delete(id) })),
            Effect.exit,
          )),
        )
        return message
      }
      return yield* new NotQueuedError({ ...input, reason: "started" })
    })

    const admitSendNow = Effect.fnUntraced(function* (sessionID: SessionID) {
      const admitted = yield* sessions.recordExecution(sessionID, (row) => Effect.succeed(row.time.archived === undefined))
      if (!admitted) return yield* new SendNowRefusedError({ sessionID, reason: "archived" })
    })

    const unreadNow = Effect.fnUntraced(function* (sessionID: SessionID) {
      const history = yield* MessageV2.filterCompactedEffect(sessionID).pipe(
        Effect.provideService(Database.Service, database),
        Effect.orDie,
      )
      // An unqueued prompt is still stored until its deletion gets the writer.
      const queued = MessageV2.unread(history).map((msg) => msg.info.id).filter((id) => !withdrawn(sessionID).has(id))
      if (queued.length === 0) return yield* new SendNowRefusedError({ sessionID, reason: "empty" })
      yield* admitSendNow(sessionID)
      return queued
    })

    // Makes an unread note one that asks for a turn. A pause, or a turn that reads the note, can come at any time, so that is
    // decided with the write. The history is read before it, since a long one would hold the database's writer for as long
    // as it takes, and read again when the session changed meanwhile.
    const askForTurn = Effect.fnUntraced(function* (sessionID: SessionID, messageID: MessageID) {
      const revision = MessageV2.revisionFrom({ sessionID, messageID }).pipe(Effect.provideService(Database.Service, database))
      for (let attempt = 0; attempt < 3; attempt++) {
        const before = yield* revision
        const history = yield* MessageV2.filterCompactedEffect(sessionID).pipe(
          Effect.provideService(Database.Service, database),
          Effect.orDie,
        )
        if (MessageV2.isRead(history, messageID)) return yield* new SendNowRefusedError({ sessionID, reason: "empty" })
        yield* admitSendNow(sessionID)
        const asked = yield* pauses
          .mutate({ sessionID }, (pause) =>
            Effect.gen(function* () {
              if (pause) return yield* new SendNowRefusedError({ sessionID, reason: "paused" })
              if ((yield* revision) !== before) return false
              const { info: note } = yield* MessageV2.get({ sessionID, messageID }).pipe(
                Effect.provideService(Database.Service, database),
                Effect.orDie,
              )
              if (note.role !== "user" || note.noReply !== true)
                return yield* new SendNowRefusedError({ sessionID, reason: "empty" })
              yield* sessions.updateMessage({ ...note, noReply: false })
              return true
            }),
          )
          .pipe(Effect.catchTag("PauseChangedError", Effect.die))
        if (asked) return [messageID]
      }
      return yield* new SendNowRefusedError({ sessionID, reason: "busy" })
    })

    // Runs over the messages already stored, without adding a user message or replacing queued notes.
    const sendNow = Effect.fn("SessionPrompt.sendNow")(function* (
      after: Starting,
      sessionID: SessionID,
      messageID?: MessageID,
    ) {
      const session = yield* sessions.requireExecutionHome(sessionID)
      if (session.time.archived !== undefined) return yield* new SendNowRefusedError({ sessionID, reason: "archived" })
      if (yield* pauses.get(sessionID)) return yield* new SendNowRefusedError({ sessionID, reason: "paused" })
      if (messageID === undefined && (runs.has(sessionID) || (yield* status.get(sessionID)).type !== "idle"))
        return yield* new SendNowRefusedError({ sessionID, reason: "busy" })
      const queued = messageID === undefined ? yield* unreadNow(sessionID) : yield* askForTurn(sessionID, messageID)
      const requests = queued.map((id): Request => ({ messageID: id, run: runs.get(sessionID) }))
      const pending = requested.get(sessionID) ?? new Set<Request>()
      requested.set(sessionID, pending)
      for (const request of requests) pending.add(request)
      const unmet = () => requests.some(({ messageID, run }) => !run?.seen.has(messageID) && !withdrawn(sessionID).has(messageID))
      yield* announced(sessionID, (start) => drive(sessionID, undefined, unmet, true, start, queued, true), { after }).pipe(
        Effect.catchCause((cause) =>
          Effect.gen(function* () {
            yield* Effect.logError("send now failed", { sessionID, cause })
            yield* events.publish(Session.Event.Error, {
              sessionID,
              error: new NamedError.Unknown({
                message: SqlErrorMessage.message(Cause.squash(cause)) ?? Cause.pretty(cause),
              }).toObject(),
            })
          }),
        ),
        Effect.ensuring(Effect.sync(() => {
          for (const request of requests) pending.delete(request)
          if (pending.size === 0 && requested.get(sessionID) === pending) requested.delete(sessionID)
        })),
        (work) => OwnerQuiescence.fork(work, scope, true),
      )
      return queued
    })

    // Gives what waited beside an undo the turn it asked for, now that a redo has closed the undo. Nobody waits for it.
    const answerKept = Effect.fn("SessionPrompt.answerKept")(function* (sessionID: SessionID, kept: readonly MessageID[]) {
      if (!kept.length) return
      // From here on, so that a Stop right after the redo reaches it.
      const start = announce(sessionID)
      yield* Effect.gen(function* () {
        const asked = yield* live.guard(sessionID, DatabaseTransaction.batch(db, Effect.gen(function* () {
          const ids: MessageID[] = []
          for (const messageID of kept) {
            const message = yield* MessageV2.get({ sessionID, messageID }).pipe(
              Effect.provideService(Database.Service, database), Effect.option)
            if (Option.isNone(message) || message.value.info.role !== "user" || message.value.info.noReply === true) continue
            // A paused session answers it after the unpause, like any other prompt that came meanwhile.
            if (!(yield* hold(sessionID, message.value))) ids.push(messageID)
          }
          return ids
        })))
        if (!asked.length) return
        // Asked when the run it may join ends: that one can have read the history for the last time.
        yield* drive(sessionID, undefined, () => asked.some((id) => unread(sessionID, id)()), false, start, asked)
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("input kept beside an undo not answered", { "session.id": sessionID, cause: Cause.pretty(cause) })),
        Effect.ensuring(leaveStart(start)),
        (work) => OwnerQuiescence.fork(work, scope, false, true),
        OwnerQuiescence.subject(sessionID),
      )
    })

    // Prompts an unpause let through, announced when the loop that answers them reaches its next model call.
    const releasing = new Map<SessionID, SessionPause.Held[]>()
    const releasedInput = new Map<SessionID, MessageID>()
    // While an unpause here hands a receipt over, a recovery check must not take it for one a run lost.
    const reopening = new Map<SessionID, Reopened>()
    // Sessions whose next run takes up what an unpause let go: a turn the pause cut, or the prompts it held. The stored
    // history does not tell a turn a pause cut from one a person ended, whose waiting notes must start no turn.
    // An entry is for the run of the unpause that made it: left behind, it would start a turn at a later compaction.
    const takingUp = new Map<SessionID, SessionPause.Info>()
    const durableLifts = new WeakSet<SessionPause.Info>()
    // Sessions whose wait to try a failed step again ended while no undo was open. One made since is newer, so every run that
    // comes of that end leaves it open, whichever is first (`Starting.undone`). Until a run goes on, or whoever ended the wait is done.
    // `left`: a run has left such an undo open. Then no run that nobody asked for ends it later either.
    const endedWhole = new Map<SessionID, { readonly pause: SessionPause.Info; left?: true }>()
    const dropTakingUp = (sessionID: SessionID, pause: SessionPause.Info | undefined, outcome: SessionPause.Outcome = "done") =>
      Effect.suspend(() => {
        const pending = pause && takingUp.get(sessionID) === pause
        if (pending) takingUp.delete(sessionID)
        const ended = endedWhole.get(sessionID)
        if (ended?.pause === pause && !ended?.left) endedWhole.delete(sessionID)
        return pending && durableLifts.has(pause) ? pauses.settle(sessionID, pause, outcome) : Effect.void
      })

    const settleTakingUp = (sessionID: SessionID, pause: SessionPause.Info | undefined) => <A, E>(exit: Exit.Exit<A, E>) =>
      dropTakingUp(sessionID, pause, Exit.isSuccess(exit) ? "done" : Cause.hasInterruptsOnly(exit.cause) ? "left" : "failed")
    // Subagent sessions holding their loop at a step boundary until the pause they inherited ends.
    const waiting = new Map<SessionID, {
      readonly id: string
      readonly signal: Deferred.Deferred<void>
      readonly current: (pause: SessionPause.Info) => boolean
    }>()

    const resubmitParkedChild: Interface["resubmitParkedChild"] = Effect.fn("SessionPrompt.resubmitParkedChild")(
      function* (input) {
        yield* reconcileChild(input.sessionID, input.fence)
        if (!runs.has(input.sessionID) && ParkedChildRecovery.isRecovery(yield* pauses.get(input.sessionID)) &&
            (yield* ParkedChildRecovery.mayArm(input, pauses).pipe(
          Effect.provideService(Database.Service, database), Effect.orDie,
        ))) {
          yield* resumeOrphans([announce(input.sessionID)]).pipe(Effect.provideService(RecoverChildWait, true))
          while (Date.now() < input.fence.deadlineMs) {
            const pause = yield* pauses.get(input.sessionID)
            if (!pause || pause.at !== input.expectedPauseAt || waiting.get(input.sessionID)?.current(pause)) break
            yield* Effect.sleep("25 millis")
          }
        }
        const waiter = waiting.get(input.sessionID)
        const supportedAgent = Effect.gen(function* () {
          const agent = yield* agents.get(input.selection.agent)
          if (!agent || agent.hidden) return undefined
          const selected = input.selection.model
          const model = Option.getOrUndefined(yield* provider.getModel(selected.providerID, selected.modelID).pipe(Effect.option))
          const route = model && MeridianRouting.routeProvider(model.providerID)
          if (!model || !route || !MeridianRouting.supports({ provider: route, model,
            variant: selected.variant === "default" ? null : selected.variant ?? null })) return undefined
          const item = yield* provider.getProvider(model.providerID)
          const endpoints = routeURLs(yield* MeridianRouting.resolvedTrust(), route, { model, configuredBase: item.options.baseURL })
          if (item.options.fetch == null && endpoints?.inference && endpoints.availability &&
              (model.providerID !== "anthropic-restricted" || endpoints.restricted === true)) return agent
        })
        return yield* ParkedChildResubmission.admit(input, { sessions, pauses, supportedAgent, waiter: waiter && {
          id: waiter.id,
          current: waiter.current,
          wake: Deferred.succeed(waiter.signal, undefined).pipe(Effect.asVoid),
        } }).pipe(
          Effect.provideService(Database.Service, database),
          Effect.orDie,
        )
      },
    )

    const recoverParkedChild: Interface["recoverParkedChild"] = Effect.fn("SessionPrompt.recoverParkedChild")(function* (input) {
      const owned = yield* writeExactOwner(db, input.sessionID, input.fence, () => Effect.void).pipe(Effect.orDie)
      if (owned.kind !== "claimed") return { kind: "refused", code: owned.kind } as const
      const outcome = yield* reconcileChild(input.sessionID, input.fence)
      if (outcome === "busy") return { kind: "running" } as const
      if (outcome === "owner-alive" || outcome === "wrong-home" || outcome === "expired") return { kind: "refused", code: outcome } as const
      return ParkedChildRecovery.recovered(yield* pauses.get(input.sessionID))
    })

    const recoverParkedChildren: Interface["recoverParkedChildren"] = Effect.fn("SessionPrompt.recoverParkedChildren")(function* () {
      let reparked = 0
      for (const sessionID of yield* ParkedChildRecovery.openReceiptSessions(db, 32).pipe(Effect.orDie)) {
        const outcome = yield* reconcileChild(sessionID).pipe(Effect.catchCause((cause) =>
          Effect.logWarning("parked child not recovered", { "session.id": sessionID, cause: Cause.pretty(cause) }).pipe(Effect.as("none")),
        ))
        if (outcome === "reconciled") reparked++
      }
      return reparked
    })

    const reconcileChild = (sessionID: SessionID, fence?: ParkedChildResubmissionInput["fence"]) =>
      ParkedChildRecovery.reconcile({ sessionID, fence,
        current: () => !runs.has(sessionID) && !waiting.has(sessionID),
        awaitsRun: (receipt) => reopening.get(sessionID)?.waiterID === receipt.waiterID },
        { sessions, pauses, answerStranded }).pipe(Effect.provideService(Database.Service, database), Effect.orDie)

    /*
     * Ends the hand-over of a receipt an unpause reopened: a run has it now, the run the unpause started is over, or the
     * unpause ended without one. An input no run sent (a cancel, a failed start) goes back under its recovery pause;
     * without that its receipt stayed open with no pause and every later prompt died on it.
     */
    const handOver = (held: Reopened | undefined): Effect.Effect<void> => Effect.suspend(() => {
      if (!held || reopening.get(held.sessionID) !== held) return Effect.void
      reopening.delete(held.sessionID)
      return reconcileChild(held.sessionID).pipe(Effect.catchCause((cause) =>
        Effect.logWarning("released input not recovered", { "session.id": held.sessionID, cause: Cause.pretty(cause) })), Effect.asVoid)
    })

    // Ends every hand-over `work` began, however it ends (interrupted and rolled back too), except those it passed on.
    const handingOver = <A, E, R>(work: Effect.Effect<A, E, R>) => Effect.suspend(() => {
      const begun = new Set<Reopened>()
      return work.pipe(
        Effect.provideService(Reopenings, begun),
        Effect.onExit(() => Effect.forEach([...begun], handOver, { discard: true })),
      )
    })

    // Starts the run a released input goes to; from then on that run's end is what ends the hand-over.
    const startReleased = <A, E, R, B, E2, R2>(sessionID: SessionID, run: Effect.Effect<A, E, R>,
      fork: (run: Effect.Effect<A, E, R>) => Effect.Effect<B, E2, R2>) => Effect.uninterruptible(Effect.gen(function* () {
        const held = reopening.get(sessionID)
        yield* fork(run.pipe(Effect.ensuring(handOver(held))))
        if (held) (yield* Reopenings)?.delete(held)
      }))
    // Subagents let go on by themselves, with the pause above them that no longer holds them.
    const exempt = new Map<SessionID, PauseIdentity>()

    /*
     * Adds what the TUI measured of the key or click behind a pause action to the notice it left. It comes after the
     * action, which never waits for it, so only the metadata says it: the text may be on screen by now.
     */
    const recordOrigin = Effect.fnUntraced(function* (message: SessionV1.WithParts, action: SessionPause.Action) {
      const proof = yield* HumanSubmission
      const { id: messageID, sessionID } = message.info
      const partID = message.parts[0]?.id
      if (!partID || !proof || !("pauseAction" in proof)) return
      if (proof.sessionID !== sessionID || proof.pauseAction !== action) return
      yield* Effect.promise(() => proof.origin).pipe(
        Effect.flatMap((origin) =>
          origin === undefined
            ? Effect.void
            : live.guard(
                sessionID,
                DatabaseTransaction.boundedBatch(db, Effect.gen(function* () {
                  yield* sessions.requireExecutionHome(sessionID)
                  yield* assertHistoryWritable(sessionID)
                  const part = yield* sessions.getPart({ sessionID, messageID, partID })
                  const pause = part?.type === "text" ? part.metadata?.pause : undefined
                  if (part?.type !== "text" || !pause) return
                  yield* sessions.updatePart({
                    ...part,
                    metadata: { ...part.metadata, pause: { ...pause, source: { ...pause.source, origin } } },
                  })
                })),
              ),
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning("origin of a pause action not recorded", {
            "session.id": sessionID, action, cause: Cause.pretty(cause),
          }),
        ),
        (work) => OwnerQuiescence.fork(work, scope, true),
      )
    })

    const notice = Effect.fnUntraced(function* (
      sessionID: SessionID,
      text: string,
      pause?: { action: SessionPause.Action; source: SessionPauseEvent.NoticeSource; at: number },
      stepFailure?: MessageID,
    ) {
      // Only the notice says who acted: the stored pause is matched by its source.
      const shown = pause?.source.kind === "tui" ? { ...pause, source: { ...pause.source, origin: "unknown" as const } } : pause
      // Keep the notice visually associated with the last prompt without changing the session's selection.
      const latest = yield* sessions
        .findMessage(sessionID, (msg) => msg.info.role === "user" && !MessageV2.isNotice(msg) && !MessageV2.isOneTurn(msg.info))
        .pipe(Effect.orDie)
      const info = Option.isSome(latest) && latest.value.info.role === "user" ? latest.value.info : undefined
      yield* prompt(
        {
          sessionID,
          noReply: true,
          ...(info && {
            agent: info.agent,
            model: { providerID: info.model.providerID, modelID: info.model.modelID },
            variant: info.model.variant,
          }),
          parts: [{ type: "text", text, ignored: true, metadata: { ...(shown && { pause: shown }), ...(stepFailure && { stepFailure }) } }],
        },
        undefined,
        pause?.action === "pause" ? pause : undefined,
      ).pipe(
        Effect.tap((message) => (pause?.source.kind === "tui" ? recordOrigin(message, pause.action) : Effect.void)),
        Effect.catchIf((error) => error instanceof SupersededPauseNotice, () => Effect.void),
        Effect.orDie,
        Effect.asVoid,
        /* The notice only records an action already committed. A failure writing it (a plugin's chat.message hook
           hitting "database is locked" on desktop, 2026-11-17) must not fail that action: an unpause that died here
           had cleared the pause and never started the turn it was meant to resume. */
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.logWarning("pause notice not written", {
                "session.id": sessionID,
                action: pause?.action,
                cause: Cause.pretty(cause),
              }),
        ),
      )
    })

    /*
     * What became of a failed step of `messageID`'s turn, in one line the person reads. Failures in a row share that line:
     * it is written again in place until the turn gets anywhere, or a connection lost for hours would fill the screen.
     */
    const failureLine = Effect.fnUntraced(function* (sessionID: SessionID, messageID: MessageID) {
      const isLine = (part: SessionV1.Part): part is SessionV1.TextPart =>
        part.type === "text" && part.metadata?.stepFailure === messageID
      const newest = yield* sessions
        .findMessage(sessionID, ({ info, parts }) => info.role === "assistant" || parts.some(isLine))
        .pipe(Effect.orDie)
      return Option.getOrUndefined(newest)?.parts.find(isLine)
    })
    const failureNotice = Effect.fnUntraced(function* (sessionID: SessionID, messageID: MessageID, reason: string, pause?: PauseIdentity) {
      const metadata = pause && { action: "pause" as const, source: pause.source, at: pause.at }
      const line = yield* failureLine(sessionID, messageID)
      const text = SessionPause.failureNoticeText({ reason, pause })
      if (!line) return yield* notice(sessionID, text, metadata, messageID)
      yield* live.guard(sessionID, sessions.updatePart({
        ...line, text, metadata: { ...(metadata && { pause: metadata }), stepFailure: messageID },
      }))
    })

    // The input whose failed step a session waited out last. Its next tries are one request each: the wait before each
    // is the retry, and opencode's own quick ones would multiply them.
    const waitedOut = new Map<SessionID, MessageID>()
    // One timer per session that waits for a time.
    const waitTimers = new Map<SessionID, WaitTimer>()
    // Once somebody else ended or took over the wait. The timer itself ends it by the same way, and is not stopped then.
    const stopTimer = (sessionID: SessionID, pause?: SessionPause.Info) => Effect.suspend(() => {
      const timer = waitTimers.get(sessionID)
      return timer?.fiber && !timer.ends && (!pause || SessionPause.samePause(timer.pause, pause))
        ? Fiber.interrupt(timer.fiber) : Effect.void
    })
    const startWait: (sessionID: SessionID, pause: SessionPause.Info, resumeAt: number) => Effect.Effect<void> = Effect.fnUntraced(function* (sessionID, pause, resumeAt) {
      const timer: WaitTimer = { pause, ends: false }
      waitTimers.set(sessionID, timer)
      const held = Effect.map(pauses.get(sessionID), (current) => current !== undefined && SessionPause.samePause(current, pause))
      // Refused while this engine is sealed: the one that replaces it goes on, or this one once the seal is off.
      const lift = OwnerQuiescence.activity(unpause({
        sessionID, source: pause.source, expectedPauseAt: pause.at, expectedPauseSource: pause.source,
      }))
      const wait = Effect.gen(function* () {
        while (true) {
          // Another engine may end the wait too, and nothing here would hear of it.
          const left = resumeAt - Date.now()
          if (left > 0) yield* Effect.sleep(Math.min(left, WAIT_LOOK_MS))
          if (!(yield* held) || timer.stopped) return
          if (Date.now() < resumeAt) continue
          const session = yield* sessions.get(sessionID).pipe(Effect.orDie)
          // Put away for good. Whoever takes it out again unpauses it.
          if (session.time.archived !== undefined) return
          // Going on would end the undo for good, and nobody asked for that.
          if (session.revert) {
            yield* Effect.sleep(RESUME_AGAIN_MS)
            continue
          }
          const messageID = pause.error?.retryMessageID
          const postponed = yield* StepFailure.postponed(plugin, { version: 1, sessionID, ...(messageID && { messageID }) })
          if (timer.stopped) return
          if (postponed) {
            yield* Effect.logInfo("a failed step is not tried again yet: a plugin put it off", { "session.id": sessionID, reason: postponed })
            yield* Effect.sleep(RESUME_AGAIN_MS)
            continue
          }
          timer.ends = true
          const exit = yield* lift.pipe(Effect.exit)
          if (Exit.isSuccess(exit)) return
          timer.ends = false
          yield* Effect.logWarning("a failed step is not tried again yet", { "session.id": sessionID, cause: Cause.pretty(exit.cause) })
          yield* Effect.sleep(RESUME_AGAIN_MS)
        }
      })
      timer.fiber = yield* wait.pipe(
        Effect.ensuring(Effect.sync(() => {
          if (waitTimers.get(sessionID) === timer) waitTimers.delete(sessionID)
        })),
        // It outlives the run that failed and has nothing to do with how that one ended.
        Effect.provideService(SessionAbort.Current, undefined),
        Effect.provideService(Runner.CurrentInput, undefined),
        Effect.forkIn(scope),
      )
    })

    // A Stop ends a wait for good: the step is not tried again, and its turn is over. Prompts held in it stay held. An unpause may have ended the wait
    // just before (`lifted`), also while this waits for the write lock.
    const endWait: (sessionID: SessionID, options: SessionAbort.CancelOptions | undefined,
      lifted: () => SessionPause.Info | undefined, durable: SessionPause.Info | undefined) => Effect.Effect<void> = Effect.fnUntraced(function* (sessionID, options, lifted, durable) {
      const attempt = Effect.gen(function* () {
        const resting = yield* pauses.get(sessionID)
        const local = lifted()
        const ended = SessionPause.waitsOutFailure(resting) ? resting : local ?? durable
        if (!ended) return true
        const messageID = ended.error?.retryMessageID
        const line = messageID && (yield* failureLine(sessionID, messageID))
        const expected = resting && { expectedPauseAt: resting.at, expectedPauseSource: resting.source }
        // One write: with the wait gone and no reply stored, the next prompt would take the stopped input up again.
        const written = yield* pauses.mutate({ sessionID, ...expected }, (current) => Effect.gen(function* () {
          if (Option.isNone(yield* sessions.requireExecutionHome(sessionID).pipe(Effect.option))) return true
          const liveLift = durable || local ? yield* pauses.getLifted(sessionID) : undefined
          if (ended === durable && (!liveLift || !SessionPause.samePause(liveLift, ended))) return true
          if (liveLift && !SessionPause.samePause(liveLift, ended)) return true
          if (!resting && current) return false
          // Also of a wait that has ended just now: nothing has answered its prompts yet. A pause set since holds them then.
          const waited = current && SessionPause.waitsOutFailure(current) ? current : undefined
          const kept = withoutWithdrawn(sessionID, waited ?? (ended === durable ? liveLift || ended : ended))
          const left = SessionPause.waitsOutFailure(kept)
            ? SessionPause.afterWait(kept, options?.requester?.startsWith("tui") ? { kind: "tui" } : { kind: "api" })
            : kept.held?.length ? SessionPause.withoutTurn(kept, kept.error?.retryMessageID ?? "") : undefined
          if (current && !waited) {
            const again = left?.held?.filter(({ messageID }) => !current.held?.some((held) => held.messageID === messageID))
            if (again?.length) yield* pauses.write(sessionID, { ...current, held: [...again, ...(current.held ?? [])] })
          } else if (current || left || (liveLift && SessionPause.samePause(liveLift, ended)))
            yield* pauses.write(sessionID, left, { replaceLifted: true })
          const asked = messageID
            ? yield* MessageV2.get({ sessionID, messageID }).pipe(Effect.provideService(Database.Service, database), Effect.option)
            : Option.none<SessionV1.WithParts>()
          if (Option.isNone(asked) || asked.value.info.role !== "user") return true
          const { id: parentID, agent, model } = asked.value.info
          if (line) yield* sessions.updatePart({
            ...line, text: SessionPause.failureNoticeText({ reason: "Stopped. The failed step is not tried again." }), metadata: { stepFailure: parentID },
          })
          const error = MessageV2.fromError(new DOMException("Aborted", "AbortError"), {
            providerID: model.providerID, aborted: true,
            abort: { cause: "cancel", ...(options?.requester && { requester: options.requester }) },
          })
          // No older than the wait, also once the clock was set back: a run that waited in another engine knows it by that.
          const next = yield* MessageV2.nextTime(sessionID).pipe(Effect.provideService(Database.Service, database))
          yield* errorReply({ sessionID, parentID, agent, model, error, ended: options?.endsTurn ? "cancel" : undefined,
            created: Math.max(next, ended.at) })
          return true
        })).pipe(Effect.catchTag("PauseChangedError", () => Effect.succeed(false)))
        if (written && waitedOut.get(sessionID) === messageID) waitedOut.delete(sessionID)
        if (written && resting) yield* stopTimer(sessionID, resting)
        return written
      })
      // Again when the pause changed under it: an unpause has ended it, or somebody paused the session.
      if (!(yield* attempt)) yield* attempt
    }, Effect.catchCause((cause) => Effect.logWarning("a stopped wait was not marked", { cause: Cause.pretty(cause) })))

    const descendants = (sessionID: SessionID): Effect.Effect<Session.Info[]> =>
      Effect.gen(function* () {
        const children = yield* sessions.children(sessionID)
        const nested = yield* Effect.forEach(children, (child) => descendants(child.id))
        return [...children, ...nested.flat()]
      })

    const canInheritPauseChange = (sessionID: SessionID, unarchived = false) =>
      sessions.requireExecutionHome(sessionID).pipe(
        Effect.flatMap((session) => MessageHistoryState.assertWritable(session).pipe(
          Effect.as(!unarchived || session.time.archived === undefined),
        )),
        Effect.match({ onSuccess: (allowed) => allowed, onFailure: () => false }),
        Effect.catchDefect((error) => NotFoundError.isInstance(error) ? Effect.succeed(false) : Effect.die(error)),
      )

    const deferredParts = Effect.fnUntraced(function* (sessionID: SessionID) {
      const history = yield* MessageV2.filterCompactedEffect(sessionID).pipe(
        Effect.provideService(Database.Service, database),
      )
      return history.flatMap((msg) => msg.parts.filter(isDeferredToolPart))
    })

    /*
     * A long session's history takes seconds to read: one unpause on m4max held the machine's shared write lock for
     * 78 s while it read 15.8k messages (2026-12-18), and every other session's writes waited behind it. These
     * transactions no longer yield either, so such a read would also stop this whole engine. History is therefore
     * only ever read before the lock and checked inside it (`currentHistory`).
     */
    const observeHistory = Effect.fnUntraced(function* (sessionID: SessionID) {
      const pause = yield* pauses.get(sessionID)
      const mark = yield* historyMark(sessionID)
      const history = yield* MessageV2.filterCompactedEffect(sessionID).pipe(
        Effect.provideService(Database.Service, database),
      )
      return { pause, mark, history }
    })

    // Runs `work`, a write transaction, on a history read before it. When the history moved in between, `work` rolls
    // back and gets a new read. One that moves every time fails as PauseChangedError with nothing changed.
    const withObservedHistory = <A, E, R>(
      sessionID: SessionID,
      work: (observed: Effect.Success<ReturnType<typeof observeHistory>>) => Effect.Effect<A, E, R>,
    ) =>
      observeHistory(sessionID).pipe(
        Effect.flatMap(work),
        Effect.retry({ while: (error) => error instanceof HistoryMoved, times: HISTORY_OBSERVATIONS - 1 }),
      )

    // The newest message and its parts, from indexes: a written or removed tail changes it.
    const historyMark = Effect.fnUntraced(function* (sessionID: SessionID) {
      const newest = yield* db
        .select({ id: MessageTable.id, updated: MessageTable.time_updated })
        .from(MessageTable)
        .where(eq(MessageTable.session_id, sessionID))
        .orderBy(desc(MessageTable.time_created), desc(MessageTable.id))
        .limit(1)
        .get()
        .pipe(Effect.orDie)
      if (!newest) return "empty"
      const parts = yield* db
        .select({ count: count(), updated: max(PartTable.time_updated) })
        .from(PartTable)
        .where(eq(PartTable.message_id, newest.id))
        .get()
        .pipe(Effect.orDie)
      return `${newest.id}:${newest.updated}:${parts?.count ?? 0}:${parts?.updated ?? 0}`
    })

    // Inside the write lock: the observed history, once its pause and newest message are known to be unchanged.
    const currentHistory = Effect.fnUntraced(function* (
      sessionID: SessionID,
      pause: SessionPause.Info | undefined,
      observed: Effect.Success<ReturnType<typeof observeHistory>>,
    ) {
      if (JSON.stringify(observed.pause) === JSON.stringify(pause) && observed.mark === (yield* historyMark(sessionID)))
        return observed.history
      return yield* new HistoryMoved({ sessionID })
    })

    // Whether a pause has something to stop here: a turn, held calls, or a prompt that waits. No run of this engine does
    // not mean none, as another one may run it.
    const atWork = Effect.fnUntraced(function* (sessionID: SessionID) {
      const run = runs.get(sessionID)
      if (run && !run.drained) return true
      // Asked of every subagent of a long session, so only a few messages are read, and more only behind a row of notices.
      return yield* Effect.gen(function* () {
        const recent = yield* sessions.messages({ sessionID, limit: 4 })
        const newest = recent.findLast((msg) => !MessageV2.isNotice(msg)) ?? (recent.length
          ? Option.getOrUndefined(yield* sessions.findMessage(sessionID, (msg) => !MessageV2.isNotice(msg)))
          : undefined)
        return !!newest && (newest.info.role === "user" || (!newest.info.error && hasOutstandingTurn(newest)) ||
          newest.parts.some(isDeferredToolPart))
      }).pipe(
        // Deleted since it was listed. The ones after it still have to be asked.
        Effect.catchIf(NotFoundError.isInstance, () => Effect.succeed(false)),
        Effect.orDie,
      )
    })

    // The pause above a subagent that holds it without a record of its own. One mirrored from the machine where its
    // session lives does not: that machine cannot lift what is taken over here.
    const coveringHere = Effect.fnUntraced(function* (sessionID: SessionID) {
      const above = yield* pauses.covering(sessionID)
      return above && (yield* canInheritPauseChange(above.root)) ? above : undefined
    })

    // A subagent let go on by itself is not held again by the pause above it, whether it had a record of it or not.
    const letGoOn = Effect.fnUntraced(function* (sessionID: SessionID) {
      const above = yield* coveringHere(sessionID)
      if (above) exempt.set(sessionID, above)
    })

    /*
     * A subagent that starts to run under a pause recorded only on those at work takes it over from the session above.
     * Asked once per run: a pause that comes later finds the run and is written to it.
     */
    const inheritPause = Effect.fnUntraced(function* (session: Session.Info) {
      if (!session.parentID) return
      const above = yield* coveringHere(session.id)
      const freed = exempt.get(session.id)
      if (freed && !(above && SessionPause.samePause(freed, above))) exempt.delete(session.id)
      else if (freed) return
      if (!above) return
      ParkedChildRecovery.ownStart()
      yield* pauses.mutate({ sessionID: session.id }, (current) =>
        Effect.gen(function* () {
          // Read again under the write lock: a release that came first has already freed those it found holding the pause.
          const still = current ? undefined : yield* coveringHere(session.id)
          if (!still || !(yield* canInheritPauseChange(session.id))) return
          const { held: _held, stoppedAt: _stoppedAt, cutTurn: _cutTurn, waiter: _waiter, runner: _runner, replaced: _replaced, ...shared } = still
          yield* pauses.write(session.id, { ...shared, ...pauseState(session.id) })
        }),
      ).pipe(Effect.catchTag("PauseChangedError", Effect.die))
    })

    // A run marks a pending pause as paused when it stops; one past its last look at the pause no longer does.
    const pauseState = (sessionID: SessionID) => {
      const run = runs.get(sessionID)
      return run && !run.pauseRead ? { state: "pending" as const, runner: ParkedChildRecovery.localOwner() } : { state: "paused" as const }
    }
    /*
     * Whether the engine a pending pause names as running its step is gone, asked before the write lock is taken: on macOS
     * that starts `ps`, and a guarded release records this machine as the session's home under the lock. A runner of
     * another machine is gone only once the recorded home is this one, as the move here has fenced it. Another runner than
     * the one seen is judged when asked, and one of another machine then counts as still there.
     */
    const runnerJudge = Effect.fnUntraced(function* (sessionID: SessionID, pause: SessionPause.Info | undefined) {
      const seen = pause?.runner
      const home = seen && (yield* currentFence(db, sessionID, Date.now()).pipe(Effect.orDie)) !== undefined
      const gone = seen && ParkedChildRecovery.pauseEngineGone(seen, home === true)
      return (runner: NonNullable<SessionPause.Info["runner"]>) => seen && JSON.stringify(seen) === JSON.stringify(runner)
        ? gone === true : ParkedChildRecovery.pauseEngineGone(runner, false)
    })
    type RunnerGone = Effect.Success<ReturnType<typeof runnerJudge>>

    // A loop that already stopped for the pause handed over does not stop again for its successor. One that another engine
    // still runs, or may run, stops for the successor as it would have for this one.
    const succeedPause = (sessionID: SessionID, from: SessionPause.Info, by: Parameters<typeof SessionPause.handOver>[1],
      gone: RunnerGone): SessionPause.Info => {
      if (from.state === "paused" || (from.runner && !gone(from.runner))) return SessionPause.handOver(from, by)
      const { runner: _, ...rest } = SessionPause.handOver(from, by)
      return { ...rest, ...pauseState(sessionID) }
    }

    /*
     * A person's pause takes over one a program set, which would otherwise end as soon as that program is done with it
     * (a Meridian or tmux restart, a park). Any other pause already in place stays as it is, but for a wait to try a
     * failed step again: that one would end by itself under whoever pauses the session now.
     */
    const pause = Effect.fn("SessionPrompt.pause")(function* (input: PauseInput, error?: SessionPause.Refusal, preserved?: boolean) {
      // An idle session is paused at once, so an ended run's snapshot parts are written first, as for a running one.
      if (!runs.has(input.sessionID)) yield* settleForPause(input.sessionID)
      const source = sourceOf(input.source)
      // Nor is a recovery pause taken over: it alone says whether the child's linked input may be sent.
      const stays = (current: SessionPause.Info) => !SessionPause.waitsOutFailure(current) &&
        (!SessionPause.byPerson(source) || SessionPause.byPerson(current.source) || ParkedChildRecovery.isRecovery(current))
      const existing = yield* pauses.get(input.sessionID)
      if (existing && stays(existing) && !(yield* pauses.owed(input.sessionID))) return { sessionID: input.sessionID, pause: existing, changed: false }
      const gone = yield* runnerJudge(input.sessionID, existing)
      ParkedChildRecovery.ownStart()
      // The run may have ended while this waited for the write lock, so what it still has to do is asked inside it.
      const { announce, ...result } = yield* pauses
        .mutate({ sessionID: input.sessionID }, (current): Effect.Effect<{
          readonly pause: SessionPause.Info
          readonly changed: boolean
          readonly announce: { readonly next: SessionPause.Info; readonly replaced: SessionPause.Info | undefined } | undefined
        }> => Effect.gen(function* () {
          if (current && stays(current) && !(yield* pauses.owed(input.sessionID))) return { pause: current, changed: false, announce: undefined }
          const next = pauseRecord(input, error)
          const pause = current
            ? {
                ...succeedPause(input.sessionID, current, next, gone),
                replaced: { at: current.at, source: current.source },
              }
            : next
          yield* pauses.write(input.sessionID, pause)
          return { pause, changed: true, announce: { next, replaced: current } }
        }))
        .pipe(Effect.catchTag("PauseChangedError", Effect.die))
      yield* stopTimer(input.sessionID)
      if (announce) yield* announcePause(input, announce.next, { error, preserved, replaced: announce.replaced,
        quiet: SessionPause.stoppedNothing(result.pause) })
      return { sessionID: input.sessionID, ...result }
    })

    // A new pause's record. Its callers write it inside the write lock, where `pauseState` asks whether a run still has to
    // mark it paused: one that ended while the caller waited for the lock never would.
    const pauseRecord = (input: PauseInput, error?: SessionPause.Refusal): SessionPause.Info => ({
      at: Date.now(),
      mode: "soft",
      ...pauseState(input.sessionID),
      source: sourceOf(input.source),
      ...(input.reason !== undefined && { reason: input.reason }),
      ...(input.until !== undefined && { until: input.until }),
      ...(error && { error }),
    })

    // Hands a pause just written down to the live subagents and leaves its notice in the transcript.
    const announcePause = Effect.fnUntraced(function* (input: PauseInput, next: SessionPause.Info, { error, preserved, replaced, quiet }: {
      readonly error?: SessionPause.Refusal
      readonly preserved?: boolean
      /** The pause stopped nothing, so the transcript says nothing of it. */
      readonly quiet?: boolean
      /** The pause this one took over. */
      readonly replaced?: SessionPause.Info
    }) {
      const { at, source } = next
      const expected = { sessionID: input.sessionID, expectedPauseAt: at, expectedPauseSource: source }
      const { error: _, ...inherited } = next
      const hold = Effect.fnUntraced(function* (id: SessionID) {
        // A provider refusal holds live loops, not historical subagents or their future admissions. Still walk
        // through idle children: a grandchild can own a live loop even after its parent finishes.
        const run = runs.get(id)
        if (error && (!run || run.drained)) return
        if (SessionPause.onlyAtWork(source) && !(yield* atWork(id))) return
        const gone = yield* runnerJudge(id, replaced && (yield* pauses.get(id)))
        yield* live.guard(
          id,
          pauses.mutate(expected, () =>
            Effect.gen(function* () {
              // Release and inheritance use the same write lock: neither a changed root nor a separately paused
              // child can race this write. The run may also have finished while the mutation waited for the lock.
              const child = yield* sessions.get(id).pipe(Effect.catchIf(NotFoundError.isInstance, () => Effect.void))
              if (!child || !(yield* canInheritPauseChange(id))) return
              const own = SessionPause.read(child.metadata)
              // One that holds the pause taken over follows it, or the end of that one would set it free.
              const follows = own && replaced && own.root === (replaced.root ?? input.sessionID) &&
                SessionPause.samePause(own, replaced)
              if (own && !follows && !SessionPause.waitsOutFailure(own) && !(yield* pauses.owed(id))) return
              if (error && (!run || run.drained || runs.get(id) !== run)) return
              yield* pauses.write(id, own
                ? succeedPause(id, own, { ...next, root: input.sessionID }, gone)
                : { ...inherited, ...pauseState(id), root: input.sessionID })
            }),
          ),
        )
        yield* stopTimer(id)
      }, (work, id) => work.pipe(
        // One that cannot be read, such as one under maintenance, must not keep the ones after it and the notice out.
        Effect.catchDefect((defect) =>
          Effect.logWarning("subagent not paused", { "session.id": id, root: input.sessionID, cause: Cause.pretty(Cause.die(defect)) })),
      ))
      yield* Effect.gen(function* () {
        for (const { id } of yield* descendants(input.sessionID)) yield* hold(id)
        if (quiet) return
        yield* notice(
          input.sessionID,
          input.notice ??
            SessionPause.noticeText({ action: "pause", source, at, reason: input.reason, parked: error !== undefined, preserved }),
          { action: "pause", source, at },
        )
      }).pipe(Effect.catchTag("PauseChangedError", () => Effect.void))
    })

    const applyResumeSelection = Effect.fnUntraced(function* (
      user: SessionV1.User,
      selection: ResumeSelection,
      updateSession: boolean,
    ) {
      if (
        user.agent !== selection.agent ||
        !sameRoute(user.model, selection.model) ||
        user.model.variant !== selection.model.variant
      )
        yield* sessions.updateMessage({ ...user, ...selection, promptOrigin: MessageV2.storedPromptOrigin(user) })
      // Admitting a one-turn prompt chooses nothing for the session. Moving work OMO gave a child does: OMO continues the
      // child where the session's stored choice says, so without it the next continuation would move the child back.
      if (!updateSession || (MessageV2.isOneTurn(user) && !MessageV2.storedPromptOrigin(user))) return
      const session = yield* sessions.get(user.sessionID).pipe(Effect.orDie)
      const model = {
        id: selection.model.modelID,
        providerID: selection.model.providerID,
        variant: selection.model.variant ?? "default",
      }
      if (
        session.agent === selection.agent &&
        session.model?.id === model.id &&
        session.model.providerID === model.providerID &&
        session.model.variant === model.variant
      )
        return
      yield* sessions.setAgentModel({ sessionID: user.sessionID, agent: selection.agent, model, time: Date.now() })
    })

    // A compaction, and canceled work taken up again, store what waits behind them under new IDs.
    const storedNow = (session: Session.Info, ids: ReadonlySet<MessageID>): ReadonlySet<MessageID> =>
      new Set([...ids].map((id) => MovedPromptAliases.resolve(session.metadata, id) ?? id))

    // A newer choice ends what an older one left for the next run, also when it finds no prompt to rewrite itself.
    const supersedeLeft = (sessionID: SessionID) =>
      DatabaseTransaction.afterCommit(Effect.sync(() => LeftSelection.drop(sessionID)))

    const expectingRun = <A, E, R>(sessionID: SessionID, work: Effect.Effect<A, E, R>) =>
      Effect.acquireUseRelease(
        Effect.sync(() => LeftSelection.expectRun(sessionID)),
        () => work,
        (done) => Effect.sync(done),
      )
    // Counts from before the fork until the fiber has ended, also one that never got a turn. A sealed owner refuses the
    // fork, and then nothing is left to wait for.
    const expectingFork = <A, E, E2, R>(sessionID: SessionID, forked: Effect.Effect<Fiber.Fiber<A, E>, E2, R>) =>
      Effect.suspend(() => {
        const done = LeftSelection.expectRun(sessionID)
        return forked.pipe(
          Effect.tap((fiber) => Effect.sync(() => void fiber.addObserver(done))),
          Effect.onError(() => Effect.sync(done)),
        )
      })

    const hasPauseExpectation = (input: SessionPause.Expected) =>
      input.expectedPauseAt !== undefined || input.expectedPauseSource !== undefined

    const claimedRetry = (session: Session.Info, current: SessionPause.Info | undefined) => {
      if (ParkedChildRecovery.isRecovery(current)) return !ParkedChildRecovery.unpausable(current)
      if (ParkedChildRecovery.refusedUnsent(session, current)) return false
      const retry = current?.error?.retryMessageID
      return retry !== undefined && ParkedChildResubmission.receipts(session)?.some((entry) =>
        entry.messageID === retry && entry.state !== "settled") === true
    }

    // An unpaused input proven unsent (a never-dispatched recovery, or a park whose refusal proves its linked first
    // step never ran) is sent through the same receipt claim as a handoff.
    const reopenRecovered = Effect.fnUntraced(function* (session: Session.Info, current: SessionPause.Info) {
      if (!ParkedChildRecovery.reopensReceipt(session, current)) return true
      const waiterID = yield* ParkedChildRecovery.reopen(db, sessions, session, current)
      if (!waiterID) return false
      const held = { sessionID: session.id, waiterID, waited: waiting.has(session.id) }
      reopening.set(session.id, held)
      ;(yield* Reopenings)?.add(held)
      return true
    })

    const retireUnsendable = (sessionID: SessionID) =>
      ParkedChildRecovery.retireUnsendable(sessionID, { sessions, pauses, answerStranded }).pipe(Effect.provideService(Database.Service, database))

    // Ends a session's pause in the open transaction. A loop still on its turn, or waiting in it, needs no new run.
    const stopsFor = (run: Run | undefined, pause: SessionPause.Info) =>
      !run || run.drained === true || (pause.stoppedAt !== undefined && pause.state === "paused") ||
      (run.lifted !== undefined && !SessionPause.carries(pause, run.lifted))

    const endPause = Effect.fnUntraced(function* (sessionID: SessionID, pause: SessionPause.Info, start?: Starting,
      reopened = reopening.has(sessionID), deferred = false) {
      const whole = SessionPause.waitsOutFailure(pause) && !(yield* sessions.get(sessionID).pipe(Effect.orDie)).revert
      if (start) yield* DatabaseTransaction.afterCommit(Effect.sync(() => lifts(start, pause)))
      const run = runs.get(sessionID)
      const goesOn = waiting.has(sessionID) || (run?.lifted !== undefined && !stopsFor(run, pause))
      const owed = goesOn || deferred || pause.stoppedAt !== undefined || (!!pause.held?.length && stopsFor(run, pause))
      const elsewhere = !waiting.has(sessionID) && pause.waiter && !ParkedChildRecovery.pauseEngineGone(pause.waiter, true)
      const durable = owed && !reopened && !elsewhere
      if (durable) yield* pauses.lift(sessionID, pause)
      else yield* pauses.write(sessionID, undefined)
      if (!owed) return
      yield* DatabaseTransaction.afterCommit(Effect.sync(() => {
        if (durable) durableLifts.add(pause)
        if (goesOn && run && runs.get(sessionID) === run && !run.closing) {
          if (durable) run.lifted = pause
          return
        }
        takingUp.set(sessionID, pause)
        if (whole) endedWhole.set(sessionID, { pause })
        else endedWhole.delete(sessionID)
      }))
    })

    // A wait that began in another engine since a release looked is not what that was asked for (`leaveToWaiter`).
    const beganElsewhere = (session: Session.Info, stored: SessionPause.Info) =>
      session.time.archived === undefined && !waiting.has(session.id) && ParkedChildRecovery.waitsElsewhere(stored)

    // Clears this session's own pause under the write lock. The pauses its subagents inherited are released after it.
    const clearPause = Effect.fnUntraced(function* (
      input: UnpauseInput,
      resume?:
        | {
            readonly kind: "selection"
            readonly committed: Deferred.Deferred<boolean>
            readonly rule: QueueRule
            readonly observed: Effect.Success<ReturnType<typeof observeHistory>>
          }
        | { readonly kind: "escape"; readonly messageID: MessageID },
      start?: Starting,
    ) {
      return yield* pauses.mutate(input, (stored) =>
        Effect.gen(function* () {
          const session = yield* sessions.requireExecutionHome(input.sessionID)
          if (!stored) return undefined
          if (beganElsewhere(session, stored) || claimedRetry(session, stored) || !(yield* reopenRecovered(session, stored)))
            return yield* new SessionPause.ChangedError({ sessionID: input.sessionID })
          const current = withoutWithdrawn(input.sessionID, stored)
          // A reopened recovery sends its input on the receipt's own route; the TUI's current choice must not retarget it.
          const selection = ParkedChildRecovery.reopensReceipt(session, stored) ? undefined : input.selection
          if (selection) yield* supersedeLeft(input.sessionID)
          let exact = resume?.kind === "escape" ? resume.messageID : current.error?.retryMessageID
          if (selection && resume?.kind === "selection") {
            const run = runs.get(input.sessionID)
            if (run && !run.drained && (current.state === "pending" || !needsResume(current, 0))) {
              // The streaming step may finish or require another step. Let its next history read decide, but
              // never retarget an input admitted after this transaction clears the pause. A run that has just begun
              // decides too when the pause names no work itself: a prompt an earlier pause held is known only from history.
              const ids = yield* db
                .select({ id: MessageTable.id })
                .from(MessageTable)
                .where(eq(MessageTable.session_id, input.sessionID))
                .all()
                .pipe(Effect.orDie)
              run.resume = {
                selection,
                committed: resume.committed,
                eligible: new Set(ids.flatMap((row) => (run.withdrawn.has(row.id) ? [] : [row.id]))),
              }
            } else {
              const history = MessageV2.withoutSettledCompactions(
                (yield* currentHistory(input.sessionID, stored, resume.observed)).filter(
                  (msg) => !run?.withdrawn.has(msg.info.id),
                ),
              )
              if (
                exact ||
                current.stoppedAt !== undefined ||
                current.held?.length ||
                history.some((msg) => msg.parts.some(isDeferredToolPart))
              ) {
                const msgs = projectTurnHistory(history, resume.rule, exact)
                const turn = turnAt(msgs)
                if (!turn.finished) for (const messageID of resumedInputs(msgs)) {
                  const target = yield* MessageV2.get({ sessionID: input.sessionID, messageID }).pipe(
                    Effect.provideService(Database.Service, database),
                    Effect.option,
                  )
                  if (Option.isNone(target) || target.value.info.role !== "user") continue
                  const newest = messageID === turn.latest.user?.id
                  yield* applyResumeSelection(target.value.info, selection, newest)
                  if (!resume.rule.turnEnd && newest) exact = messageID
                }
              }
            }
          }
          if (exact) {
            const messageID = exact
            yield* DatabaseTransaction.afterCommit(Effect.sync(() => {
              releasedInput.set(input.sessionID, messageID)
            }))
          }
          yield* endPause(input.sessionID, current, start, ParkedChildRecovery.reopensReceipt(session, stored))
          return current
        }),
      )
    })

    /*
     * A subagent that waits out a failed step in another engine goes on there: only that engine can answer its caller. An
     * unpause here makes the wait due instead of ending it (`waitForUnpause` sees that within seconds). Until that engine
     * takes the turn up, the pause holds every prompt, and a Stop here still ends the wait. Answers whether it is so.
     */
    const leaveToWaiter = Effect.fnUntraced(function* (input: Omit<UnpauseInput, "notice">) {
      const observed = yield* pauses.get(input.sessionID)
      if (!observed || waiting.has(input.sessionID) || !ParkedChildRecovery.waitsElsewhere(observed)) return false
      const selection = input.selection && { ...input.selection, agent: yield* effectivePrimaryAgent(input.selection) }
      return yield* pauses.mutate(input, (pause) => Effect.gen(function* () {
        const session = yield* sessions.requireExecutionHome(input.sessionID)
        if (!pause || !SessionPause.samePause(pause, observed) || pause.waiter?.owner !== observed.waiter?.owner) return false
        if (session.time.archived !== undefined) return false
        // Only a person ends an open undo, and that engine would wait for its end.
        if (session.revert && !SessionPause.byPerson(sourceOf(input.source)) && hasPauseExpectation(input))
          return yield* new SessionPause.ChangedError({ sessionID: input.sessionID })
        yield* revert.cleanup(session)
        const messageID = pause.error?.retryMessageID
        const asked = messageID ? yield* MessageV2.get({ sessionID: input.sessionID, messageID }).pipe(
          Effect.provideService(Database.Service, database), Effect.option) : Option.none<SessionV1.WithParts>()
        if (selection && Option.isSome(asked) && asked.value.info.role === "user")
          yield* applyResumeSelection(asked.value.info, selection, true)
        // Without the input when the undo took it along: that engine then answers what else waits. Written again also for a
        // wait that is due already, so that a try that engine puts off comes now.
        yield* pauses.write(input.sessionID, {
          ...pause, ...(pause.error && Option.isNone(asked) && { error: withoutInput(pause.error) }), resumeAt: Date.now(),
        })
        return true
      }))
    })

    // Nothing lifts a final recovery pause, so a prompt held there would never run and its sender never hear.
    const refuseFinal = (pause: SessionPause.Info | undefined) => pause && ParkedChildRecovery.isFinal(pause)
      ? Effect.fail(new AdmissionRejected({ message: pause.reason ?? "Relaunch the subagent." }))
      : Effect.void

    const withoutInput = ({ retryMessageID: _, ...error }: SessionPause.Refusal): SessionPause.Refusal => error

    const leavePromptToWaiter = (sessionID: SessionID) =>
      leaveToWaiter({ sessionID, source: { kind: "api", client: "prompt" } }).pipe(
        Effect.catchTag("PauseChangedError", () => Effect.succeed(false)))

    const clearPromptPause = Effect.fnUntraced(function* (input: PromptInput, session: Session.Info, message: SessionV1.User) {
      const pause = yield* pauses.get(input.sessionID)
      if (!pause) return undefined
      yield* refuseFinal(pause)
      const escape = liftedByRoute(session, pause, message)
      if (heldWhilePaused(input) && !escape) return undefined
      return yield* clearPause(
        { sessionID: input.sessionID, source: { kind: "api", client: "prompt" } },
        escape ? { kind: "escape", messageID: message.id } : undefined,
      ).pipe(Effect.catchTag("PauseChangedError", () => Effect.fail(new AdmissionRejected({
        message: (ParkedChildRecovery.isRecovery(pause) && pause.reason) || "This session's pause cannot be lifted by a prompt",
      }))))
    })

    /*
     * Subagents holding the pause they inherited from this session, each released in its own short transaction once
     * the root's committed, as pause() wrote them. One transaction for the whole tree held the machine's write lock
     * across a coordinator's every subagent (m4max, 2026-12-18). Only those holding the lifted pause go: 79 subagents a
     * restart had paused a day earlier still named their coordinator, and any later pause of it would have released
     * them all (2026-12-23). A root that is not paused has none to compare: its pause went away without an unpause
     * (mirrored in by session sync, taken off by a move) or an unpause of it left some behind. The newest pause they
     * hold is that one, and older leftovers stay.
     *
     * A root paused again since skipped the subagents still holding the lifted pause, so they are handed to the new
     * one, and its unpause releases them.
     */
    const releaseInherited = Effect.fnUntraced(function* (
      sessionID: SessionID,
      lifted: SessionPause.Info | undefined,
      guarded: boolean,
    ) {
      // `start`: a Stop that comes before the run for its turn or its held prompts exists marks it, also while others are
      // released.
      const released: {
        readonly sessionID: SessionID
        readonly pause: SessionPause.Info
        readonly over: boolean
        readonly start?: Starting
      }[] = []
      // The newest one that can go at all: a subagent whose pause is unreadable, that may not be changed or that is under
      // maintenance would otherwise keep every older one paused for good.
      const newest = Effect.gen(function* () {
        const passed: string[] = []
        const usable = Effect.fnUntraced(function* (id: SessionID) {
          const pause = yield* pauses.get(id)
          return pause && (yield* canInheritPauseChange(id, guarded)) ? pause : undefined
        })
        let found: SessionPause.Info | undefined
        for (const id of yield* pauses.inherited(sessionID)) {
          found = yield* usable(id).pipe(Effect.catchCause((cause) =>
            Effect.logWarning("subagent cannot be read", { "session.id": id, root: sessionID, cause: Cause.pretty(cause) }).pipe(
              Effect.as(undefined),
            )))
          if (found) break
          passed.push(id)
        }
        if (passed.length)
          yield* Effect.logWarning("subagents passed over", { "session.id": sessionID, passed: passed.join(", ") })
        return found
      })
      const own = lifted ?? (yield* newest)
      if (!own) return { released, skipped: 0 }
      ParkedChildRecovery.ownStart()
      // Answers whether the subagent is dealt with. One that cannot get the write lock, or cannot even be read, must not
      // keep the rest paused.
      const attempt = Effect.fnUntraced(function* (id: SessionID) {
        const gone = yield* runnerJudge(id, yield* pauses.get(id))
        const release = pauses.mutate({ sessionID: id }, (stored) =>
          Effect.gen(function* () {
            if (stored?.root !== sessionID) return undefined
            const current = withoutWithdrawn(id, stored)
            if (!SessionPause.samePause(current, own) && !(own.replaced && SessionPause.samePause(current, own.replaced)))
              return undefined
            if (!(yield* canInheritPauseChange(id, guarded))) return undefined
            const again = yield* pauses.get(sessionID)
            // A recovery pause is about the input of its own session. Handed on, it would read as final there and hold for good.
            if (again && !ParkedChildRecovery.isRecovery(again)) {
              if (!lifted) return undefined
              // With the unqueued prompts too: one whose deletion fails is still held.
              yield* pauses.write(id, SessionPause.handOver(stored, { ...again, root: again.root ?? sessionID }))
              return undefined
            }
            if (guarded && (current.state === "pending" || needsResume(current, 0)) &&
              !(yield* sessions.recordExecution(id, (row) => Effect.succeed(row.time.archived === undefined))))
              return undefined
            const child = yield* sessions.get(id).pipe(Effect.orDie)
            if (claimedRetry(child, current)) return undefined
            if (!(yield* reopenRecovered(child, current))) {
              // The child can never send its input from here (taken over, or a step of it is stored after all): with the
              // root's pause gone, only a pause that says so tells the parent to relaunch it.
              yield* retireUnsendable(id)
              return undefined
            }
            // As in clearPause: a loop started for this child after an engine replacement adopts the input it released.
            const exact = current.error?.retryMessageID
            if (exact) yield* DatabaseTransaction.afterCommit(Effect.sync(() => { releasedInput.set(id, exact) }))
            yield* endPause(id, current)
            return current
          }),
        ).pipe(Effect.catchTag("PauseChangedError", () => Effect.void))
        return yield* (guarded ? live.guard(id, release) : release).pipe(
          Effect.map((pause) => {
            if (!pause) return true
            const start = pause.held?.length || pause.stoppedAt !== undefined
              ? announce(id, { resumed: pause.stoppedAt !== undefined }) : undefined
            // A step that a killed engine ran is over as well, though its pause still says "pending". One whose engine
            // lives, or is not known, is not: that engine reads what the pause held.
            const over = pause.state === "paused" || (pause.runner !== undefined && gone(pause.runner))
            released.push({ sessionID: id, pause, over, ...(start && { start }) })
            return true
          }),
        )
      }, (work, id) => work.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("subagent not released", { "session.id": id, root: sessionID, cause: Cause.pretty(cause) }).pipe(
            Effect.as(false),
          )),
      ))
      // Each waits its turn for the write lock, and the caller for all of them. A slow release goes on as long as it
      // gets somewhere: no other one is started once none succeeded for a while, or the whole took too long.
      const started = yield* Clock.currentTimeMillis
      let progress = started
      const pass = (ids: readonly SessionID[]) =>
        Effect.filter(ids, (id) =>
          Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis
            if (now - progress >= RELEASE_STALL_MS || now - started >= RELEASE_LIMIT_MS) return true
            if (!(yield* attempt(id))) return true
            progress = yield* Clock.currentTimeMillis
            return false
          }))
      const outer = yield* DatabaseTransaction.Deadline
      const skipped = yield* pauses.inherited(sessionID, own).pipe(
        Effect.flatMap(pass),
        Effect.flatMap(pass),
        // The write that waits when the time is up ends too, however long the caller would wait for one.
        Effect.provideService(DatabaseTransaction.Deadline, {
          ...outer,
          until: (from, now) => Math.min(progress + RELEASE_STALL_MS, started + RELEASE_LIMIT_MS, outer.until(from, now)),
        }),
        orLeave(() => released.map(({ start }) => start)),
      )
      if (skipped.length)
        yield* Effect.logWarning("subagents left paused", { "session.id": sessionID, skipped: skipped.join(", ") })
      return { released, skipped: skipped.length }
    })

    /*
     * Whether a prompt a lifted pause held has to go on waiting for a resubmitted input. The receipt of an engine that is
     * gone is settled first, as before any run. One still open belongs to an engine that may live, which reads the prompt
     * itself, and a recovery pause that came of it is the parent's to end: a run started here would die on either.
     */
    const awaitsReceipt = (sessionID: SessionID) => Effect.gen(function* () {
      yield* reconcileChild(sessionID)
      const session = yield* sessions.get(sessionID)
      return ParkedChildRecovery.isRecovery(SessionPause.read(session.metadata)) ||
        ParkedChildResubmission.receipts(session)?.some(({ state }) => state !== "settled") !== false
    }).pipe(Effect.catchCause((cause) =>
      Effect.logWarning("held prompt not started", { "session.id": sessionID, cause: Cause.pretty(cause) }).pipe(Effect.as(true))))

    // Wake readers only after the transaction committed, outside its inherited connection context. `orphaned`: the session
    // itself is one, under the start its caller announced. `orphans` are its subagents, each under its own.
    const finishRelease = Effect.fnUntraced(function* (
      input: UnpauseInput & { readonly source?: SessionPauseEvent.NoticeSource },
      root: SessionPause.Info | undefined,
    ) {
      // Releasing the subagents can take minutes. A session that went on and waits again by then is not this release's.
      const waiter = waiting.get(input.sessionID)
      const { released, skipped } = yield* releaseInherited(input.sessionID, root, hasPauseExpectation(input))
      return yield* handOn(input, root, released, skipped, waiter).pipe(orLeave(() => released.map(({ start }) => start)))
    })

    const handOn = Effect.fnUntraced(function* (
      input: UnpauseInput & { readonly source?: SessionPauseEvent.NoticeSource },
      root: SessionPause.Info | undefined,
      released: Effect.Success<ReturnType<typeof releaseInherited>>["released"],
      skipped: number,
      /** What waited in the pause of the session itself as that ended. */
      waiter: { readonly signal: Deferred.Deferred<void> } | undefined,
    ) {
      const cleared: typeof released = [...(root ? [{ sessionID: input.sessionID, pause: root, over: false }] : []), ...released]
      const orphans: Starting[] = []
      let alone = false
      for (const { sessionID, pause, over, start } of cleared) {
        // A Stop may have put prompts back that an earlier unpause had let through.
        const { held } = pause
        if (held?.length) releasing.set(sessionID, [
          ...(releasing.get(sessionID) ?? []).filter(({ messageID }) => !held.some((again) => again.messageID === messageID)), ...held])
        yield* stopTimer(sessionID, pause)
        const waits = waiting.get(sessionID)
        const signal = sessionID === input.sessionID && waits !== waiter ? undefined : waits?.signal
        if (signal) yield* Deferred.succeed(signal, undefined)
        // The run that waited was cancelled as the pause cleared: its input is not sent from another run.
        else if (!reopening.get(sessionID)?.waited && (yield* orphaned(sessionID, pause, sessionID !== input.sessionID))) {
          if (start) orphans.push(start)
          else alone = true
          continue
        }
        // The session itself is the caller's to run.
        else if (sessionID !== input.sessionID) {
          yield* answerHeld(sessionID, { pause, over, start, executionRecorded: hasPauseExpectation(input) })
          yield* handOver(reopening.get(sessionID))
          continue
        }
        if (start) yield* leaveStart(start)
        if (signal || reopening.get(sessionID)?.waited) yield* handOver(reopening.get(sessionID))
      }
      // Its line in the conversation already said when a wait would end.
      const foretold = root?.resumeAt !== undefined && Date.now() >= root.resumeAt
      if (root && (skipped || !(foretold || SessionPause.stoppedNothing(root)))) {
        const at = Date.now()
        const source = sourceOf(input.source)
        const text = input.notice === undefined
          ? SessionPause.noticeText({ action: "unpause", source, at, skipped })
          : input.notice + (skipped ? `\n${SessionPause.skippedText(skipped)}` : "")
        yield* notice(input.sessionID, text, {
          action: "unpause",
          source,
          at,
        })
      }
      return { orphans, orphaned: alone, changed: cleared.length > 0, ...(skipped && { skipped }) }
    })

    const release = Effect.fnUntraced(function* (input: UnpauseInput, start: Starting) {
      yield* sessions.requireExecutionHome(input.sessionID)
      if (!input.selection) return yield* clearPause(input, undefined, start)
      const selection = { ...input.selection, agent: yield* effectivePrimaryAgent(input.selection) }
      const rule = queueRule(yield* config.get())
      return yield* withObservedHistory(input.sessionID, (observed) =>
        Effect.gen(function* () {
          const committed = yield* Deferred.make<boolean>()
          return yield* live.guard(
            input.sessionID,
            DatabaseTransaction.boundedBatch(db, clearPause({ ...input, selection }, { kind: "selection", committed, rule, observed }, start)).pipe(
              Effect.catchTag("SqlError", Effect.die),
              Effect.onExit((exit) => Deferred.succeed(committed, Exit.isSuccess(exit))),
            ),
          )
        }),
      )
    })

    /*
     * A subagent stopped mid-turn by a pause whose loop no engine still holds: the engine that ran it was replaced
     * while it waited for this unpause. Its turn is resumed from the database, and its result goes to the parent as
     * the task that launched it would have delivered it.
     */
    const orphaned = Effect.fnUntraced(function* (sessionID: SessionID, pause: SessionPause.Info, inherited: boolean) {
      if (pause.stoppedAt === undefined || runs.has(sessionID)) return false
      // One of another machine is no reason to wait: this session is released here, so its home is no longer there.
      if (pause.waiter && !ParkedChildRecovery.pauseEngineGone(pause.waiter, true)) return false
      if (inherited) return true
      return (yield* sessions.get(sessionID).pipe(Effect.orDie)).parentID !== undefined
    })

    /*
     * A subagent whose turn the pause had not stopped has only the prompts held since to answer. The parent did not ask for
     * those, so it is told nothing. Its turn may be in another engine, which then reads them itself: one that waits there for
     * this unpause, or, with no run here, one whose step is not `over` or that has a resubmitted input still open.
     */
    const answerHeld = Effect.fnUntraced(function* (
      sessionID: SessionID,
      { pause, over, start, executionRecorded }: {
        readonly pause: SessionPause.Info
        readonly over: boolean
        readonly start: Starting | undefined
        readonly executionRecorded: boolean
      },
    ) {
      const held = heldPrompts(pause)
      const left = !start || !held.length || (pause.waiter && !ParkedChildRecovery.pauseEngineGone(pause.waiter, true)) ||
        reopening.has(sessionID) || (!runs.has(sessionID) && (!over || (yield* awaitsReceipt(sessionID))))
      const run = runs.get(sessionID)
      if (left) {
        // The input is that engine's to send. Kept here, it would come before a later prompt.
        if (pause.waiter && !waiting.has(sessionID) && releasedInput.get(sessionID) === pause.error?.retryMessageID) releasedInput.delete(sessionID)
        if (start) yield* leaveStart(start)
        return yield* dropTakingUp(sessionID, pause)
      }
      yield* drive(
        sessionID, undefined, !run || run.drained ? () => true : () => unreadBy(run, held), executionRecorded, start, held,
      ).pipe(
        Effect.onExit(settleTakingUp(sessionID, pause)),
        Effect.ignore,
        Effect.ensuring(leaveStart(start)),
        (work) => OwnerQuiescence.fork(work, scope, false, true),
        OwnerQuiescence.subject(sessionID),
        Effect.onError(() => dropTakingUp(sessionID, pause, OwnerQuiescence.status().sealed ? "left" : "failed")),
      )
    })

    const heldPrompts = (pause: SessionPause.Info) => pause.held?.map(({ messageID }) => MessageID.make(messageID)) ?? []
    const unreadBy = (run: Run | undefined, held: readonly MessageID[]) =>
      held.some((id) => !run?.seen.has(id) && !run?.summarizing.has(id) && !run?.withdrawn.has(id))

    // The plugin that launched it knows what a person chose for its result, and lists it until that is delivered.
    const listedBackgroundItem = (parentID: string, sessionID: SessionID) =>
      plugin.trigger("background.list", { sessionID: parentID, leftByStop: [] }, { items: new Array<BackgroundItem>() }).pipe(
        Effect.map(({ items }) => items.findLast((item) => item.childSessionID === sessionID)),
        Effect.catchCause((cause) =>
          Effect.logWarning("could not tell whether a background result is queued", { "session.id": sessionID, cause }).pipe(Effect.as(undefined)),
        ),
      )

    const resumeOrphan = Effect.fnUntraced(function* (start: Starting, executionRecorded: boolean) {
      const { sessionID } = start
      const child = yield* sessions.requireExecutionHome(sessionID)
      const record = yield* backgroundRecord(child)
      const listed = record && (yield* listedBackgroundItem(record.parentSessionID, sessionID))
      const answer = (msg: SessionV1.WithParts) => msg.info.role === "assistant"
      const before = Option.getOrUndefined(yield* sessions.findMessage(sessionID, answer).pipe(Effect.orDie))
      const exit = yield* drive(sessionID, undefined, () => true, executionRecorded, start).pipe(Effect.exit)
      if (!record || (Exit.isFailure(exit) && (
        Cause.hasInterruptsOnly(exit.cause) || MachineProvenance.isExecutionError(Cause.squash(exit.cause)) ||
        Cause.squash(exit.cause) instanceof NoReleasedWork || Cause.squash(exit.cause) instanceof RunsElsewhere
      ))) return
      if (start.withParent || (Exit.isSuccess(exit) && ranElsewhere.has(exit.value))) return
      // Stopped or undone before its first step, it comes back with an answer from before the pause, or with its own prompt. A person
      // knows that they stopped it. After a program's abort only this tells the parent that no result will come.
      const old = (start.reached !== false || start.undone) && Exit.isSuccess(exit) &&
        (!answer(exit.value) || exit.value.info.id === before?.info.id)
      // A person stopped it and nothing came in since, so the parent has no result to go on with.
      if (!(old && start.undone) && Exit.isSuccess(exit) && exit.value.info.role === "assistant" && exit.value.info.ended === "cancel") return
      if (old && start.reached === "end") return
      const outcome = old
        ? { state: "error" as const, text: `${start.undone ? "Undone" : "Stopped"} before it was finished`, messageID: undefined }
        : Exit.isSuccess(exit)
        ? { ...BackgroundTask.outcome(exit.value), messageID: exit.value.info.id }
        : { state: "error" as const, text: Cause.pretty(exit.cause), messageID: undefined }
      const parentID = SessionID.make(record.parentSessionID)
      if (outcome.messageID && (yield* BackgroundTask.delivered(db, parentID, outcome.messageID))) return
      const parent = yield* sessions.get(parentID).pipe(Effect.orDie)
      const description = record.description ?? sessionID
      // Asked again: the choice can change until now.
      const item = (yield* listedBackgroundItem(parentID, sessionID)) ?? listed
      const queued = item?.wake === "queue" && !(outcome.state === "error" && item.failureStartsTurn)
      // The parent can have been stopped since the subagent answered.
      if (start.withParent) return
      yield* prompt({
        sessionID: parentID,
        ...(queued && { noReply: true }),
        ...(parent.agent && { agent: parent.agent }),
        parts: [
          {
            type: "text",
            synthetic: true,
            ...(outcome.messageID && {
              metadata: { [BackgroundTask.RESULT_KEY]: { sessionID, messageID: outcome.messageID } },
            }),
            text: BackgroundTask.renderOutput({
              sessionID,
              state: outcome.state,
              summary:
                outcome.state === "completed"
                  ? `Background task completed: ${description}`
                  : `Background task failed: ${description}`,
              text: outcome.text,
            }),
          },
        ],
      }).pipe(Effect.ignore, (work) => OwnerQuiescence.fork(work, scope, true, true), OwnerQuiescence.subject(parentID))
    })

    const resumeOrphans = Effect.fnUntraced(function* (orphans: readonly Starting[], executionRecorded = false) {
      for (const [index, start] of orphans.entries()) {
        const { sessionID } = start
        yield* startReleased(
          sessionID,
          resumeOrphan(start, executionRecorded).pipe(
            Effect.onExit(settleTakingUp(sessionID, start.lifted ?? takingUp.get(sessionID))),
            Effect.catchCause((cause) =>
              Effect.logWarning("orphaned subagent not resumed", { "session.id": sessionID, cause: Cause.pretty(cause) }),
            ),
            Effect.ensuring(leaveStart(start)),
          ),
          (work) => OwnerQuiescence.fork(work, scope, false, true).pipe(OwnerQuiescence.subject(sessionID)),
        ).pipe(
          Effect.onError(() => dropTakingUp(sessionID, start.lifted ?? takingUp.get(sessionID),
            OwnerQuiescence.status().sealed ? "left" : "failed")),
          orLeave(() => orphans.slice(index)),
        )
      }
    })

    // The child's durable launch record, or the one its parent's launching tool part describes (kept on the child).
    const backgroundRecord = Effect.fnUntraced(function* (child: Session.Info) {
      const sessionID = child.id
      const stored = BackgroundTask.read(child.metadata)
      if (stored || !child.parentID) return stored
      const parentID = child.parentID
      const history = yield* MessageV2.filterCompactedEffect(parentID).pipe(
        Effect.provideService(Database.Service, database),
      )
      const record = history
        .flatMap((msg) => msg.parts)
        .findLast((part) => BackgroundTask.fromToolPart(sessionID, part) !== undefined)
      const derived = record && BackgroundTask.fromToolPart(sessionID, record)
      if (derived) {
        yield* live.guard(sessionID, DatabaseTransaction.batch(db,
          sessions.requireExecutionHome(sessionID).pipe(Effect.andThen(BackgroundTask.write(sessions, db, sessionID, derived))),
        )).pipe(Effect.catchTag("SqlError", Effect.die))
      }
      return derived
    })

    const needsResume = (pause: SessionPause.Info, deferred: number) =>
      deferred > 0 || (pause.held?.length ?? 0) > 0 || pause.stoppedAt !== undefined ||
      pause.error?.retryMessageID !== undefined

    const releaseGuarded = Effect.fnUntraced(function* (input: UnpauseInput, start: Starting) {
      const { sessionID } = input
      const rule = queueRule(yield* config.get())
      const sequence = yield* EventV2.latestSequence(db, sessionID)
      const observed = yield* pauses.get(sessionID)
      // The transaction below proceeds only on this exact pause, so dropping the selection for it is safe.
      const observedSession = Option.getOrUndefined(yield* sessions.get(sessionID).pipe(Effect.option))
      const reopens = observedSession ? ParkedChildRecovery.reopensReceipt(observedSession, observed) : ParkedChildRecovery.unpausable(observed)
      const chosen = reopens ? undefined : input.selection
      const selection = chosen && { ...chosen, agent: yield* effectivePrimaryAgent(chosen) }
      const history = yield* MessageV2.filterCompactedEffect(sessionID).pipe(Effect.provideService(Database.Service, database))
      const deferred = history.reduce((count, message) => count + message.parts.filter(isDeferredToolPart).length, 0)
      const resume = yield* Effect.gen(function* () {
        if (!selection || !observed || (observed.state !== "pending" && needsResume(observed, deferred))) return
        const ids = yield* db.select({ id: MessageTable.id }).from(MessageTable)
          .where(eq(MessageTable.session_id, sessionID)).all().pipe(Effect.orDie)
        const withdrawn = withdrawals.get(sessionID)
        return {
          selection,
          committed: yield* Deferred.make<boolean>(),
          eligible: new Set(ids.flatMap(({ id }) => withdrawn?.has(id) ? [] : [id])),
        } satisfies PendingResume
      })
      const retry = observed?.error?.retryMessageID
      const msgs = selection && observed && (needsResume(withoutWithdrawn(sessionID, observed), deferred) || observed.state === "pending")
        ? projectTurnHistory(
            MessageV2.withoutSettledCompactions(history.filter((msg) => !withdrawals.get(sessionID)?.has(msg.info.id))),
            rule,
            retry,
          )
        : undefined
      const targets = yield* Effect.forEach(msgs && !turnAt(msgs).finished ? resumedInputs(msgs) : [], (messageID) =>
        MessageV2.get({ sessionID, messageID }).pipe(
          Effect.provideService(Database.Service, database),
          Effect.map(({ info }) => (info.role === "user" ? info : undefined)),
          Effect.catchIf(NotFoundError.isInstance, () => Effect.void),
        ))
      const user = targets[0]

      // The event sequence changes on session, message and part writes. Never re-read history under the writer lock.
      return yield* live.guard(sessionID, pauses.mutate(input, (stored) =>
        Effect.gen(function* () {
          const session = yield* sessions.requireExecutionHome(sessionID)
          const run = runs.get(sessionID)
          const handoff = resume && run && !run.drained ? run : undefined
          // Only a person ends an open undo, and a run would.
          const undone = session.revert !== undefined && SessionPause.waitsOutFailure(stored) && !SessionPause.byPerson(sourceOf(input.source))
          if (!stored || undone || beganElsewhere(session, stored) || claimedRetry(session, stored) || session.time.archived !== undefined || JSON.stringify(stored) !== JSON.stringify(observed) ||
            sequence !== (yield* EventV2.latestSequence(db, sessionID)) ||
            (!handoff && targets.some((target) => !target || withdrawals.get(sessionID)?.has(target.id))) ||
            !(yield* reopenRecovered(session, stored)))
            return yield* new SessionPause.ChangedError({ sessionID })

          // Before the handoff below is told that it is committed: what that one leaves must stay.
          if (selection) yield* supersedeLeft(sessionID)
          const current = withoutWithdrawn(sessionID, stored)
          // Only a run that this release starts takes the pin off again. Left behind, it would turn the next prompt's run.
          const exact = !handoff && needsResume(current, deferred) && !rule.turnEnd && user ? user.id : retry
          if (exact) yield* DatabaseTransaction.afterCommit(Effect.sync(() => releasedInput.set(sessionID, exact)))
          if (handoff && resume) {
            // Publish the gated handoff before the clear is visible. Only a loop that continues will consume it.
            handoff.resume = resume
            yield* DatabaseTransaction.afterCommit(Deferred.succeed(resume.committed, true).pipe(Effect.asVoid))
          } else if (selection) for (const target of targets)
            if (target) yield* applyResumeSelection(target, selection, target === user)
          // Nothing runs after a pause that stopped nothing, so there is no execution to record.
          if ((deferred > 0 || !SessionPause.stoppedNothing(current)) &&
            !(yield* sessions.recordExecution(sessionID, (row) => Effect.succeed(row.time.archived === undefined))))
            return yield* new SessionPause.ChangedError({ sessionID })
          yield* endPause(sessionID, current, start, reopens, deferred > 0)
          return { pause: current, deferred }
        }),
      )).pipe(Effect.ensuring(resume ? Deferred.succeed(resume.committed, false) : Effect.void))
    })

    const unpause = Effect.fn("SessionPrompt.unpause")(function* (request: UnpauseInput) {
      // Between the end of a wait and its run there is neither a pause nor a run for a Stop to end.
      const start = announce(request.sessionID, { lifting: true })
      return yield* liftPause(request, start)
      // A caller that goes away halfway, as Portal on a phone does, would leave subagents paused and their work idle.
    }, handingOver, (work, input) => input.selection ? expectingRun(input.sessionID, work) : work, Effect.uninterruptible)

    const liftPause = Effect.fnUntraced(function* (request: UnpauseInput, start: Starting) {
      const lifted = yield* Effect.gen(function* () {
        yield* retireUnsendable(request.sessionID)
        // The TUI sends its current model with every unpause; a linked turn stays on the route its parent chose.
        const input = request.selection && (yield* storedLinkedTurn(request.sessionID)) ? { ...request, selection: undefined } : request
        if (yield* leaveToWaiter(input)) return undefined
        const guarded = hasPauseExpectation(input) ? yield* releaseGuarded(input, start) : undefined
        return { input, guarded, current: guarded ? guarded.pause : yield* release(input, start) }
      }).pipe(orLeave(() => [start]))
      if (!lifted) {
        yield* leaveStart(start)
        return { sessionID: request.sessionID, changed: true, deferred: 0 }
      }
      const { input, guarded, current } = lifted
      if (!current) {
        lifts(start, undefined)
        return yield* Effect.gen(function* () {
          const { orphans, orphaned: _, ...result } = yield* finishRelease(input, current)
          yield* letGoOn(input.sessionID).pipe(orLeave(() => orphans))
          yield* stopReleased(start)
          yield* resumeOrphans(orphans)
          return { sessionID: input.sessionID, deferred: 0, ...result }
        }).pipe(Effect.ensuring(leaveStart(start)))
      }
      const { drives, orphans, orphaned, unread, asked, ...result } = yield* prepareResume(input, guarded, current).pipe(
        Effect.onError(() => dropTakingUp(input.sessionID, current, "failed").pipe(Effect.andThen(leaveStart(start)))),
      )
      // The Stop of a wait came before its input was released, or it goes to another engine: the next prompt is not to find it.
      const canceled = () => start.lifted !== undefined && start.reached !== false
      if (canceled() || (!drives && !orphaned)) releasedInput.delete(input.sessionID)
      if (drives)
        yield* startReleased(
          input.sessionID,
          drive(input.sessionID, undefined, () => !canceled() && unread(), guarded !== undefined, start, asked).pipe(
            Effect.onExit(settleTakingUp(input.sessionID, current)),
            Effect.ignore,
            Effect.ensuring(leaveStart(start)),
          ),
          (run) => {
            const forked = OwnerQuiescence.fork(run, scope)
            return input.selection ? expectingFork(input.sessionID, forked) : forked
          },
        ).pipe(
          Effect.onError(() => dropTakingUp(input.sessionID, current, OwnerQuiescence.status().sealed ? "left" : "failed")),
          orLeave(() => [start, ...orphans]),
        )
      else if (!orphaned) yield* dropTakingUp(input.sessionID, current).pipe(Effect.andThen(leaveStart(start)))
      if (orphaned) start.resumed = true
      yield* stopReleased(start)
      yield* resumeOrphans(orphaned ? [start, ...orphans] : orphans, guarded !== undefined)
      return { sessionID: input.sessionID, ...result }
    })

    // Releases the subagents, and tells whether the session itself has work left that a run must go on with.
    const prepareResume = Effect.fnUntraced(function* (
      input: UnpauseInput,
      guarded: { readonly deferred: number } | undefined,
      current: SessionPause.Info,
    ) {
      const reopened = reopening.has(input.sessionID)
      const { orphans, orphaned, ...result } = yield* finishRelease(input, current)
      const deferred = yield* letGoOn(input.sessionID).pipe(
        Effect.andThen(guarded ? Effect.succeed(guarded.deferred) : Effect.map(deferredParts(input.sessionID), (parts) => parts.length)),
        orLeave(() => orphans),
      )
      // A pending pause is just cancelled: the loop still running carries on. Otherwise the loop goes again only
      // when the pause left work: deferred calls, held prompts, or a turn it cut at a step boundary. A loop that
      // stopped at the boundary is still finishing its step (its snapshots took 13s on m4max, 2026-11-16) and has
      // read history for the last time, so it is joined and told to go again as it ends rather than left to end. So has
      // one whose turn ended by itself, whatever the pause held since.
      // A loop between its last read and its end cannot be told from one that goes on, so that one goes again only for
      // a held prompt it has not read by then.
      const run = runs.get(input.sessionID)
      const over = stopsFor(run, current)
      const held = heldPrompts(current)
      // Another engine's loop waits in this pause and takes its turn up itself.
      const elsewhere = !reopened && !run && current.waiter !== undefined && !ParkedChildRecovery.pauseEngineGone(current.waiter, true)
      const drives = !elsewhere && needsResume(current, deferred) && !orphaned &&
        !(reopened && !reopening.has(input.sessionID) && !run) && (over || held.length > 0)
      // With other work left as well, the run has to go on though every held prompt was unqueued.
      const asked = needsResume({ ...current, held: undefined }, deferred) ? [] : held
      return { ...result, orphans, orphaned, deferred, drives, asked, unread: over ? () => true : () => unreadBy(run, held) }
    })

    const neverRun = Effect.fnUntraced(function* (parts: DeferredToolPart[], reason: string, at: number) {
      for (const part of parts)
        yield* sessions.updatePart(discardedPart(part, `not run: ${reason}`, at))
    })

    const discard = Effect.fn("SessionPrompt.discard")(function* (input: DiscardInput) {
      const { count, at } = yield* withObservedHistory(input.sessionID, (observed) =>
        pauses.mutate(input, (current) =>
          Effect.gen(function* () {
            if (runs.has(input.sessionID)) return yield* new Session.BusyError({ sessionID: input.sessionID })
            const parts = (yield* currentHistory(input.sessionID, current, observed)).flatMap((msg) =>
              msg.parts.filter(isDeferredToolPart),
            )
            const at = Date.now()
            yield* neverRun(parts, "discarded by /discard", at)
            return { count: parts.length, at }
          }),
        ),
      )
      const source = sourceOf(input.source)
      yield* notice(
        input.sessionID,
        input.notice ?? SessionPause.noticeText({ action: "discard", source, at, count }),
        { action: "discard", source, at },
      )
      return { sessionID: input.sessionID, discarded: count }
    })

    const hold = Effect.fnUntraced(function* (sessionID: SessionID, message: SessionV1.WithParts) {
      const current = yield* pauses.get(sessionID)
      if (!current) return false
      if (
        message.info.role === "user" &&
        !message.parts.some(ApprovedActionReceiptPart.ownsPart) &&
        liftedByRoute(yield* sessions.get(sessionID).pipe(Effect.orDie), current, message.info)
      ) return false
      const text = message.parts.find((part) => part.type === "text")
      const delivery = text?.type === "text" ? text.metadata?.vibeterm : undefined
      yield* pauses.write(sessionID, {
        ...current,
        held: [
          ...(current.held ?? []),
          { messageID: message.info.id, at: message.info.time.created, ...(delivery !== undefined && { delivery }) },
        ],
      })
      return true
    })

    /*
     * Records the pause the loop read as in force, but only while that same pause still holds: an unpause landing
     * between the loop's read and this write must not bring the pause back, which left a session paused with nobody
     * to unpause it. Answers whether it still held.
     */
    const markPaused = Effect.fnUntraced(function* (
      sessionID: SessionID,
      pause: SessionPause.Info,
      stopped?: Pick<SessionPause.Info, "stoppedAt" | "cutTurn" | "waiter">,
    ) {
      return yield* pauses
        .mutate({ sessionID, expectedPauseAt: pause.at, expectedPauseSource: pause.source }, (current) =>
          Effect.gen(function* () {
            if (!current) return false
            const { runner: _, ...rest } = current
            yield* pauses.write(sessionID, { ...rest, state: "paused", ...stopped })
            return true
          }),
        )
        .pipe(Effect.catchTag("PauseChangedError", () => Effect.succeed(false)))
    })

    /*
     * Meridian refused the step: no Claude account can serve it. The step's message and its partial output are
     * dropped, so the history is again what the step was built from, and the session is paused with the refusal as
     * its reason. The loop then stops at this boundary, and unpause builds the same request again. A step that called
     * a tool is kept, and unpause goes on from its results. A subagent waits instead, as for an inherited pause,
     * because its parent's task tool is still running it.
     */
    const park = Effect.fnUntraced(function* (input: {
      session: Session.Info
      /** Absent when the turn failed before it had a step. */
      messageID?: MessageID
      parentID: MessageID
      refusal: SessionPause.Refusal
      /** When the pause ends by itself. */
      resumeAt?: number
      route: Route & { readonly variant: string | null }
      linkedMessageID?: MessageID
      preserveAttempt?: boolean
      // The refused step called a tool, and is kept: what that tool did may already have happened.
      toolCalled?: boolean
      firstStepWithoutEffects?: boolean
      blockedReason?: AutoSwitchTranscript.BlockReason
      cutTurn: boolean
    }) {
      const sessionID = input.session.id
      yield* processor.settle(sessionID)
      // Inspect the unprojected transcript before deleting the refused row. An earlier assistant for this input
      // can survive a loop restart, and unresolved tools can be outside the current model's projected history. The proof
      // only serves a resubmission, which only a child can have, so a root session's history is not scanned for it.
      const conflicts = input.messageID && input.session.parentID && input.firstStepWithoutEffects && !input.preserveAttempt
        ? yield* sessions.findMessage(sessionID, ({ info, parts }) =>
            (info.role === "assistant" && info.id !== input.messageID && info.parentID === input.parentID) ||
            parts.some((part) => part.type === "tool" && (part.state.status === "pending" || part.state.status === "running")),
          ).pipe(Effect.option)
        : undefined
      const resubmissionEvidence: SessionPause.Refusal["resubmissionEvidence"] = yield* Effect.gen(function* () {
        if (!input.messageID || !conflicts || Option.isNone(conflicts) || Option.isSome(conflicts.value)) return
        const retry = yield* MessageV2.get({ sessionID, messageID: input.parentID }).pipe(Effect.option)
        if (Option.isNone(retry) || retry.value.info.role !== "user") return
        const source = yield* resolveResubmittedText({ sessionID, messageID: retry.value.info.resubmittedFrom ?? input.parentID }).pipe(Effect.option)
        if (Option.isNone(source)) return
        return { kind: "first-step-no-effects", refusedAssistantID: input.messageID, retryUserID: input.parentID,
          sourceDigest: ParkedChildResubmission.sourceDigest(source.value) } as const
      }).pipe(Effect.provideService(Database.Service, database))
      const waits = input.refusal.code === SessionPause.STEP_FAILED_CODE
      const dropped = input.preserveAttempt ? undefined : input.messageID
      if (dropped && !waits) yield* sessions.removeMessage({ sessionID, messageID: dropped })
      yield* Effect.logWarning(waits ? "step parked: it failed" : "step parked: Meridian refusal", {
        "session.id": sessionID,
        messageID: input.messageID,
        incident: input.refusal.incident_id,
        code: input.refusal.code,
      })
      const route = { providerID: input.route.providerID, modelID: input.route.modelID,
        ...(input.refusal.code === "loaner_tier_unavailable" && input.route.variant && { variant: input.route.variant }) }
      const linked = input.session.parentID
        ? ParkedChildResubmission.receipts(yield* sessions.get(sessionID).pipe(Effect.orDie))
            ?.find((receipt) => receipt.messageID === input.parentID && receipt.state === "claimed")
        : undefined
      // The chosen route refused the linked input before running it: settle its receipt and re-park it for a new choice.
      if (linked && input.messageID && resubmissionEvidence) {
        const outcome = yield* ParkedChildRecovery.reconcile({ sessionID, current: () => runs.has(sessionID),
          refused: { receipt: linked, refusal: input.refusal, model: route, refusedAssistantID: input.messageID } },
          { sessions, pauses, answerStranded }).pipe(Effect.provideService(Database.Service, database), Effect.orDie)
        const reparked = yield* pauses.get(sessionID)
        if (outcome === "reconciled" && reparked && ParkedChildRecovery.isRecovery(reparked))
          return yield* waitForUnpause(sessionID, reparked, input.cutTurn)
      }
      const parkInput = {
        sessionID,
        source: { kind: "api", client: input.refusal.code },
        reason: input.blockedReason ? SessionPause.switchParkReason(input.blockedReason) : SessionPause.parkReason(input.refusal.message, input.refusal.code),
      } satisfies PauseInput
      const refusal: SessionPause.Refusal = {
        ...input.refusal,
        // Another route may not help with a failed step, and no program is to push a session that waits: no prompt lifts it.
        ...(!waits && { model: route }),
        retryMessageID: input.parentID,
        ...(input.linkedMessageID && { linkedMessageID: input.linkedMessageID }),
        ...(resubmissionEvidence && { resubmissionEvidence }),
      }
      // The park and the linked receipt it decides commit together, or a failed second write strands the child. A
      // refusal without proof that the linked step never ran settles the receipt as delivered only when an earlier step
      // of that input answered or the refused step itself called a tool, which is kept: the turn then goes on as an
      // ordinary park, and a relaunch could run that tool again. With neither the input may have run,
      // so the child stops for a relaunch, whatever pause was in place. A pause already in place (the user's, or one
      // inherited from the parent) keeps its source and takes the refusal's proof that the linked input was never sent,
      // so its unpause sends that input once.
      ParkedChildRecovery.ownStart()
      const parked = yield* pauses.mutate({ sessionID }, (current) => Effect.gen(function* () {
        // With the pause: a Stop in between would find neither a step to mark nor a wait to end.
        if (dropped && waits) yield* sessions.removeMessage({ sessionID, messageID: dropped })
        if (linked && !resubmissionEvidence) {
          const session = yield* sessions.get(sessionID).pipe(Effect.orDie)
          const journal = ParkedChildResubmission.receipts(session)
          const settles = (entry: ParkedChildResubmission.Receipt) => entry.messageID === linked.messageID && entry.state === "claimed"
          const earlier = yield* db.select({ id: MessageTable.id }).from(MessageTable).where(and(
            ParkedChildRecovery.storedSince(sessionID, linked), input.messageID && ne(MessageTable.id, input.messageID),
            sql`json_extract(${MessageTable.data}, '$.parentID') = ${linked.messageID}`,
          )).get().pipe(Effect.orDie)
          const delivered = input.toolCalled === true || !!earlier
          if (journal?.some(settles)) {
            yield* ParkedChildResubmission.write(sessions, session, journal.map((entry) => !settles(entry) ? entry
              : delivered ? { ...entry, state: "settled" as const } : { ...entry, state: "settled" as const, recovery: "outcome-unknown" as const }))
            if (!delivered) {
              const next = yield* answerStranded(session, ParkedChildRecovery.outcomeUnknownPause(current, ParkedChildRecovery.REFUSED_UNPROVEN),
                linked.messageID)
              yield* pauses.write(sessionID, next)
              return { pause: next, created: false }
            }
          }
        }
        if (!current) {
          const next = {
            ...pauseRecord(parkInput, refusal),
            ...(input.resumeAt !== undefined && { resumeAt: input.resumeAt }),
            // Named from the start: another engine that lifts the pause before this child's loop waits in it leaves it the turn.
            ...(waits && input.session.parentID && { waiter: ParkedChildRecovery.localOwner() }),
          }
          yield* pauses.write(sessionID, next)
          return { pause: next, created: true }
        }
        if (!linked || !resubmissionEvidence || current.error) return { pause: current, created: false }
        // Only when the reconcile above could not finish, kept busy by other writes. The proof names the source as it
        // reads now: once that is not the text admitted, no unpause can send the input, so the child stops for a relaunch.
        if (resubmissionEvidence.sourceDigest !== linked.sourceDigest) {
          const session = yield* sessions.get(sessionID).pipe(Effect.orDie)
          const journal = ParkedChildResubmission.receipts(session)
          const settles = (entry: ParkedChildResubmission.Receipt) => entry.messageID === linked.messageID && entry.state === "claimed"
          if (!journal?.some(settles)) return { pause: current, created: false }
          yield* ParkedChildResubmission.write(sessions, session, journal.map((entry) => !settles(entry) ? entry
            : { ...entry, state: "settled" as const, recovery: "never-dispatched" as const, refusedAssistantID: input.messageID }))
          const final = yield* answerStranded(session,
            ParkedChildRecovery.finalPause(current, "never-dispatched", ParkedChildRecovery.NOT_RESENDABLE), linked.messageID)
          yield* pauses.write(sessionID, final)
          return { pause: final, created: false }
        }
        const next = { ...current, error: refusal }
        yield* pauses.write(sessionID, next)
        return { pause: next, created: false }
      })).pipe(Effect.orDie)
      // Subagents go on: what broke this step says nothing about theirs.
      if (parked.created && waits) {
        waitedOut.set(sessionID, input.parentID)
        yield* failureNotice(sessionID, input.parentID, input.refusal.message, parked.pause)
        if (input.resumeAt !== undefined) yield* startWait(sessionID, parked.pause, input.resumeAt)
      } else if (parked.created) yield* announcePause(parkInput, parked.pause, { error: refusal, preserved: input.preserveAttempt })
      if (input.session.parentID) return yield* waitForUnpause(sessionID, parked.pause, input.cutTurn)
    })

    /*
     * The newest prompt of the session when it names another route than the refused step's: it was sent while that
     * step was in flight, and answering it is what the user asked for, so the refusal parks nothing.
     */
    const promptOnAnotherRoute = Effect.fnUntraced(function* (sessionID: SessionID, refused: SessionV1.User) {
      const history = yield* MessageV2.filterCompactedEffect(sessionID).pipe(
        Effect.provideService(Database.Service, database),
      )
      const run = runs.get(sessionID)
      const newest = MessageV2.latest(history.filter((msg) => !run?.withdrawn.has(msg.info.id) && !isLoopTask(msg))).user
      if (!newest || newest.id === refused.id || sameRoute(newest.model, refused.model)) return undefined
      return newest
    })

    const dropRefused = Effect.fnUntraced(function* (input: {
      sessionID: SessionID
      messageID: MessageID
      refusal: SessionPause.Refusal
      toolCalled: boolean
      prompt: SessionV1.User
    }) {
      yield* processor.settle(input.sessionID)
      // The model still has to know what a tool did.
      if (!input.toolCalled) yield* sessions.removeMessage({ sessionID: input.sessionID, messageID: input.messageID })
      yield* Effect.logWarning(`refused step ${input.toolCalled ? "kept" : "dropped"}: a different route is available`, {
        "session.id": input.sessionID,
        messageID: input.messageID,
        incident: input.refusal.incident_id,
        prompt: input.prompt.id,
        route: `${input.prompt.model.providerID}/${input.prompt.model.modelID}`,
      })
    })

    /*
     * A pause is reported only once the step's background snapshot work has written its closing parts (the
     * step-finish snapshot and the patch): a session transfer or move that waits for `paused` must read the step
     * whole. A hung snapshot must not hold the pause forever, so the wait has the tool preflight's snapshot limit;
     * past it the pause is reported and those parts may still land after it.
     */
    const settleForPause = (sessionID: SessionID) =>
      processor.settle(sessionID).pipe(
        Effect.timeoutOrElse({
          duration: SessionTools.SNAPSHOT_WAIT_LIMIT,
          orElse: () =>
            Effect.logWarning("pause reported before its step's snapshots settled", {
              "session.id": sessionID,
              limit: SessionTools.SNAPSHOT_WAIT_LIMIT,
            }),
        }),
      )

    // The loop reached a step boundary while paused: the turn stops there instead of calling the model again.
    const stopForPause = Effect.fnUntraced(function* (
      sessionID: SessionID,
      pause: SessionPause.Info,
      cutTurn: boolean,
      waiter?: SessionPause.Info["waiter"],
    ) {
      if (pause.state === "paused" && pause.stoppedAt !== undefined) return waiter ? yield* claimWaiter(sessionID, pause, waiter) : true
      yield* settleForPause(sessionID)
      return yield* markPaused(sessionID, pause, {
        stoppedAt: Date.now(),
        ...(cutTurn && { cutTurn }),
        ...(waiter && { waiter }),
      })
    })

    /*
     * A subagent paused through its parent waits here instead of ending its turn: the parent's task tool is still
     * running it, and an ended child turn would hand the parent a half-done answer as the task's result. Nothing lifts
     * a final recovery pause, so there is no waiting in one: the loop's next pass ends the run with its reason.
     */
    const waitForUnpause = Effect.fnUntraced(function* (sessionID: SessionID, pause: SessionPause.Info, cutTurn: boolean) {
      if (ParkedChildRecovery.isFinal(pause)) return
      const input = yield* Runner.CurrentInput
      yield* input?.advance(true) ?? Effect.void
      // Another engine that lifts the pause must find this one named in it, or it resumes the same turn.
      const localOwner = ParkedChildRecovery.localOwner()
      const signal = yield* Deferred.make<void>()
      const run = runs.get(sessionID)
      const waitedFor = SessionPause.waitsOutFailure(pause) ? pause.error?.retryMessageID : undefined
      if (run && waitedFor) run.waitedFor = { messageID: waitedFor, since: pause.at }
      const registered = {
        id: crypto.randomUUID(),
        signal,
        current: (current: SessionPause.Info) => input?.selecting() === true && run !== undefined && !run.drained &&
          runs.get(sessionID) === run && waiting.get(sessionID) === registered &&
          current.at === pause.at && current.state === "paused" && current.stoppedAt !== undefined &&
          JSON.stringify(current.source) === JSON.stringify(pause.source) &&
          current.error?.resubmissionEvidence?.retryUserID === pause.error?.resubmissionEvidence?.retryUserID &&
          current.error?.resubmissionEvidence?.refusedAssistantID === pause.error?.resubmissionEvidence?.refusedAssistantID &&
          current.error?.resubmissionEvidence?.sourceDigest === pause.error?.resubmissionEvidence?.sourceDigest &&
          current.waiter?.owner === localOwner.owner && current.waiter.pid === localOwner.pid && current.waiter.host === localOwner.host &&
          !OwnerQuiescence.status().sealed,
      }
      // Before the pause is stored: whoever reads this engine's name in it may resubmit at once.
      waiting.set(sessionID, registered)
      // A different process cannot signal this waiter. A guarded release publishes the clear only with this child's
      // execution claim, including when the child inherits the pause from its parent.
      let { resumeAt } = pause
      const cleared = Effect.gen(function* () {
        while (true) {
          const current = yield* pauses.get(sessionID)
          if (!current || ParkedChildRecovery.isFinal(current)) return
          // A Stop in another engine ended the wait and the turn, and what is paused now only holds prompts (`afterWait`).
          if (SessionPause.waitsOutFailure(pause) && current.stoppedAt === undefined) return
          // Another engine made the wait due for this one to end (`leaveToWaiter`).
          if (SessionPause.waitsOutFailure(current) && current.resumeAt !== undefined && current.resumeAt !== resumeAt) {
            resumeAt = current.resumeAt
            yield* stopTimer(sessionID)
            yield* startWait(sessionID, current, resumeAt)
          }
          // Such a wait can take hours, so it reads less often. Whoever ended it takes a while to be told of here, though: a
          // Stop or a prompt in that engine would not reach this run meanwhile.
          yield* Effect.sleep(SessionPause.waitsOutFailure(current) ? "5 seconds" : "2 seconds")
        }
      })
      return yield* Effect.gen(function* () {
        // Only waiting, so the owner may be sealed and replaced meanwhile: the replacement resumes the turn.
        if (yield* stopForPause(sessionID, pause, cutTurn, localOwner))
          yield* OwnerQuiescence.park(sessionID, Effect.raceFirst(Deferred.await(signal), cleared)).pipe(
            Busy.track("pause.wait", { session: sessionID }),
          )
        // The Stop is about to end this run.
        const reached = stopping.get(sessionID)
        if (reached) yield* Deferred.await(reached)
        // Also when the pause was gone before this run could stop for it: a resubmission or an unpause that came first left
        // its input here, and nobody else sends it.
        const session = yield* sessions.requireExecutionHome(sessionID)
        return ParkedChildResubmission.receipts(session)?.find((receipt) =>
          (receipt.waiterID === registered.id && receipt.state === "pending") || ParkedChildRecovery.reopenedHere(receipt))
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (waiting.get(sessionID) === registered) waiting.delete(sessionID)
          }),
        ),
      )
    })

    // Names this engine in a pause an engine now gone had stopped for. Answers whether that pause still held: also when
    // another engine that still lives waits in a recovery pause, which stays its own.
    const claimWaiter = Effect.fnUntraced(function* (
      sessionID: SessionID,
      pause: SessionPause.Info,
      waiter: NonNullable<SessionPause.Info["waiter"]>,
    ) {
      return yield* pauses
        .mutate({ sessionID, expectedPauseAt: pause.at, expectedPauseSource: pause.source }, (current) =>
          (current && current.waiter?.owner !== waiter.owner &&
              (!ParkedChildRecovery.isRecovery(current) || !current.waiter || ParkedChildRecovery.ownerGone(current.waiter))
            ? pauses.write(sessionID, { ...current, waiter })
            : Effect.void
          ).pipe(Effect.as(true)),
        )
        .pipe(Effect.catchTag("PauseChangedError", () => Effect.succeed(false)))
    })

    /*
     * Runs the tool calls a pause deferred, in the order the model asked for them, through the same tool wrappers a
     * streamed call uses (permission asks, timeouts, plugin hooks). Each is marked running before it starts, so a
     * crash leaves an ordinary interrupted call that is never run twice. An abort leaves the calls not yet started
     * deferred.
     */
    const runDeferred = Effect.fnUntraced(function* (input: {
      sessionID: SessionID
      session: Session.Info
      message: SessionV1.WithParts
      parts: DeferredToolPart[]
      msgs: SessionV1.WithParts[]
      run: Run
    }) {
      const assistant = input.message.info
      if (assistant.role !== "assistant") return "continue" as const
      // A tool streams metadata while it runs; reading and writing its part one at a time keeps a late update from
      // writing a stale running state over the result.
      const serial = (yield* Semaphore.make(1)).withPermit
      const findPart = Effect.fnUntraced(function* (callID: string) {
        const parts = yield* MessageV2.parts(assistant.id).pipe(Effect.provideService(Database.Service, database))
        return parts.find((part): part is SessionV1.ToolPart => part.type === "tool" && part.callID === callID)
      })
      const complete = (callID: string, output: ToolOutput) => serial(completeNow(callID, output))
      const completeNow = Effect.fnUntraced(function* (callID: string, output: ToolOutput) {
        const part = yield* findPart(callID)
        if (!part || part.state.status !== "running") return
        const engine = part.state.metadata?.engine
        yield* sessions.updatePart({
          ...part,
          state: {
            status: "completed",
            input: part.state.input,
            output: output.output,
            title: output.title,
            metadata: {
              ...output.metadata,
              deferred: part.state.metadata?.deferred,
              ...(engine !== undefined && { engine }),
            },
            time: { start: part.state.time.start, end: Date.now() },
            attachments: output.attachments,
          },
        })
      })
      const fail = (callID: string, error: string, extra?: Record<string, unknown>) =>
        serial(failNow(callID, error, extra))
      const interrupt = (callID: string) =>
        serial(
          Effect.gen(function* () {
            const error = yield* MessageV2.interruptedCall(yield* findPart(callID))
            // OMO tells a stop by the user from `interrupted: true`, not from this text (its prompt-message-state.ts).
            yield* failNow(callID, error, { interrupted: true })
          }),
        )
      const failNow = Effect.fnUntraced(function* (callID: string, error: string, extra?: Record<string, unknown>) {
        const part = yield* findPart(callID)
        if (!part || (part.state.status !== "running" && part.state.status !== "pending")) return
        const end = Date.now()
        yield* sessions.updatePart({
          ...part,
          state: {
            status: "error",
            input: part.state.input,
            error,
            metadata: { ...part.state.metadata, ...extra },
            time: { start: part.state.status === "running" ? part.state.time.start : end, end },
          },
        })
      })
      const episode = AutoSwitch.stored(input.session).episode
      const legacySwitched =
        episode &&
        assistant.time.created >= episode.at &&
        (episode.state !== "returned" || episode.turnID === assistant.parentID) &&
        AutoSwitch.same(episode.target, {
          agent: assistant.agent,
          providerID: assistant.providerID,
          modelID: assistant.modelID,
          variant: assistant.variant === "default" ? null : (assistant.variant ?? null),
        })
      if (
        legacySwitched ||
        input.parts.some((part) => {
          const deferred = SessionPause.deferredOf(part.state.metadata ?? {})
          return !deferred || deferred.switched === true
        })
      ) {
        for (const part of input.parts)
          yield* fail(part.callID, "not run: deferred tool permissions could not be re-established", {
            discarded: true,
            discardReason: "unsafe-deferred-route",
          } as const)
        return "stop" as const
      }
      const agent = yield* agents.get(assistant.agent)
      if (!agent) throw new NamedError.Unknown({ message: `Agent not found: "${assistant.agent}"` })
      const model = yield* getModel(assistant.providerID, assistant.modelID, input.sessionID)
      const tools = yield* SessionTools.resolve({
        agent,
        session: input.session,
        model,
        processor: {
          message: assistant,
          updateToolCall: (callID, update) =>
            serial(
              Effect.gen(function* () {
                const part = yield* findPart(callID)
                if (!part) return undefined
                const next = update(part)
                return next === part ? part : yield* sessions.updatePart(next)
              }),
            ),
          completeToolCall: complete,
          waitForSnapshots: processor.settle(input.sessionID),
          // Replay has no active step capture to revoke before allowing writes.
          skipSnapshot: () => Effect.succeed(false),
        },
        bypassAgentCheck: false,
        messages: input.msgs,
        promptOps: yield* ops(input.sessionID),
        background: backgroundHost(input.session),
      }).pipe(
        Effect.provideService(Plugin.Service, plugin),
        Effect.provideService(Permission.Service, permission),
        Effect.provideService(ToolRegistry.Service, registry),
        Effect.provideService(MCP.Service, mcp),
        Effect.provideService(Truncate.Service, truncate),
        Effect.provideService(RuntimeFlags.Service, flags),
        Effect.provideService(Config.Service, config),
      )
      const stopOnDeny = (yield* config.get()).experimental?.continue_loop_on_deny !== true

      for (const [index, part] of input.parts.entries()) {
        const execute = tools[part.tool]?.execute
        // A Stop may have settled it since the history was read.
        const starts = yield* DatabaseTransaction.boundedBatch(db, Effect.gen(function* () {
          const stored = yield* findPart(part.callID)
          if (!stored || !isDeferredToolPart(stored)) return false
          yield* storeFirst(input.sessionID, input.run, sessions.updatePart({
            ...part,
            state: {
              status: "running",
              input: part.state.input,
              metadata: part.state.metadata,
              time: { start: Date.now() },
            },
          } satisfies SessionV1.ToolPart))
          return true
        })).pipe(Effect.catchTag("SqlError", Effect.die), (work) => live.guard(input.sessionID, work))
        if (!starts) continue
        let running: Promise<unknown> | undefined
        const exit = execute
          ? yield* Effect.tryPromise({
              try: (signal) => {
                running = Promise.resolve(
                  execute(part.state.input, { toolCallId: part.callID, messages: [], abortSignal: signal }),
                )
                return running
              },
              catch: (error) => error,
            }).pipe(
              // The call may store its own end, or that it goes on in the background, as a streamed one does.
              Effect.onInterrupt(() =>
                Effect.promise(async () => running?.catch(() => {})).pipe(
                  Effect.timeoutOption("250 millis"),
                  Effect.andThen(interrupt(part.callID)),
                ),
              ),
              Effect.exit,
            )
          : Exit.fail(new Error(`Tool "${part.tool}" is not available in this session`))
        if (Exit.isSuccess(exit)) {
          yield* complete(part.callID, toolOutput(part.tool, exit.value))
          continue
        }
        const error = Cause.squash(exit.cause)
        yield* fail(part.callID, errorMessage(error))
        const denied = error instanceof PermissionV1.RejectedError || error instanceof Question.RejectedError
        if (!denied || !stopOnDeny) continue
        for (const rest of input.parts.slice(index + 1))
          yield* fail(rest.callID, "not run: an earlier deferred tool call was rejected")
        if ((yield* SessionAbort.Current)?.metadata?.cause !== "dispose")
          yield* sessions.updateMessage({ ...assistant, ended: "reject" })
        return "stop" as const
      }
      return "continue" as const
    })

    const prompt: (
      input: PromptInput,
      admission?: Deferred.Deferred<void, AdmissionError>,
      expectedPause?: PauseIdentity,
    ) => ReturnType<Interface["prompt"]> = Effect.fn("SessionPrompt.prompt")(function* (
      input: PromptInput,
      admission?: Deferred.Deferred<void, AdmissionError>,
      expectedPause?: PauseIdentity,
    ) {
      const messageID = input.messageID ?? MessageID.ascending()
      const key = `${input.sessionID}/${messageID}`
      const pending = admitting.get(key)
      if (pending) {
        yield* sessions.requireExecutionHome(input.sessionID).pipe(
          Effect.tapError((error) => admission ? Deferred.fail(admission, error) : Effect.void),
        )
        if (admission) {
          const outcome = yield* Effect.exit(Deferred.await(pending.admission))
          yield* Deferred.done(admission, outcome)
          if (Exit.isFailure(outcome)) return yield* Effect.failCause(outcome.cause)
        }
        yield* pending.done.await
        const retry = prompt(input, admission, expectedPause)
        if (!admission) return yield* retry
        return yield* retry.pipe(Effect.mapError((error) => MachineProvenance.isExecutionError(error)
          ? MachineProvenance.afterAdmission(error)
          : error))
      }
      const done = Latch.makeUnsafe(false)
      const accepted = admission ?? (yield* Deferred.make<void, AdmissionError>())
      admitting.set(key, { done, admission: accepted })
      return yield* handingOver(Effect.gen(function* () {
        // A stored exact-ID reply does not authorize execution, or bypass protected history.
        const session = yield* sessions.requireExecutionHome(input.sessionID)
        yield* MessageHistoryState.assertWritable(session)
        yield* assertReferencedHistoryWritable({
          sessionID: input.sessionID,
          messageIDs: input.messageID ? [input.messageID] : [],
          parts: input.parts,
        })
        if (input.messageID) yield* rejectReceiptOverwrite(messageID)
        const replied = input.messageID ? yield* reply(input.sessionID, messageID) : Option.none<SessionV1.WithParts>()
        if (Option.isSome(replied)) {
          yield* Deferred.succeed(accepted, undefined)
          return replied.value
        }
        yield* rejectWithdrawn(input.sessionID, messageID)
        if (input.messageID) {
          const moved = MovedPromptAliases.find(session.metadata, messageID)
          if (moved && !session.revert) {
            const retried = yield* retryMoved(input, moved, accepted)
            if (retried) return retried
          }
        }
        yield* SessionArchive.check(session, input)
        return yield* admit({ input, messageID, admission: accepted, expectedPause })
      })).pipe(
        Effect.onExit((exit) =>
          Effect.gen(function* () {
            if (yield* Deferred.isDone(accepted)) return
            if (Exit.isSuccess(exit)) {
              yield* Deferred.succeed(accepted, undefined)
              return
            }
            const error = Cause.squash(exit.cause)
            if (error instanceof MessageHistoryState.Error || error instanceof AdmissionRejected || MachineProvenance.isExecutionError(error)) {
              yield* Deferred.fail(accepted, error)
              return
            }
            // Event projection can commit before publication/readback fails. Only a confirmed absence is rejection.
            const stored = yield* Effect.gen(function* () {
              const row = yield* db.select({ data: MessageTable.data }).from(MessageTable)
                .where(and(eq(MessageTable.id, messageID), eq(MessageTable.session_id, input.sessionID))).get()
              return row?.data.role === "user" ||
                (input.messageID !== undefined && (yield* movedPromptID(input.sessionID, messageID)) !== undefined)
            }).pipe(Effect.exit)
            if (Exit.isFailure(stored)) {
              yield* Deferred.failCause(accepted, Cause.die(Cause.squash(stored.cause)))
              return
            }
            if (stored.value) {
              yield* Deferred.succeed(accepted, undefined)
              return
            }
            if (error instanceof SessionArchive.Error) {
              yield* Deferred.fail(accepted, error)
              return
            }
            yield* Deferred.fail(
              accepted,
              new AdmissionRejected({
                message:
                  SqlErrorMessage.message(error) ?? (error instanceof Error ? error.message : Cause.pretty(exit.cause)),
              }),
            )
          }),
        ),
        Effect.ensuring(
          Effect.suspend(() => {
            admitting.delete(key)
            return done.open
          }),
        ),
      )
    }, (work, input) => OwnerQuiescence.activity(work).pipe(OwnerQuiescence.subject(input.sessionID)))

    const movedPromptID = Effect.fnUntraced(function* (sessionID: SessionID, messageID: MessageID) {
      const row = yield* db.select({ metadata: SessionTable.metadata }).from(SessionTable)
        .where(eq(SessionTable.id, sessionID)).get().pipe(Effect.orDie)
      return MovedPromptAliases.find(row?.metadata ?? undefined, messageID)
    })

    const retryMoved = Effect.fnUntraced(function* (
      input: PromptInput,
      messageID: MessageID,
      admission: Deferred.Deferred<void, AdmissionError>,
      waits = false,
    ) {
      const session = yield* sessions.requireExecutionHome(input.sessionID)
      yield* MessageHistoryState.assertWritable(session)
      // A note stands beside an open undo, so the copy that a compaction stored is its answer. Only a turn would end the undo.
      const beside = input.noReply === true || (waits && session.revert !== undefined)
      if (session.revert && !beside) return undefined
      for (let current = messageID; ; ) {
        yield* rejectReceiptOverwrite(current)
        const message = yield* MessageV2.get({ sessionID: input.sessionID, messageID: current }).pipe(
          Effect.provideService(Database.Service, database),
          Effect.catchTag("NotFoundError", () => Effect.void),
        )
        if (!message || message.info.role !== "user") {
          const moved = yield* movedPromptID(input.sessionID, current)
          if (!moved || moved === current) return yield* new AdmissionRejected({ message: "The moved prompt no longer exists" })
          current = moved
          continue
        }
        const answered = yield* answerTo(input.sessionID, current)
        if (Option.isSome(answered)) {
          yield* Deferred.succeed(admission, undefined)
          return answered.value
        }
        if (beside || message.info.noReply) {
          yield* Deferred.succeed(admission, undefined)
          return message
        }
        // A step for a later prompt can have read this one in the same request, but its parent alone does not prove it.
        const history = yield* sessions.messages({ sessionID: input.sessionID }).pipe(Effect.orDie)
        const laterInputs = new Set(history.filter((msg) => isQueuedInput(msg) &&
          compareMessageTime(msg.info, message.info) > 0).map((msg) => msg.info.id))
        if (history.some(({ info }) => info.role === "assistant" && !info.summary && laterInputs.has(info.parentID))) {
          yield* Deferred.succeed(admission, undefined)
          return message
        }
        const info = message.info
        // As before any admission: a pause whose input an old home may have sent becomes the relaunch pause first.
        yield* retireUnsendable(input.sessionID)
        const prepared = yield* live.guard(input.sessionID, DatabaseTransaction.boundedBatch(db, Effect.gen(function* () {
          const owner = yield* sessions.requireExecutionHome(input.sessionID)
          yield* MessageHistoryState.assertWritable(owner)
          if (owner.revert) return { reverted: true } as const
          const present = yield* db.select({ id: MessageTable.id }).from(MessageTable)
            .where(and(eq(MessageTable.id, info.id), eq(MessageTable.session_id, input.sessionID))).get()
            .pipe(Effect.orDie)
          if (!present) return undefined
          yield* rejectReceiptOverwrite(info.id)
          const pause = yield* pauses.get(input.sessionID)
          yield* refuseFinal(pause)
          if (pause && heldWhilePaused(input) && !liftedByRoute(owner, pause, info)) return { held: true } as const
          yield* SessionArchive.admit(sessions, input)
          if (input.unpause === true && (yield* leavePromptToWaiter(input.sessionID))) return { held: true } as const
          const cleared = yield* clearPromptPause(input, owner, info)
          return { held: false, cleared } as const
        })).pipe(Effect.catchTag("SqlError", Effect.die)))
        if (!prepared) {
          const moved = yield* movedPromptID(input.sessionID, current)
          if (!moved || moved === current) return yield* new AdmissionRejected({ message: "The moved prompt no longer exists" })
          current = moved
          continue
        }
        if (prepared.reverted) return undefined
        if (prepared.held) {
          yield* Deferred.succeed(admission, undefined)
          return message
        }
        const driven = yield* runAdmitted(input.sessionID, { ...message, info }, { admission, cleared: prepared.cleared })
        if (driven.info.role === "assistant" && driven.info.parentID === info.id) return driven
        return Option.getOrElse(yield* answerTo(input.sessionID, info.id), () => message)
      }
    })

    const answerTo = (sessionID: SessionID, messageID: MessageID) => sessions
      .findMessage(sessionID, (msg) => msg.info.role === "assistant" && msg.info.parentID === messageID)
      .pipe(Effect.orDie)

    const reply = Effect.fnUntraced(function* (sessionID: SessionID, messageID: MessageID) {
      const stored = yield* MessageV2.get({ sessionID, messageID }).pipe(
        Effect.provideService(Database.Service, database),
        Effect.option,
      )
      if (Option.isNone(stored)) return Option.none<SessionV1.WithParts>()
      return yield* answerTo(sessionID, messageID)
    })

    const admit = Effect.fnUntraced(function* ({ input, messageID, admission, expectedPause }: {
      readonly input: PromptInput
      readonly messageID: MessageID
      readonly admission: Deferred.Deferred<void, AdmissionError>
      readonly expectedPause?: PauseIdentity
    }) {
      const attempt = yield* InboxPromptAttempt
      while (true) {
        const result = yield* createUserMessage(
          { ...input, messageID },
          expectedPause,
          input.messageID,
          attempt?.admission === admission ? attempt.value : undefined,
        ).pipe(
          Busy.track("prompt.admit", { session: input.sessionID, root: true }),
        )
        if (input.unpause === true) yield* letGoOn(input.sessionID)
        if (result.moved !== undefined) {
          const retried = yield* retryMoved(input, result.moved, admission, result.waits)
          if (retried) return retried
          continue
        }
        const { message, held, waits, cleared, origin } = result
        if (!held && !waits) announceArrival(message, input.noReply === true)
        if (input.noReply === true || held || waits) {
          yield* Deferred.succeed(admission, undefined)
          return message
        }
        return yield* runAdmitted(input.sessionID, { ...message, info: message.info }, { admission, cleared, origin })
      }
    })

    const runAdmitted = Effect.fnUntraced(function* (
      sessionID: SessionID,
      message: SessionV1.WithParts & { readonly info: SessionV1.User },
      { admission, cleared, origin }: {
        readonly admission: Deferred.Deferred<void, AdmissionError>
        readonly cleared: SessionPause.Info | undefined
        /** Who sent the prompt, as far as this send proved it. */
        readonly origin?: SessionPauseEvent.NoticeSource["origin"]
      },
    ) {
      const { info } = message
      let driven = false
      // A caller that went away leaves its run going, which takes the entry itself.
      const dropUnlessLeft = <A, E>(exit: Exit.Exit<A, E>) =>
        Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause) ? Effect.void : settleTakingUp(sessionID, cleared)(exit)
      return yield* announced(sessionID, (start) => Effect.gen(function* () {
        yield* Deferred.succeed(admission, undefined)
        if (cleared) yield* releaseAdmitted(start, cleared, origin)
        driven = true
        // A linked turn this prompt unpaused, or found at rest behind a cancelled compaction, goes first; the prompt's caller
        // waits for its own answer. A Stop marks every start of the session, so it stops both. The linked drive has a start
        // of its own because a run that begins already stopped takes its mark off: with one start for both, a Stop before
        // the linked run was recorded would be used up there, and this prompt's run would start after all.
        const linked = yield* announced(sessionID, Effect.fnUntraced(function* (linkedStart) {
          if (linkedStart.stopped || !(cleared || !runs.has(sessionID)) || !(yield* storedLinkedTurn(sessionID))) return
          return yield* drive(sessionID, undefined, undefined, false, linkedStart).pipe(Effect.onExit(dropUnlessLeft), Effect.exit)
        }), { after: start })
        // An ESC that stopped it stopped this prompt too.
        if (linked && Exit.isSuccess(linked) && linked.value.info.role === "assistant" &&
          (MessageV2.isCanceled(linked.value.info) || linked.value.info.ended === "cancel") &&
          compareMessageTime(linked.value.info, info) > 0) return linked.value
        const answer = yield* drive(sessionID, info.id, undefined, false, start)
        // Undone before its run, it was not answered. As for a prompt that is held, its sender gets the prompt itself.
        return start.undone && !(answer.info.role === "assistant" && answer.info.parentID === info.id) ? message : answer
      }).pipe(
        Effect.mapError(MachineProvenance.afterAdmission),
        Effect.onExit((exit) => driven ? dropUnlessLeft(exit) : settleTakingUp(sessionID, cleared)(exit)),
        // The sender has its answer. Giving up on a write from here on would leave the prompt stored and never run,
        // unless a Stop came: then what is left shares a minute, as the closing writes of a run do.
        Effect.provideService(DatabaseTransaction.Deadline, SessionRunState.runDeadline(() => start.stopped)),
      ), { idles: cleared !== undefined, ...(cleared && SessionPause.waitsOutFailure(cleared) && { lifted: cleared }) })
    })

    // What an admitted prompt still writes for the pause it cleared, shown as busy although no run exists yet.
    const releaseAdmitted = Effect.fnUntraced(function* (
      start: Starting,
      cleared: SessionPause.Info,
      origin: SessionPauseEvent.NoticeSource["origin"],
    ) {
      const { sessionID } = start
      if ((yield* status.get(sessionID)).type === "idle") yield* status.set(sessionID, { type: "busy" })
      return yield* finishRelease({ sessionID, source: { kind: "api", client: "prompt", ...(origin && { origin }) } }, cleared).pipe(
        Effect.tap(() => stopReleased(start)),
        Effect.flatMap(({ orphans }) => resumeOrphans(orphans)),
        Effect.uninterruptible,
        Busy.track("session.start", { session: sessionID, root: true }),
      )
    })

    // For a run nobody admitted a prompt for. Until it is registered, which reads the database and the disk first, a Stop
    // finds only this.
    // `after`: the start this one takes over from, with a Stop that came by then.
    const announced = <A, E, R>(
      sessionID: SessionID,
      begin: (start: Starting) => Effect.Effect<A, E, R>,
      { after, ...kind }: { readonly after?: Starting; readonly shell?: true; readonly idles?: boolean; readonly lifted?: SessionPause.Info } = {},
    ) =>
      Effect.acquireUseRelease(
        Effect.sync(() => announce(sessionID, { ...kind, stopped: after?.stopped === true })),
        begin,
        (start) => leaveStart(start),
      )

    // A pause release showed the session as busy for a run to come. One that never came leaves nobody else to end that.
    const leaveStart = (start: Starting) =>
      Effect.suspend(() => {
        starting.delete(start)
        return start.idles ? idleWithoutRun(start.sessionID) : Effect.void
      })

    // Left behind by work that fails before their runs are asked for, they would show their sessions as busy for good.
    const orLeave = (starts: () => readonly (Starting | undefined)[]) => <A, E, R>(work: Effect.Effect<A, E, R>) =>
      work.pipe(Effect.onError(() =>
        Effect.forEach(starts(), (start) => (start ? leaveStart(start) : Effect.void), { discard: true })))

    const idleWithoutRun = Effect.fnUntraced(function* (sessionID: SessionID) {
      // Another prompt still on its way to a run keeps the session busy, and ends that in turn if none comes.
      const other = [...starting].find((start) => start.sessionID === sessionID && !start.lifting)
      if (other) {
        other.idles = true
        return
      }
      if ((yield* status.get(sessionID)).type === "idle") return
      yield* state.assertNotBusy(sessionID).pipe(
        Effect.andThen(status.set(sessionID, { type: "idle" })),
        Effect.catchTag("SessionBusyError", () => Effect.void),
      )
    })

    const lastAssistant = Effect.fnUntraced(function* (sessionID: SessionID) {
      const match = yield* sessions.findMessage(sessionID, (m) => m.info.role !== "user").pipe(Effect.orDie)
      if (Option.isSome(match)) return match.value
      const msgs = yield* sessions.messages({ sessionID, limit: 1 }).pipe(Effect.orDie)
      if (msgs[0])
        return yield* MessageV2.get({ sessionID, messageID: msgs[0].info.id }).pipe(
          Effect.provideService(Database.Service, database),
          Effect.orDie,
        )
      throw new Error("Impossible")
    })

    // Answers an input with an error instead of a step, so the turn it opened is over.
    const errorReply = Effect.fnUntraced(function* (input: {
      readonly sessionID: SessionID
      readonly parentID: MessageID
      readonly agent: string
      readonly model: SessionV1.User["model"]
      readonly error: NonNullable<SessionV1.Assistant["error"]>
      readonly ended?: SessionV1.Assistant["ended"]
      /** Behind the input it answers and all that is stored: `nextTime` or `timeAfter` of MessageV2. */
      readonly created: number
    }) {
      const ctx = yield* InstanceState.context
      return yield* sessions.createMessage({
        id: MessageID.ascending(),
        parentID: input.parentID,
        role: "assistant",
        mode: input.agent,
        agent: input.agent,
        variant: input.model.variant,
        path: { cwd: ctx.directory, root: ctx.worktree },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        modelID: input.model.modelID,
        providerID: input.model.providerID,
        time: { created: input.created, completed: input.created },
        error: input.error,
        ...(input.ended && { ended: input.ended }),
        finish: "error",
        sessionID: input.sessionID,
      })
    })

    /*
     * The prompts a final recovery pause leaves waiting for a run that never comes: the ones it holds, and the ones stored
     * since the linked input with no reply of their own. A note, the loop's own requests and the receipts' inputs and
     * sources are not among them, nor a prompt from before the linked input that a finished turn read: admission names it
     * in the receipt (`earlierInputs`), so stored order is never needed to tell the two apart: with a history ahead
     * of this machine's clock, a row dated by the clock would sort before the linked input. Reads only the rows from the receipt's
     * bound on, through the session's time index, so it is cheap enough for the write lock.
     */
    const strandedPrompts = Effect.fnUntraced(function* (session: Session.Info, pause: SessionPause.Info, linkedID: MessageID,
      history?: readonly SessionV1.WithParts[]) {
      const sessionID = session.id
      const journal = ParkedChildResubmission.receipts(session)
      const linkedIDs = new Set<string>(journal?.flatMap(({ messageID, sourceID, retryUserID }) => [messageID, sourceID, retryUserID]))
      linkedIDs.add(linkedID)
      const linked = history ? Option.fromNullishOr(history.find(({ info }) => info.id === linkedID))
        : yield* MessageV2.get({ sessionID, messageID: linkedID }).pipe(Effect.option)
      const receipt = journal?.find(({ messageID }) => messageID === linkedID)
      const from = Option.isSome(linked) && receipt ? ParkedChildRecovery.storedFrom(receipt, linked.value.info.time.created) : undefined
      const msgs: SessionV1.WithParts[] = history ? [...history] : []
      let after: string | undefined = from === undefined ? undefined : MessageV2.cursor.encode({ id: linkedID, time: Math.max(0, from - 1) })
      while (!history && Option.isSome(linked)) {
        const page = yield* MessageV2.page({ sessionID, limit: 100, after, order: "asc" }).pipe(Effect.orDie)
        msgs.push(...page.items)
        after = page.cursor
        if (after === undefined) break
      }
      const heldIDs = new Set(pause.held?.map(({ messageID }) => messageID))
      for (const messageID of heldIDs) {
        if (msgs.some(({ info }) => info.id === messageID)) continue
        const held = yield* MessageV2.get({ sessionID, messageID: MessageID.make(messageID) }).pipe(Effect.option)
        if (Option.isSome(held)) msgs.push(held.value)
      }
      const replied = (id: MessageID) => msgs.some(({ info }) => info.role === "assistant" && info.parentID === id)
      const earlier = ParkedChildResubmission.earlierInputs(journal ?? [])
      return msgs.filter((msg) => asksForRun(msg, linkedIDs) && !replied(msg.info.id) && earlier.get(msg.info.id) !== false)
    }, (work) => work.pipe(Effect.provideService(Database.Service, database)))

    /*
     * Answers each stranded prompt once, with the final pause's reason, inside the write that makes the pause final:
     * nothing lifts that pause, so without it their senders never hear. Gives back the pause without the prompts it
     * answered, which it holds no longer.
     */
    const answerStranded: ParkedChildRecovery.AnswerStranded = (session, pause, linkedID, history) => Effect.gen(function* () {
      const stranded = yield* strandedPrompts(session, pause, linkedID, history)
      const error = new NamedError.Unknown({ message: pause.reason ?? "Relaunch the subagent." }).toObject()
      for (const { info } of stranded) {
        if (info.role !== "user") continue
        yield* errorReply({ sessionID: session.id, parentID: info.id, agent: info.agent, model: info.model, error,
          created: yield* MessageV2.nextTime(session.id).pipe(Effect.provideService(Database.Service, database)) })
      }
      const answered = new Set<string>(stranded.map(({ info }) => info.id))
      const { held, ...rest } = pause
      const kept = held?.filter(({ messageID }) => !answered.has(messageID))
      return kept?.length ? { ...rest, held: kept } : rest
    }).pipe(Effect.orDie)

    // Answers what a final pause strands that its own write could not see, such as a prompt stored under it since.
    const answerStrandedSince = Effect.fnUntraced(function* (sessionID: SessionID, pause: SessionPause.Info, linkedID: MessageID) {
      if ((yield* strandedPrompts(yield* sessions.get(sessionID).pipe(Effect.orDie), pause, linkedID)).length === 0) return
      yield* pauses.mutate({ sessionID, expectedPauseAt: pause.at, expectedPauseSource: pause.source }, (current) => Effect.gen(function* () {
        if (!current || !ParkedChildRecovery.isFinal(current)) return
        yield* pauses.write(sessionID, yield* answerStranded(yield* sessions.get(sessionID).pipe(Effect.orDie), current, linkedID))
      })).pipe(Effect.catchTag("PauseChangedError", () => Effect.void), Effect.orDie)
    })

    // A compaction asked for during a turn's last step runs behind it, so the summary is the newest message. What the
    // turn came to is that step, unless it had more to do or input came in that it had not read.
    const turnResult = Effect.fnUntraced(function* (sessionID: SessionID, last: SessionV1.WithParts) {
      if (last.info.role !== "assistant" || !last.info.summary) return last
      const before = Option.getOrUndefined(yield* sessions.findMessage(sessionID, (msg) =>
        !(msg.info.role === "assistant" ? msg.info.summary : isLoopTask(msg) || MessageV2.isNotice(msg))).pipe(Effect.orDie))
      return before?.info.role === "assistant" && !before.info.error && before.info.ended !== "cancel" && !hasOutstandingTurn(before)
        ? before : last
    })

    // The step is over and stored by now, so an interrupt, a pause or a killed engine finds the turn between two steps.
    const waitForRetry = (sessionID: SessionID, { attempt, message, action, wait }: SessionRetry.Retry) =>
      status.set(sessionID, { type: "retry", attempt, message, action, next: Date.now() + wait }).pipe(
        Effect.andThen(Effect.sleep(wait)),
        Busy.track("retry.wait", { session: sessionID, detail: `attempt ${attempt}` }),
      )

    /*
     * What a turn came to that another engine goes on with, since it finished the compaction `requestID` asked for before
     * this one did: the first step behind its summary that ended the turn, as what waited behind the turn is answered later,
     * or the summary when nothing was to go on. Waits for it, for the callers of this run. `gone`: that engine or its run
     * ended before, also by a shutdown that cut its step off, and the turn is this run's again. Undefined when nobody goes on
     * with it by itself.
     */
    const turnElsewhere = Effect.fnUntraced(function* (sessionID: SessionID, requestID: MessageID) {
      const found = yield* sessions.findMessage(sessionID, ({ info }) => info.role === "assistant" && info.summary === true &&
        info.parentID === requestID && !!info.finish && !info.error).pipe(Effect.orDie)
      if (Option.isNone(found)) return undefined
      const summary = found.value
      while (true) {
        yield* sessions.requireExecutionHome(sessionID)
        // Before the history: that engine stores how its turn ended first, so one found over here has nothing more to tell.
        const engine = finishedBy(yield* MessageV2.parts(requestID).pipe(Effect.provideService(Database.Service, database)))
        const over = engine === "left" || (engine !== undefined && (yield* Engine.livesElsewhere(engine)) === false)
        const history = yield* MessageV2.filterCompactedEffect(sessionID).pipe(Effect.provideService(Database.Service, database))
        const steps = history.filter((msg) => msg.info.role === "assistant" && !msg.info.summary &&
          compareMessageTime(msg.info, summary.info) > 0 && !MessageV2.answersSubtask(msg, history))
          .toSorted((left, right) => compareMessageTime(left.info, right.info))
        const ended = steps.find((msg) => msg.info.role === "assistant" && !MessageV2.isShutDown(msg.info) &&
          (!!msg.info.error || !hasOutstandingTurn(msg)))
        if (ended) return ended
        const waiting = history.filter((msg) => !waitsForPrompt(msg))
        if (!steps.length && !promptWaits(waiting) && !MessageV2.latest(waiting).tasks.length) return summary
        const pause = yield* pauses.get(sessionID)
        // A run that waits out a pause names itself in it. Without a name it ended there, and whoever unpauses starts the next.
        if (!engine || (pause?.stoppedAt !== undefined && !pause.waiter)) return undefined
        const last = steps.at(-1)?.info
        if (over || (last?.role === "assistant" && MessageV2.isShutDown(last))) return "gone" as const
        yield* Effect.sleep("2 seconds")
      }
    }, (work, sessionID) => work.pipe(Busy.track("compaction.elsewhere", { session: sessionID })))

    // The other engine answers what was stored until the turn's last step ended, moved prompts included: a run here would do
    // it a second time. It may have ended before what came later, and it leaves what waits behind some ends to the callers
    // of those prompts, who can be here: that is unread again.
    const leaveRead = Effect.fnUntraced(function* (sessionID: SessionID, run: Run, ended: SessionV1.WithParts, linked: boolean) {
      const { metadata } = yield* sessions.get(sessionID).pipe(Effect.orDie)
      const history = yield* MessageV2.filterCompactedEffect(sessionID).pipe(Effect.provideService(Database.Service, database))
      const until = ended.info.role === "assistant" ? ended.info.time.completed ?? ended.info.time.created : ended.info.time.created
      const stops = stopsBefore(ended, linked)
      // A summary that failed answers nothing, and this run's own always did.
      const steps = history.filter(({ info }) => !(info.role === "assistant" && info.summary && info.error))
      const mark = (id: MessageID, info: SessionV1.Info | undefined) => {
        if (info && (info.time.created > until || (stops && !MessageV2.answered(steps, info.id)))) run.seen.delete(id)
        else run.seen.add(id)
      }
      for (const { info } of history) if (info.role === "user") mark(info.id, info)
      for (const id of MovedPromptAliases.sources(metadata)) {
        const copy = MovedPromptAliases.find(metadata, id)
        mark(id, history.find(({ info }) => info.id === copy)?.info)
      }
    })

    // Whether a run has nothing to do but what an open undo keeps from it: input nobody typed beside the undo, and what the
    // undo has taken back since the run was asked for, as right behind a redo. To end the undo would delete that.
    // A lifted pause names in `released` what it lets go: held input, and the turn it had cut. The one input it can have
    // pinned, as a refused one to send again, is in `releasedInput`.
    const keptOnly = Effect.fnUntraced(function* (
      sessionID: SessionID,
      { messageID, kept }: NonNullable<Session.Info["revert"]>,
      released: SessionPause.Info | undefined,
    ) {
      const history = yield* MessageV2.filterCompactedEffect(sessionID).pipe(
        Effect.provideService(Database.Service, database), Effect.orDie)
      const undone = history.slice(Math.max(history.findIndex(({ info }) => info.id === messageID), 0))
      const takenBack = (id: string) => undone.some(({ info }) => info.id === id)
      const due = MessageV2.unread(history).filter(({ info }) => info.role === "user" && info.noReply !== true)
      const asking = due.filter(({ info }) => takenBack(info.id))
      // An undo that begins inside a turn leaves the prompt, and the turn goes on.
      const step = undone.findLast((msg) => msg.info.role === "assistant" && !msg.info.summary && !MessageV2.isRecord(msg, history))?.info
      const turnUndone = step?.role === "assistant" && takenBack(step.parentID)
      // Calls a pause deferred start a run also at the end of a later pause, which stopped nothing and is not in `released`.
      const cutUndone = turnUndone && (released !== undefined || undone.some((msg) => msg.parts.some(isDeferredToolPart)))
      const exact = releasedInput.get(sessionID)
      if (![...(released?.held ?? []).map((held) => held.messageID), ...(exact ? [exact] : [])].every(takenBack)) return false
      if (released?.stoppedAt !== undefined && !(released.cutTurn ? turnUndone : asking.length === due.length)) return false
      return (asking.length > 0 || cutUndone) &&
        asking.every(({ info, parts }) => !kept?.includes(info.id) || nobodyTyped(parts))
    })

    // A redo puts files back as they were at the undo, so work that can change some ends the undo first.
    const endUndo = Effect.fn("SessionPrompt.endUndo")((sessionID: SessionID) =>
      live
        .guard(
          sessionID,
          DatabaseTransaction.batch(db, Effect.flatMap(sessions.requireExecutionHome(sessionID), revert.cleanup)),
        )
        .pipe(Effect.catchTag("SqlError", Effect.die)),
    )

    // Work a command does itself, a tool or its shell lines, begins no turn. No undo or redo touches files meanwhile. One
    // that another OpenCode made on this session could not know that, so it ends as well.
    const commandWork = <A, E, R>({ sessionID, command }: CommandInput, work: Effect.Effect<A, E, R>) => {
      const stored = sessions.requireExecutionHome(sessionID)
      return FileWork.command(
        sessionID,
        command,
        stored.pipe(Effect.flatMap(({ revert }) => (revert ? endUndo(sessionID) : Effect.void))),
        work.pipe(
          Effect.tap(() =>
            stored.pipe(
              Effect.flatMap(({ revert }) => (revert?.snapshot ? endUndo(sessionID) : Effect.void)),
              Effect.mapError((error) => (MachineProvenance.isExecutionError(error) ? MachineProvenance.afterAdmission(error) : error)),
            ),
          ),
        ),
      )
    }

    const runLoop = Effect.fn("SessionPrompt.run")(
      function* (sessionID: SessionID, run: Run) {
        const takesUp = takingUp.get(sessionID)
        takingUp.delete(sessionID)
        if (takesUp && durableLifts.has(takesUp)) run.lifted = takesUp
        // A lifted pause goes on with the turn its calls moved in.
        if (!takesUp) ToolBackground.beginTurn(sessionID)
        const ctx = yield* InstanceState.context
        const input = yield* Runner.CurrentInput
        // A cancel takes from here what the run had read and stored when it came.
        const abort: SessionAbort.State = (yield* SessionAbort.Current) ?? {}
        let structured: unknown
        let step = 0
        let ranDeferredTools = false
        // Steps whose stream broke after a tool was called: how many in a row, which the retries are limited by, and
        // how many in all, which do not use up the agent's steps.
        let failures = 0
        let brokenSteps = 0
        // How often the provider refused a step as too large since the last one it answered, for each prompt by its newest
        // ID, and the prompt it refused last. Two prompts can take turns: a compaction asks the refused one again and puts
        // the other behind it.
        const overflows = new Map<string, number>()
        let refusedLast: string | undefined
        const onReplayed = (from: string, to: MessageID) => {
          const times = overflows.get(from)
          if (times === undefined) return
          overflows.delete(from)
          overflows.set(to, times)
          if (refusedLast === from) refusedLast = to
        }
        // The step already sent once more to have its refusal proven.
        let askedForProof = 0
        // The prompt whose turn this run last took a step of.
        let answering: MessageID | undefined
        // How often in a row a plugin moved this turn to another model because its step failed.
        let reroutes = 0
        let activeRelease: MessageID | undefined
        let childHandoff: ParkedChildResubmission.Receipt | undefined
        let handoffSent = false
        let handoffResult: SessionV1.WithParts | undefined
        // The answer of a turn that another engine went on with, as it finished the compaction this run was making.
        let answeredElsewhere: SessionV1.WithParts | undefined
        // Whether this run took such a turn back from an engine that is gone. A shutdown that cut that one's step off did not
        // end a linked turn then.
        let tookBack = false
        const turnSteps = (msgs: SessionV1.WithParts[]) => tookBack
          ? msgs.filter(({ info }) => !(info.role === "assistant" && MessageV2.isShutDown(info))) : msgs
        // Whether this run works on a linked turn: it then ends with that turn's own answer and goes again for the input
        // that waited behind it: what its compactions marked as read but hid from it (`behind`), and every input stored again
        // under a new ID (`moved`) whose newest copy it did not read.
        let carriesLinked = false
        // Whether this run got to work: a recovery pause that turns final under it ends it with an answer for its caller.
        let started = false
        // A finished step of the handoff's input proves that input was sent; before one, its receipt stays claimed.
        const sentStep = (receipt: ParkedChildResubmission.Receipt, history: SessionV1.WithParts[]) => handoffSent &&
          history.some(({ info }) => info.role === "assistant" && info.parentID === receipt.messageID && !!info.finish && !info.error)
        const settleSent = Effect.fnUntraced(function* (receipt: ParkedChildResubmission.Receipt) {
          if (!(yield* settleHandoff(sessionID, receipt, run)))
            return yield* Effect.die(new AdmissionRejected({ message: "Parked child handoff changed while its step ran" }))
          childHandoff = undefined
        })
        const behind = new Set<MessageID>()
        const moved = new Map<string, MessageID>()
        const onMoved = (moves: ReadonlyMap<string, MessageID>) => {
          const lifted = run.lifted
          if (lifted?.held?.some(({ messageID }) => moves.has(messageID)))
            run.lifted = { ...lifted, held: lifted.held.map((item) => ({ ...item, messageID: moves.get(item.messageID) ?? item.messageID })) }
          for (const [from, to] of moves) {
            moved.set(from, to)
            onReplayed(from, to)
          }
        }
        const wasRead = (id: MessageID): boolean => {
          const copy = moved.get(id)
          return copy ? wasRead(copy)
            : run.withdrawn.has(id) || ((run.seen.has(id) || run.summarizing.has(id)) && !behind.has(id))
        }
        yield* FileWork.over(sessionID)
        const session = yield* sessions.requireExecutionHome(sessionID)
        // A turn can begin without a prompt of its own, such as one that only reads stored notes.
        if (session.revert) {
          // A redo gives it its turn, or brings it back for the next prompt.
          const ended = endedWhole.get(sessionID)
          if (!requested.has(sessionID) && (ended || (!session.parentID && (yield* keptOnly(sessionID, session.revert, takesUp))))) {
            if (ended) {
              ended.left = true
              for (const start of starting) if (start.lifted === ended.pause) start.undone = true
              // Whoever joins now gets a pass of their own, whose answer is not for the callers of this one.
              input?.finishBeforeRerun(false)
            }
            releasedInput.delete(sessionID)
            return yield* lastAssistant(sessionID)
          }
          yield* endUndo(sessionID).pipe(Effect.catchIf((error) => error instanceof MessageHistoryState.Error, Effect.die))
        }
        endedWhole.delete(sessionID)
        yield* inheritPause(session)
        const previousIdle = AutoSwitch.begin(sessionID)
        let declinedReturn = false
        // Once the other side cannot go on, a session that left its own early is back on it for the rest of the turn.
        let declinedEarly = false
        // At most one switch each way in a run, early ones and those a refusal forced counted together: once it left or
        // came home it does not leave early again, and a refusal at home does not send it back to the side it was on
        // early, on whatever route and whether or not anything was sent there, nor to one that could not take an early
        // move. Only a return the policy asked for and a departure it withdrew leave that way open. A later run may still switch when its own side turns out to be spent.
        let mayLeaveEarly = true
        let earlySide: ReturnType<typeof MeridianRouting.routeProvider>
        const wasThereEarly = ({ target }: AutoSwitchSchema.Episode) => {
          mayLeaveEarly = false
          earlySide = MeridianRouting.routeProvider(target.providerID)
        }
        // After a compaction failed, how full the conversation must be for another one on the same model. Another model
        // has its own limit. The first step of a run takes it from what an earlier run stored: without that, a session
        // whose compaction always fails would send all its requests again at every wake. An unpause does try again.
        let compactAgain: { readonly at: number; readonly bytes: number; readonly model: Route } | undefined
        let readFailure = takesUp !== undefined
        const sizes: SummaryRequest.Sizes = new Map()
        const againAfter = (messages: SessionV1.WithParts[], counted: SessionV1.Assistant, model: Provider.Model) =>
          compaction.outgrown({ messages, model, sizes }).pipe(Effect.map((size) => ({
            at: compactAgainAt(counted.tokens, model),
            bytes: size.bytes + size.limit * SummaryRequest.GROWTH,
            model: { providerID: model.providerID, modelID: model.id },
          })))
        const mayCompact = (tokens: SessionV1.Assistant["tokens"], route: Route) =>
          !compactAgain || !sameRoute(compactAgain.model, route) || tokenCount(tokens) >= compactAgain.at
        const turnSpan = yield* Busy.Current
        let stepSpan: Busy.Span | undefined
        // Puts the input this run answers next, and what waits behind it, on the selection of an unpause. The session's own
        // profile follows the first, and only while no input newer than those the selection was meant for has come in.
        const takeSelection = Effect.fnUntraced(function* (
          messageIDs: readonly MessageID[],
          selection: ResumeSelection,
          inputs: ReadonlySet<MessageID>,
          current: () => boolean = () => true,
        ) {
          yield* input?.advance(true) ?? Effect.void
          yield* live
            .guard(
              sessionID,
              DatabaseTransaction.batch(
                db,
                Effect.gen(function* () {
                  if (!current()) return
                  const newest = yield* sessions
                    .findMessage(sessionID, (msg) => msg.info.role === "user" && !MessageV2.isNotice(msg))
                    .pipe(Effect.orDie)
                  for (const [index, messageID] of messageIDs.entries()) {
                    const target = yield* MessageV2.get({ sessionID, messageID }).pipe(
                      Effect.provideService(Database.Service, database),
                      Effect.option,
                    )
                    if (Option.isNone(target) || target.value.info.role !== "user") continue
                    yield* applyResumeSelection(
                      target.value.info,
                      selection,
                      index === 0 && Option.isSome(newest) && inputs.has(newest.value.info.id),
                    )
                  }
                }),
              ),
            )
            .pipe(Effect.orDie)
        })
        // A step that fails, or ends the turn by itself as after a rejected permission, ends the run before it reads what
        // waits behind it. The next run gets the selection for exactly those inputs, and for nothing when none is left.
        // While another pause is in force, whoever lifts that one decides.
        const leaveSelection = Effect.fnUntraced(function* () {
          const { resume } = run
          if (!resume || !(yield* Deferred.await(resume.committed))) return
          const history = yield* MessageV2.filterCompactedEffect(sessionID).pipe(
            Effect.provideService(Database.Service, database),
          )
          const inputs = new Set(history.flatMap((msg) =>
            msg.info.role === "user" && !MessageV2.isNotice(msg) && !isLoopTask(msg) && resume.eligible.has(msg.info.id) &&
              !run.seen.has(msg.info.id) && !run.withdrawn.has(msg.info.id) ? [msg.info.id] : []))
          if (inputs.size === 0 || (yield* pauses.get(sessionID))) return
          // Read last and without yielding: a Stop takes the selection off this run, and another run may own the session.
          if (run.resume !== resume || runs.get(sessionID) !== run) return
          run.resume = undefined
          LeftSelection.leave(sessionID, { selection: resume.selection, inputs })
        })

        turnLoop: while (true) {
          stepSpan = Busy.swap(stepSpan, "session.step", { parent: turnSpan, session: sessionID, detail: `${step + 1}` })
          Busy.focus(turnSpan, stepSpan)
          yield* input?.advance() ?? Effect.void
          const stepSession = yield* sessions.requireExecutionHome(sessionID)
          const chosen = chosenProfile(stepSession)
          // Read from the session itself: what it sends must not depend on whether this engine may switch it.
          let hasSwitched = !!AutoSwitch.stored(stepSession).episode
          yield* status.set(sessionID, { type: "busy" })
          yield* Effect.logInfo("loop", { "session.id": sessionID, step })

          const resume = run?.resume
          const released = releasedInput.get(sessionID)
          const storedHistory = yield* MessageV2.filterCompactedEffect(sessionID).pipe(
            Effect.provideService(Database.Service, database),
          )
          // Every step is stored behind all of the history. With the clock set back a finished one would sort before older
          // rows, the turn would never look over, and its prompt would be sent and paid for again and again.
          abort.newest = storedHistory.reduce((newest, { info }) => Math.max(newest, info.time.created), 0)
          const nextTime = () => (abort.newest = MessageV2.timeAfter(abort.newest))
          // That engine may have answered prompts held in the wait since, so the newest reply does not tell.
          const { waitedFor } = run
          run.waitedFor = undefined
          const stopped = waitedFor && storedHistory.findLast(({ info }) => info.role === "assistant" &&
            info.parentID === waitedFor.messageID && info.time.created >= waitedFor.since && SessionV1.AbortedError.isInstance(info.error))
          if (stopped) {
            handoffResult = stopped
            break
          }
          const rule = queueRule(yield* config.get())
          const paused = yield* pauses.get(sessionID)
          if (resume !== run?.resume || released !== releasedInput.get(sessionID)) continue
          const handoff = childHandoff
          // A handoff carries its own linked input, and a pause stops the turn: no canceled work is owed in either.
          const { unwithdrawn, marked, filtered, owed, history } = unreadHistory(run, storedHistory, !paused && !resume && !handoff)
          // A subtask command whose step a killed engine left running may have done its work, so it never runs again. A run
          // finishes the subtask it starts before it reads history again, so one still running here is not this run's: its
          // call is settled as interrupted, which the model reads in the turn that goes on.
          let interrupted = false
          for (const { info, parts } of unwithdrawn) {
            if (info.role !== "assistant" || info.finish || !MessageV2.answersSubtask({ info, parts }, unwithdrawn)) continue
            yield* settleInterrupted(info, parts)
            interrupted = true
          }
          if (interrupted) continue
          if (MessageV2.lostTasks(unwithdrawn).length > 0) {
            yield* settleLost(sessionID, run.withdrawn)
            continue
          }
          const handoffTarget = handoff && history.find(({ info }) => info.id === handoff.messageID)?.info
          if (handoff && (handoffTarget?.role !== "user" || !handoffTarget.resubmittedFrom))
            return yield* Effect.die(new AdmissionRejected({ message: "Parked child handoff lost its exact input" }))
          const journal = ParkedChildResubmission.receipts(stepSession)
          const reopened = !handoff && !paused && released !== undefined
            ? journal?.find((receipt) => receipt.messageID === released && ParkedChildRecovery.reopenedHere(receipt))
            : undefined
          if (reopened) {
            childHandoff = reopened
            releasedInput.delete(sessionID)
            continue
          }
          if (!journal || (!paused && !handoff && journal.some((receipt) => receipt.state !== "settled")))
            return yield* Effect.die(new AdmissionRejected({ message: "Parked child handoff delivery is unconfirmed" }))
          if (paused && ParkedChildRecovery.isFinal(paused)) {
            const lost = journal.findLast((receipt) => receipt.recovery === paused.recovery)
            if (!lost) return yield* Effect.die(new AdmissionRejected({ message: "This child needs an explicit resubmission after owner loss" }))
            if (!started) {
              // Nothing is left to run. The prompts behind the linked input have their answers, and the newest is this
              // run's result, so a caller queued behind the linked turn gets its own.
              yield* answerStrandedSince(sessionID, paused, lost.messageID)
              const answered = MessageV2.withoutSettledCompactions(yield* MessageV2.filterCompactedEffect(sessionID).pipe(
                Effect.provideService(Database.Service, database)))
              pickUp(run, answered)
              // The prompts the pause answered are the ones whose replies are all errors, but for those from before the linked
              // input, which their receipt names (`earlierInputs`). Stored order would not do for a row dated
              // by the clock: with a history ahead of it, that one sorts before the linked input.
              const linkedIDs = new Set<string>(journal.flatMap(({ messageID, sourceID, retryUserID }) => [messageID, sourceID, retryUserID]))
              const earlier = ParkedChildResubmission.earlierInputs(journal)
              const replies = (msg: SessionV1.WithParts) =>
                answered.filter(({ info }) => info.role === "assistant" && info.parentID === msg.info.id)
              const newest = answered.findLast((msg) => asksForRun(msg, linkedIDs) && !earlier.has(msg.info.id) &&
                replies(msg).length > 0 && replies(msg).every(({ info }) => info.role === "assistant" && !!info.error))
              const own = newest && replies(newest).at(-1)
              if (own) handoffResult = own
              break
            }
            const error = new NamedError.Unknown({ message: paused.reason ?? "Relaunch the subagent." }).toObject()
            const { agent, model } = lost.selection
            yield* events.publish(Session.Event.Error, { sessionID, error })
            const info = yield* errorReply({ sessionID, parentID: lost.messageID, agent, model, error, created: nextTime() })
            handoffResult = { info, parts: [] }
            break
          }
          const linked = journal.length > 0 ? yield* linkedTurn(stepSession, turnSteps(history)) : undefined
          if (linked) carriesLinked = true
          else if (carriesLinked && !handoff) break
          let meanwhile: SessionV1.WithParts[] | undefined
          let canceledTurn = false
          if (owed?.resume) {
            const step = owed.step && history.find((msg) => msg.info.id === owed.step?.id)
            const canceled = owed.debts.at(-1)
            // Machine input the session answered meanwhile has a turn of its own. A person's prompt that turn cannot
            // read waits for its end, and so does the continuation.
            const running = step?.info.role === "assistant" && !step.info.error && canceled &&
              compareMessageTime(step.info, canceled.info) > 0 && hasOutstandingTurn(step) ? step.info : undefined
            const settled = yield* settleContinuation({
              sessionID, source: owed.owner, origin: MessageV2.storedPromptOrigin(owed.owner),
              claim: claimQueued(run), onContinuation: (part) => { run.continuation = part }, onMoved,
              rule, linked: linked !== undefined, boundary: { kind: "canceled", owed, running: running && profileOf(running) },
            }).pipe(
              Effect.provideService(Database.Service, database),
              Effect.provideService(Session.Service, sessions),
              Effect.provideService(LiveEvents.Service, live),
              Effect.provideService(SessionPause.Service, pauses),
              Effect.provideService(Plugin.Service, plugin),
              Effect.provideService(Provider.Service, provider),
            )
            if (settled === "written") continue
            const unread = history.filter((msg) => msg.info.role === "user" && !MessageV2.isNotice(msg) && !isLoopTask(msg) &&
              compareMessageTime(msg.info, owed.after) > 0)
            // Nobody asked for the interrupted step to go on. A command asked for since runs all the same.
            if (!running && !unread.length && !MessageV2.latest(history).tasks.length) break
            for (const debt of owed.debts)
              if (!debt.stored) yield* sessions.updatePart(canceledPart({
                sessionID, messageID: debt.info.id, resume: true, ended: false,
              }))
            // A compaction this turn needs summarizes the canceled work. What the turn answers is not part of that: it
            // goes behind the summary and is answered there, while the canceled work goes on waiting.
            const answering = running && canceled ? readByTurn(history, running, canceled.info) : []
            canceledTurn = !running
            meanwhile = [...answering, ...unread]
          }
          const msgs = nextRead(sessionID, run, history, {
            handoff: handoff?.messageID, rule, chosen, retry: paused?.error?.retryMessageID, canceled: canceledTurn, linked,
          })
          // What the summary took is gone from the history; what it held back is there, and read like any other input.
          if (run.summarizing.size > 0) {
            const visible = new Set(history.map((msg) => msg.info.id))
            for (const id of run.summarizing) {
              if (visible.has(id)) continue
              run.seen.add(id)
              run.arrivals.delete(id)
            }
          }
          run.summarizing.clear()

          const turn = turnAt(msgs)
          const { user: lastUser, assistant: lastAssistant, finished: lastFinished, tasks } = turn.latest
          const lastCounted = lastCountedStep(msgs)
          // A compaction step hands the summarizer the stored history, wider than this step's projection, and yields
          // before it does. No prompt in that history can be unqueued from here, as the summary may already hold it.
          if (tasks[0]?.type === "compaction") {
            for (const { info } of history) if (info.role === "user" && !run.seen.has(info.id)) run.summarizing.add(info.id)
          } else if (!paused && !resume) pickUp(run, msgs)
          const { assistantMessage: lastAssistantMsg, hasToolCalls } = turn
          // Whether a pause here cuts a turn. A run that only finds one cuts nothing, unless it took up a turn that an
          // earlier pause had cut.
          const cutTurn = (step > 0 || takesUp?.cutTurn === true) && lastAssistantMsg?.info.role === "assistant" &&
            !lastAssistantMsg.info.error && hasOutstandingTurn(lastAssistantMsg)

          if (ParkedChildRecovery.isRecovery(paused)) {
            if (!paused || !(yield* RecoverChildWait) || !paused.error?.resubmissionEvidence)
              return yield* Effect.die(new AdmissionRejected({ message: "This child needs an explicit resubmission after owner loss" }))
            started = true
            childHandoff = yield* waitForUnpause(sessionID, paused, false)
            if (!childHandoff && !(yield* pauses.get(sessionID))) return yield* Effect.die(new AdmissionRejected({ message: "The recovery pause cleared without an exact resubmission" }))
            continue
          }

          started = true

          if (!lastUser) {
            if (!started && (takesUp || run.lifted)) {
              const lifted = run.lifted
              run.lifted = undefined
              if (lifted) yield* pauses.settle(sessionID, lifted, "done")
              return yield* Effect.die(new NoReleasedWork())
            }
            throw new Error("No user message found in stream. This should never happen.")
          }
          // A linked input whose receipt settled after it was sent continues like any other turn, but only while its
          // newest step asked for more: a step that failed already answered its waiter, and replaying it sends it again.
          const replied = history.findLast(({ info }) => info.role === "assistant" && info.parentID === lastUser.id)
          const reply = replied?.info
          const sent = journal.some((receipt) => receipt.messageID === lastUser.id && receipt.state === "settled" &&
            receipt.recovery === undefined) && reply?.role === "assistant"
          const delivered = sent && !!reply.finish && !reply.error && !!replied && hasOutstandingTurn(replied)
          // A /compact stored behind a linked step that ran: the step was delivered, so its receipt settles, and the
          // request runs as the turn's own compaction does, linked to the input where it runs.
          if (handoff && handoff.messageID !== lastUser.id && tasks.length > 0 && sentStep(handoff, history)) {
            yield* settleSent(handoff)
            continue
          }
          if (handoff && handoff.messageID !== lastUser.id)
            return yield* Effect.die(new AdmissionRejected({ message: "Parked child handoff cannot be replayed by an ordinary loop" }))
          if (!paused && !handoff && lastUser.resubmittedFrom && !turn.finished && !delivered) {
            // Its step failed and already answered the waiter with that error: the turn ends here, as any failed turn.
            if (sent && reply.error) break
            return yield* Effect.die(new AdmissionRejected({ message: "Parked child handoff cannot be replayed by an ordinary loop" }))
          }

          // A note stored during the turn's last step waits for the next turn, as one sent to an idle session does. A run
          // that begins with waiting notes was started to answer them, and `turn_end` answers what it held.
          if (turn.finished || (step > 0 && !rule.turnEnd && turn.leavesNotes)) {
            // The notes it leaves were not read, so a run told to answer one of them goes again as it ends.
            const answered = turn.finished ? undefined : msgs.find((msg) => msg.info.id === lastAssistant?.parentID)?.info
            if (answered)
              for (const { info } of msgs) if (compareMessageTime(info, answered) > 0) run.seen.delete(info.id)
            if (handoff && lastAssistantMsg) {
              yield* settleHandoff(sessionID, handoff, run)
              handoffResult = lastAssistantMsg
              break
            }
            // The turn a lifted pause was to go on with is over, as after a Stop. What came in behind it is still unread.
            if (released) {
              if (releasedInput.get(sessionID) === released) releasedInput.delete(sessionID)
              continue
            }
            const orphan = lastAssistantMsg?.parts.find(
              (part): part is SessionV1.ToolPart => part.type === "tool" && isOrphanedInterruptedTool(part),
            )
            if (orphan) {
              yield* Effect.logWarning("loop exit with orphaned interrupted tool", {
                "session.id": sessionID,
                messageID: orphan.messageID,
                tool: orphan.tool,
                callID: orphan.callID,
              })
            }
            yield* Effect.logInfo("exiting loop", { "session.id": sessionID })
            break
          }

          if (paused) {
            // A child's linked turn, paused itself before its input was sent or once a step of it finished, waits like an
            // inherited pause: the turn goes on after the unpause and answers the parent's waiter then, not with the step
            // it stopped at. An unsent input keeps its receipt pending, so that unpause sends it once. A sent one whose
            // step has not finished proves nothing about what ran, and stops as before.
            const own = !paused.root || !session.parentID
            const keepsCaller = own && !!session.parentID && carriesLinked && (!handoff || !handoffSent || sentStep(handoff, history))
            if (keepsCaller && handoff && handoffSent) yield* settleSent(handoff)
            if (own && !keepsCaller) {
              if (!(yield* stopForPause(sessionID, paused, cutTurn))) continue
              yield* Effect.logInfo("loop paused at step boundary", { "session.id": sessionID })
              break
            }
            childHandoff = (yield* waitForUnpause(sessionID, paused, cutTurn)) ?? childHandoff
            continue
          }

          // The prompts a selection goes to, of those it was meant for, the one answered next first. One sent since on the old
          // model is read together with them and is the last of the group: then it is the newest before it that nothing has
          // answered.
          const meantIn = (inputs: ReadonlySet<MessageID>) => {
            if (inputs.has(lastUser.id)) return resumedInputs(msgs).filter((id) => inputs.has(id))
            const answered = lastAssistant && msgs.find((msg) => msg.info.id === lastAssistant.parentID)?.info
            const newest = newestUser(msgs, (msg) => inputs.has(msg.info.id) &&
              (!answered || compareMessageTime(msg.info, answered) > 0))
            return newest ? [newest.id] : []
          }
          if (resume) {
            const committed = yield* Deferred.await(resume.committed)
            if (run.resume !== resume) continue
            run.resume = undefined
            const eligible = storedNow(stepSession, resume.eligible)
            const meant = committed ? meantIn(eligible) : []
            if (meant.length) {
              yield* takeSelection(meant, resume.selection, eligible)
              if (!rule.turnEnd) run.nextInput = meant[0]
            }
            continue
          }
          const left = LeftSelection.get(sessionID)
          const inputs = left && storedNow(stepSession, left.inputs)
          const waiting = inputs ? meantIn(inputs) : []
          if (left && inputs && waiting.length) {
            // A newer choice can be committed while this waits for the writer.
            yield* takeSelection(waiting, left.selection, inputs, () => LeftSelection.get(sessionID) === left)
            LeftSelection.drop(sessionID)
            if (!rule.turnEnd) run.nextInput = waiting[0]
            continue
          }
          LeftSelection.drop(sessionID)
          const resumed = released !== undefined && released !== activeRelease
          activeRelease = released
          const deferred = lastAssistantMsg?.parts.filter(isDeferredToolPart) ?? []
          if (lastAssistantMsg && deferred.length > 0) {
            // An engine that died right after the rejection left them pending.
            if (lastAssistant?.ended === "reject") {
              yield* neverRun(deferred, REJECTED_STEP, Date.now())
              continue
            }
            ranDeferredTools = true
            if (lastAssistant?.parentID === lastUser.id) input?.select(lastUser.id, resumed)
            const outcome = yield* runDeferred({ sessionID, session, message: lastAssistantMsg, parts: deferred, msgs, run })
            if (outcome === "stop") {
              // A rejected tool ends the turn after its step ran: the receipt settles and the caller gets that step.
              if (handoff && sentStep(handoff, history)) {
                yield* settleSent(handoff)
                handoffResult = yield* MessageV2.get({ sessionID, messageID: lastAssistantMsg.info.id }).pipe(
                  Effect.provideService(Database.Service, database), Effect.orDie)
              }
              break
            }
            continue
          }

          const continuation = pendingContinuation(msgs, lastAssistant)
          const taker = continuation && !linked && takerOf(rule, promptsBehind(msgs, continuation), continuation)
          if (continuation && taker && !sameProfile(continuation, taker)) {
            // The store refuses `promptOptions` that is set to undefined.
            const { promptOptions: _own, ...stored } = continuation
            yield* sessions.updateMessage({
              ...stored, agent: taker.agent, model: taker.model,
              ...(taker.promptOptions && { promptOptions: taker.promptOptions }),
              promptOrigin: MessageV2.storedPromptOrigin(continuation),
            })
          }

          input?.select(lastUser.id, resumed)
          answering = lastUser.id
          step++
          if (step === 1)
            yield* title({
              session,
              modelID: lastUser.model.modelID,
              providerID: lastUser.model.providerID,
              history: msgs,
            }).pipe(Effect.ignore, (work) => OwnerQuiescence.fork(work, scope))

          const preferredRoute = {
            ...lastUser.model,
            agent: handoff ? lastUser.agent : yield* effectivePrimaryAgent(lastUser),
            variant: lastUser.model.variant === "default" ? null : lastUser.model.variant ?? null,
          }
          const withoutForeignReasoning = (messages: SessionV1.WithParts[], model: Provider.Model) =>
            hasSwitched ? AutoSwitchTranscript.withoutForeignReasoning(messages, model) : messages
          const inspectSwitch = () => handoff ? Effect.succeed(undefined) : AutoSwitch.inspect(sessions, sessionID, lastUser.promptOptions)
          let switchState = yield* inspectSwitch()
          let episode = switchState?.episode
          const plannedAlternate = !!switchState?.policy?.enabled && AutoSwitch.same(switchState.source, preferredRoute) &&
            switchState.policy.alternates.some((route) => AutoSwitch.eligiblePair(preferredRoute, route))
          const settledAlternate = episode?.state === "active" || episode?.state === "failed" ? episode : undefined
          let sticky =
            switchState?.policy?.enabled &&
            settledAlternate &&
            !settledAlternate.returnPending &&
            !(settledAlternate.early && declinedEarly) &&
            AutoSwitch.same(settledAlternate.source, preferredRoute) &&
            AutoSwitch.same(switchState.source, preferredRoute) &&
            switchState.policy.alternates.some((route) => AutoSwitch.sameCandidate(route, settledAlternate.target))
              ? settledAlternate
              : undefined
          // A one-turn profile on another route than the session's runs on its own: the standing alternate is the
          // session's, so that turn neither takes it nor ends it.
          const detached = MessageV2.isOneTurn(lastUser) && !AutoSwitch.same(switchState?.source ?? null, preferredRoute)
          if (switchState && settledAlternate && !sticky && !detached) {
            if (settledAlternate.early) wasThereEarly(settledAlternate)
            if (!(yield* AutoSwitch.save(sessions, switchState, { episode: AutoSwitch.returned(settledAlternate) }))) continue
          }
          // What says that no cache holds the history: a summary that was made, or that no request was ever sent. A
          // compaction that failed left the history as it was.
          const summarized = lastCounted?.summary === true && !lastCounted.error && lastCounted.finish !== "error"
          let facts: AutoSwitch.EarlyFacts | undefined
          const earlyFacts = () => {
            if (facts) return facts
            const lastRequestAt = unwithdrawn.reduce<number | undefined>(
              (latest, { info }) => info.role === "assistant" ? Math.max(latest ?? 0, info.time.created) : latest, undefined)
            return facts = { compacted: summarized || lastRequestAt === undefined, ...(lastRequestAt !== undefined && { lastRequestAt }) }
          }
          const admitted = previousIdle !== undefined ? msgs.find((msg) => msg.info.id === lastUser.id) : undefined
          const acceptedAt = admitted ? AutoSwitchAdmission.acceptedAt(admitted) : undefined
          const newSubmission = previousIdle !== undefined && acceptedAt !== undefined && acceptedAt > previousIdle
          const mayReturn = sticky && !sticky.returnCooldown && switchState && !declinedReturn && step === 1 && newSubmission &&
            lastAssistant?.parentID !== lastUser.id && tasks.every((task) => task.type === "compaction") &&
            AutoSwitch.returnEnabled(switchState)
          const earlyReturn = switchState && mayReturn && sticky?.early ? yield* AutoSwitch.earlyMove(switchState, "return", earlyFacts()) : undefined
          const returnRoute = mayReturn && (!sticky?.early || earlyReturn) ? sticky : undefined
          const returnModel = returnRoute ? yield* provider.getModel(lastUser.model.providerID, lastUser.model.modelID).pipe(Effect.option) : undefined
          const preferredProvider = MeridianRouting.routeProvider(preferredRoute.providerID)
          const returnPreservation = returnRoute && switchState && CybersecPreservation.stored(switchState.session)
          const returnFreshUntil = returnModel?._tag === "Some" && returnModel.value.api.id === preferredRoute.modelID &&
            preferredProvider && returnPreservation
            ? yield* MeridianRouting.probe({
              provider: preferredProvider,
              model: returnModel.value,
              configuredBase: (yield* provider.getProvider(returnModel.value.providerID)).options.baseURL,
              variant: preferredRoute.variant,
              cybersecPreservation: returnPreservation.preference,
            })
            : undefined
          const returning = returnFreshUntil !== undefined && returnRoute && switchState && returnPreservation ?
            { episode: returnRoute, revision: switchState.revision, policyRevision: switchState.policy?.policyRevision,
              preservationRevision: preferredRoute.providerID === "anthropic" ? returnPreservation.revision : undefined,
              validUntil: Math.min(returnFreshUntil, earlyReturn?.validUntil ?? Infinity) } : undefined
          const latestInputIsCurrent = Effect.fnUntraced(function* () {
            if (runs.get(sessionID) !== run || run?.resume || (yield* pauses.get(sessionID))) return false
            if ((yield* permission.list()).some((request) => request.sessionID === sessionID)) return false
            const newest = yield* sessions
              .findMessage(sessionID, (message) => message.info.role === "user" && !MessageV2.isNotice(message))
              .pipe(Effect.orDie)
            // A prompt waiting behind this one for the same model takes nothing back; one that names another does.
            return newest._tag === "Some" && newest.value.info.role === "user" && !run?.resume &&
              (newest.value.info.id === lastUser.id || sameRoute(newest.value.info.model, lastUser.model))
          })
          const recordReturn = Effect.fnUntraced(function* () {
            if (!returning || !(yield* latestInputIsCurrent())) return false
            const fresh = yield* inspectSwitch()
            if (!fresh?.policy?.enabled || !AutoSwitch.returnEnabled(fresh) ||
              fresh.revision !== returning.revision || fresh.policy.policyRevision !== returning.policyRevision ||
              (returning.preservationRevision !== undefined &&
                CybersecPreservation.stored(fresh.session).revision !== returning.preservationRevision) ||
              !AutoSwitch.same(fresh.source, preferredRoute)) return false
            const early = returning.episode.early ? yield* AutoSwitch.earlyMove(fresh, "return", earlyFacts()) : undefined
            if (returning.episode.early && !early) return false
            const validUntil = Math.min(returning.validUntil, early?.validUntil ?? Infinity)
            mayLeaveEarly = false
            return yield* AutoSwitch.save(sessions, fresh, {
              episode: { ...AutoSwitch.returned(returning.episode), autoReturnedTurnID: lastUser.id },
              valid: () => latestInputIsCurrent().pipe(Effect.map((valid) => valid && Date.now() <= validUntil)),
            })
          })
          const alternateFor = Effect.fnUntraced(function* (candidate: AutoSwitchSchema.Route, sourceAgent: Agent.Info) {
            if (!AutoSwitch.eligiblePair(preferredRoute, candidate)) return undefined
            const targetProvider = MeridianRouting.routeProvider(candidate.providerID)
            const target = yield* provider
              .getModel(ProviderV2.ID.make(candidate.providerID), ModelV2.ID.make(candidate.modelID))
              .pipe(Effect.option)
            const candidates = candidate.agent === sourceAgent.name ? [sourceAgent] :
              (yield* agents.list()).filter((item) => !item.hidden && item.mode === "primary" &&
                AutoSwitch.sameCandidate(candidate, { ...candidate, agent: item.name }))
            const targetAgent = candidates.length === 1 ? candidates[0] : undefined
            if (!targetAgent || target._tag === "None" || !targetProvider) return undefined
            const route = { ...candidate, agent: targetAgent.name }
            if (target.value.api.id !== route.modelID ||
              !MeridianRouting.supports({ provider: targetProvider, model: target.value, variant: route.variant }) ||
              (route.agent !== preferredRoute.agent && lastUser.system) ||
              !(yield* AutoSwitch.authorizeAgent({
                sessionID, source: preferredRoute, target: route, sourceAgent, targetAgent, plugin,
              }))) return undefined
            return { route, targetAgent, target: target.value, targetProvider }
          })
          // An account pin holds the session on its provider. It is a header, which the model, the provider or a plugin sets.
          const homePinned = Effect.fnUntraced(function* () {
            const found = yield* provider.getModel(lastUser.model.providerID, lastUser.model.modelID).pipe(Effect.option)
            // Without the model nothing says that it is free of a pin.
            if (found._tag === "None") return true
            const model = found.value
            const info = yield* provider.getProvider(model.providerID)
            const { headers } = yield* plugin.trigger(
              "chat.headers",
              { sessionID, agent: preferredRoute.agent, model, provider: info, message: lastUser },
              { headers: {} },
            )
            return [info.options.headers, model.headers, headers].some((set) =>
              Object.entries(set ?? {}).some(([name, value]) => !!value && name.toLowerCase() === "x-meridian-profile"))
          })
          // Between turns, or right behind a compaction, a session may leave a side that is only low. It is recorded only
          // as its first request there goes out, so whoever takes over a run that stopped before asks again. A linked turn
          // stays on the route its parent chose.
          let leaving: { readonly episode: AutoSwitchSchema.Episode; readonly validUntil: number } | undefined
          if (switchState?.policy?.enabled && switchState.policy.when === "low" && plannedAlternate && !sticky && !detached && !linked && mayLeaveEarly &&
            (step === 1 || summarized) && tasks.length === 0 && lastAssistant?.parentID !== lastUser.id &&
            (!episode || episode.turnID < lastUser.id)) {
            const early = yield* AutoSwitch.earlyMove(switchState, "leave", earlyFacts())
            const homeAgent = early && !(yield* homePinned()) && (yield* agents.get(preferredRoute.agent))
            if (early && homeAgent) for (const candidate of switchState.policy.alternates) {
              const alternate = yield* alternateFor(candidate, homeAgent)
              if (!alternate) continue
              const freshUntil = yield* MeridianRouting.probeAgain({
                provider: alternate.targetProvider,
                model: alternate.target,
                configuredBase: (yield* provider.getProvider(alternate.target.providerID)).options.baseURL,
                variant: alternate.route.variant,
                cybersecPreservation: CybersecPreservation.stored(switchState.session).preference,
              })
              if (freshUntil === undefined) continue
              leaving = {
                episode: { sessionId: sessionID, source: preferredRoute, target: alternate.route, turnID: lastUser.id, step,
                  state: "active", returnPending: false, at: Date.now(), early: true },
                validUntil: Math.min(freshUntil, early.validUntil),
              }
              sticky = leaving.episode
              hasSwitched = true
              yield* Effect.logInfo("auto-switch leaves early", { sessionID, cause: early.cause, target: alternate.route })
              break
            }
          }
          // The side it left still takes work, so whatever keeps the other one from going on sends the session home
          // instead of parking it or ending its turn.
          // A departure withdrawn before its first request says nothing against that side; one it could not take does.
          let withdrawn = false
          const goHome = (ran = false) => {
            declinedEarly = true
            mayLeaveEarly = false
            if (sticky?.early && !withdrawn) wasThereEarly(sticky)
            if (!ran) step--
          }
          // The history is only compacted at home, so the session has to be back before that starts.
          const returnFirst = Effect.gen(function* () {
            if (!(yield* recordReturn())) declinedReturn = true
            step--
          })
          const effectiveRoute = (returning ? preferredRoute : sticky?.target) ?? preferredRoute
          if (sticky && !returning && effectiveRoute.agent !== preferredRoute.agent && lastUser.system) {
            if (sticky.early) {
              goHome()
              continue
            }
            if (switchState) AutoSwitch.noteBlocked(sessionID, switchState.revision, "unsafe-step")
            yield* pause({ sessionID, source: { kind: "api", client: "auto-switch" }, reason: SessionPause.switchParkReason("the other provider cannot keep the original system instructions") })
            break
          }
          if (episode?.state === "claimed" && episode.turnID === lastUser.id) {
            yield* pause({
              sessionID,
              source: { kind: "api", client: "auto-switch" },
              reason: "opencode paused this session because an interrupted automatic switch may already have run its step; send a new prompt to continue.",
            })
            break
          }
          // A prompt whose model cannot resolve is answered with that error instead of being left unanswered: it
          // would stay the oldest pending prompt, and every later prompt, after a restart too, would die on it
          // (2026-12-16/17: a model-fallback "continue" on openai-meridian/claude-opus-5-5 wedged two sessions).
          const providerID = ProviderV2.ID.make(effectiveRoute.providerID)
          const modelID = ModelV2.ID.make(effectiveRoute.modelID)
          const endWithError = (parentID: MessageID, error: NonNullable<SessionV1.Assistant["error"]>) =>
            errorReply({ sessionID, parentID, agent: effectiveRoute.agent, model: { providerID, modelID, variant: effectiveRoute.variant ?? undefined }, error,
              created: nextTime() })
          /*
           * What a plugin wants done about a step that failed for good, or none. A linked input is sent once and answers
           * its parent either way. Another model is taken only where opencode can run it, and only a few times in a row; a
           * switched turn keeps the route it was moved to.
           */
          const decideFailure = Effect.fnUntraced(function* (failure: {
            readonly error: NonNullable<SessionV1.Assistant["error"]>
            readonly toolCalled: boolean
            readonly route: AutoSwitchSchema.Route
          }) {
            if (handoff) return undefined
            const switched = !AutoSwitch.same(failure.route, preferredRoute)
            const last = StepFailure.lastStepAt(history)
            const decision = yield* StepFailure.ask(plugin, {
              version: 1,
              sessionID,
              ...(session.parentID && { parentSessionID: session.parentID }),
              messageID: lastUser.id,
              route: { ...failure.route },
              ...(switched && { autoSwitch: { version: 1 as const, preferred: preferredRoute, effective: failure.route } }),
              error: { name: failure.error.name, data: failure.error.data },
              toolCalled: failure.toolCalled,
              ...(last !== undefined && { lastStepAt: last }),
            })
            if (decision?.kind !== "reroute") return decision
            const found = switched || reroutes >= StepFailure.REROUTE_LIMIT || AutoSwitch.wrongCompany(lastUser.agent, decision.model)
              ? Option.none()
              : yield* provider.getModel(decision.model.providerID, decision.model.modelID).pipe(Effect.option)
            const { variant } = decision.model
            if (Option.isSome(found) && (variant === undefined || found.value.variants?.[variant]) &&
              !(sameRoute(decision.model, lastUser.model) && variant === lastUser.model.variant)) return decision
            yield* Effect.logWarning("plugin's model for a failed step not taken", {
              "session.id": sessionID, model: `${decision.model.providerID}/${decision.model.modelID}`, variant, switched, reroutes,
            })
            return undefined
          })
          // The session follows only while it still names the model that failed: a person may have picked another one since.
          const reroute = Effect.fnUntraced(function* (decision: Extract<StepFailure.Answer, { kind: "reroute" }>) {
            reroutes++
            const { model } = decision
            yield* live.guard(sessionID, DatabaseTransaction.batch(db, Effect.gen(function* () {
              const current = yield* sessions.get(sessionID).pipe(Effect.orDie)
              const follows = (current.agent ?? lastUser.agent) === lastUser.agent &&
                current.model?.providerID === lastUser.model.providerID && current.model.id === lastUser.model.modelID &&
                (current.model.variant ?? "default") === (lastUser.model.variant ?? "default")
              yield* applyResumeSelection(lastUser, { agent: lastUser.agent, model }, follows)
            }))).pipe(Effect.catchTag("SqlError", Effect.die))
            yield* failureNotice(sessionID, lastUser.id, decision.reason)
            run.nextInput = lastUser.id
          })
          const resolved = yield* provider.getModel(providerID, modelID).pipe(Effect.exit)
          if (Exit.isFailure(resolved)) {
            const err = Cause.squash(resolved.cause)
            if (!Provider.ModelNotFoundError.isInstance(err)) return yield* Effect.die(err)
            if (sticky?.early && !returning) {
              goHome()
              continue
            }
            const error = modelNotFound(err)
            const decision = yield* decideFailure({ error, toolCalled: false, route: effectiveRoute })
            if (decision?.kind === "reroute") {
              yield* reroute(decision)
              step--
              continue
            }
            if (decision?.kind === "wait") {
              yield* park({
                session, parentID: lastUser.id, refusal: StepFailure.refusal(error, decision.reason), resumeAt: decision.until,
                route: effectiveRoute, linkedMessageID: linked?.id, cutTurn,
              })
              if (session.parentID) run.nextInput = lastUser.id
              step--
              continue
            }
            yield* events.publish(Session.Event.Error, { sessionID, error })
            yield* endWithError(lastUser.id, error)
            continue
          }
          const model = resolved.value
          const task = tasks.shift()
          if (handoff && task) return yield* Effect.die(new AdmissionRejected({ message: "Parked child handoff encountered queued tool work" }))
          Busy.describe(stepSpan, `${step} · ${model.providerID}/${model.id}`)

          if (task?.type === "subtask") {
            yield* handleSubtask({ task, model, lastUser, sessionID, session, msgs, created: nextTime(), run })
            continue
          }

          if (task?.type === "compaction") {
            if (sticky && returning) {
              yield* returnFirst
              continue
            }
            if (sticky?.early) {
              goHome()
              continue
            }
            if (sticky) {
              yield* pause({
                sessionID,
                source: { kind: "api", client: "auto-switch" },
                reason: SessionPause.switchParkReason("compacting history after a switch is not qualified"),
              })
              break
            }
            // Past the first step this loop was already running a turn, which the compaction cut into between
            // two of its steps; that turn resumes afterwards unless its last step had ended it. So does one a pause cut
            // together with the compaction, and work whose continuation from an earlier summary nothing has read.
            const inflight = step > 1
            const cut = takesUp?.cutTurn === true && !!lastAssistantMsg && hasOutstandingTurn(lastAssistantMsg) &&
              !lastAssistant?.error
            // A summary a killed engine left unfinished is newer than the continuation, but has read nothing of it.
            const last = latestWork(history).assistant
            // A person ends the turn at its newest step. That can be a command's, or the turn's own with a command run since,
            // which says nothing about it. A cancel during a step that does not say a person asked leaves only an error:
            // that counts only behind a command, whose waiting result then takes the place of a continuation.
            const newest = newestStep(history).assistant
            const stopped = !!newest?.ended || !!last?.ended || (!!last && last.id !== newest?.id && MessageV2.isCanceled(last))
            const unreadContinuation = pendingContinuation(history, last)
            const requested = history.find((msg) => msg.info.id === task.messageID)?.info
            // Behind a summary of this same run there is only the continuation it left. One older than this request has to
            // be written again, summarized or kept in the tail: behind this summary the turn counts as answered, and the
            // loop would end. A newer one stays behind this summary too.
            const resume = !inflight
              ? cut || !!unreadContinuation || (task.cut !== undefined && leftUnfinished(msgs))
              : lastAssistant?.summary && endsTurn(lastAssistant)
                ? !!unreadContinuation && !!requested && compareMessageTime(unreadContinuation, requested) < 0
                : !(lastAssistant?.finish && !["tool-calls", "unknown"].includes(lastAssistant.finish) && !hasToolCalls)
            yield* compactionDebug({
              event: "compaction_task_start",
              sessionID,
              step,
              payload: {
                auto: task.auto,
                overflowTask: task.overflow === true,
                compactionMessageID: task.messageID,
                lastUserID: lastUser.id,
                messagesVisible: msgs.length,
                lastAssistantID: lastAssistant?.id,
                lastFinishedID: lastFinished?.id,
                inflight,
                resume,
              },
            })
            const visible = msgs.length !== history.length ? new Set(msgs.map((msg) => msg.info.id)) : undefined
            if (linked && visible) for (const { info } of history) if (!visible.has(info.id)) behind.add(info.id)
            const compacted = yield* linkedTurn(stepSession, turnSteps(history), task.messageID)
            // A request that names no input, such as a /compact, is given the linked one while the linked turn goes on
            // after the summary, before or after its receipt settled: the summary is then never the parent's answer.
            const linkedTask = compacted && resume && task.continuation_message_id === undefined
              ? { ...task, continuation_message_id: compacted.id } : task
            if (linkedTask !== task) yield* sessions.updatePart(linkedTask)
            const held = visible ? history.filter((msg) => !visible.has(msg.info.id)) : []
            const interrupted = last && profileOf(last)
            const override = rule.turnEnd && interrupted ? held.filter(isExplicitInput)
              .sort((left, right) => compareMessageTime(left.info, right.info))
              .find((msg) => !sameProfile(msg.info, interrupted)) : undefined
            // What no step has read is answered behind the summary, also in a run that finds the request of a killed one.
            const unread = last || (!inflight && !task.auto) ? unreadAfter(history, last) : []
            // Once a person ended the turn, that goes without a continuation, which would take the ended work up again.
            // Input that cannot move behind the summary still needs one to be answered.
            const over = (stopped || owed?.ended === true) && !owed?.resume && !unreadContinuation
            const ended = over && unread.every(isRequeueable)
            const profileDeferred = new Set(held.flatMap((msg) => !rule.turnEnd || (override && compareMessageTime(msg.info, override.info) >= 0)
              ? [msg.info.id] : []))
            // A request left pending, as by an abort or a revert, is older than what a person typed since: that waits
            // for the summary and follows the continuation instead of being summarized with the work it changes.
            const request = !inflight && task.auto ? history.find((msg) => msg.info.id === task.messageID)?.info : undefined
            if (request) for (const msg of history) {
              if (isExplicitInput(msg) && compareMessageTime(msg.info, request) > 0) profileDeferred.add(msg.info.id)
            }
            for (const msg of meanwhile ?? []) if (isQueuedInput(msg)) profileDeferred.add(msg.info.id)
            if (inflight || task.auto) for (const msg of unread) {
              if (ended || isQueuedInput(msg)) profileDeferred.add(msg.info.id)
            } else if (!stopped && !(last && MessageV2.isCanceled(last))) {
              // At rest, a killed engine can have left a prompt it never read, which still needs a turn after the summary. A
              // note asked for none, so on its own it is summarized, and what waited when a person stopped the session does
              // not come back through a /compact. A row from before the mark may be a note.
              const waiting = unread.findIndex((msg) => isQueuedInput(msg) && msg.info.noReply === false)
              if (waiting >= 0) for (const msg of unread.slice(waiting)) {
                if (isQueuedInput(msg)) profileDeferred.add(msg.info.id)
              }
            }
            // Nor is a prompt behind a continuation nothing has read history yet, also when a killed engine left both.
            if (unreadContinuation) for (const msg of history) {
              if (isQueuedInput(msg) && compareMessageTime(msg.info, unreadContinuation) > 0) profileDeferred.add(msg.info.id)
            }
            // The provider refused the step itself, so there is nothing left to go on with. A linked turn compacts a
            // step refused as too large without replaying it: that compaction is needed whatever a person sent meanwhile,
            // and its failing ends the turn too.
            const refused = latestWork(msgs).assistant
            const rejected = !!compacted && task.auto && !!refused && !refused.finish && !refused.error
            const readBefore = new Set(run.seen)
            const result = yield* compaction.process({
              storeFirst: (store) => storeFirst(sessionID, run, store),
              messages: withoutForeignReasoning(rule.turnEnd || visible ? history : msgs, model),
              settled: marked.filter((msg) => !filtered.includes(msg)),
              profileDeferred,
              claimQueued: claimQueued(run),
              onContinuation: (part) => { run.continuation = part },
              onMoved,
              onReplayed,
              onFinished: (mark) => {
                if (mark) run.finished.push(mark)
                else run.elsewhere = true
              },
              part: linkedTask,
              sessionID,
              deferQueued: inflight || takesUp !== undefined,
              // What the work ran on: a summary since then may have run on another model, and a pause or a restart
              // leaves it to a new run.
              turn: inflight || task.auto || resume ? unreadContinuation ?? interrupted : undefined,
              asked: unreadContinuation ?? (last && !last.error && !stopped && history.some((msg) => msg.info.id === last.id && hasOutstandingTurn(msg))
                ? userOf(history, last) : undefined),
              resume: resume || meanwhile !== undefined,
              needed: task.overflow === true || rejected,
              ended,
              answersOnly: over,
              // A command or an approved action's outcome cannot move behind the summary. A turn that has one to answer
              // goes on at once, and the canceled work with it, as nothing else would have it answered.
              owes: meanwhile?.every(isQueuedInput) ? owed?.owner : undefined,
              linked: compacted !== undefined,
              route: compacted ?? chosen,
            })
            yield* compactionDebug({
              event: "compaction_task_end",
              sessionID,
              step,
              payload: {
                result,
              },
            })
            if (result === "superseded") {
              const ended = yield* turnElsewhere(sessionID, task.messageID)
              if (ended === "gone") {
                run.elsewhere = false
                tookBack = true
                compactAgain = undefined
                continue
              }
              // The other engine's summary took them. What it left for this one's callers is told apart from here on.
              for (const id of run.summarizing) {
                run.seen.add(id)
                readBefore.add(id)
              }
              run.summarizing.clear()
              if (ended) yield* leaveRead(sessionID, run, ended, compacted !== undefined)
              else for (const id of [...run.seen]) if (!readBefore.has(id)) run.seen.delete(id)
              // Without an answer to wait for, this run's own summary has the error that says why.
              answeredElsewhere = ended ?? Option.getOrUndefined(yield* sessions.findMessage(sessionID, ({ info }) =>
                info.role === "assistant" && info.summary === true && info.parentID === task.messageID && !!info.error).pipe(Effect.orDie))
              break
            }
            // The pause ended the tries, and the top of the loop stops for it. The request runs again once the session does.
            if (result === "paused") continue
            if (result !== "continue") {
              // A failed compaction changes nothing, so the turn it cut into goes on without it: ending the turn here
              // left 11 prompts of ses_d6467fdc0ffeY32nimoecUgT9m unanswered on 2026-12-21. At rest, a manual one is over
              // unless a prompt waits behind it, and an automatic one unless its turn was unfinished or its step was refused.
              if (!inflight && !cut && !task.overflow && !rejected && !(task.auto ? leftUnfinished(msgs) : promptWaits(msgs))) break
              // The provider refused the step itself and nothing made room for it: the turn and what waits behind it stay
              // for the unpause, which takes the request up again.
              if ((task.overflow || rejected) && result === "failed") {
                const held = yield* pause({
                  sessionID, source: { kind: "api", client: "compaction" }, reason: SessionPause.COMPACTION_PARK_REASON,
                })
                if (session.parentID) childHandoff = (yield* waitForUnpause(sessionID, held.pause, cutTurn)) ?? childHandoff
                continue
              }
              // Stored, so a run that an unpause or a restart starts goes on without it too.
              const attempt = yield* sessions
                .findMessage(sessionID, ({ info }) =>
                  info.role === "assistant" && info.summary === true && info.parentID === task.messageID)
                .pipe(Effect.orDie)
              if (Option.isNone(attempt) || attempt.value.info.role !== "assistant" || !attempt.value.info.error) break
              if (!attempt.value.info.finish) yield* sessions.updateMessage({ ...attempt.value.info, finish: "error" })
              if (!task.overflow && !rejected) {
                if (lastCounted && !lastCounted.summary) compactAgain = yield* againAfter(msgs, lastCounted, model)
                continue
              }
              if (!refused) break
              const error = tooLarge(history, refused.parentID, "compacting it failed")
              yield* events.publish(Session.Event.Error, { sessionID, error })
              yield* endWithError(refused.parentID, error)
            } else compactAgain = undefined
            continue
          }

          const promptOrigin = MessageV2.storedPromptOrigin(lastUser)
          let overflowDecision = false
          if (lastCounted && lastCounted.summary !== true) {
            const cfg = yield* config.get()
            const usableBudget = usable({
              cfg,
              model,
              outputTokenMax: flags.outputTokenMax,
            })
            if (!readFailure) {
              readFailure = true
              const failed = compactAgain ? undefined : failedCompaction(unwithdrawn)
              // By the model that would write the summary now. The request's own can be an older one: an automatic
              // compaction runs on what the session has switched to since.
              const writer = (yield* agents.get("compaction")).model ?? { providerID: model.providerID, modelID: model.id }
              if (failed && sameRoute(failed.model, writer))
                compactAgain = yield* againAfter(failed.messages, failed.counted, model)
            }
            overflowDecision =
              (yield* compaction.isOverflow({ tokens: lastCounted.tokens, model })) &&
              mayCompact(lastCounted.tokens, { providerID: model.providerID, modelID: model.id })
            // A switched session would be paused for it, though its steps still fit.
            const summary = sticky ? undefined : yield* compaction.outgrown({ messages: msgs, model, sizes })
            const grown = !!summary &&
              (!compactAgain || !sameRoute(compactAgain.model, { providerID: model.providerID, modelID: model.id }) ||
                summary.bytes >= compactAgain.bytes)
            const summaryDecision = grown && summary.due
            const omittedDecision = grown && cfg.compaction?.auto !== false && lostHistory(msgs, lastCounted, { providerID: model.providerID, modelID: model.id })
            yield* compactionDebug({
              event: "overflow_check",
              sessionID,
              step,
              payload: {
                lastFinishedID: lastCounted.id,
                lastFinishedSummary: false,
                lastFinishedHasError: !!lastCounted.error,
                modelID: model.id,
                providerID: model.providerID,
                modelContextLimit: model.limit.context,
                modelInputLimit: model.limit.input ?? null,
                modelOutputLimit: model.limit.output,
                outputTokenMax: flags.outputTokenMax ?? null,
                compactionReserved: cfg.compaction?.reserved ?? null,
                compactionAuto: cfg.compaction?.auto ?? null,
                usableBudget,
                tokenCount: tokenCount(lastCounted.tokens),
                tokenInput: lastCounted.tokens.input,
                tokenOutput: lastCounted.tokens.output,
                tokenReasoning: lastCounted.tokens.reasoning,
                tokenCacheRead: lastCounted.tokens.cache.read,
                tokenCacheWrite: lastCounted.tokens.cache.write,
                summaryBytes: summary?.bytes ?? null,
                summaryLimit: summary && Number.isFinite(summary.limit) ? summary.limit : null,
                summaryDecision,
                historyOmitted: lastCounted.historyOmitted ?? null,
                omittedDecision,
                overflowDecision,
              },
            })
            // The estimate behind it is a careful one, so this says how early it was.
            if (summaryDecision && !overflowDecision)
              yield* Effect.logInfo("compacting for the size of the summary's request", {
                "session.id": sessionID,
                bytes: summary?.bytes,
                limit: summary?.limit,
                tokens: tokenCount(lastCounted.tokens),
                usable: usableBudget,
              })
            overflowDecision ||= summaryDecision || omittedDecision
          }

          if (!handoff && lastCounted && lastCounted.summary !== true && overflowDecision) {
            yield* compactionDebug({
              event: "compaction_create_auto",
              sessionID,
              step,
              payload: {
                reason: "overflow",
                parentUserID: lastUser.id,
                agent: lastUser.agent,
                modelID: lastUser.model.modelID,
                providerID: lastUser.model.providerID,
              },
            })
            if (sticky?.early && !returning) {
              goHome()
              continue
            }
            if (sticky && returning) {
              yield* returnFirst
              continue
            }
            if (sticky) {
              yield* pause({
                sessionID,
                source: { kind: "api", client: "auto-switch" },
                reason: SessionPause.switchParkReason("the switched history will not fit without compaction, which is not qualified"),
              })
              break
            }
            yield* compaction.create({
              sessionID,
              agent: lastUser.agent,
              model: lastUser.model,
              auto: true,
              created: nextTime(),
              continuationMessageID: linked?.id ?? (promptOrigin ? lastUser.id : undefined),
            })
            continue
          }

          const selectedAgent = yield* agents.get(effectiveRoute.agent)
          if (!selectedAgent && sticky?.early && !returning) {
            goHome()
            continue
          }
          if (!selectedAgent) {
            const available = (yield* agents.list()).filter((a) => !a.hidden).map((a) => a.name)
            const hint = available.length ? ` Available agents: ${available.join(", ")}` : ""
            const error = new NamedError.Unknown({ message: `Agent not found: "${effectiveRoute.agent}".${hint}` })
            yield* events.publish(Session.Event.Error, { sessionID, error: error.toObject() })
            throw error
          }
          const switchingAgent = effectiveRoute.agent !== preferredRoute.agent
          const originalAgent = switchingAgent ? yield* agents.get(preferredRoute.agent) : selectedAgent
          const waitAfterSourceDrift = (receipt: ParkedChildResubmission.Receipt) => Effect.gen(function* () {
            yield* ParkedChildRecovery.reconcile({ sessionID, changedSource: receipt, current: () => runs.get(sessionID) === run && !handoffSent },
              { sessions, pauses, answerStranded }).pipe(Effect.provideService(Database.Service, database), Effect.orDie)
            const paused = yield* pauses.get(sessionID)
            if (!ParkedChildRecovery.isRecovery(paused) || paused?.error?.retryMessageID !== receipt.messageID)
              return yield* Effect.die(new AdmissionRejected({ message: "Could not re-park a changed linked source" }))
            const next = yield* waitForUnpause(sessionID, paused, false)
            if (!next && !(yield* pauses.get(sessionID))) return yield* Effect.die(new AdmissionRejected({ message: "The recovery pause cleared without an exact resubmission" }))
            return next
          })
          // Only the model reads them in this order. A compaction cuts the history as it is stored, so it has to choose the
          // cut in that order too, or a prompt between the two places is in neither the summary nor what follows it.
          const ordered = MessageV2.withoutReplacedCompactions(placeWhereRead(answerAfterTurn(msgs)))
          const stepMessages = msgs.some(({ info }) => info.role === "user" && info.resubmittedFrom) ?
            yield* ParkedChildResubmission.modelHistory({ sessionID, messages: ordered, handoff }).pipe(
              Effect.map(Option.some), Effect.catchTag("ParkedChildSourceChanged", () => Effect.succeed(Option.none())),
              Effect.provideService(Database.Service, database), Effect.orDie,
            ) : Option.some(ordered)
          if (Option.isNone(stepMessages)) {
            if (!handoff || handoffSent) return yield* Effect.die(new AdmissionRejected({ message: "A linked source changed after dispatch" }))
            childHandoff = yield* waitAfterSourceDrift(handoff)
            step = 0
            continue
          }

          const runAttempt = Effect.fnUntraced(function* (input: {
            readonly model: Provider.Model
            readonly agent: typeof selectedAgent
            readonly route: AutoSwitchSchema.Route
            readonly projectHistory: boolean
            readonly beforeDispatch?: () => Effect.Effect<boolean>
            readonly replacement?: boolean
            readonly preferredReturn?: boolean
            readonly elsewhere?: boolean
          }) {
            const model = input.model
            const sourceAgent = originalAgent ?? selectedAgent
            const agent = input.agent
            const isLastStep = step - brokenSteps >= Math.min(agent.steps ?? Infinity, sourceAgent.steps ?? Infinity)
            const msgs = yield* SessionReminders.apply({
              messages:
                input.projectHistory || plannedAlternate ? structuredClone(stepMessages.value) : stepMessages.value,
              agent,
              session,
            }).pipe(
              Effect.provideService(RuntimeFlags.Service, flags),
              Effect.provideService(FSUtil.Service, fsys),
              Effect.provideService(Session.Service, sessions),
            )
            const user = input.projectHistory
              ? {
                  ...structuredClone(lastUser),
                  agent: agent.name,
                  model: {
                    providerID: model.providerID,
                    modelID: model.id,
                    variant: input.route.variant ?? undefined,
                  },
                }
              : preferredRoute.agent === lastUser.agent
                ? lastUser
                : { ...lastUser, agent: preferredRoute.agent }
            const switched = !AutoSwitch.same(input.route, preferredRoute)
            const routeContext = switched
              ? { version: 1 as const, preferred: preferredRoute, effective: input.route }
              : undefined
            const msg: SessionV1.Assistant = {
              id: MessageID.ascending(),
              parentID: lastUser.id,
              role: "assistant",
              mode: agent.name,
              agent: agent.name,
              variant: user.model.variant,
              path: { cwd: ctx.directory, root: ctx.worktree },
              cost: 0,
              tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
              modelID: model.id,
              providerID: model.providerID,
              time: { created: nextTime() },
              sessionID,
            }
            yield* storeFirst(sessionID, run, sessions.createMessage(msg))
            run.continuation = undefined
            for (const start of starting) if (start.sessionID === sessionID) start.stepped = true

            const finalizeInterruptedAssistant = Effect.gen(function* () {
              if (msg.time.completed) return
              if (!msg.error) {
                msg.error = MessageV2.fromError(new DOMException("Aborted", "AbortError"), {
                  providerID: msg.providerID,
                  aborted: true,
                  abort: yield* SessionAbort.metadata,
                })
                msg.ended ??= yield* SessionAbort.endedBy
              }
              msg.time.completed = Math.max(Date.now(), msg.time.created)
              yield* sessions.updateMessage(msg)
            })

            let failed: { readonly decision: StepFailure.Answer; readonly refusal?: SessionPause.Refusal } | undefined
            const handle = yield* processor
              .create({
                assistantMessage: msg,
                sessionID,
                model,
                failures: waitedOut.get(sessionID) === lastUser.id ? SessionRetry.RETRY_MAX_RETRIES : failures,
                takeFailure: ({ error, toolCalled }) => decideFailure({ error, toolCalled, route: input.route }).pipe(
                  Effect.map((decision) => {
                    failed = decision && {
                      decision,
                      ...(decision.kind === "wait" && { refusal: StepFailure.refusal(error, decision.reason) }),
                    }
                    return failed !== undefined
                  }),
                ),
              })
              .pipe(Effect.onInterrupt(() => finalizeInterruptedAssistant))

            let sourceRequestChanged = false
            let projectionReason: AutoSwitchTranscript.BlockReason | undefined
            const outcome = yield* Effect.gen(function* () {
              const lastUserMsg = msgs.findLast((m) => m.info.role === "user")
              const bypassAgentCheck = lastUserMsg?.parts.some((p) => p.type === "agent") ?? false
              const promptOps = yield* ops(sessionID)

              const tools = yield* SessionTools.resolve({
                agent,
                session,
                model,
                processor: handle,
                bypassAgentCheck,
                messages: msgs,
                promptOps,
                background: backgroundHost(session),
                autoSwitch: routeContext,
                // Whether the agent changes too or only its model: away, the session does what its own agent may do outright.
                sourcePermission: switched ? sourceAgent.permission : undefined,
              }).pipe(
                Effect.provideService(Plugin.Service, plugin),
                Effect.provideService(Permission.Service, permission),
                Effect.provideService(ToolRegistry.Service, registry),
                Effect.provideService(MCP.Service, mcp),
                Effect.provideService(Truncate.Service, truncate),
                Effect.provideService(RuntimeFlags.Service, flags),
                Effect.provideService(Config.Service, config),
                Busy.track("prompt.tools"),
              )

              // A call the model asks for once the session is paused is recorded with its input and not started.
              const bridge = yield* EffectBridge.make()
              for (const item of Object.values(tools)) {
                const execute = item.execute
                if (!execute) continue
                item.execute = (args, options) =>
                  bridge
                    .promise(pauses.get(sessionID))
                    .then((paused) => (paused ? SessionPause.deferredResult(Date.now(), !!routeContext) : execute(args, options)))
              }

              if (lastUser.format?.type === "json_schema") {
                tools["StructuredOutput"] = createStructuredOutputTool({
                  schema: lastUser.format.schema,
                  onSuccess(output) {
                    structured = output
                  },
                })
              }

              if (step === 1 && !input.replacement && !handoff)
                yield* summary
                  .summarize({ sessionID, messageID: lastUser.id })
                  .pipe(Effect.ignore, (work) => OwnerQuiescence.fork(work, scope))

              const attemptMessages = input.projectHistory ? structuredClone(msgs) : msgs
              const beforeTransform =
                !switched && plannedAlternate ? routeHistory(attemptMessages) : undefined
              yield* plugin.trigger(
                "experimental.chat.messages.transform",
                routeContext ? { autoSwitch: routeContext } : {},
                { messages: attemptMessages },
              )
              sourceRequestChanged =
                beforeTransform !== undefined && beforeTransform !== routeHistory(attemptMessages)
              // Engine-owned and after the comparison above, so that guard still sees only plugin edits, and the
              // preferred and alternate attempts get the same request.
              const recovered = RecoveryPointerProjection.project(attemptMessages)
              projectionReason = input.projectHistory
                ? AutoSwitchTranscript.cannotCross({ messages: recovered, model })
                : undefined
              if (projectionReason) {
                yield* Effect.logInfo("auto-switch history blocked", { sessionID, reason: projectionReason })
                return "blocked" as const
              }
              const requestMessages = input.projectHistory
                ? AutoSwitchTranscript.withoutForeignReasoning(recovered, model)
                : withoutForeignReasoning(recovered, model)

              // An interrupted/aborted assistant turn (no finish reason, or an
              // error) can survive as the trailing history message and get
              // re-dispatched with no new user turn. That makes the request end
              // on an assistant message, which claude-opus-4.x and gpt-5.x-codex
              // reject as an unsupported prefill (HTTP 400). Drop that tail so
              // the request ends on the preceding user/tool content. What ends
              // on the results of its tools stays: the model must know what is
              // already done. Several such steps can follow each other, and so
              // can notices, which are never sent.
              const settled = requestMessages.findLastIndex((message) =>
                message.info.role === "user" ? !MessageV2.isNotice(message) : !MessageV2.brokeOff(message)) + 1
              const convert = Effect.gen(function* () {
                const converted = yield* MessageV2.toModelMessagesEffect(requestMessages, model)
                if (settled === requestMessages.length || converted.at(-1)?.role !== "assistant") return converted
                const before = yield* MessageV2.toModelMessagesEffect(requestMessages.slice(0, settled), model)
                const end = converted.findLastIndex((message) => message.role !== "assistant") + 1
                return converted.slice(0, Math.max(before.length, end))
              })

              const [skills, env, instructions, mcpInstructions, modelMsgs] = yield* Effect.all([
                sys.skills(agent).pipe(Busy.track("prompt.system", { detail: "skills" })),
                sys.environment(model).pipe(Busy.track("prompt.system", { detail: "environment" })),
                instruction.system().pipe(Effect.orDie, Busy.track("prompt.system", { detail: "instructions" })),
                sys.mcp(agent, session.permission).pipe(Busy.track("prompt.system", { detail: "mcp" })),
                convert.pipe(
                  Busy.track("prompt.messages", {
                    detail: `${requestMessages.length} messages · ${requestMessages.reduce((sum, msg) => sum + msg.parts.length, 0)} parts`,
                  }),
                ),
              ]).pipe(Busy.track("prompt.build"))
              const system = [
                ...env,
                ...instructions,
                ...(mcpInstructions ? [mcpInstructions] : []),
                ...(skills ? [skills] : []),
              ]
              const format = lastUser.format ?? { type: "text" as const }
              if (format.type === "json_schema") system.push(STRUCTURED_OUTPUT_SYSTEM_PROMPT)
              const released = releasing.get(sessionID)
              if (released) {
                releasing.delete(sessionID)
                yield* events.publish(SessionPause.Event.Released, { sessionID, held: released })
              }
              const observeTail = format.type !== "json_schema" && !isLastStep &&
                (yield* plugin.list()).some((hooks) => hooks["experimental.chat.request.tail"])
              const tail = observeTail ? modelMsgs.at(-1) : undefined
              const resultIDs = tail?.role === "tool" ? new Set(tail.content.flatMap((part) =>
                part.type === "tool-result" ? [part.toolCallId] : [],
              )) : undefined
              const priorWave = resultIDs?.size ? requestMessages.findLast(({ info, parts }) =>
                info.role === "assistant" && info.parentID === lastUser.id &&
                parts.some((part) => part.type === "tool" && resultIDs.has(part.callID)),
              ) : undefined
              const toolCallCount = priorWave?.parts.filter((part) => part.type === "tool" &&
                resultIDs?.has(part.callID) && (part.state.status === "completed" || part.state.status === "error")).length ?? 0
              const wave = priorWave && toolCallCount ? {
                messageID: priorWave.info.id,
                toolCallCount,
                hasPublicText: priorWave.parts.some((part) =>
                  part.type === "text" && !part.ignored && !part.synthetic && !!part.text.trim()),
              } : undefined
              const tailBudgetMs = 40
              const tailStarted = observeTail ? performance.now() : 0
              const tailText = !observeTail ? undefined : yield* plugin.trigger("experimental.chat.request.tail", {
                sessionID,
                parentSessionID: session.parentID,
                agent: agent.name,
                model: { providerID: model.providerID, modelID: model.id },
                turnID: lastUser.id,
                wave,
              }, {} as { text?: string }).pipe(
                // Snapshot the primitive only. The plugin never holds a reference to the model request.
                Effect.map(({ text }) => typeof text === "string" && text.length <= 1024 ? text.trim() : undefined),
                Effect.timeoutOrElse({ duration: tailBudgetMs, orElse: () => Effect.succeed(undefined) }),
                Effect.catchCauseIf((cause) => !Cause.hasInterrupts(cause), () => Effect.succeed(undefined)),
              )
              const reminder = wave && tailText && performance.now() - tailStarted < tailBudgetMs
                ? /^\[vibeterm\](?:\s|$)/.test(tailText) ? tailText : `[vibeterm] ${tailText}`
                : undefined
              const result = yield* handle.process({
                user,
                agent,
                permission: session.permission,
                sessionID,
                parentSessionID: session.parentID,
                meridianPurpose: session.parentID ? "subagent" : "chat",
                promptOrigin,
                system,
                messages: [
                  ...modelMsgs,
                  ...(isLastStep ? [{ role: "assistant" as const, content: MAX_STEPS_PROMPT }] : []),
                ],
                tools,
                model,
                toolChoice: format.type === "json_schema" ? "required" : undefined,
                requestTail: reminder,
                beforeDispatch: input.beforeDispatch,
                autoSwitch: routeContext,
                preferredReturn: input.preferredReturn ? true : undefined,
                replayHistory: AutoSwitchTranscript.claudeMissesStep(requestMessages, model),
                withoutManualThinking: (hasSwitched || input.projectHistory) && AutoSwitchTranscript.continuesForeignCalls(requestMessages, model),
                retries: input.replacement || input.preferredReturn || (handoff && !handoffSent) ? 0 : undefined,
                validateRequest: input.projectHistory
                  ? (request) =>
                      Effect.gen(function* () {
                        const assessed = yield* Effect.promise(() => AutoSwitchTranscript.checkBudget(request))
                        if (assessed.kind === "fits") return true
                        projectionReason = assessed.reason
                        yield* Effect.logInfo("auto-switch request blocked", { sessionID, reason: assessed.reason })
                        return false
                      })
                  : undefined,
              }, {
                elsewhere: input.elsewhere || input.replacement,
                away: input.projectHistory,
                // The linked input was sent with this step. Its tool ran, so the turn goes on from there.
                goesOnAfterTool: !!handoff,
              })
              if (handle.dispatchBlocked) return "blocked" as const
              if (handle.unavailable) return "unavailable" as const

              const finishReadPrompts = () => {
                const previousEnd = requestMessages.findLastIndex((message) =>
                  message.info.role === "assistant" && !message.info.summary &&
                  !message.info.error && !hasOutstandingTurn(message))
                return sessions.finishPromptMoves(sessionID, new Set(requestMessages.slice(previousEnd + 1).flatMap(
                  (message) => message.info.role === "user" && !MessageV2.isNotice(message) ? [message.info.id] : [],
                )))
              }

              // The answer is complete, whatever became of the stream after it.
              if (structured !== undefined) {
                handle.message.structured = structured
                handle.message.finish = handle.message.finish ?? "stop"
                yield* sessions.updateMessage(handle.message)
                yield* finishReadPrompts()
                return "break" as const
              }
              if (handle.refusal || failed?.refusal) return "park" as const
              if (failed) return "reroute" as const

              if (handle.message.finish && !handle.message.error) overflows.clear()
              const finished = handle.message.finish && !["tool-calls", "unknown"].includes(handle.message.finish)
              if (finished && !handle.message.error) {
                // Surface any content-filter finish (e.g. Anthropic stop_reason:
                // refusal) as an error. These turns may have produced no visible
                // output at all — previously the session went idle silently — or
                // partial text that was cut off by the provider's filter.
                if (handle.message.finish === "content-filter") {
                  handle.message.error = new SessionV1.ContentFilterError({
                    message: "The response was blocked by the provider's content filter",
                  }).toObject()
                  yield* sessions.updateMessage(handle.message)
                  yield* finishReadPrompts()
                  if (!input.replacement)
                    yield* events.publish(Session.Event.Error, { sessionID, error: handle.message.error })
                  return "break" as const
                }
                if (format.type === "json_schema") {
                  handle.message.error = new SessionV1.StructuredOutputError({
                    message: "Model did not produce structured output",
                    retries: 0,
                  }).toObject()
                  yield* sessions.updateMessage(handle.message)
                  yield* finishReadPrompts()
                  return "break" as const
                }
              }
              if (finished && !handle.retry && !handle.toolCalled && handle.message.time.completed && !handle.message.error)
                yield* finishReadPrompts()

              if (result === "stop") {
                // The rejection ended the turn, so what a pause held back of the same step has nothing to go on with.
                if (handle.message.ended === "reject") {
                  const { parts } = yield* MessageV2.get({ sessionID, messageID: handle.message.id }).pipe(
                    Effect.provideService(Database.Service, database),
                    Effect.orDie,
                  )
                  yield* neverRun(parts.filter(isDeferredToolPart), REJECTED_STEP, Date.now())
                }
                return "break" as const
              }
              if (result === "compact") {
                if (input.elsewhere) return "full" as const
                if (input.projectHistory) {
                  // Whether the turn can go on from a finished step is checked before the next one.
                  if (handle.message.finish) return "continue" as const
                  yield* pause({
                    sessionID,
                    source: { kind: "api", client: "auto-switch" },
                    reason: SessionPause.switchParkReason("the history is too large for it, and it is only compacted on the session's own provider"),
                  })
                  return "break" as const
                }
                if (handle.message.finish && !mayCompact(handle.message.tokens, handle.message)) return "continue" as const
                // A linked input the provider rejected as too large before any of its steps finished fails here,
                // handoff or not: the overflow replay after a summary would resend it with no parts of its own. Once
                // a step finished, the turn compacts without that replay and goes on, as an ordinary turn does.
                const linkedOverflow = !handle.message.finish && !!lastUser.resubmittedFrom
                if (linkedOverflow && !history.some(({ info }) => info.role === "assistant" && info.parentID === lastUser.id &&
                    info.id !== handle.message.id && !info.error && !!info.finish)) {
                  handle.message.error = new SessionV1.ContextOverflowError({
                    message: "This resubmitted input was not answered: the model rejected the conversation as too large. " +
                      "Relaunch the subagent on a model with a larger context.",
                  }).toObject()
                  yield* sessions.updateMessage(handle.message)
                  yield* events.publish(Session.Event.Error, { sessionID, error: handle.message.error })
                  return "break" as const
                }
                // A handoff whose step finished was delivered: its receipt settles and the turn compacts and goes on.
                if (handoff) {
                  if (!(yield* settleHandoff(sessionID, handoff, run)))
                    return yield* Effect.die(new AdmissionRejected({ message: "Parked child handoff changed while its step ran" }))
                  childHandoff = undefined
                }
                if (!handle.message.finish) {
                  // Work that goes on after a compaction does so under a continuation, which counts on from its prompt.
                  const prompt = handle.message.parentID
                  const continued = refusedLast !== undefined &&
                    history.some((msg) => msg.info.id === prompt && !!continuationPart(msg)) ? overflows.get(refusedLast) : undefined
                  const times = (overflows.get(prompt) ?? continued ?? 0) + 1
                  overflows.set(prompt, times)
                  refusedLast = prompt
                  if (times > 2) {
                    overflows.clear()
                    handle.message.error = tooLarge(history, prompt, "compacting it twice did not help")
                    handle.message.finish = "error"
                    yield* sessions.updateMessage(handle.message)
                    yield* events.publish(Session.Event.Error, { sessionID, error: handle.message.error })
                    return "continue" as const
                  }
                }
                yield* compactionDebug({
                  event: "assistant_result_compact",
                  sessionID,
                  step,
                  payload: {
                    messageID: handle.message.id,
                    finish: handle.message.finish ?? null,
                    hasError: !!handle.message.error,
                    inferredOverflow: !handle.message.finish,
                  },
                })
                yield* compaction.create({
                  sessionID,
                  agent: lastUser.agent,
                  model: user.model,
                  auto: true,
                  created: nextTime(),
                  overflow: !handle.message.finish && !linkedOverflow,
                  continuationMessageID: linked?.id ?? (promptOrigin ? lastUser.id : undefined),
                })
              }
              return "continue" as const
            }).pipe(
              Effect.ensuring(instruction.clear(handle.message.id)),
              Effect.onInterrupt(() => finalizeInterruptedAssistant),
            )
            const decision = failed?.decision
            return {
              outcome, handle, sourceRequestChanged, projectionReason, decision,
              refusal: handle.refusal ?? failed?.refusal,
              resumeAt: decision?.kind === "wait" ? decision.until : undefined,
            }
          })

          if (switchState) AutoSwitch.clearBlocked(sessionID)
          const stickyAtDispatch = sticky
          let sourceChangedAtClaim = false
          // A retry of the same request finds the revision the recorded early move left behind.
          let expectedRevision = switchState?.revision
          const releasedPrompt = released ?? run.nextInput
          run.nextInput = undefined
          if (released && releasedInput.get(sessionID) === released) {
            releasedInput.delete(sessionID)
            activeRelease = undefined
          }
          const { outcome, handle, sourceRequestChanged, projectionReason, decision, refusal, resumeAt } = yield* runAttempt({
            agent: selectedAgent,
            model,
            route: effectiveRoute,
            // Back on its own route, the session is an ordinary one again.
            projectHistory: !!sticky && !returning,
            preferredReturn: !!returning,
            elsewhere: !!sticky?.early && !returning,
            beforeDispatch: handoff && !handoffSent ? () => ParkedChildResubmission.transition({
              sessions, sessionID, receipt: handoff, to: "claimed",
              current: () => runs.get(sessionID) === run && childHandoff === handoff && !handoffSent && input?.selected(handoff.messageID) === true,
            }).pipe(
              Effect.provideService(Database.Service, database),
               Effect.map((claim) => {
                 sourceChangedAtClaim = claim === "source-changed"
                 if (claim === "claimed") handoffSent = true
                 return claim === "claimed"
               }),
              Effect.catch(() => Effect.succeed(false)),
            ) : returning ? recordReturn : stickyAtDispatch
              ? () =>
                  Effect.gen(function* () {
                    if (!(yield* latestInputIsCurrent())) return false
                    if (
                      !originalAgent ||
                      !(yield* AutoSwitch.authorizeAgent({
                        sessionID,
                        source: preferredRoute,
                          target: stickyAtDispatch.target,
                        sourceAgent: originalAgent,
                        targetAgent: selectedAgent,
                        plugin,
                      }))
                    )
                      return false
                    const fresh = yield* inspectSwitch()
                    if (
                      fresh?.revision !== expectedRevision ||
                      fresh?.policy?.policyRevision !== switchState?.policy?.policyRevision
                    )
                      return false
                    if (leaving && !earlySide) {
                      // Asked once more right before the first request there: a figure, a pick or a rule may have changed.
                      const early = fresh && (yield* AutoSwitch.earlyMove(fresh, "leave", earlyFacts()))
                      if (!fresh || !early) return false
                      const validUntil = Math.min(leaving.validUntil, early.validUntil)
                      if (!(yield* AutoSwitch.save(sessions, fresh, {
                        episode: leaving.episode,
                        valid: () => latestInputIsCurrent().pipe(Effect.map((valid) => valid && Date.now() <= validUntil)),
                      }))) return false
                      expectedRevision = fresh.revision + 1
                    }
                    if (stickyAtDispatch.early) wasThereEarly(stickyAtDispatch)
                    AutoSwitch.markServing(stickyAtDispatch)
                    return true
                  }).pipe(Effect.tap((goes) => Effect.sync(() => { withdrawn = !goes })))
              : undefined,
          }).pipe(Effect.ensuring(Effect.sync(() => AutoSwitch.stopServing(sessionID))))
          if (outcome !== "park") waitedOut.delete(sessionID)
          if (returning && outcome === "blocked") {
            yield* sessions.removeMessage({ sessionID, messageID: handle.message.id })
            declinedReturn = true
            step--
            continue
          }
          if (returning || leaving) {
            switchState = yield* inspectSwitch()
            episode = switchState?.episode
          }
          if (returning) sticky = undefined
          if (sticky) yield* AutoSwitch.finishBoundary(sessions, sticky, lastUser.promptOptions)
          if (handoff && outcome === "blocked") {
            if (sourceChangedAtClaim) {
              childHandoff = yield* waitAfterSourceDrift(handoff)
              step = 0
              continue
            }
            yield* sessions.removeMessage({ sessionID, messageID: handle.message.id })
            return yield* Effect.die(new AdmissionRejected({ message: "Parked child handoff could not dispatch the selected route" }))
          }
          if (outcome === "blocked") {
            if (switchState) AutoSwitch.noteBlocked(sessionID, switchState.revision, "route-ineligible")
            yield* sessions.removeMessage({ sessionID, messageID: handle.message.id })
            if (sticky?.early) {
              goHome()
              continue
            }
            if (sticky && (yield* latestInputIsCurrent())) {
              const current = yield* inspectSwitch()
              if (
                current?.revision !== switchState?.revision ||
                current?.policy?.policyRevision !== switchState?.policy?.policyRevision
              )
                continue
            }
            // An unpause with a selection came in while the request was put together, and the turn goes on as it says.
            if (run.resume) continue
            if (!(yield* pauses.get(sessionID))) {
              yield* pause({
                sessionID,
                source: { kind: "api", client: "auto-switch" },
                reason: SessionPause.switchParkReason(projectionReason ?? "the selected route could not safely keep the current step"),
              })
            }
            break
          }
          if (outcome === "unavailable") {
            yield* sessions.removeMessage({ sessionID, messageID: handle.message.id })
            goHome()
            continue
          }
          if (outcome === "full" || outcome === "break") {
            // The history does not fit there, or no longer. A step that ran is kept, and its turn goes on at home, which
            // can compact; one that was refused goes again there, unless it already did something.
            const refusedForSize = SessionV1.ContextOverflowError.isInstance(handle.message.error)
            const ran = !!handle.message.finish && !refusedForSize
            if (sticky?.early && (outcome === "full" || refusedForSize) && (ran || !(handle.hasEffects || handle.toolCalled))) {
              if (!ran) yield* sessions.removeMessage({ sessionID, messageID: handle.message.id })
              goHome(ran)
              continue
            }
            if (handoff) {
              if (handle.message.time.completed) yield* settleHandoff(sessionID, handoff, run)
              handoffResult = yield* MessageV2.get({ sessionID, messageID: handle.message.id }).pipe(
                Effect.provideService(Database.Service, database), Effect.orDie,
              )
            }
            break
          }
          failures = handle.retry?.attempt ?? 0
          if (handle.retry) {
            brokenSteps++
            yield* waitForRetry(sessionID, handle.retry)
            continue
          }
          if (outcome === "reroute" && decision?.kind === "reroute") {
            yield* processor.settle(sessionID)
            if (handle.toolCalled) brokenSteps++
            else {
              for (const start of starting) if (start.sessionID === sessionID) start.stepped = false
              yield* sessions.removeMessage({ sessionID, messageID: handle.message.id })
              step--
            }
            yield* reroute(decision)
            continue
          }
          if (!refusal) reroutes = 0
          if (outcome === "park" && refusal) {
            // The plugin was asked last and said to wait: no other side, and no second request to prove anything.
            const waitsOut = refusal.code === SessionPause.STEP_FAILED_CODE
            const newer = handoff || linked ? undefined : yield* promptOnAnotherRoute(sessionID, lastUser)
            if (newer) {
              yield* dropRefused({
                sessionID,
                messageID: handle.message.id,
                refusal,
                toolCalled: handle.toolCalled,
                prompt: newer,
              })
              // The refused turn ends here; holding prompts for its end would hide the one to answer.
              run.nextInput = newer.id
              continue
            }
            const resume = run?.resume
            if (
              resume?.eligible.has(lastUser.id) &&
              !sameRoute(resume.selection.model, lastUser.model) &&
              (yield* Deferred.await(resume.committed)) &&
              run?.resume === resume
            ) {
              yield* dropRefused({
                sessionID,
                messageID: handle.message.id,
                refusal,
                toolCalled: handle.toolCalled,
                prompt: { ...lastUser, ...resume.selection },
              })
              run.nextInput = lastUser.id
              continue
            }
            if (!waitsOut && sticky?.early && !handle.hasEffects && !handle.toolCalled && !sourceRequestChanged && (yield* latestInputIsCurrent())) {
              yield* sessions.removeMessage({ sessionID, messageID: handle.message.id })
              goHome()
              continue
            }
            const backThere = earlySide !== undefined && earlySide !== preferredProvider
            // The request that used up the last account is refused without proof, because an account did take it. Sent
            // again, it is refused before any account sees it, which proves enough to switch. A pin gets no proof.
            if (
              !waitsOut && plannedAlternate && !sticky && !backThere && askedForProof !== step &&
              !handle.routeRefusal && !handle.tierRefusedBeforeInference &&
              !handle.hasEffects && !handle.toolCalled && !sourceRequestChanged &&
              (!episode || episode.turnID < lastUser.id) &&
              (yield* latestInputIsCurrent()) && !(yield* homePinned())
            ) {
              askedForProof = step
              yield* Effect.logInfo("auto-switch asks again for a proven refusal", { sessionID, step, incident: refusal.incident_id })
              yield* sessions.removeMessage({ sessionID, messageID: handle.message.id })
              run.nextInput = releasedPrompt
              step--
              continue
            }
            let blockedReason: AutoSwitch.BlockedReason = handle.hasEffects || sourceRequestChanged
              ? "unsafe-step"
              : !handle.routeRefusal && !handle.tierRefusedBeforeInference ? "stale-evidence" : episode?.turnID === lastUser.id || sticky || backThere ? "attempted" : "route-ineligible"
            let alternateProjectionReason: AutoSwitchTranscript.BlockReason | undefined
            let fencePredicate: AutoSwitch.FencePredicate | undefined
            const sourceEffort = preferredProvider && MeridianRouting.requestEffort({ provider: preferredProvider, model, variant: preferredRoute.variant })
            const exactSource = model.id === model.api.id && sourceEffort !== undefined && (
              handle.tierRefusedBeforeInference && AutoSwitch.same(preferredRoute, effectiveRoute) ||
              handle.routeRefusal?.type === preferredProvider && handle.routeRefusal?.wireModel === model.api.id &&
                handle.routeRefusal?.variant === sourceEffort.effort
            )
            let gate = !exactSource ? "source-wire" : !plannedAlternate ? "policy-candidate" : "source-admission"
            if (
              !waitsOut &&
              !sticky &&
              !backThere &&
              !sourceRequestChanged &&
              exactSource &&
              switchState?.policy?.enabled &&
              AutoSwitch.same(switchState.source, preferredRoute) &&
              (!episode || episode.turnID < lastUser.id) &&
              (yield* latestInputIsCurrent())
            ) {
              gate = "target-catalog-or-agent"
              for (const candidate of switchState.policy.alternates) {
              const alternate = yield* alternateFor(candidate, selectedAgent)
              if (alternate) {
                const { route, targetAgent, target, targetProvider } = alternate
                gate = "target-availability"
                const plainClaude = target.providerID === "anthropic"
                const probeSession = plainClaude
                  ? Option.getOrUndefined(yield* sessions.get(sessionID).pipe(Effect.option))
                  : switchState.session
                if (!probeSession) break
                const preservation = CybersecPreservation.stored(probeSession)
                const freshUntil = yield* MeridianRouting.probeAgain({
                  provider: targetProvider,
                  model: target,
                  configuredBase: (yield* provider.getProvider(target.providerID)).options.baseURL,
                  variant: route.variant,
                  cybersecPreservation: preservation.preference,
                })
                if (freshUntil === undefined) blockedReason = "stale-evidence"
                if (freshUntil !== undefined) {
                  gate = "target-request-fence"
                  const claim: AutoSwitchSchema.Episode = {
                    sessionId: sessionID,
                    source: preferredRoute,
                    target: route,
                    turnID: lastUser.id,
                    step,
                    state: "claimed",
                    returnPending: false,
                    at: Date.now(),
                    returnCooldown: episode?.autoReturnedTurnID === lastUser.id,
                  }
                  let claimed = false
                  const refuse = (predicate: AutoSwitch.FencePredicate) => {
                    fencePredicate = predicate
                    return false
                  }
                  const attempt = yield* runAttempt({
                    agent: targetAgent,
                    model: target,
                    route,
                    projectHistory: true,
                    replacement: true,
                    beforeDispatch: () =>
                      Effect.gen(function* () {
                        if (!(yield* latestInputIsCurrent())) return refuse("latest-input-before-authorization")
                        if (
                          !(yield* AutoSwitch.authorizeAgent({
                            sessionID,
                            source: preferredRoute,
                            target: route,
                            sourceAgent: selectedAgent,
                            targetAgent,
                            plugin,
                          }))
                        )
                          return refuse("agent-authorization")
                        const current = yield* inspectSwitch()
                        if (!current) return refuse("owner-or-session-unavailable")
                        if (current.revision !== switchState.revision) return refuse("current-revision")
                        if (current.policy?.policyRevision !== switchState.policy?.policyRevision) return refuse("policy-revision")
                        if (plainClaude && CybersecPreservation.stored(current.session).revision !== preservation.revision)
                          return refuse("preservation-revision")
                        if (!current.policy?.enabled) return refuse("policy-disabled")
                        if (!current.policy.alternates.some((item) => AutoSwitch.sameCandidate(item, route)))
                          return refuse("route-removed")
                        if (!(yield* latestInputIsCurrent())) return refuse("latest-input-before-claim")
                        const saved = yield* AutoSwitch.save(sessions, current, {
                          episode: claim,
                          valid: () =>
                            latestInputIsCurrent().pipe(Effect.map((valid) => {
                              if (!valid) return refuse("latest-input-at-claim")
                              return Date.now() <= freshUntil || refuse("readiness-expired-at-claim")
                            })),
                        })
                        if (saved) {
                          claimed = true
                          mayLeaveEarly = false
                          AutoSwitch.markServing(claim)
                        } else {
                          fencePredicate ??= "claim-state-or-revision"
                        }
                        return saved
                      }),
                  }).pipe(Effect.ensuring(Effect.sync(() => AutoSwitch.stopServing(sessionID))))
                  if (!claimed || attempt.outcome === "blocked") {
                    alternateProjectionReason = attempt.projectionReason
                    blockedReason = Date.now() > freshUntil ? "stale-evidence" : "route-ineligible"
                    fencePredicate ??= alternateProjectionReason ? "history-or-request-projection" : "dispatch-guard"
                    yield* sessions.removeMessage({ sessionID, messageID: attempt.handle.message.id })
                    break
                  } else if (
                    SessionV1.ContextOverflowError.isInstance(attempt.handle.message.error) && !attempt.handle.hasEffects
                  ) {
                    // Nothing was done away, so the session waits at home for its account, as if it had not switched.
                    alternateProjectionReason = "context-budget"
                    blockedReason = "route-ineligible"
                    yield* sessions.removeMessage({ sessionID, messageID: attempt.handle.message.id })
                    yield* AutoSwitch.settle(sessions, claim, "returned", lastUser.promptOptions)
                    break
                  } else if (attempt.outcome === "unavailable") {
                    // The first request there is sent only once. The step goes on there as any other, with its retries.
                    yield* sessions.removeMessage({ sessionID, messageID: attempt.handle.message.id })
                    yield* sessions.removeMessage({ sessionID, messageID: handle.message.id })
                    yield* AutoSwitch.settle(sessions, claim, "active", lastUser.promptOptions)
                    run.nextInput = releasedPrompt
                    step--
                    continue turnLoop
                  } else {
                    yield* sessions.removeMessage({ sessionID, messageID: handle.message.id })
                    yield* AutoSwitch.settle(
                      sessions,
                      claim,
                      attempt.refusal || attempt.handle.message.error ? "failed" : "active",
                      lastUser.promptOptions,
                    )
                    if (attempt.refusal) {
                      childHandoff = yield* park({
                        session,
                        messageID: attempt.handle.message.id,
                        parentID: attempt.handle.message.parentID,
                        refusal: attempt.refusal,
                        resumeAt: attempt.resumeAt,
                        route,
                        linkedMessageID: linked?.id,
                        // Text alone is asked for again; what a tool did stays.
                        preserveAttempt: attempt.refusal.code === SessionPause.STEP_FAILED_CODE
                          ? attempt.handle.toolCalled : attempt.handle.hasEffects,
                        toolCalled: attempt.handle.toolCalled,
                        cutTurn: cutTurn || attempt.handle.toolCalled,
                      })
                      if (childHandoff) {
                        handoffSent = false
                        step = 0
                      }
                      if (session.parentID) run.nextInput = lastUser.id
                    }
                    if (attempt.outcome === "break") break turnLoop
                    continue turnLoop
                  }
                }
              }
              }
            }
            const newerBeforePark = switchState?.policy?.enabled && !linked ? yield* promptOnAnotherRoute(sessionID, lastUser) : undefined
            if (newerBeforePark && !handle.hasEffects) {
              yield* dropRefused({
                sessionID,
                messageID: handle.message.id,
                refusal,
                toolCalled: handle.toolCalled,
                prompt: newerBeforePark,
              })
              run.nextInput = newerBeforePark.id
              continue
            }
            if (switchState?.policy?.enabled && (yield* pauses.get(sessionID)) && !handle.hasEffects) {
              yield* sessions.removeMessage({ sessionID, messageID: handle.message.id })
              continue
            }
            if (handle.refusal && switchState?.policy?.enabled && (plannedAlternate || handle.routeRefusal || handle.tierRefusedBeforeInference)) {
              AutoSwitch.noteBlocked(sessionID, switchState.revision, blockedReason, fencePredicate)
              yield* Effect.logInfo("auto-switch stopped before alternate", {
                sessionID, step, gate, reason: blockedReason, fencePredicate, projectionReason: alternateProjectionReason,
              })
            }
            childHandoff = yield* park({
              session,
              messageID: handle.message.id,
              parentID: handle.message.parentID,
              refusal,
              resumeAt,
              route: effectiveRoute,
              linkedMessageID: linked?.id,
              preserveAttempt: handle.toolCalled ||
                (refusal.code !== SessionPause.STEP_FAILED_CODE && !!switchState?.policy?.enabled && handle.hasEffects),
              toolCalled: handle.toolCalled,
              firstStepWithoutEffects:
                step === 1 && !ranDeferredTools && !sourceRequestChanged &&
                handle.message.parentID === lastUser.id && (!!handle.routeRefusal || handle.tierRefusedBeforeInference),
              blockedReason: alternateProjectionReason,
              cutTurn: cutTurn || handle.toolCalled,
            })
            if (childHandoff) {
              handoffSent = false
              step = 0
            }
            if (session.parentID) run.nextInput = lastUser.id
          }
          continue
        }
        Busy.exit(stepSpan)

        yield* input?.advance() ?? Effect.void
        yield* leaveSelection()
        run.drained = true
        // A turn that ended on its own while a pause was pending leaves the session paused, with nothing cut. The
        // pause is read after the snapshots settle, so one taken while they ran is marked too.
        yield* settleForPause(sessionID)
        // Set before the read: a pause written before this is seen by it, one written after is stored as paused.
        run.pauseRead = true
        const pending = yield* pauses.get(sessionID)
        if (pending?.state === "pending") yield* markPaused(sessionID, pending)
        // The other provider cannot go on, so the next prompt may take the session home, as after a finished turn.
        if (pending?.source?.kind === "api" && pending.source.client === "auto-switch") {
          AutoSwitch.noteCleanEnd(sessionID)
          // The delay after a return that failed is over with the next turn, also when that one paused.
          const current = answering ? yield* AutoSwitch.inspect(sessions, sessionID) : undefined
          if (current?.episode?.returnCooldown && current.episode.turnID !== answering)
            yield* AutoSwitch.save(sessions, current, { episode: { ...current.episode, returnCooldown: false } })
        }
        yield* processor.settle(sessionID)
        yield* compaction.prune({ sessionID }).pipe(Effect.ignore, (work) => OwnerQuiescence.fork(work, scope))
        const result = handoffResult ?? answeredElsewhere ?? (yield* lastAssistant(sessionID))
        // The other engine runs what waited behind its turn. This run's callers keep the answer when a later input starts one.
        if (answeredElsewhere) input?.finishBeforeRerun(false)
        else if (handoffResult || (carriesLinked && result.info.role === "assistant" && (result.info.error || !hasOutstandingTurn(result)))) {
          const last = result.info.role === "assistant" && !result.info.error && result.info.ended !== "cancel" ? result.info : undefined
          const history = !pending && last ? (yield* MessageV2.filterCompactedEffect(sessionID).pipe(
            Effect.provideService(Database.Service, database))).filter(({ info }) => !run.withdrawn.has(info.id)) : []
          const prompted = history.some((msg) => msg.info.role === "user" && msg.info.noReply !== true && !MessageV2.isNotice(msg) &&
            !isLoopTask(msg) && !MessageV2.answered(history, msg.info.id))
          // Commands and /compacts stored during the last step run now, as they do behind an ordinary turn's last step. After a
          // rejected tool they wait for a run of their own there too, and a compaction the turn asked for waits for the next.
          const tasks = last?.ended ? [] : MessageV2.latest(history).tasks.filter((task) => task.type === "subtask" || !task.auto)
          // Only now: until the run is over, the old ID of a moved input counts as read, so that nobody unqueues it.
          const unread = [...run.seen, ...run.summarizing].filter((id) => !wasRead(id))
          for (const id of [...unread, ...tasks.map(({ messageID }) => messageID)]) {
            run.seen.delete(id)
            run.summarizing.delete(id)
          }
          input?.finishBeforeRerun(prompted || tasks.length > 0)
        }
        if (!pending && result.info.role === "assistant" && result.info.finish === "stop" && !result.info.error) {
          const parent = yield* MessageV2.get({ sessionID, messageID: result.info.parentID }).pipe(
            Effect.provideService(Database.Service, database),
            Effect.option,
          )
          const info = Option.getOrUndefined(parent)?.info
          const finished = yield* AutoSwitch.inspect(sessions, sessionID, info?.role === "user" ? info.promptOptions : undefined)
          if (finished?.episode?.state === "active" || finished?.episode?.state === "failed") {
            // A clean answer from there also says that a first one that failed no longer counts.
            const failed = finished.episode.state === "failed"
            if ((finished.episode.returnCooldown || failed) && finished.episode.turnID !== result.info.parentID &&
              finished.episode.target.providerID === result.info.providerID && finished.episode.target.modelID === result.info.modelID) {
              yield* AutoSwitch.save(sessions, finished, { episode: { ...finished.episode, state: "active", returnCooldown: false } })
            }
            AutoSwitch.noteCleanEnd(sessionID)
          }
        }
        return yield* turnResult(sessionID, result)
      },
    )

    const loop = Effect.fn("SessionPrompt.loop")(function* (input: LoopInput, start: Starting) {
      yield* sessions.requireExecutionHome(input.sessionID)
      // A caller that stored its own input first needs it answered like a prompt.
      const newest = yield* sessions.findMessage(input.sessionID, (msg) => msg.info.role === "user").pipe(Effect.orDie)
      return yield* drive(input.sessionID, Option.isSome(newest) ? newest.value.info.id : undefined, undefined, false, start)
    })

    const compact = Effect.fn("SessionPrompt.compact")(function* <E>(
      sessionID: SessionID,
      start: Starting,
      request: (stopped: () => boolean) => Effect.Effect<MessageID | undefined, E>,
    ) {
      // The terminal sends a Stop only for a session that shows as busy, and storing a request reads the whole session.
      if ((yield* status.get(sessionID)).type === "idle") yield* status.set(sessionID, { type: "busy" })
      const messageID = yield* request(() => start.stopped)
      if (!messageID) return
      // A Stop that came as the request was being stored can have looked for it too early. Left as it is, the next prompt
      // would run it.
      if (start.stopped) {
        const parts = yield* MessageV2.parts(messageID).pipe(Effect.provideService(Database.Service, database))
        const asked = parts.some((part) => part.type === "compaction" && !part.auto)
        if (asked && !parts.some((part) => part.type === "text" && part.metadata?.compaction_canceled !== undefined))
          yield* sessions.updatePart(canceledPart({ sessionID, messageID, resume: false, ended: false }))
      }
      yield* drive(sessionID, messageID, undefined, false, start)
    })

    /*
     * Runs the session's loop for a prompt stored as `messageID`, or joins the run already going. A joined run may
     * already have read history for the last time: its turn ended, and it is only finishing its snapshots. Unless
     * one of its reads picked the prompt up (or the prompt was unqueued), the run goes again as it ends and
     * answers it. `again` replaces that check, for a caller that knows the joined run has to go again.
     *
     * A Stop can mark `start` before its run exists. That run then ends before it records or reads anything, and takes
     * the mark off: a prompt sent after the Stop may have joined it, and the same work runs again to answer that one.
     *
     * A run that waited for an aborted one to end can lose its prompts meanwhile (unqueued). It ends the same way: going on,
     * it would find the aborted turn as the newest one and start it again. `asked` names those prompts for a caller that
     * runs for several.
     */
    const drive = Effect.fnUntraced(function* (
      sessionID: SessionID,
      messageID?: MessageID,
      again?: () => boolean,
      executionRecorded = false,
      start?: Pick<Starting, "stopped" | "undone">,
      asked: readonly MessageID[] = messageID ? [messageID] : [],
      onRequest = false,
    ) {
      // A dead engine's open receipt is settled first, also for a start a Stop ended: returned early, nobody would settle
      // it. It never takes a live child's: a run, a held loop or a released input this engine still hands over is current.
      yield* reconcileChild(sessionID)
      if (start?.stopped || start?.undone) return yield* lastAssistant(sessionID)
      const unanswered = again ?? (messageID ? unread(sessionID, messageID) : undefined)
      let checked = false
      let passes = 0
      return yield* state.ensureRunning(
        sessionID,
        lastAssistant(sessionID),
        // Any pass but the first is for a caller that joined, whatever became of what this start was for.
        tracked(sessionID, (run) => Effect.suspend(() => passes === 1 && start?.undone
          ? Effect.flatMap(Runner.CurrentInput, (input) => {
              input?.finishBeforeRerun(false)
              return lastAssistant(sessionID)
            })
          : marksStored(sessionID).pipe(
              Effect.andThen(onRequest ? requestsMet(sessionID) : Effect.succeed(false)),
              Effect.flatMap((met) => (met ? lastAssistant(sessionID) : runLoop(sessionID, run))),
            )).pipe(
          Effect.provideService(AutoSwitch.Providers, provider),
          Busy.track("session.turn", { session: sessionID, root: true }),
        )),
        unanswered && (() => !start?.stopped && !start?.undone && unanswered()),
        executionRecorded,
        () => {
          passes++
          if (start?.stopped) {
            start.stopped = false
            return true
          }
          if (checked || !asked.length || !asked.every((id) => withdrawn(sessionID).has(id))) return false
          checked = true
          return true
        },
        // Stopped while it still waits to be recorded, which can take minutes: `tracked` has not begun by then.
        Effect.flatMap(SessionAbort.Current, (abort) =>
          abort?.canceled ? storeCanceled(sessionID, abort.canceled, undefined) : Effect.void),
      )
    })

    // Whether another turn answered every requested note before the run for them began, and nothing but notes waits
    // since. That run would start a turn on those notes, which nobody asked one for.
    const requestsMet = Effect.fnUntraced(function* (sessionID: SessionID) {
      const history = yield* MessageV2.filterCompactedEffect(sessionID).pipe(
        Effect.provideService(Database.Service, database),
        Effect.orDie,
      )
      if (![...(requested.get(sessionID) ?? [])].every(({ messageID }) =>
        withdrawn(sessionID).has(messageID) || MessageV2.isRead(history, messageID))) return false
      const turn = turnAt(history)
      return turn.finished || turn.leavesNotes
    })

    // Asked when the joined run ends. One that still waited to begin when the prompt joined it, behind a shell or to be
    // recorded, is known only by then. Going again without need is not free: a step that failed would be sent again.
    const unread = (sessionID: SessionID, messageID: MessageID) => () => {
      const ended = latestRun.get(sessionID)
      return !ended || (!ended.seen.has(messageID) && !ended.summarizing.has(messageID) && !ended.withdrawn.has(messageID))
    }

    const receiptApprovedAction: Interface["receiptApprovedAction"] = Effect.fn("SessionPrompt.receiptApprovedAction")(
      function* (receipt: ApprovedActionReceipt) {
        const input = ApprovedActionReceiptPart.canonical(receipt)
        if (!input) return ApprovedActionReceiptPart.refuse("invalid-binding")
        return yield* live.guard(
          input.sessionID,
          DatabaseTransaction.batch(
            db,
            ApprovedActionReceiptPart.lookup(input).pipe(Effect.provideService(Database.Service, database)),
          ).pipe(Effect.orDie),
        )
      },
    )

    const settleApprovedAction: Interface["settleApprovedAction"] = Effect.fn("SessionPrompt.settleApprovedAction")(
      function* (receipt: ApprovedActionReceipt) {
        const input = ApprovedActionReceiptPart.canonical(receipt)
        if (!input) return ApprovedActionReceiptPart.refuse("invalid-binding")
        const { sessionID, messageID } = input
        const settled = yield* live.guard(
          sessionID,
          DatabaseTransaction.batch(
            db,
            Effect.gen(function* () {
              const prior = yield* ApprovedActionReceiptPart.lookup(input)
              if (prior.kind !== "missing") return { result: prior, wake: undefined }
              const session = yield* sessions.requireExecutionHome(sessionID).pipe(
                Effect.catchDefect((error) => NotFoundError.isInstance(error) ? Effect.void : Effect.die(error)),
              )
              if (!session) return { result: ApprovedActionReceiptPart.refuse("session-not-found"), wake: undefined }
              if (session.time.archived !== undefined)
                return { result: ApprovedActionReceiptPart.refuse("archived"), wake: undefined }
              const writable = yield* MessageHistoryState.assertWritable(session).pipe(Effect.option)
              if (session.revert || Option.isNone(writable))
                return { result: ApprovedActionReceiptPart.refuse("armed-revert"), wake: undefined }

              const info = yield* sessions.createMessage({
                id: messageID,
                sessionID,
                role: "user",
                agent: session.agent ?? (yield* agents.defaultInfo()).name,
                model: yield* currentModel(sessionID),
                time: { created: yield* MessageV2.arrivalTime(sessionID) },
              })
              const partID = PartID.ascending()
              const part = yield* sessions.updatePart({ ...input.part, id: partID, sessionID, messageID })
              // Nothing lifts a final recovery pause, so a result held there is never read and nobody hears of it. The
              // action has already run: its outcome stays in the child, answered at once with the pause's reason.
              const pause = yield* pauses.get(sessionID)
              if (pause && ParkedChildRecovery.isFinal(pause)) {
                yield* errorReply({ sessionID, parentID: messageID, agent: info.agent, model: info.model,
                  error: new NamedError.Unknown({ message: pause.reason ?? "Relaunch the subagent." }).toObject(),
                  created: MessageV2.timeAfter(info.time.created) })
                return { result: { kind: "stored", messageID, partID } as const, wake: undefined }
              }
              const message = { info, parts: [part] }
              const held = yield* hold(sessionID, message)
              return { result: { kind: "stored", messageID, partID } as const, wake: held ? undefined : message }
            }).pipe(Effect.provideService(Database.Service, database)),
          ),
        ).pipe(Effect.catch((error) => MachineProvenance.isExecutionError(error)
          ? Effect.succeed({ result: ApprovedActionReceiptPart.refuse("stale-owner"), wake: undefined })
          : Effect.die(error)))

        if (settled.wake) {
          announceArrival(settled.wake, false)
          yield* OwnerQuiescence.fork(
            announced(sessionID, (start) => drive(sessionID, messageID, undefined, false, start)).pipe(Effect.interruptible),
            scope,
            // Before anybody can send a Stop for it.
            true,
          )
        }
        return settled.result
      },
      Effect.uninterruptible,
    )

    const shell = Effect.fn("SessionPrompt.shell")(function* (input: ShellInput, start: Starting) {
      if (input.messageID) {
        yield* assertReferencedHistoryWritable({ sessionID: input.sessionID, messageIDs: [input.messageID] })
        yield* rejectReceiptOverwrite(input.messageID)
      }
      const session = yield* sessions.requireExecutionHome(input.sessionID)
      yield* SessionArchive.check(session, input)
      const ready = yield* Latch.make()
      return yield* state.startShell(input.sessionID, lastAssistant(input.sessionID), shellImpl(input, ready, start), ready).pipe(
        Effect.catchDefect((error) => error instanceof MachineProvenance.ExecutionHomeChangedAfterAdmission
          ? Effect.fail(error)
          : Effect.die(error)),
      )
    })

    const command = Effect.fn("SessionPrompt.command")(function* (input: CommandInput) {
      yield* assertReferencedHistoryWritable({
        sessionID: input.sessionID,
        messageIDs: input.messageID ? [input.messageID] : [],
        parts: input.parts,
      })
      const session = yield* sessions.requireExecutionHome(input.sessionID)
      yield* SessionArchive.check(session, input)
      yield* Effect.logInfo("command", {
        "session.id": input.sessionID,
        command: input.command,
        agent: input.agent,
      })
      const cmd = yield* commands.get(input.command)
      if (!cmd) {
        const available = (yield* commands.list()).map((c) => c.name)
        const hint = available.length ? ` Available commands: ${available.join(", ")}` : ""
        const error = new NamedError.Unknown({ message: `Command not found: "${input.command}".${hint}` })
        yield* events.publish(Session.Event.Error, { sessionID: input.sessionID, error: error.toObject() })
        throw error
      }
      const agentName = cmd.agent ?? input.agent

      const raw = input.arguments.match(argsRegex) ?? []
      const args = raw.map((arg) => arg.replace(quoteTrimRegex, ""))
      const templateCommand = yield* OwnerQuiescence.promise(async () => cmd.template)

      const placeholders = templateCommand.match(placeholderRegex) ?? []
      let last = 0
      for (const item of placeholders) {
        const value = Number(item.slice(1))
        if (value > last) last = value
      }

      const withArgs = templateCommand.replaceAll(placeholderRegex, (_, index) => {
        const position = Number(index)
        const argIndex = position - 1
        if (argIndex >= args.length) return ""
        if (position === last) return args.slice(argIndex).join(" ")
        return args[argIndex]
      })
      const usesArgumentsPlaceholder = templateCommand.includes("$ARGUMENTS")
      let template = withArgs.replaceAll("$ARGUMENTS", input.arguments)

      if (placeholders.length === 0 && !usesArgumentsPlaceholder && input.arguments.trim()) {
        template = template + "\n\n" + input.arguments
      }

      const shellMatches = ConfigMarkdown.shell(template)
      if (shellMatches.length > 0) {
        const cfg = yield* config.get()
        const sh = Shell.preferred(cfg.shell)
        const results = yield* commandWork(
          input,
          OwnerQuiescence.promise(() =>
            Promise.all(
              shellMatches.map(async ([, cmd]) => (await Process.text([cmd], { shell: sh, nothrow: true })).text),
            ),
          ),
        )
        let index = 0
        template = template.replace(bashRegex, () => results[index++])
      }
      template = template.trim()

      const taskModel = yield* Effect.gen(function* () {
        if (cmd.model) return Provider.parseModel(cmd.model)
        if (cmd.agent) {
          const cmdAgent = yield* agents.get(cmd.agent)
          if (cmdAgent?.model) return cmdAgent.model
        }
        if (input.model) return Provider.parseModel(input.model)
        return yield* currentModel(input.sessionID)
      })

      yield* getModel(taskModel.providerID, taskModel.modelID, input.sessionID)

      const agent = agentName ? yield* agents.get(agentName) : yield* agents.defaultInfo()
      if (!agent) {
        const available = (yield* agents.list()).filter((a) => !a.hidden).map((a) => a.name)
        const hint = available.length ? ` Available agents: ${available.join(", ")}` : ""
        const error = new NamedError.Unknown({ message: `Agent not found: "${agentName}".${hint}` })
        yield* events.publish(Session.Event.Error, { sessionID: input.sessionID, error: error.toObject() })
        throw error
      }

      // The sender's "default" is for its own agent and model; the ones a command names bring their own variant.
      const ownRoute = agent.name === (input.agent ?? agent.name) &&
        (!input.model || input.model === `${taskModel.providerID}/${taskModel.modelID}`)
      const variant = input.variant === "default" && !ownRoute ? undefined : input.variant

      /**
       * A command that names a TOOL runs it and stops.
       *
       * `registry.all()` rather than `registry.tools(...)`: the filtered list
       * drops tools by model, agent and permission, every one of which gates
       * what the MODEL may reach for. A person who typed the command has
       * already made that decision, and a tool missing from their own menu
       * would be the confusing failure.
       *
       * MCP tools are not in that registry at all - they are merged into the
       * model's tool map later, inside `SessionTools.resolve` - so they are
       * looked up separately from the same `mcp.tools()` that merge reads.
       * Their `execute` calls the server over RPC rather than being a
       * `Tool.Def`, which is why this cannot be a single lookup.
       */
      if (cmd.tool) {
        const toolID = cmd.tool
        const messageID = input.messageID ?? MessageID.ascending()

        /* The tool is resolved BEFORE its arguments are parsed, because the
           parameter names and types are what let a person type `key=value`, or
           a bare value, instead of JSON - and they come from the tool's own
           schema. */
        const def = (yield* registry.all()).find((item) => item.id === toolID)
        const mcpEntry = def ? undefined : (yield* mcp.tools())[toolID]
        let params: Command.ToolParam[] = []
        try {
          params = Command.toolParamsFromJsonSchema(
            def ? ToolJsonSchema.fromTool(def) : (mcpEntry?.def as { inputSchema?: unknown } | undefined)?.inputSchema,
          )
        } catch {
          /* A schema that will not convert costs the friendly forms, not the
             command: `params` stays empty and JSON still works. */
        }

        const parsed = Command.parseToolCommandArguments(input.arguments ?? "", params)
        const args = parsed.ok ? parsed.args : {}
        yield* sessions.requireExecutionHome(input.sessionID).pipe(
          Effect.mapError((error) => shellMatches.length > 0 ? MachineProvenance.afterAdmission(error) : error),
        )
        let executed = false
        const work = Effect.gen(function* () {
          if (!parsed.ok) return `error: ${parsed.error}\n\n${Command.toolCommandUsage(input.command, params)}`
          if (def) {
            executed = true
            return (yield* def.execute(args, {
              sessionID: input.sessionID,
              messageID,
              callID: PartID.ascending(),
              agent: agent.name,
              abort: new AbortController().signal,
              messages: [],
              metadata: () => Effect.void,
              /* The person typed this. Permission gates what the MODEL may
                   reach for, and there is no model on this path - nor any
                   tool-call part for a dialog to attach to. */
              ask: () => Effect.void,
            })).output
          }
          if (!mcpEntry) return `error: no tool named "${toolID}" is available in this session`
          /* `mcp.tools()` hands back `{ def, client, timeout }`, not something
             callable - the same conversion the merge point does is what makes
             it executable. */
          const exec = McpCatalog.convertTool(mcpEntry.def, mcpEntry.client, mcpEntry.timeout).execute
          if (!exec) return `error: MCP tool "${toolID}" declares no executable form`
          executed = true
          const result = yield* OwnerQuiescence.promise(async () =>
            exec(args, {
              toolCallId: PartID.ascending(),
              messages: [],
              abortSignal: new AbortController().signal,
            }),
          )
          /* An MCP tool answers with a content array rather than a string. */
          const text: string[] = []
          for (const item of result.content) {
            if (item.type === "text") text.push(item.text)
            else if (item.type === "resource" && item.resource.text) text.push(item.resource.text)
            else text.push(`[${item.type} content omitted]`)
          }
          return text.join("\n\n")
        }).pipe(
          /* Every outcome becomes text in the session. A failure that escaped
             here would reach the client as an opaque 500 with the reason
             replaced, which is exactly the shape that made an earlier
             throw-to-skip-the-turn route unshippable. */
          Effect.matchCauseEffect({
            onSuccess: (text: string) => Effect.succeed(text),
            onFailure: (cause) => Effect.succeed(`error: ${Cause.pretty(cause)}`),
          }),
        )
        const output = yield* parsed.ok && (def || mcpEntry)
          ? commandWork(input, work).pipe(
              Effect.mapError((error) => shellMatches.length > 0 && MachineProvenance.isExecutionError(error)
                ? MachineProvenance.afterAdmission(error)
                : error),
            )
          : work

        const result = yield* prompt({
          sessionID: input.sessionID,
          messageID,
          model: taskModel,
          agent: agent.name,
          parts: [
            {
              type: "text" as const,
              text: Command.formatToolCommandResult({ tool: toolID, args, output }),
              ...(parsed.ok && parsed.hidden ? { ignored: true } : {}),
              // A hidden one looks like a notice otherwise: the TUI's undo stops at what a person ran.
              metadata: { tool_command: true },
            },
          ],
          variant,
          noReply: true,
          unarchive: input.unarchive,
        }).pipe(Effect.mapError((error) => (executed || shellMatches.length > 0) && MachineProvenance.isExecutionError(error)
          ? MachineProvenance.afterAdmission(error)
          : error))
        yield* events.publish(Command.Event.Executed, {
          name: input.command,
          sessionID: input.sessionID,
          arguments: input.arguments,
          messageID: result.info.id,
        })
        return result
      }

      const templateParts = yield* resolvePromptParts(template)
      const inputFiles = new Set(
        input.parts?.filter((part) => new URL(part.url).protocol === "file:").map((part) => fileURLToPath(part.url)),
      )
      const uniqueTemplateParts = templateParts.filter(
        (part) => part.type !== "file" || !inputFiles.has(fileURLToPath(part.url)),
      )
      const isSubtask = (agent.mode === "subagent" && cmd.subtask !== false) || cmd.subtask === true
      if (cmd.native && isSubtask) {
        const reason =
          cmd.subtask === true ? "subtask: true" : `agent "${agent.name}" is a subagent, which implies subtask`
        const error = new NamedError.Unknown({
          message: `Command "${input.command}" sets native: true but ${reason}. A native command never reaches the model, so the subtask it describes would never run. Set subtask: false or drop native.`,
        })
        yield* events.publish(Session.Event.Error, { sessionID: input.sessionID, error: error.toObject() })
        throw error
      }
      const parts = isSubtask
        ? [
            {
              type: "subtask" as const,
              agent: agent.name,
              description: cmd.description ?? "",
              command: input.command,
              model: { providerID: taskModel.providerID, modelID: taskModel.modelID },
              prompt: templateParts.find((y) => y.type === "text")?.text ?? "",
            },
          ]
        : [...uniqueTemplateParts, ...(input.parts ?? [])]

      const userAgent = isSubtask ? (input.agent ?? (yield* agents.defaultInfo()).name) : agent.name
      const userModel = isSubtask
        ? input.model
          ? Provider.parseModel(input.model)
          : yield* currentModel(input.sessionID)
        : taskModel

      yield* plugin.trigger(
        "command.execute.before",
        { command: input.command, sessionID: input.sessionID, arguments: input.arguments },
        { parts },
      )

      const result = yield* prompt({
        sessionID: input.sessionID,
        messageID: input.messageID,
        model: userModel,
        agent: userAgent,
        parts,
        variant: isSubtask ? input.variant : variant,
        // A native command is done once its parts are persisted, which is
        // exactly where prompt() stops when noReply is set.
        noReply: cmd.native,
        unpause: input.unpause,
        unarchive: input.unarchive,
      }).pipe(Effect.mapError((error) => shellMatches.length > 0 && MachineProvenance.isExecutionError(error)
        ? MachineProvenance.afterAdmission(error)
        : error))
      yield* events.publish(Command.Event.Executed, {
        name: input.command,
        sessionID: input.sessionID,
        arguments: input.arguments,
        messageID: result.info.id,
      })
      return result
    })

    // A crashed engine left its children's open receipts with no pause, waiter or parent call to settle them.
    const scanFailed = (cause: Cause.Cause<unknown>) =>
      Effect.logWarning("parked child recovery scan failed", { cause: Cause.pretty(cause) })
    yield* recoverParkedChildren().pipe(
      Effect.catchCause(scanFailed),
      (work) => OwnerQuiescence.fork(work, scope, false, true),
      Effect.asVoid,
      Effect.catchCause(scanFailed),
    )

    return Service.of({
      cancel,
      cancelRun,
      exactAbort,
      prompt,
      settleApprovedAction: (input) => OwnerQuiescence.activity(settleApprovedAction(input)),
      receiptApprovedAction,
      loop: (input) => announced(input.sessionID, (start) => withWritableHistory(input.sessionID, loop(input, start))),
      compact: (sessionID, request) =>
        announced(sessionID, (start) => withWritableHistory(sessionID, compact(sessionID, start, request)), { idles: true }),
      shell: (input) => announced(input.sessionID, (start) => withWritableHistory(input.sessionID, shell(input, start)), { shell: true }),
      command: (input) => withWritableHistory(input.sessionID, command(input)),
      resolvePromptParts,
      unqueue: (input) => withWritableHistory(input.sessionID, unqueue(input)),
      sendNow: (sessionID, messageID) =>
        announced(sessionID, (start) => withWritableHistory(sessionID, sendNow(start, sessionID, messageID))),
      answerKept,
      pause: (input) => withWritableHistory(input.sessionID, pause(input)),
      unpause: (input) => withWritableHistory(input.sessionID, unpause(input)),
      resubmitParkedChild,
      recoverParkedChild,
      recoverParkedChildren,
      discard: (input) => withWritableHistory(input.sessionID, discard(input)),
    })
  }),
)

const ModelRef = Schema.Struct({
  providerID: ProviderV2.ID,
  modelID: ModelV2.ID,
})

export const PromptInput = Schema.Struct({
  sessionID: SessionID,
  messageID: Schema.optional(MessageID),
  model: Schema.optional(ModelRef),
  agent: Schema.optional(Schema.String),
  noReply: Schema.optional(Schema.Boolean),
  unarchive: Unarchive,
  unpause: Schema.optional(Schema.Boolean).annotate({
    description:
      "Unpause a paused session before this prompt: its deferred tool calls run first, then the prompt. Without it a prompt to a paused session is stored and held until unpause.",
  }),
  tools: Schema.optional(Schema.Record(Schema.String, Schema.Boolean)).annotate({
    description:
      "@deprecated tools and permissions have been merged, you can set permissions on the session itself now",
  }),
  format: Schema.optional(SessionV1.Format),
  promptOptions: Schema.optionalKey(SessionV1.PromptOptions),
  promptOrigin: Schema.optionalKey(SessionV1.PromptOrigin).pipe(
    Schema.catchDecoding(() => Effect.succeed(Option.none())),
  ),
  system: Schema.optional(Schema.String),
  variant: Schema.optional(Schema.String),
  parts: Schema.Array(
    Schema.Union([
      SessionV1.TextPartInput,
      SessionV1.FilePartInput,
      SessionV1.AgentPartInput,
      SessionV1.SubtaskPartInput,
    ]).annotate({ discriminator: "type" }),
  ),
})
export type PromptInput = Schema.Schema.Type<typeof PromptInput>

export const PauseInput = Schema.Struct({
  sessionID: SessionID,
  source: Schema.optional(SessionPause.Source),
  reason: Schema.optional(Schema.String),
  until: SessionPause.Info.fields.until,
  notice: Schema.optional(
    Schema.String.annotate({
      description: "Text of the user-only notice, used as given. opencode writes one when omitted.",
    }),
  ),
})
export type PauseInput = Schema.Schema.Type<typeof PauseInput>

export const DiscardInput = Schema.Struct({
  sessionID: SessionID,
  ...SessionPause.Expected.fields,
  source: Schema.optional(SessionPause.Source),
  notice: Schema.optional(
    Schema.String.annotate({
      description: "Text of the user-only notice, used as given. opencode writes one when omitted.",
    }),
  ),
})
export type DiscardInput = Schema.Schema.Type<typeof DiscardInput>

export const UnpauseInput = Schema.Struct({
  ...DiscardInput.fields,
  selection: Schema.optional(
    Schema.Struct({ agent: SessionV1.User.fields.agent, model: SessionV1.User.fields.model }).annotate({
      description: "Apply this selection to the existing resuming prompt. An omitted variant selects the default.",
    }),
  ),
})
export type UnpauseInput = Schema.Schema.Type<typeof UnpauseInput>

export const PauseResult = Schema.Struct({
  sessionID: SessionID,
  pause: SessionPause.Info,
  changed: Schema.Boolean,
}).annotate({ identifier: "SessionPauseResult" })
export type PauseResult = Schema.Schema.Type<typeof PauseResult>

export const UnpauseResult = Schema.Struct({
  sessionID: SessionID,
  changed: Schema.Boolean,
  deferred: Schema.Number,
  skipped: Schema.optional(NonNegativeInt).annotate({
    description:
      "How many subagents could not be released and stay paused, for example because the database stayed locked. Another unpause of this session releases them. Absent when there are none.",
  }),
}).annotate({ identifier: "SessionUnpauseResult" })
export type UnpauseResult = Schema.Schema.Type<typeof UnpauseResult>

export const DiscardResult = Schema.Struct({
  sessionID: SessionID,
  discarded: Schema.Number,
}).annotate({ identifier: "SessionDiscardResult" })
export type DiscardResult = Schema.Schema.Type<typeof DiscardResult>

export class LoopInput extends Schema.Class<LoopInput>("SessionPrompt.LoopInput")({
  sessionID: SessionID,
}) {}

export const ShellInput = Schema.Struct({
  sessionID: SessionID,
  messageID: Schema.optional(MessageID),
  agent: Schema.String,
  model: Schema.optional(ModelRef),
  command: Schema.String,
  unarchive: Unarchive,
})
export type ShellInput = Schema.Schema.Type<typeof ShellInput>

export const CommandInput = Schema.Struct({
  messageID: Schema.optional(MessageID),
  sessionID: SessionID,
  agent: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  arguments: Schema.String,
  command: Schema.String,
  variant: Schema.optional(Schema.String),
  unarchive: Unarchive,
  unpause: Schema.optional(Schema.Boolean).annotate({
    description: "Unpause a paused session before the command's prompt, as a prompt's unpause does.",
  }),
  // Inlined (no identifier annotation) to keep the original SDK output — the
  // PromptInput call site below references FilePartInput by ref via the
  // Schema export in message-v2.ts.
  parts: Schema.optional(
    Schema.Array(
      Schema.Union([
        Schema.Struct({
          id: Schema.optional(PartID),
          type: Schema.Literal("file"),
          mime: Schema.String,
          filename: Schema.optional(Schema.String),
          url: Schema.String,
          source: Schema.optional(SessionV1.FilePartSource),
        }),
      ]).annotate({ discriminator: "type" }),
    ),
  ),
})
export type CommandInput = Schema.Schema.Type<typeof CommandInput>

/** @internal Exported for testing */
export function createStructuredOutputTool(input: {
  schema: Record<string, any>
  onSuccess: (output: unknown) => void
}): AITool {
  // Remove $schema property if present (not needed for tool input)
  const { $schema: _, ...toolSchema } = input.schema

  return tool({
    description: STRUCTURED_OUTPUT_DESCRIPTION,
    inputSchema: jsonSchema(toolSchema as JSONSchema7),
    async execute(args) {
      // AI SDK validates args against inputSchema before calling execute()
      input.onSuccess(args)
      return {
        output: "Structured output captured successfully.",
        title: "Structured Output",
        metadata: { valid: true },
      }
    },
    toModelOutput({ output }) {
      return {
        type: "text",
        value: output.output,
      }
    },
  })
}
type ToolOutput = {
  title: string
  metadata: Record<string, any>
  output: string
  attachments?: SessionV1.FilePart[]
}

// The stored result of a deferred call, read the way the processor reads a streamed tool result.
function toolOutput(tool: string, value: unknown): ToolOutput {
  if (isRecord(value) && typeof value.output === "string")
    return {
      title: typeof value.title === "string" ? value.title : tool,
      metadata: isRecord(value.metadata) ? value.metadata : {},
      output: value.output,
      attachments: Array.isArray(value.attachments)
        ? value.attachments.filter((item): item is SessionV1.FilePart => Schema.is(SessionV1.FilePart)(item))
        : undefined,
    }
  return { title: tool, metadata: {}, output: typeof value === "string" ? value : (JSON.stringify(value) ?? "") }
}

const bashRegex = /!`([^`]+)`/g
// Match [Image N] as single token, quoted strings, or non-space sequences
const argsRegex = /(?:\[Image\s+\d+\]|"[^"]*"|'[^']*'|[^\s"']+)/gi
const placeholderRegex = /\$(\d+)/g
const quoteTrimRegex = /^["']|["']$/g

export const node = LayerNode.make({
  service: Service,
  layer: layer,
  deps: [
    SessionStatus.node,
    SessionPause.node,
    Session.node,
    Agent.node,
    Provider.node,
    SessionProcessor.node,
    SessionCompaction.node,
    Plugin.node,
    Command.node,
    Config.node,
    Permission.node,
    FSUtil.node,
    MCP.node,
    LSP.node,
    ToolRegistry.node,
    BackgroundJob.node,
    Truncate.node,
    Image.node,
    CrossSpawnSpawner.node,
    Instruction.node,
    SessionRunState.node,
    SessionRevert.node,
    SessionSummary.node,
    SystemPrompt.node,
    LLM.node,
    EventV2Bridge.node,
    LiveEvents.node,
    RuntimeFlags.node,
    Database.node,
  ],
})

export * as SessionPrompt from "./prompt"
