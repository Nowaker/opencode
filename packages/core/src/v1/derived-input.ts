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
