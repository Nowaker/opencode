import { Schema } from "effect"
import { Details } from "@opencode-ai/schema/session-archive"
import { AutoSwitchSchema } from "@/session/auto-switch-schema"
import { NextTurn } from "@/session/next-turn"
import { Session } from "@/session/session"

export class AutoSwitchConflict extends Schema.ErrorClass<AutoSwitchConflict>("AutoSwitchConflict")(
  AutoSwitchSchema.Status.fields,
  { httpApiStatus: 409 },
) {}

export class AutoSwitchUnavailable extends Schema.ErrorClass<AutoSwitchUnavailable>("AutoSwitchUnavailable")(
  AutoSwitchSchema.Status.fields,
  { httpApiStatus: 503 },
) {}

export class NextTurnConflict extends Schema.ErrorClass<NextTurnConflict>("NextTurnConflict")(NextTurn.Conflict, {
  httpApiStatus: 409,
}) {}

export class NextTurnUnsupported extends Schema.ErrorClass<NextTurnUnsupported>("NextTurnUnsupported")(
  NextTurn.Unsupported,
  { httpApiStatus: 503 },
) {}

export class SessionArchivedError extends Schema.ErrorClass<SessionArchivedError>("SessionArchivedError")(
  { name: Schema.Literal("SessionArchivedError"), data: Details },
  { httpApiStatus: 409 },
) {}

/** A guarded model switch found the session no longer holding `expected`; `data` is what the locked read saw. */
export class SessionModelMovedError extends Schema.ErrorClass<SessionModelMovedError>("SessionModelMovedError")(
  {
    name: Schema.Literal("SessionModelMoved"),
    data: Schema.Struct({ agent: Schema.NullOr(Schema.String), model: Schema.NullOr(Session.Model) }),
  },
  { httpApiStatus: 409 },
) {}

export class ProtectedMessageHistoryError extends Schema.ErrorClass<ProtectedMessageHistoryError>(
  "ProtectedMessageHistoryError",
)(
  {
    name: Schema.Literal("ProtectedMessageHistoryError"),
    data: Schema.Struct({ code: Schema.Literal("protected-message-history"), message: Schema.String }),
  },
  { httpApiStatus: 409 },
) {}

export class SessionTransferPendingError extends Schema.TaggedErrorClass<SessionTransferPendingError>()(
  "SessionTransferPendingError",
  { sessionID: Schema.String, message: Schema.String },
  { httpApiStatus: 409 },
) {}

export class ExecutionHomeElsewhereError extends Schema.ErrorClass<ExecutionHomeElsewhereError>(
  "ExecutionHomeElsewhereError",
)(
  {
    code: Schema.Literal("execution-home-elsewhere"),
    sessionId: Schema.String,
    machineId: Schema.String,
    machine: Schema.NullOr(Schema.String),
    hostname: Schema.NullOr(Schema.String),
    message: Schema.String,
  },
  { httpApiStatus: 409 },
) {}

export class AmbiguousSessionAuthorityError extends Schema.ErrorClass<AmbiguousSessionAuthorityError>(
  "AmbiguousSessionAuthorityError",
)(
  { code: Schema.Literal("ambiguous-session-authority"), sessionId: Schema.String, message: Schema.String },
  { httpApiStatus: 409 },
) {}

export class PromptAdmissionError extends Schema.ErrorClass<PromptAdmissionError>("PromptAdmissionError")(
  {
    name: Schema.Literal("PromptAdmissionError"),
    data: Schema.Struct({ message: Schema.String, possiblyAccepted: Schema.Literal(false) }),
  },
  { httpApiStatus: 400 },
) {}

export class OwnerSealedError extends Schema.TaggedErrorClass<OwnerSealedError>()(
  "OwnerSealed",
  { generation: Schema.Finite },
  { httpApiStatus: 409 },
) {}

export class InvalidRequestError extends Schema.TaggedErrorClass<InvalidRequestError>()(
  "InvalidRequestError",
  {
    message: Schema.String,
    kind: Schema.optional(Schema.String),
    field: Schema.optional(Schema.String),
  },
  { httpApiStatus: 400 },
) {}

export class UnauthorizedError extends Schema.TaggedErrorClass<UnauthorizedError>()(
  "UnauthorizedError",
  { message: Schema.String },
  { httpApiStatus: 401 },
) {}

export class ForbiddenError extends Schema.TaggedErrorClass<ForbiddenError>()(
  "ForbiddenError",
  { message: Schema.String },
  { httpApiStatus: 403 },
) {}

export class ConflictError extends Schema.TaggedErrorClass<ConflictError>()(
  "ConflictError",
  {
    message: Schema.String,
    resource: Schema.optional(Schema.String),
  },
  { httpApiStatus: 409 },
) {}

export class UpstreamError extends Schema.TaggedErrorClass<UpstreamError>()(
  "UpstreamError",
  {
    message: Schema.String,
    service: Schema.optional(Schema.String),
    status: Schema.optional(Schema.Number),
  },
  { httpApiStatus: 502 },
) {}

export class ServiceUnavailableError extends Schema.TaggedErrorClass<ServiceUnavailableError>()(
  "ServiceUnavailableError",
  {
    message: Schema.String,
    service: Schema.optional(Schema.String),
  },
  { httpApiStatus: 503 },
) {}

