const INTERNAL_INITIATOR = /<!--\s*OMO_INTERNAL_INITIATOR\s*-->/

type InputPart = {
  readonly type: string
  readonly text?: string
  readonly synthetic?: boolean
  readonly ignored?: boolean
  readonly metadata?: unknown
}

/*
 * A notice about background work that keeps its facts in a `[vibeterm_metadata]` head and carries no marker in its
 * text. `status:` tells it from the older notices with the same `call:`, which still carry the marker below. A text
 * alone proves nothing, because a person can paste one, and neither does a mark left on a text that was changed. OMO
 * (`noticeMark` in `packages/utils/src/background-notice.ts`) and Vibeterm (`_lib/background-notice/recognize.ts`)
 * decide by the same rule; packages/opencode/test/session/background-notice-cases.ts holds all three to it.
 */
const NOTICE_HEAD = /^\[vibeterm_metadata\]\n[\s\S]*?\n\[\/vibeterm_metadata\](?=\n|$)/
const NOTICE_OPENING =
  /^\[vibeterm_metadata\]\ncall: (?:vibeterm_bash_exit|vibeterm_bash_lines|vibeterm_bash_stopped|vibeterm_monitor_event|background_task|background_reminder)\nstatus: /
// Vibeterm's inbox puts the ticket for a delivery's own agent or model above its call.
const NOTICE_TICKET = /^(\[vibeterm_metadata\]\n)profile_override: \S+\n/
// The lines of OMO's head that only OMO reads; the text leaves them out.
const NOTICE_HIDDEN = /\n(?: {2})?(?:run|all_done): [^\n]*/g

/** A notice OMO sent itself, past Vibeterm's inbox: its mark holds one whole head, and the text opens with that head. */
export function isOmoNotice(part: InputPart) {
  const mark = part.type === "text" ? record(record(part.metadata)?.backgroundNotice) : undefined
  if (!mark || typeof mark.head !== "string" || part.text === undefined) return false
  return NOTICE_OPENING.test(mark.head) && NOTICE_HEAD.exec(mark.head)?.[0] === mark.head &&
    NOTICE_HEAD.exec(part.text)?.[0] === mark.head.replace(NOTICE_HIDDEN, "")
}

/** A notice Vibeterm's inbox delivered: its record holds one whole block, and the text opens with what is shown of it. */
export function isDeliveredNotice(part: InputPart) {
  const envelope = part.type === "text" ? record(record(part.metadata)?.vibeterm) : undefined
  const provenance = envelope?.schema === 1 ? record(envelope.provenance) : undefined
  if (!provenance || typeof provenance.block !== "string" || part.text === undefined || provenance.modelText !== part.text) return false
  const head = NOTICE_HEAD.exec(part.text)?.[0]
  if (!head || NOTICE_HEAD.exec(provenance.block)?.[0] !== provenance.block || !NOTICE_OPENING.test(head.replace(NOTICE_TICKET, "$1"))) return false
  // The text leaves out lines about the delivery itself; the others stand in their order.
  const lines = provenance.block.split("\n")
  let at = 0
  return head.split("\n").every((line) => (at = lines.indexOf(line, at) + 1) > 0)
}

const isBackgroundNotice = (part: InputPart) => isOmoNotice(part) || isDeliveredNotice(part)

/** What a person typed or attached, as far as the parts say. */
const isOwnInput = (part: InputPart) =>
  part.type === "file" || (part.type === "text" && !part.synthetic && !part.ignored && !isBackgroundNotice(part))

/*
 * Input whose profile nobody chose: an OMO background notice copies the stamp of the session's recent messages.
 * Admitting it must not rewrite the session's chosen profile; OMO's wakes had turned
 * ses_db3847fb5ffejnoEK26vSvBe4c's back to GPT, and every Vibeterm notice inherits that profile. A notice beside
 * something a person typed or attached takes nothing from them: their input still chooses.
 */
export function isDerivedInput(parts: ReadonlyArray<InputPart>) {
  return parts.some((part) => part.type === "text" && part.text !== undefined && INTERNAL_INITIATOR.test(part.text)) ||
    (parts.some(isBackgroundNotice) && !parts.some(isOwnInput))
}

/** What opencode writes into the message a `!command` leaves behind. */
export const SHELL_INPUT_TEXT = "The following tool was executed by the user"

/** Whether a message is the one a `!command` leaves behind, which chooses nothing. Older ones carry only the text. */
export function isShellInput(
  parts: ReadonlyArray<{
    readonly type: string
    readonly text?: string
    readonly synthetic?: boolean
    readonly metadata?: Readonly<Record<string, unknown>>
  }>,
) {
  return parts.some(
    (part) =>
      part.type === "text" &&
      part.synthetic === true &&
      (part.metadata?.shell_command === true || part.text === SHELL_INPUT_TEXT),
  )
}

/*
 * Input a machine queued for the session, stamped with the profile its sender saw when it queued it. A Vibeterm
 * delivery (finish and bash notices, schedules, other sessions' prompts) binds Vibeterm provenance to its text and
 * gains an inbox receipt part; an OMO background notice is marked in its metadata, an older one by OMO's
 * internal-initiator marker; OMO's continuation of a background task carries `omoInternal` in its metadata and no
 * marker, because it names its own route for one turn and so is no derived input; an approved action's outcome carries
 * its receipt marker.
 */
export function isMachineInput(parts: ReadonlyArray<InputPart>) {
  return (
    isDerivedInput(parts) ||
    parts.some((part) => {
      const metadata = record(part.metadata)
      if (!metadata) return false
      if (Object.hasOwn(metadata, "vibetermApprovedAction")) return true
      return (
        part.type === "text" &&
        (metadata.vibetermInboxReceipt !== undefined ||
          metadata.omoInternal === true ||
          record(metadata.vibeterm)?.provenance !== undefined)
      )
    })
  )
}

function record(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

/** Whether two prompts ask for the same agent, model and variant; no variant and "default" are the same. */
export function sameStamp(
  left: {
    readonly agent: string
    readonly model: { readonly providerID: string; readonly modelID: string; readonly variant?: string }
  },
  right: typeof left,
) {
  return (
    left.agent === right.agent &&
    left.model.providerID === right.model.providerID &&
    left.model.modelID === right.model.modelID &&
    (left.model.variant ?? "default") === (right.model.variant ?? "default")
  )
}
