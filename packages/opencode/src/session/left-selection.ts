import type { UnpauseInput } from "./prompt"
import type { MessageID, SessionID } from "./schema"

/*
 * The agent and model an unpause chose for prompts that waited behind a step, when that step then failed. The failed
 * run ends before it reads those prompts, so it leaves the choice here for the run that follows at once. On 2026-12-25
 * (ses_e6c8afc49ffe) the prompt behind a refused step ran on its old model, because the choice ended with the run.
 *
 * This is the only place it is kept, so whatever ends it has one thing to drop: the run that looks at it, a newer
 * choice once that is committed, a Stop, and the session's runner when it comes to rest.
 */
export interface Info {
  readonly selection: NonNullable<UnpauseInput["selection"]>
  /** The prompts it was chosen for that no run has read. It is for no other. */
  readonly inputs: ReadonlySet<MessageID>
}

const left = new Map<SessionID, Info & { rested?: true }>()
// Unpauses with a choice that have not brought their run about yet, per session.
const unpausing = new Map<SessionID, number>()

export function leave(sessionID: SessionID, info: Info) {
  left.set(sessionID, { ...info })
}

export function get(sessionID: SessionID) {
  return left.get(sessionID)
}

export function drop(sessionID: SessionID) {
  left.delete(sessionID)
}

/**
 * The session's runner came to rest, so no run follows and what is left is for nobody. One exception: the failed run
 * can end before the unpause that made the choice has started the next one.
 */
export function rest(sessionID: SessionID) {
  const info = left.get(sessionID)
  if (!info) return
  if (unpausing.has(sessionID)) info.rested = true
  else left.delete(sessionID)
}

/** An unpause is about to bring a run about. The answer ends that, and drops what no run has looked at by then. */
export function expectRun(sessionID: SessionID) {
  unpausing.set(sessionID, (unpausing.get(sessionID) ?? 0) + 1)
  return () => {
    const others = (unpausing.get(sessionID) ?? 1) - 1
    if (others > 0) return void unpausing.set(sessionID, others)
    unpausing.delete(sessionID)
    if (left.get(sessionID)?.rested) left.delete(sessionID)
  }
}

export * as LeftSelection from "./left-selection"
