import { Effect, Semaphore } from "effect"
import type { SessionID } from "./schema"

/*
 * Keeps an undo or a redo and the work of a slash command off each other's files. Such a command runs its tool or its
 * shell lines outside a turn, so the session does not count as busy while it does.
 */

interface State {
  readonly running: Set<{ readonly name: string }>
  /** Whose turn it is: one undo or redo, or a command that is about to begin. */
  readonly files: Semaphore.Semaphore
}

const sessions = new Map<SessionID, State>()

function stateOf(sessionID: SessionID): State {
  const known = sessions.get(sessionID)
  if (known) return known
  const state: State = { running: new Set(), files: Semaphore.makeUnsafe(1) }
  sessions.set(sessionID, state)
  return state
}

/** The commands at work in the session, as a person types them. */
export const running = (sessionID: SessionID) =>
  [...(sessions.get(sessionID)?.running ?? [])].map(({ name }) => `/${name}`)

/**
 * For an undo or a redo, until its scope closes: another one waits, and so does a run or a command that has not begun its
 * work.
 */
export const hold = (sessionID: SessionID) => {
  const { files } = stateOf(sessionID)
  return Effect.acquireRelease(files.take(1), () => files.release(1)).pipe(Effect.asVoid)
}

/** For a run that is about to read the session: an undo or a redo at work is over and stored by then. */
export const over = (sessionID: SessionID) => sessions.get(sessionID)?.files.withPermit(Effect.void) ?? Effect.void

/**
 * Runs what a command does itself. `first` ends an open undo, also one that was still at work when the command came. The
 * work cannot be interrupted: nothing ends a tool or a shell whose caller went away, so it still counts until it is over.
 */
export const command = <A, E, R, E2, R2>(
  sessionID: SessionID,
  name: string,
  first: Effect.Effect<void, E2, R2>,
  work: Effect.Effect<A, E, R>,
) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const state = stateOf(sessionID)
      const entry = { name }
      state.running.add(entry)
      return { state, entry }
    }),
    ({ state }) => state.files.withPermit(first).pipe(Effect.andThen(Effect.uninterruptible(work))),
    ({ state, entry }) => Effect.sync(() => state.running.delete(entry)),
  )

export * as FileWork from "./file-work"
