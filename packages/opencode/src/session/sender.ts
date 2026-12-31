import { LEADING_BLOCK, splitVibetermHead } from "@opencode-ai/core/util/vibeterm-head"
import type { SessionV1 } from "@opencode-ai/core/v1/session"
import { humanDeliveryKind, isAutomatedVtCall } from "@opencode-ai/tui/util/content-class/deliveries"
import { readPartProvenance } from "@opencode-ai/tui/util/vibeterm-provenance"
import { isDerivedInput, isOmoNotice } from "@opencode-ai/core/v1/derived-input"

export type Sender =
  | { readonly kind: "person" | "unknown" }
  /** `body` is the text without the block that says who sent it. */
  | { readonly kind: "machine"; readonly name?: string; readonly body: string }

// Machines deliver these too, but they say what the session is for or repeat what a person wrote.
const KEPT_WHOLE = new Set([
  "vibeterm_spawn_session",
  "vibeterm_compact_session_and_continue",
  "vibeterm_held_prompt",
  "vibeterm_queued_action_outcome",
  "vibeterm secret response",
  "vibeterm_meridian_redelivery",
])
// Anyone can send these from a shell, a person too, so they have to say which session or watch they come from.
const NEEDS_SENDER = new Set(["vibeterm_prompt_session", "vibeterm_notify_session"])
// A notice from before OMO marked them in the part's metadata. It has OMO's marker as the last line, or right before its
// other one. A person who quotes a notice writes something before or behind it.
const OMO_NOTICE = /^(?:<system-reminder>|\[SYSTEM DIRECTIVE)[\s\S]*\n<!--\s*OMO_INTERNAL_INITIATOR\s*-->\s*(?:<!--\s*OMO_INTERNAL_NOREPLY\s*-->\s*)?$/

/**
 * Whether nobody typed this input. A mark has to prove it: what carries none is taken for a person's, such as a prompt of
 * `opencode run` or the web app. Asked while an undo is open, which a person's prompt makes permanent. So it differs from
 * `senderOf`: a delivery that repeats a person's words, or names no session, still comes without anybody at the keyboard.
 */
export function nobodyTyped(parts: readonly SessionV1.Part[]) {
  const typed = parts.filter((part) => part.type !== "text" || (!part.synthetic && !part.ignored))
  // A delivery can carry files. Alone, or beside a text a person wrote, a file is that person's.
  if (typed.length)
    return typed.some((part) => part.type === "text") &&
      typed.every((part) => part.type === "file" || (part.type === "text" && fromMachine(part)))
  return parts.length > 0 && !parts.some((part) => part.type === "text" && fromPerson(part))
}

const deliveryCall = (part: SessionV1.TextPart) => {
  const entries = readPartProvenance(part)?.entries ?? []
  const field = (key: string) =>
    entries.flatMap((entry) => (entry.key === key && entry.value.kind === "scalar" ? [entry.value.value] : [])).at(0)
  return field("call") ?? field("source")
}

const fromPerson = (part: SessionV1.TextPart) => {
  const call = deliveryCall(part)
  return call !== undefined && humanDeliveryKind(call) !== undefined
}

const fromMachine = (part: SessionV1.TextPart) => {
  if (fromPerson(part)) return false
  const call = deliveryCall(part)
  return isDerivedInput([part]) || part.metadata?.omoInternal === true || (call !== undefined && isAutomatedVtCall(call))
}

/**
 * Who wrote a text of a user message. `isMachineInput` answers another question, who chose the message's profile, and so
 * takes everything Vibeterm delivers for a machine's: also a person's answers and what they send from Portal. Here only a
 * delivery whose record still belongs to this text and names a known machine is one. Anything else is unknown.
 */
export function senderOf(part: SessionV1.TextPart): Sender {
  const head = splitVibetermHead(part.text)
  if (!head) {
    if (OMO_NOTICE.test(part.text)) return { kind: "machine", body: part.text }
    // OMO's continuation of a background task. Like the deliveries kept whole, it says what the session is to do.
    return { kind: part.metadata?.omoInternal === true ? "unknown" : "person" }
  }
  if (isOmoNotice(part)) return { kind: "machine", name: /^call: (.+)$/m.exec(head.fields)?.[1], body: head.body }
  const entries = readPartProvenance(part)?.entries ?? []
  const field = (key: string) =>
    entries.flatMap((entry) => (entry.key === key && entry.value.kind === "scalar" ? [entry.value.value] : [])).at(0)
  const call = field("call") ?? field("source")
  if (!call) return { kind: "unknown" }
  if (humanDeliveryKind(call)) return { kind: field("answered_by") === "ai" ? "unknown" : "person" }
  if (!isAutomatedVtCall(call) || KEPT_WHOLE.has(call)) return { kind: "unknown" }
  // A second block is a delivery inside this one, which can be a person's.
  if (LEADING_BLOCK.exec(part.text)?.[0] !== head.head || LEADING_BLOCK.test(head.body)) return { kind: "unknown" }
  const from = field("from_session") ?? field("set_by")
  if (NEEDS_SENDER.has(call) && !field("reason") && !from?.startsWith("ses_")) return { kind: "unknown" }
  if (call === "vibeterm_schedule_prompt" && !/^(ses_|you\b)/.test(from ?? "")) return { kind: "unknown" }
  return { kind: "machine", name: from ? `${call} from ${from}` : call, body: head.body }
}
