const INTERNAL_INITIATOR = /<!--\s*OMO_INTERNAL_INITIATOR\s*-->/

type InputPart = {
  readonly type: string
  readonly text?: string
  readonly synthetic?: boolean
  readonly metadata?: Readonly<Record<string, unknown>>
}

/*
 * Input whose profile nobody chose: an OMO background notice copies the stamp of the session's recent messages.
 * Admitting it must not rewrite the session's chosen profile; OMO's wakes had turned
 * ses_db3847fb5ffejnoEK26vSvBe4c's back to GPT, and every Vibeterm notice inherits that profile.
 */
export function isDerivedInput(parts: ReadonlyArray<InputPart>) {
  return parts.some((part) => part.type === "text" && part.text !== undefined && INTERNAL_INITIATOR.test(part.text))
}

// Which directive a stored text is, for those from before OMO wrote `omoDirective`. "continue" is all its model
// fallback says when it has no prompt to send again.
const DIRECTIVE_TEXTS = [
  ["runtime-fallback", /<!--\s*OMO_RUNTIME_FALLBACK_RETRY\s*-->\s*(?:<!--\s*OMO_INTERNAL_INITIATOR\s*-->\s*)?$|^\s*continue\s*<!--/],
  ["todo-continuation", /^\s*\[SYSTEM DIRECTIVE: OH-MY-OPENCODE - TODO CONTINUATION\]/],
  ["boulder-continuation", /^\s*\[SYSTEM DIRECTIVE: OH-MY-OPENCODE - BOULDER CONTINUATION\]/],
  ["boulder-completion", /^\s*<system-reminder>\s*BOULDER COMPLETE:/],
  ["compaction-recovery", /^\s*\[restore checkpointed session agent configuration after compaction\]/],
  ["goal-continuation", /^\s*Continue working toward the active thread goal\./],
  ["ralph-loop", /^\s*(?:ultrawork\s+)?\[SYSTEM DIRECTIVE: OH-MY-OPENCODE - (?:RALPH LOOP|ULTRAWORK LOOP VERIFICATION)\b/],
] as const

export type OmoDirective = (typeof DIRECTIVE_TEXTS)[number][0] | "continuation"

/**
 * Which of its own directives (a to-do reminder, a loop's next round) Oh My OpenAgent wrote this part as, "continuation"
 * for one not known here. OMO marks them `compaction_continue` like a compaction's own continuation, to have them
 * scheduled alike, so that mark alone does not say a compaction wrote the part. Older ones have only OMO's
 * marker in the text, which its background notices and a quote of one, as in an attached file, have too: without the
 * mark only a text known here is a directive.
 */
export function omoDirective(part: InputPart): OmoDirective | undefined {
  if (part.type !== "text" || !part.synthetic) return
  const text = part.text ?? ""
  const stored = part.metadata?.omoDirective
  if (stored === undefined && !INTERNAL_INITIATOR.test(text)) return
  const kind = typeof stored === "object" && stored !== null && "kind" in stored ? stored.kind : undefined
  const known = DIRECTIVE_TEXTS.find(([name]) => name === kind) ?? DIRECTIVE_TEXTS.find(([, pattern]) => pattern.test(text))
  if (known) return known[0]
  return stored !== undefined || part.metadata?.compaction_continue === true ? "continuation" : undefined
}

/** Whether a compaction wrote the part, to go on with the work it interrupted. */
export function isCompactionContinuation(part: InputPart) {
  return part.type === "text" && part.synthetic === true && part.metadata?.compaction_continue === true &&
    omoDirective(part) === undefined
}