export class TimeoutError extends Schema.TaggedErrorClass<TimeoutError>()(
  "TimeoutError",
  {
    message: Schema.String,
    operation: Schema.optional(Schema.String),
  },
  { httpApiStatus: 504 },
) {}

export class UnknownError extends Schema.TaggedErrorClass<UnknownError>()(
  "UnknownError",
  {
    message: Schema.String,
    ref: Schema.optional(Schema.String),
  },
  { httpApiStatus: 500 },
) {}

export class ProviderNotFoundError extends Schema.TaggedErrorClass<ProviderNotFoundError>()(
  "ProviderNotFoundError",
  {
    providerID: Schema.String,
    message: Schema.String,
  },
  { httpApiStatus: 404 },
) {}

export class ModelNotFoundError extends Schema.TaggedErrorClass<ModelNotFoundError>()(
  "ModelNotFoundError",
  {
    providerID: Schema.String,
    modelID: Schema.String,
    suggestions: Schema.Array(Schema.String),
    message: Schema.String,
  },
  { httpApiStatus: 404 },
) {}

export class SessionNotFoundError extends Schema.TaggedErrorClass<SessionNotFoundError>()(
  "SessionNotFoundError",
  {
    sessionID: Schema.String,
    message: Schema.String,
  },
  { httpApiStatus: 404 },
) {}

export class MessageNotFoundError extends Schema.TaggedErrorClass<MessageNotFoundError>()(
  "MessageNotFoundError",
  {
    sessionID: Schema.String,
    messageID: Schema.String,
    message: Schema.String,
  },
  { httpApiStatus: 404 },
) {}

export class InvalidCursorError extends Schema.TaggedErrorClass<InvalidCursorError>()(
  "InvalidCursorError",
  { message: Schema.String },
  { httpApiStatus: 400 },
) {}

export class SessionBusyError extends Schema.TaggedErrorClass<SessionBusyError>()(
  "SessionBusyError",
  {
    sessionID: Schema.String,
    message: Schema.String,
  },
  { httpApiStatus: 409 },
) {}

export class PauseChangedError extends Schema.TaggedErrorClass<PauseChangedError>()(
  "PauseChangedError",
  { sessionID: Schema.String, message: Schema.String },
  { httpApiStatus: 409 },
) {}

export class PromptNotQueuedError extends Schema.TaggedErrorClass<PromptNotQueuedError>()(
  "PromptNotQueuedError",
  {
    sessionID: Schema.String,
    messageID: Schema.String,
    reason: Schema.Literals(["idle", "started", "unqueued"]),
    message: Schema.String,
  },
  { httpApiStatus: 409 },
) {}

export class SendNowRefusedError extends Schema.TaggedErrorClass<SendNowRefusedError>()(
  "SendNowRefusedError",
  {
    sessionID: Schema.String,
    reason: Schema.Literals(["busy", "empty", "paused", "archived"]),
    message: Schema.String,
  },
  { httpApiStatus: 409 },
) {}

export function sendNowRefused(
  error: Pick<SendNowRefusedError, "sessionID" | "reason">,
  busy = "A turn is already running; it reads the queued messages itself",
) {
  return new SendNowRefusedError({
    sessionID: error.sessionID,
    reason: error.reason,
    message: {
      archived: "The session is archived; unarchive it first",
      busy,
      empty: "Nothing is queued: every message has already been read",
      paused: "The session is paused; unpause it first",
    }[error.reason],
  })
}

export class QuestionNotFoundError extends Schema.TaggedErrorClass<QuestionNotFoundError>()(
  "QuestionNotFoundError",
  {
    requestID: Schema.String,
    message: Schema.String,
  },
  { httpApiStatus: 404 },
) {}

export class PermissionNotFoundError extends Schema.TaggedErrorClass<PermissionNotFoundError>()(
  "PermissionNotFoundError",
  {
    requestID: Schema.String,
    message: Schema.String,
  },
  { httpApiStatus: 404 },
) {}

export class McpServerNotFoundError extends Schema.TaggedErrorClass<McpServerNotFoundError>()(
  "McpServerNotFoundError",
  {
    name: Schema.String,
    message: Schema.String,
  },
  { httpApiStatus: 404 },
) {}

export class PtyNotFoundError extends Schema.TaggedErrorClass<PtyNotFoundError>()(
  "PtyNotFoundError",
  {
    ptyID: Schema.String,
    message: Schema.String,
  },
  { httpApiStatus: 404 },
) {}

export class PtyForbiddenError extends Schema.TaggedErrorClass<PtyForbiddenError>()(
  "PtyForbiddenError",
  {
    message: Schema.String,
  },
  { httpApiStatus: 403 },
) {}

export class ProjectNotFoundError extends Schema.TaggedErrorClass<ProjectNotFoundError>()(
  "ProjectNotFoundError",
  {
    projectID: Schema.String,
    message: Schema.String,
  },
  { httpApiStatus: 404 },
) {}

export class ApiNotFoundError extends Schema.ErrorClass<ApiNotFoundError>("NotFoundError")(
  {
    name: Schema.Literal("NotFoundError"),
    data: Schema.Struct({
      message: Schema.String,
    }),
  },
  { httpApiStatus: 404 },
) {}

export function notFound(message: string) {
  return new ApiNotFoundError({
    name: "NotFoundError",
    data: { message },
  })
}
