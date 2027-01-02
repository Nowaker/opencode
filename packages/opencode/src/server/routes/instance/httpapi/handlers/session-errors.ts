import type { NotFoundError } from "@/storage/storage"
import { Session } from "@/session/session"
import { Effect } from "effect"
import { HttpServerRequest } from "effect/unstable/http"
import { HttpApiError } from "effect/unstable/httpapi"
import { SessionArchive } from "@/session/archive"
import { MessageHistoryState } from "@/session/message-history-state"
import { SessionCompaction } from "@/session/compaction"
import { SessionPause } from "@/session/pause"
import { MachineProvenance } from "@/session/machine-provenance"
import { SessionPrompt } from "@/session/prompt"
import { Image } from "@/image/image"
import type { SessionID } from "@/session/schema"
import * as ApiError from "../errors"

export function mapExecutionHome<A, E, R>(self: Effect.Effect<A, E | MachineProvenance.ExecutionError, R>) {
  return self.pipe(
    Effect.mapError((error): E | ReturnType<typeof executionConflict> =>
      MachineProvenance.isExecutionError(error) ? executionConflict(error) : error,
    ),
  )
}

export function executionConflict(error: MachineProvenance.ExecutionError) {
  if (error._tag === "TransferPending")
    return new ApiError.ConflictError({ resource: error.sessionId, message: error.message })
  return executionHomeRefusal(error)
}

export function executionHomeRefusal(
  error: Exclude<MachineProvenance.ExecutionError, MachineProvenance.TransferPending>,
): ApiError.ExecutionHomeElsewhereError | ApiError.AmbiguousSessionAuthorityError {
  switch (error._tag) {
    case "WrongExecutionHome":
      return new ApiError.ExecutionHomeElsewhereError({
        code: "execution-home-elsewhere",
        sessionId: error.sessionId,
        machineId: error.machineId,
        machine: error.machine,
        hostname: error.hostname,
        message: error.message,
      })
    case "AmbiguousExecutionHome":
      return new ApiError.AmbiguousSessionAuthorityError({
        code: "ambiguous-session-authority",
        sessionId: error.sessionId,
        message: error.message,
      })
  }
}

export function mapStorageNotFound<A, R>(self: Effect.Effect<A, NotFoundError, R>) {
  return self.pipe(Effect.mapError((error) => ApiError.notFound(error.message)))
}

function protectedHistoryConflict(error: MessageHistoryState.Error) {
  return new ApiError.ProtectedMessageHistoryError({
    name: "ProtectedMessageHistoryError",
    data: { code: error.code, message: error.message },
  })
}

export function mapProtectedHistory<A, E, R>(self: Effect.Effect<A, MessageHistoryState.Error | E, R>) {
  return Effect.catchIf(
    self,
    (error): error is MessageHistoryState.Error => error instanceof MessageHistoryState.Error,
    (error) => Effect.fail(protectedHistoryConflict(error)),
  )
}

export function removalConflict(error: Session.RemovalError) {
  switch (error._tag) {
    case "ProtectedMessageHistoryError":
      return protectedHistoryConflict(error)
    case "TransferPending":
      return new ApiError.SessionTransferPendingError({ sessionID: error.sessionId, message: error.message })
    case "ApprovedCallbackClaimError":
      return new ApiError.ConflictError({ resource: error.sessionID, message: error.message })
  }
}

export function mapBusy<A, E, R>(self: Effect.Effect<A, Session.BusyError | E, R>) {
  return self.pipe(
    Effect.mapError((error) =>
      error instanceof Session.BusyError
        ? new ApiError.SessionBusyError({
            sessionID: error.sessionID,
            message: `Session is busy: ${error.sessionID}`,
          })
        : error,
    ),
  )
}

export function mapCompactionCut<A, R>(
  sessionID: SessionID,
  self: Effect.Effect<A, SessionCompaction.CutUnavailable | Session.BusyError | MachineProvenance.ExecutionError | MessageHistoryState.Error, R>,
) {
  return mapBusy(self).pipe(
    Effect.mapError((error) => {
      if (error instanceof SessionCompaction.CutUnavailable)
        return new ApiError.ConflictError({ resource: sessionID, message: error.message })
      if (error instanceof MessageHistoryState.Error) return protectedHistoryConflict(error)
      return MachineProvenance.isExecutionError(error) ? executionConflict(error) : error
    }),
  )
}

export function mapPauseChanged<A, E, R>(self: Effect.Effect<A, SessionPause.ChangedError | E, R>) {
  return self.pipe(
    Effect.mapError((error) =>
      error instanceof SessionPause.ChangedError
        ? new ApiError.PauseChangedError({
            sessionID: error.sessionID,
            message: error instanceof SessionPrompt.HistoryMoved
              ? "The session kept changing; no action was taken. Try again."
              : "The pause changed; no action was taken",
          })
        : error,
    ),
  )
}

export const archiveClient = Effect.map(HttpServerRequest.HttpServerRequest, (request) =>
  request.headers["x-opencode-client"] === "tui" ? ("tui" as const) : ("api" as const),
)

export function mapArchive<A, E, R>(self: Effect.Effect<A, SessionArchive.Error | E, R>) {
  return Effect.gen(function* () {
    const client = yield* archiveClient
    return yield* self.pipe(
      Effect.provideService(SessionArchive.Client, client),
      Effect.mapError((error) =>
        error instanceof SessionArchive.Error
          ? new ApiError.SessionArchivedError({ name: "SessionArchivedError", data: error.data })
          : error,
      ),
    )
  })
}

export function mapPromptRequest<A, E, R>(self: Effect.Effect<A, E, R>) {
  return Effect.gen(function* () {
    const client = yield* archiveClient
    return yield* self.pipe(
      Effect.provideService(SessionArchive.Client, client),
      Effect.mapError((error) => {
        if (error instanceof SessionArchive.Error)
          return new ApiError.SessionArchivedError({ name: "SessionArchivedError", data: error.data })
        if (error instanceof MessageHistoryState.Error)
          return new ApiError.ProtectedMessageHistoryError({
            name: "ProtectedMessageHistoryError",
            data: { code: error.code, message: error.message },
          })
        if (error instanceof MachineProvenance.ExecutionHomeChangedAfterAdmission)
          return new HttpApiError.InternalServerError({})
        if (MachineProvenance.isExecutionError(error)) return executionConflict(error)
        // An image is checked before the prompt that carries it is stored.
        if (
          error instanceof SessionPrompt.AdmissionRejected ||
          error instanceof Image.InvalidDataUrlError ||
          error instanceof Image.DecodeError ||
          error instanceof Image.SizeError
        )
          return new ApiError.PromptAdmissionError({
            name: "PromptAdmissionError",
            data: { message: error.message, possiblyAccepted: false },
          })
        return new HttpApiError.BadRequest({})
      }),
    )
  })
}
