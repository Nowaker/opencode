const INTERNAL_INITIATOR = /<!--\s*OMO_INTERNAL_INITIATOR\s*-->/

/*
 * Input whose profile nobody chose: an OMO background notice copies the stamp of the session's recent messages.
 * Admitting it must not rewrite the session's chosen profile; OMO's wakes had turned
 * ses_db3847fb5ffejnoEK26vSvBe4c's back to GPT, and every Vibeterm notice inherits that profile.
 */
export function isDerivedInput(parts: ReadonlyArray<{ readonly type: string; readonly text?: string }>) {
  return parts.some((part) => part.type === "text" && part.text !== undefined && INTERNAL_INITIATOR.test(part.text))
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
 * gains an inbox receipt part; an OMO background notice carries OMO's internal-initiator marker; an approved action's
 * outcome carries its receipt marker.
 */
export function isMachineInput(
  parts: ReadonlyArray<{ readonly type: string; readonly text?: string; readonly metadata?: unknown }>,
) {
  return (
    isDerivedInput(parts) ||
    parts.some((part) => {
      const metadata = record(part.metadata)
      if (!metadata) return false
      if (Object.hasOwn(metadata, "vibetermApprovedAction")) return true
      return (
        part.type === "text" &&
        (metadata.vibetermInboxReceipt !== undefined || record(metadata.vibeterm)?.provenance !== undefined)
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
