import type { ConfigV1 } from "@opencode-ai/core/v1/config/config"
import type { SessionV1 } from "@opencode-ai/core/v1/session"
import { isRecord } from "@/util/record"
import { ApprovedActionReceiptPart } from "./approved-action-receipt"

export type Profile = Pick<SessionV1.User, "agent" | "model" | "promptOptions">
export type Route = Readonly<{ providerID: string; modelID: string }>

export function sameRoute(left: Route, right: Route) {
  return left.providerID === right.providerID && left.modelID === right.modelID
}

export function sameProfile(left: Profile, right: Profile) {
  return left.agent === right.agent && sameRoute(left.model, right.model) &&
    (left.model.variant ?? "default") === (right.model.variant ?? "default")
}

// When a running turn reads what was sent during it: `queued_prompts` and `queued_prompts_match`.
export type QueueRule = { readonly turnEnd: boolean; readonly match: "model" | "profile" }

export function queueRule(cfg: Pick<ConfigV1.Info, "queued_prompts" | "queued_prompts_match">): QueueRule {
  return { turnEnd: cfg.queued_prompts === "turn_end", match: cfg.queued_prompts_match ?? "model" }
}

/** Whether a turn on `running` reads a prompt that asked for `asked` at its next step. */
export function readsMidTurn(rule: QueueRule, asked: Profile, running: Profile) {
  if (rule.turnEnd) return false
  return rule.match === "model" ? sameRoute(asked.model, running.model) : sameProfile(asked, running)
}

/**
 * Of a person's waiting prompts, oldest first, the one whose profile interrupted work goes on with. Matching by model,
 * that is the newest on the model the work ran on: they went back to it, so the ones before it are read there too.
 */
export function takerOf(rule: QueueRule, prompts: readonly SessionV1.User[], running: Profile | undefined) {
  const byModel = running && !rule.turnEnd && rule.match === "model"
  return (byModel ? prompts.findLast((prompt) => sameRoute(prompt.model, running.model)) : undefined) ?? prompts[0]
}

export function compareMessageTime(left: SessionV1.Info, right: SessionV1.Info) {
  return left.time.created - right.time.created || (left.id < right.id ? -1 : left.id === right.id ? 0 : 1)
}

const INTERNAL_INITIATOR = /<!--\s*OMO_INTERNAL_INITIATOR\s*-->/

type InputPart = { readonly type: string; readonly text?: string; readonly metadata?: Readonly<Record<string, unknown>> }

/*
 * A notice about background work that keeps its facts in a `[vibeterm_metadata]` head and carries no marker in its
 * text. `status:` tells it from the older notices with the same `call:`, which still carry the marker below. A text
 * alone proves nothing, because a person can paste one, and neither does a mark left on a text that was changed. OMO
 * (`noticeMark` in `packages/utils/src/background-notice.ts`) and Vibeterm (`_lib/background-notice/recognize.ts`)
 * decide by the same rule.
 */
const NOTICE_HEAD = /^\[vibeterm_metadata\]\n[\s\S]*?\n\[\/vibeterm_metadata\](?=\n|$)/
// A delivery with a profile of its own has `profile_override:` above its call.
const NOTICE_CALL =
  /^\[vibeterm_metadata\]\r?\n(?:profile_override: \S+\r?\n)?call: (?:vibeterm_bash_exit|vibeterm_bash_lines|vibeterm_monitor_event|background_task|background_reminder)\r?\nstatus: /
// The lines of OMO's head that only OMO reads; the text leaves them out.
const NOTICE_HIDDEN = /\n(?: {2})?(?:run|all_done): [^\n]*/g

/** A notice OMO sent itself, past Vibeterm's inbox: its mark holds one whole head, and the text opens with that head. */
export function isOmoNotice(part: InputPart) {
  const mark = part.type === "text" ? part.metadata?.backgroundNotice : undefined
  if (!isRecord(mark) || typeof mark.head !== "string" || part.text === undefined) return false
  return NOTICE_CALL.test(mark.head) && NOTICE_HEAD.exec(mark.head)?.[0] === mark.head &&
    NOTICE_HEAD.exec(part.text)?.[0] === mark.head.replace(NOTICE_HIDDEN, "")
}

function isBackgroundNotice(part: InputPart) {
  if (isOmoNotice(part)) return true
  const provenance = isRecord(part.metadata?.vibeterm) ? part.metadata.vibeterm.provenance : undefined
  return part.type === "text" && isRecord(provenance) && provenance.modelText === part.text &&
    typeof provenance.block === "string" && NOTICE_CALL.test(provenance.block)
}

/*
 * Input whose profile nobody chose: an OMO background notice copies the stamp of the session's recent messages.
 * Admitting it must not rewrite the session's chosen profile; OMO's wakes had turned
 * ses_db3847fb5ffejnoEK26vSvBe4c's back to GPT, and every Vibeterm notice inherits that profile.
 */
export function isDerivedInput(parts: ReadonlyArray<InputPart>) {
  return parts.some((part) => isBackgroundNotice(part) ||
    (part.type === "text" && part.text !== undefined && INTERNAL_INITIATOR.test(part.text)))
}

/*
 * Input a machine queued for the session, stamped with the profile its sender saw when it queued it. A Vibeterm
 * delivery (finish and bash notices, schedules, other sessions' prompts) binds Vibeterm provenance to its text and
 * gains an inbox receipt part; an OMO background notice is marked in its metadata, an older one by OMO's internal-initiator marker; an approved action's
 * outcome carries its receipt marker.
 */
export function isMachineInput(msg: SessionV1.WithParts) {
  return isDerivedInput(msg.parts) || msg.parts.some((part) => ApprovedActionReceiptPart.ownsPart(part) ||
    part.type === "text" && (
      part.metadata?.vibetermInboxReceipt !== undefined ||
      (isRecord(part.metadata?.vibeterm) && part.metadata.vibeterm.provenance !== undefined)
    ),
  )
}
