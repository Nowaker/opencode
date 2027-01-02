import type { Message, Part, TextPart, UserMessage } from "@opencode-ai/sdk/v2"
import { isDeliveredNotice, isOmoNotice, isShellInput } from "@opencode-ai/core/v1/derived-input"
import { humanDeliveryKind, isAutomatedVtCall } from "../../util/content-class/deliveries"
import { QUEUED_NOTE_DELIVERY } from "./prompt-delivery"
import { answeredByAI, deliveryField, deliveryOf } from "./transcript-classifier"

// Vibeterm's machine deliveries that ask for work: a prompt another session, a schedule, a trigger or an outside app
// sent. Every other one on its list reports something, or carries a turn on by itself.
const REQUESTS = new Set([
  "vibeterm_prompt_session",
  "vibeterm_notify_session",
  "vibeterm_ask_session",
  "vibeterm_spawn_session",
  "vibeterm_schedule_prompt",
  "vibeterm_callback",
  "vibeterm_compact_session_and_continue",
  "vibeterm_restart_tab",
  "vibeterm_omo_task_resume",
  "vibeterm_system_question_auto_forward",
  "vibeterm hook",
])

/**
 * Whether undo and redo stop at a message: a person sent it, or another session, a schedule or an app did and its turn
 * is the answer to that. They pass over everything else with the turn before it: notices, also one that started a turn,
 * automatic continuations, and what a machine only left to be read. It goes by what is stored about the message, never
 * by its text, which a person can paste. What nothing proves to be a machine's is a person's, so that one undo never
 * takes back two turns somebody asked for.
 */
export function isUndoStep(message: Message, parts: readonly Part[]) {
  if (message.role !== "user") return false
  // A prompt sent again has none, and those of another one have not arrived yet.
  if (parts.length === 0) return true
  if (isShellInput(parts) || parts.some(isCommandOutput)) return true
  // The visible half of OMO's reminder carries no mark of its own.
  if (parts.some((part) => part.type === "text" && part.metadata?.omoParentWake !== undefined)) return false
  return parts.some((part) => {
    if (part.type === "compaction") return !part.auto
    if (part.type === "file" || part.type === "subtask") return true
    return part.type === "text" && !part.synthetic && !part.ignored && !!part.text.trim() && asks(message, part)
  })
}

// What a tool command such as `/tool-bash` left behind. A person ran it, also when they hid its output from the model.
function isCommandOutput(part: Part) {
  return part.type === "text" && part.metadata?.tool_command === true
}

function asks(message: UserMessage, part: TextPart) {
  if (isOmoNotice(part) || isDeliveredNotice(part) || part.metadata?.omoInternal === true) return false
  const delivery = deliveryOf(part)
  // Vibeterm's watcher stores a notice without a record of who sent it.
  if (!delivery) return part.metadata?.kind !== "notification"
  const answer = humanDeliveryKind(delivery.call) === "answer"
  if (!isAutomatedVtCall(delivery.call) && !(answer && answeredByAI(delivery))) return true
  if (!answer && !REQUESTS.has(delivery.call)) return false
  // The word that a watched turn ended comes as the same call as a prompt, with the watch's ID.
  if (deliveryField(delivery, "job_id") !== undefined) return false
  // The server marks whether a message asked for a turn; an older row has only what its sender chose.
  if (message.noReply !== undefined) return !message.noReply
  return !["later", "never"].includes(deliveryField(delivery, "wake") ?? "") &&
    !deliveryField(delivery, "delivery")?.startsWith(QUEUED_NOTE_DELIVERY)
}
