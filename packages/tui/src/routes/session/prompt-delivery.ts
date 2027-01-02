import type { AssistantMessage, Message, Part, ToolPart, UserMessage } from "@opencode-ai/sdk/v2"
import { splitVibetermHead } from "@opencode-ai/core/util/vibeterm-head"
import { Locale } from "../../util/locale"
import { recordedModelID } from "../../util/model"

export type PromptDelivery =
  | { state: "queued" | "paused" | "inbox"; wakesAt?: number }
  | { state: "started" | "mid-turn"; step: AssistantMessage }

/** How a delivery that starts no turn by itself gets read: `later` also arms one fallback wake. */
export type InboxWake = "later" | "never"

// The badge words, each in one place so renaming one is a one-line change.
export const DeliveryLabel = { queued: "QUEUED", paused: "PAUSED", inbox: "INBOX" } as const

// opencode-tools `_lib/vibeterm-orchestration/later-wake.ts` LATER_WAKE_DELAY_MS: a wake=later message starts a
// turn this long after it was sent if the session is still idle and has not replied. Later messages arriving while
// that wake is pending share it, so the earliest unread one sets the time.
export const LATER_WAKE_DELAY_MS = 30 * 60_000

// opencode-tools `_lib/session-message` QUEUED_NOTE_DELIVERY, the `delivery:` of a note that starts no turn.
export const QUEUED_NOTE_DELIVERY = "queued without starting a turn"

type Read = { step: AssistantMessage; midTurn: boolean }

/*
 * The step that read each user message, keyed by message ID: undefined for one read at no step that can be named, and
 * absent for one no step has read.
 *
 * A step reads every user message up to the one its assistant message answers, so the first step after a message that
 * answers it or a newer one read it. A finished compaction summary took in every message stored before it, as the
 * server's `MessageV2.answered` has it, but it answered none of them, so their read has no step. One that failed or is
 * still running took in only its compaction request. `gap` is the index unloaded history sits before: a step after
 * the gap whose prompt is not loaded answers one inside it, and a message before the gap was read at an unknown step.
 * The read is mid-turn when the step before had ended on tool calls, so the turn took the message in without ending
 * first, unless the message came in after a compaction that followed that step, or a person had ended the turn there.
 */
function promptReads(messages: readonly Message[], gap?: number) {
  const position = new Map(messages.map((message, index) => [message.id, index]))
  const reads = new Map<string, Read | undefined>()
  let unread: number[] = []
  let step: AssistantMessage | undefined
  let summary = Infinity
  for (const [index, message] of messages.entries()) {
    if (message.role === "user") {
      unread.push(index)
      continue
    }
    const parent = position.get(message.parentID)
    const summarized = message.summary && message.time.completed !== undefined && !message.error
    const reach = summarized ? index : (parent ?? (gap !== undefined && index >= gap ? gap - 1 : index))
    const reading = unread.filter((item) => (message.summary && !summarized ? item === parent : item <= reach))
    if (reading.length) unread = unread.filter((item) => !reading.includes(item))
    for (const item of reading) {
      const midTurn = summary > item && !step?.ended && (step?.finish === "tool-calls" || step?.finish === "unknown")
      const known = (gap === undefined || item >= gap || index < gap) && (!message.summary || item === parent)
      reads.set(messages[item].id, known ? { step: message, midTurn } : undefined)
    }
    if (message.summary) {
      summary = index
      continue
    }
    step = message
    summary = Infinity
  }
  return reads
}

/*
 * The transcript's order: `messages` with every prompt that waited moved to where the conversation took it in. An
 * unread one sits at the bottom, below the steps running without it, and a read one just before the step that read it.
 * Prompts in one place keep their arrival order. It follows from the stored messages alone, so it is the same after a
 * restart. Only what `waits` for a turn moves, and nothing moves across `gap`.
 */
