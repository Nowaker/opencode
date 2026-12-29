import { Schema } from "effect"
import { SessionPauseEvent } from "@opencode-ai/schema/session-pause-event"
import type { Session, SessionPause } from "@opencode-ai/sdk/v2"

const isPause: (value: unknown) => value is SessionPause = (value): value is SessionPause =>
  Schema.is(SessionPauseEvent.Info)(value)

/** The pause a session carries itself, in `metadata.pause`; `null` there means it was lifted. */
export function storedPause(session: Session | undefined): SessionPause | undefined {
  const pause = session?.metadata?.pause
  return isPause(pause) ? pause : undefined
}
