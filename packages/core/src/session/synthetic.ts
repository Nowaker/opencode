export * as SessionSynthetic from "./synthetic.js"

import { Effect, Schema } from "effect"
import { NotFoundError, SyntheticConflictError } from "./error.js"
import { SessionInbox } from "./inbox.js"
import { SessionMessage } from "./message.js"
import { SessionSchema } from "./schema.js"
import type { SessionStore } from "./store.js"

type Target = { readonly sessionID: SessionSchema.ID }

/**
 * Admits a synthetic message, or with `mode: "append"` appends it to history without queuing inference. An
 * ignored note is shown to people but kept out of model history; it admits no work, so it never wakes the Session.
 * `quiet` admits everything without waking its Session.
 */
export const make = (
  store: SessionStore.Interface,
  inbox: SessionInbox.Interface,
  /** Starts a drain for a doorbell the admission rang. */
  poke: (id: SessionSchema.ID) => Effect.Effect<void>,
  options?: { readonly quiet?: boolean },
) => {
  const get = (sessionID: SessionSchema.ID) =>
    store
      .get(sessionID)
      .pipe(Effect.flatMap((session) => (session ? Effect.succeed(session) : new NotFoundError({ sessionID }))))

  const admit = Effect.fn("Session.synthetic")(function* (input: SessionSchema.SyntheticInput & Target) {
    const sessionID = input.sessionID
    yield* get(sessionID)
    const id = input.id ?? SessionMessage.ID.create()
    const delivery = input.delivery ?? "steer"
    const wakes = !options?.quiet && input.resume !== false && !input.ignored
    const admitted = yield* inbox
      .admit({
        id,
        sessionID,
        item: {
          type: "synthetic",
          delivery,
          payload: SessionInbox.SyntheticPayload.make({
            text: input.text,
            description: input.description,
            ignored: input.ignored,
            metadata: input.metadata,
          }),
        },
        wake: wakes ? true : undefined,
      })
      .pipe(
        Effect.catchTag("SessionInbox.LifecycleConflict", () => new SyntheticConflictError({ sessionID, inputID: id })),
      )
    // A retry reconciles to the first admission, so the admitted payload, not this input, decides the wake.
    if (wakes && !admitted.payload.ignored && !(yield* get(sessionID)).revert) yield* poke(sessionID)
    return admitted
  }, Effect.uninterruptible)

  const append = Effect.fn("Session.synthetic.append")(function* (input: SessionSchema.SyntheticInput & Target) {
    const sessionID = input.sessionID
    yield* get(sessionID)
    const inputID = input.id ?? SessionMessage.ID.create()
    // Decodes the raw input so queue controls sent with append are rejected, not silently dropped.
    const decoded = yield* Schema.decodeUnknownEffect(Schema.toType(SessionSchema.SyntheticAppend))(input)
    return yield* inbox
      .append({
        id: inputID,
        sessionID,
        payload: {
          text: decoded.text,
          description: decoded.description,
          ignored: decoded.ignored,
          metadata: decoded.metadata,
        },
      })
      .pipe(Effect.catchTag("SessionInbox.LifecycleConflict", () => new SyntheticConflictError({ sessionID, inputID })))
  }, Effect.uninterruptible)

  function synthetic(
    input: SessionSchema.SyntheticAdmission & Target,
  ): Effect.Effect<SessionInbox.Synthetic, NotFoundError | SyntheticConflictError>
  function synthetic(
    input: SessionSchema.SyntheticAppend & Target,
  ): Effect.Effect<SessionSchema.SyntheticAppendResult, NotFoundError | SyntheticConflictError | Schema.SchemaError>
  function synthetic(
    input: SessionSchema.SyntheticInput & Target,
  ): Effect.Effect<
    SessionInbox.Synthetic | SessionSchema.SyntheticAppendResult,
    NotFoundError | SyntheticConflictError | Schema.SchemaError
  >
  function synthetic(input: SessionSchema.SyntheticInput & Target) {
    if (input.mode === "append") return append(input)
    return admit(input)
  }
  return synthetic
}