export function transcriptOrder(
  messages: readonly Message[],
  input: { gap?: number; waits: (messageID: string) => boolean },
): readonly Message[] {
  const reads = promptReads(messages, input.gap)
  const groups = new Map<string | undefined, { messages: Message[]; passed: boolean }>()
  const position = new Map(messages.map((message, index) => [message.id, index]))
  const steps = messages.flatMap((message, index) => (message.role === "assistant" ? [index] : []))
  let next = 0
  for (const [index, message] of messages.entries()) {
    while (steps[next] < index) next++
    if (message.role !== "user" || index < (input.gap ?? 0) || !input.waits(message.id)) continue
    const read = reads.get(message.id)
    if (!read && reads.has(message.id)) continue
    const reader = read?.step.id
    const group = groups.get(reader) ?? { messages: [], passed: false }
    group.messages.push(message)
    group.passed ||= next < steps.length && steps[next] < (position.get(reader ?? "") ?? messages.length)
    groups.set(reader, group)
  }
  const moved = [...groups].filter(([, group]) => group.passed)
  if (!moved.length) return messages
  const before = new Map(moved.map(([reader, group]) => [reader, group.messages]))
  const lifted = new Set(moved.flatMap(([, group]) => group.messages))
  return [
    ...messages.flatMap((message) => (lifted.has(message) ? [] : [...(before.get(message.id) ?? []), message])),
    ...(before.get(undefined) ?? []),
  ]
}

/*
 * Where each user message stands with the turn it arrived during, keyed by message ID. One a step has read is
 * "mid-turn" or, when the turn began with it, "started", with that step. Until then:
 * - a delivery that starts no turn by itself is "inbox" whatever the session does, since the next turn reads it; a
 *   wake=later one carries the time its fallback wake starts that turn, unless the session is paused, which holds
 *   that wake too;
 * - any other message is "paused" while the session is paused, since unpause runs it;
 * - otherwise it is "queued" while a turn runs that it waits behind: one whose step was still streaming when it
 *   arrived, or one that kept stepping without it (the server's `queued_prompts: "turn_end"`).
 */
export function promptDeliveries(
  messages: readonly Message[],
  input: { busy: boolean; paused: boolean; gap?: number; inbox: (messageID: string) => InboxWake | undefined },
) {
  const reads = promptReads(messages, input.gap)
  const lastStep = messages.findLastIndex((message) => message.role === "assistant")
  const result = new Map<string, PromptDelivery>()
  let before: AssistantMessage | undefined
  let wakesAt: number | undefined
  for (const [index, message] of messages.entries()) {
    if (message.role === "assistant") {
      before = message
      continue
    }
    if (reads.has(message.id)) {
      const read = reads.get(message.id)
      if (read) result.set(message.id, { state: read.midTurn ? "mid-turn" : "started", step: read.step })
      continue
    }
    const wake = input.inbox(message.id)
    if (wake) {
      if (wake === "later" && !input.paused) wakesAt ??= message.time.created + LATER_WAKE_DELAY_MS
      result.set(message.id, wake === "later" && wakesAt !== undefined ? { state: "inbox", wakesAt } : { state: "inbox" })
      continue
    }
    if (input.paused) {
      result.set(message.id, { state: "paused" })
      continue
    }
    if (input.busy && (index < lastStep || (before && !before.time.completed)))
      result.set(message.id, { state: "queued" })
  }
  return result
}

/** Work the newest step has under way, with when it started: a running tool call, or without one a compaction. */
export type TurnWork = { call?: ToolPart; start: number }

// What holds back the turn's next model request, and with it the prompts that wait for one, longest running first.
export function turnWork(messages: readonly Message[], parts: (messageID: string) => readonly Part[]): TurnWork[] {
  const step = messages.findLast((message) => message.role === "assistant")
  if (!step) return []
  if (step.summary) return step.time.completed !== undefined || step.error ? [] : [{ start: step.time.created }]
  return parts(step.id)
    .flatMap((part) =>
      part.type === "tool" && part.state.status === "running" ? [{ call: part, start: part.state.time.start }] : [],
    )
    .sort((a, b) => a.start - b.start)
}

// A shorter wait is ordinary and needs no explanation.
export const QUEUE_WAIT_SHOWN_AFTER_MS = 5_000

// What a queued prompt's footer says it waits for: the longest running work, and how much more runs beside it.
export function queueWait(
  work: readonly TurnWork[],
  input: { created: number; now: number; name: (call: ToolPart) => string },
) {
  const longest = work[0]
  if (!longest || input.now - input.created < QUEUE_WAIT_SHOWN_AFTER_MS) return
  const more = work.length > 1 ? ` +${work.length - 1}` : ""
  return `waits for ${longest.call ? input.name(longest.call) : "compaction"}, ${Locale.stopwatch(input.now - longest.start)}${more}`
}

