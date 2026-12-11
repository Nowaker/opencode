import { Context, Effect, Option, Schema } from "effect"
import { Details, Info } from "@opencode-ai/schema/session-archive"
import { Session } from "./session"
import { SessionID } from "./schema"
import { isRecord } from "@/util/record"

export class Error extends Schema.TaggedErrorClass<Error>()("SessionArchivedError", { data: Details }) {}

export const Client = Context.Reference<"tui" | "api">("~opencode/SessionArchive/Client", { defaultValue: () => "api" })

export const check = Effect.fn("SessionArchive.check")(function* (
  session: Session.Info,
  input: { sessionID: SessionID; noReply?: boolean; unarchive?: boolean },
) {
  if (session.time.archived === undefined || input.unarchive === true || input.noReply === true) return
  const archive = session.metadata?.vibeterm?.archive
  const info = Option.getOrUndefined(Schema.decodeUnknownOption(Info)(archive))
  const archived = info?.sessionId === session.id ? info.archived : undefined
  return yield* new Error({
    data: {
      sessionID: input.sessionID,
      archivedAt: session.time.archived,
      ...(archived?.note !== undefined ? { note: archived.note } : {}),
      ...(archived?.by ? { by: archived.by } : {}),
    },
  })
})

export const admit = Effect.fn("SessionArchive.admit")(function* (
  sessions: Session.Interface,
  input: { sessionID: SessionID; noReply?: boolean; unarchive?: boolean },
) {
  const session = yield* sessions.requireExecutionHome(input.sessionID)
  yield* check(session, input)
  if (session.time.archived === undefined || input.unarchive !== true) return session
  const metadata = session.metadata ?? {}
  const vibeterm = isRecord(metadata.vibeterm) ? metadata.vibeterm : {}
  const archive = isRecord(vibeterm.archive) ? vibeterm.archive : {}
  const own = Option.getOrUndefined(Schema.decodeUnknownOption(Info)(archive))?.sessionId === session.id
  yield* sessions.setMetadata({
    sessionID: input.sessionID,
    metadata: {
      ...metadata,
      vibeterm: {
        ...vibeterm,
        archive: {
          // A record a fork copied belongs to its parent and is not carried into this session's own.
          ...(own ? archive : {}),
          sessionId: input.sessionID,
          unarchived: {
            at: Date.now(),
            by: {
              kind: yield* Client,
              ...(process.env.VIBETERM_MACHINE_NAME ? { machine: process.env.VIBETERM_MACHINE_NAME } : {}),
            },
          },
        },
      },
    },
  })
  yield* sessions.setArchived({ sessionID: input.sessionID })
  return yield* sessions.get(input.sessionID).pipe(Effect.orDie)
})

export * as SessionArchive from "./archive"