// opencode-tools `vibeterm-api/prompt-accepted.ts`: what a person queued for the next turn through vibeterm-api
// (the composer's queue shortcut) is stored as wake=never under one block of exactly these fields, `vibeterm:` only
// from newer producers, then the `---` rule and the person's text exactly as written. A typed delivery may lead with
// one session-profile ticket (opencode-tools `_lib/vibeterm-orchestration/profile-override.ts`, withSessionProfile).
const QUEUED_PROMPT_FIELDS =
  /^(?:profile_override: [a-f0-9-]{36}\n)?call: vibeterm_api_queue_prompt\ndelivery_id: \S+(?:\nvibeterm: .+)?$/

const DELIVERY_SEPARATOR = "\n\n---\n\n"

// What a delivery sent, byte for byte, or undefined when the text has no block or not the fixed separator below it.
export function deliveredBody(text: string, split = splitVibetermHead(text)) {
  if (!split || !text.startsWith(DELIVERY_SEPARATOR, split.head.length)) return
  return text.slice(split.head.length + DELIVERY_SEPARATOR.length)
}

// The person's text of a prompt queued through vibeterm-api, byte for byte, or undefined when the text does not
// start with its exact envelope. The text follows the fixed separator, so blank lines or a `---` it starts with stay.
export function queuedPromptBody(text: string, split = splitVibetermHead(text)) {
  if (!split || !QUEUED_PROMPT_FIELDS.test(split.fields)) return
  if (split.head !== `[vibeterm_metadata]\n${split.fields}\n[/vibeterm_metadata]`) return
  return deliveredBody(text, split)
}

// The wake a Vibeterm delivery asked for, from the `[vibeterm_metadata]` block its text starts with: `wake: later` or
// `wake: never` from vibeterm_prompt_session, the queued-note `delivery:` of vibeterm_notify_session and other
// notes, or a prompt queued through vibeterm-api. Anything else, a typed prompt, a wake=now delivery or a question
// answer, starts or continues a turn.
export function inboxWake(parts: readonly Part[]): InboxWake | undefined {
  const first = parts.find((part) => part.type === "text" && !part.synthetic)
  if (first?.type !== "text") return
  if (queuedPromptBody(first.text) !== undefined) return "never"
  const fields = splitVibetermHead(first.text)?.fields.split("\n")
  if (!fields) return
  if (fields.includes("wake: later")) return "later"
  if (fields.includes("wake: never")) return "never"
  if (fields.some((field) => field.startsWith(`delivery: ${QUEUED_NOTE_DELIVERY}`))) return "never"
}

// The badge a delivery shows, or none once it was read.
export function deliveryBadge(delivery: PromptDelivery, time: (at: number) => string) {
  if ("step" in delivery) return
  if (delivery.state === "inbox" && delivery.wakesAt !== undefined)
    return `${DeliveryLabel.inbox} - wakes ${time(delivery.wakesAt)}`
  return DeliveryLabel[delivery.state]
}

type Profile = { agent: string; providerID: string; modelID: string; variant?: string }

// The profile a prompt asked for and the one the step that read it ran on, when they differ: a turn that kept its own
// model for a prompt sent on another one, or a turn moved to another model. Neither names an unset variant.
export function overruledProfile(
  message: UserMessage,
  step: AssistantMessage,
): { asked: Profile; ran: Profile } | undefined {
  // An unset variant arrives as null.
  const variant = (value: string | null | undefined) => (!value || value === "default" ? undefined : value)
  const { providerID, modelID } = message.model
  const asked = { agent: message.agent, providerID, modelID, variant: variant(message.model.variant) }
  const ran = {
    agent: step.agent,
    providerID: step.providerID,
    modelID: recordedModelID(step),
    variant: variant(step.variant),
  }
  if (
    asked.agent === ran.agent &&
    asked.providerID === ran.providerID &&
    asked.modelID === ran.modelID &&
    asked.variant === ran.variant
  )
    return
  return { asked, ran }
}
