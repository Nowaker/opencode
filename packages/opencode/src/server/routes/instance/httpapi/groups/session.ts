import { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { Permission } from "@/permission"
import { SessionV1 } from "@opencode-ai/core/v1/session"

import { Session } from "@/session/session"
import { AutoSwitchSchema } from "@/session/auto-switch-schema"
import { CybersecPreservation } from "@/session/cybersec-preservation"
import { NextTurn } from "@/session/next-turn"
import { ExactOwnerFence } from "@/session/exact-owner-fence"
import { ParkedChildResubmissionBody } from "@/session/parked-child-resubmission"
import { MessageV2 } from "@/session/message-v2"
import { SessionPrompt } from "@/session/prompt"
import { SessionRevert } from "@/session/revert"
import { SessionStatus } from "@/session/status"
import { SessionSummary } from "@/session/summary"
import { Todo } from "@/session/todo"
import { SessionRuntime } from "@/session/runtime"
import { MessageID, PartID, SessionID } from "@/session/schema"
import { Snapshot } from "@/snapshot"
import { Schema, Struct } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiError, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/unstable/httpapi"
import { Authorization } from "../middleware/authorization"
import { InstanceContextMiddleware } from "../middleware/instance-context"
import {
  WorkspaceRoutingMiddleware,
  WorkspaceRoutingQuery,
  WorkspaceRoutingQueryFields,
} from "../middleware/workspace-routing"
import {
  AmbiguousSessionAuthorityError,
  ApiNotFoundError,
  AutoSwitchConflict,
  AutoSwitchUnavailable,
  ConflictError,
  NextTurnConflict,
  NextTurnUnsupported,
  ExecutionHomeElsewhereError,
  InvalidRequestError,
  PermissionNotFoundError,
  ProtectedMessageHistoryError,
  PromptAdmissionError,
  PromptNotQueuedError,
  SendNowRefusedError,
  PauseChangedError,
  SessionBusyError,
  SessionArchivedError,
  SessionModelMovedError,
  SessionTransferPendingError,
  OwnerSealedError,
  ServiceUnavailableError,
} from "../errors"
import { described } from "./metadata"
import { QueryBoolean } from "./query"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"

const root = "/session"
const executionHomeRefusals = [ExecutionHomeElsewhereError, AmbiguousSessionAuthorityError] as const

export const ListQuery = Schema.Struct({
  ...WorkspaceRoutingQueryFields,
  scope: Schema.optional(Schema.Literals(["project"])),
  path: Schema.optional(Schema.String),
  roots: Schema.optional(QueryBoolean),
  start: Schema.optional(Schema.NumberFromString),
  search: Schema.optional(Schema.String),
  limit: Schema.optional(Schema.NumberFromString),
})
export const DiffQuery = Schema.Struct({
  ...WorkspaceRoutingQueryFields,
  ...Struct.omit(SessionSummary.DiffInput.fields, ["sessionID"]),
})
export const MessagesQuery = Schema.Struct({
  ...WorkspaceRoutingQueryFields,
  limit: Schema.optional(Schema.NumberFromString.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0))),
  before: Schema.optional(Schema.String).annotate({
    description: "Return messages older than this cursor (X-Next-Cursor of a previous page) or message ID",
  }),
  after: Schema.optional(Schema.String).annotate({
    description: "Return messages newer than this cursor (X-Next-Cursor of a previous page) or message ID",
  }),
  order: Schema.optional(Schema.Literals(["asc", "desc"])).annotate({
    description: "Without before or after: 'desc' (default) pages from the newest message, 'asc' from the oldest",
  }),
})
export const AbortQuery = Schema.Struct({
  ...WorkspaceRoutingQueryFields,
  requester: Schema.optional(SessionV1.AbortRequester).annotate({
    description:
      "Who asked for the cancel, recorded as error.data.requester on the aborted assistant message: 'tui' (prompt interrupt), 'tui-revert' (undo/revert) or 'api' (default when omitted)",
  }),
  endsTurn: Schema.optional(QueryBoolean).annotate({
    description:
      "A person asked for this turn to end, so nothing automatic takes its work up again. Recorded as error.data.endsTurn on the assistant message it aborts, or as ended 'cancel' on the last one when it comes between two steps. Implied by requester 'tui' and 'tui-revert'. Omit it for an abort whose caller goes on with the turn, such as a restart or a recovery.",
  }),
  keepsPausedTurn: Schema.optional(QueryBoolean).annotate({
    description:
      "Meant for what runs beside a turn that rests in a pause, such as a '!' command or a compaction. When that is over by the time the abort arrives, nothing is ended: the turn, the tool calls the pause deferred and its background subagents stay for the unpause. An abort without it would end them. A turn that runs, or that an unpause has taken up, is ended as without it.",
  }),
  requests: Schema.optional(Schema.String).annotate({
    description:
      "The requests this abort is also for, separated by commas: the names their client gave them in the x-opencode-request-id header of a shell, command, summarize or unpause request. One that has started nothing yet, or that this abort has overtaken, ends as it starts.",
  }),
  onlyRequests: Schema.optional(QueryBoolean).annotate({
    description:
      "Nothing ran when the person asked, so the abort is only for the work of `requests`. While none of them runs, whatever else runs in the session goes on.",
  }),
})
const ExactAbortTarget = Schema.Struct({
  ownerGeneration: Schema.NonEmptyString,
  admissionID: Schema.NonEmptyString,
  messageID: MessageID,
})
export const ExactAbortPayload = Schema.Struct({
  version: Schema.Literal(1),
  ...ExactAbortTarget.fields,
  fence: ExactOwnerFence,
})

export const ExactResubmitPayload = Schema.Struct({ version: Schema.Literal(1), ...ParkedChildResubmissionBody.fields })
const ExactResubmitResult = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("accepted"), messageID: MessageID, dispatch: Schema.Literals(["pending", "claimed"]) }),
  Schema.Struct({
    kind: Schema.Literal("refused"),
    code: Schema.Literals(["stale", "unsafe", "competing-input", "unsupported-route", "conflict", "wrong-home", "expired", "unverified", "source-changed"]),
  }),
])
export const ExactRecoverPayload = Schema.Struct({ version: Schema.Literal(1), fence: ExactOwnerFence })
const ExactRecoverResult = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("paused"),
    recovery: Schema.Literals(["never-dispatched", "outcome-unknown", "source-changed"]),
    pauseAt: Schema.Finite,
    resendable: Schema.Boolean,
  }),
  Schema.Struct({ kind: Schema.Literals(["idle", "running"]) }),
  Schema.Struct({ kind: Schema.Literal("refused"), code: Schema.Literals(["owner-alive", "wrong-home", "expired", "unverified"]) }),
])
const ExactAbortResult = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("accepted") }),
  Schema.Struct({
    kind: Schema.Literal("refused"),
    code: Schema.Literals(["stale", "wrong-home", "expired", "unverified"]),
  }),
])
export const StatusMap = Schema.Record(Schema.String, SessionStatus.Info)
export const UpdatePayload = Schema.Struct({
  title: Schema.optional(Schema.String),
  model: Schema.optional(Session.Model).annotate({
    description: "Set the next-turn model without recording activity. A model-only PATCH preserves session timestamps and returns x-vibeterm-session-model: 1.",
  }),
  agent: Schema.optional(Schema.String).annotate({
    description:
      "Set the next-turn agent together with model, as an explicit choice: the same route rules as a prompt naming both apply, activity is not recorded, and the response carries x-vibeterm-session-agent: 1. An agent without model, or one the registry does not have, is refused with InvalidRequestError and changes nothing.",
  }),
  expected: Schema.optional(Schema.Struct({ agent: Schema.String, model: Session.Model })).annotate({
    description:
      "Apply model (and agent) only while the session still holds this agent and model, checked under the session write lock; " +
      "no variant and `default` are the same. Given with model alone: anything else is refused with InvalidRequestError and " +
      "changes nothing. A model without variant keeps the expected one. A session that moved returns SessionModelMoved (409) " +
      "with the agent and model it holds; an applied switch carries x-vibeterm-session-expected: 1.",
  }),
  metadata: Schema.optional(Session.Metadata),
  permission: Schema.optional(PermissionV1.Ruleset),
  time: Schema.optional(
    Schema.Struct({
      archived: Schema.optional(Session.ArchivedTimestamp),
    }),
  ),
})
export const ForkPayload = Schema.Struct(Struct.omit(Session.ForkInput.fields, ["sessionID"]))
export const InitPayload = Schema.Struct({
  modelID: ModelV2.ID,
  providerID: ProviderV2.ID,
  messageID: MessageID,
})
export const SummarizePayload = Schema.Struct({
  providerID: ProviderV2.ID,
  modelID: ModelV2.ID,
  auto: Schema.optional(Schema.Boolean),
  cut: Schema.optional(
    Schema.Struct({ messageID: MessageID, side: Schema.Literals(["before", "after"]) }),
  ).annotate({
    description:
      "Cut the compaction at this message instead of letting the engine choose: everything on the older side is summarized, everything on the newer side stays in the conversation unchanged",
  }),
})
export const PromptPayload = Schema.Struct(Struct.omit(SessionPrompt.PromptInput.fields, ["sessionID"]))
export const CommandPayload = Schema.Struct(Struct.omit(SessionPrompt.CommandInput.fields, ["sessionID"]))
export const ShellPayload = Schema.Struct(Struct.omit(SessionPrompt.ShellInput.fields, ["sessionID"]))
export const RevertPayload = Schema.Struct(Struct.omit(SessionRevert.RevertInput.fields, ["sessionID"]))
export const PausePayload = Schema.Struct(Struct.omit(SessionPrompt.PauseInput.fields, ["sessionID"]))
export const UnpausePayload = Schema.Struct(Struct.omit(SessionPrompt.UnpauseInput.fields, ["sessionID"]))
export const DiscardPayload = Schema.Struct(Struct.omit(SessionPrompt.DiscardInput.fields, ["sessionID"]))
export const PermissionResponsePayload = Schema.Struct({
  response: PermissionV1.Reply,
})

export const SessionPaths = {
  list: root,
  status: `${root}/status`,
  get: `${root}/:sessionID`,
  autoSwitch: `${root}/:sessionID/auto-switch`,
  cybersecPreservation: `${root}/:sessionID/cybersec-preservation`,
  nextTurn: `${root}/:sessionID/next-turn`,
  children: `${root}/:sessionID/children`,
  todo: `${root}/:sessionID/todo`,
  runtime: `${root}/:sessionID/runtime`,
  diff: `${root}/:sessionID/diff`,
  messages: `${root}/:sessionID/message`,
  message: `${root}/:sessionID/message/:messageID`,
  create: root,
  remove: `${root}/:sessionID`,
  update: `${root}/:sessionID`,
  fork: `${root}/:sessionID/fork`,
  abort: `${root}/:sessionID/abort`,
  exactAbort: `${root}/:sessionID/exact-abort`,
  exactResubmit: `${root}/:sessionID/exact-resubmit`,
  exactRecover: `${root}/:sessionID/exact-recover`,
  share: `${root}/:sessionID/share`,
  init: `${root}/:sessionID/init`,
  summarize: `${root}/:sessionID/summarize`,
  prompt: `${root}/:sessionID/message`,
  promptAsync: `${root}/:sessionID/prompt_async`,
  command: `${root}/:sessionID/command`,
  shell: `${root}/:sessionID/shell`,
  revert: `${root}/:sessionID/revert`,
  applyRevert: `${root}/:sessionID/revert/apply`,
  unrevert: `${root}/:sessionID/unrevert`,
  permissions: `${root}/:sessionID/permissions/:permissionID`,
  deleteMessage: `${root}/:sessionID/message/:messageID`,
  unqueue: `${root}/:sessionID/message/:messageID/unqueue`,
  sendNow: `${root}/:sessionID/send-now`,
  pause: `${root}/:sessionID/pause`,
  unpause: `${root}/:sessionID/unpause`,
  discard: `${root}/:sessionID/discard`,
  deletePart: `${root}/:sessionID/message/:messageID/part/:partID`,
  updatePart: `${root}/:sessionID/message/:messageID/part/:partID`,
} as const

export const SessionApi = HttpApi.make("session")
  .add(
    HttpApiGroup.make("session")
      .add(
        HttpApiEndpoint.get("list", SessionPaths.list, {
          query: ListQuery,
          success: described(Schema.Array(Session.Info), "List of sessions"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "session.list",
            summary: "List sessions",
            description: "Get a list of all OpenCode sessions, sorted by most recently updated.",
          }),
        ),
        HttpApiEndpoint.get("status", SessionPaths.status, {
          query: WorkspaceRoutingQuery,
          success: described(StatusMap, "Get session status"),
          error: HttpApiError.BadRequest,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "session.status",
            summary: "Get session status",
            description: "Retrieve the current status of all sessions, including active, idle, and completed states.",
          }),
        ),
        HttpApiEndpoint.get("get", SessionPaths.get, {
          params: { sessionID: SessionID },
          query: WorkspaceRoutingQuery,
          success: described(Session.Info, "Get session"),
          error: [HttpApiError.BadRequest, ApiNotFoundError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "session.get",
            summary: "Get session",
            description: "Retrieve detailed information about a specific OpenCode session.",
          }),
        ),
        HttpApiEndpoint.get("autoSwitchStatus", SessionPaths.autoSwitch, {
          params: { sessionID: SessionID },
          query: WorkspaceRoutingQuery,
          success: AutoSwitchSchema.Status,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "session.autoSwitch.status",
            summary: "Get session auto-switch status",
          }),
        ),
        HttpApiEndpoint.put("autoSwitchUpdate", SessionPaths.autoSwitch, {
          params: { sessionID: SessionID },
          query: WorkspaceRoutingQuery,
          payload: AutoSwitchSchema.Mutation,
          success: AutoSwitchSchema.Status,
          error: [AutoSwitchConflict, AutoSwitchUnavailable],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "session.autoSwitch.update",
            summary: "Update session auto-switch",
          }),
        ),
        HttpApiEndpoint.get("nextTurnStatus", SessionPaths.nextTurn, {
          params: { sessionID: SessionID },
          query: WorkspaceRoutingQuery,
          success: NextTurn.State,
          error: [ApiNotFoundError, NextTurnUnsupported],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "session.nextTurn.status",
            summary: "Get the session's next-turn override",
            description:
              "The agent, model and variant the session's owner holds for the next turn a person or a delivery starts. " +
              "A write must name the `ownerEpoch` and `revision` it replaces.",
          }),
        ),
        HttpApiEndpoint.put("nextTurnUpdate", SessionPaths.nextTurn, {
          params: { sessionID: SessionID },
          query: WorkspaceRoutingQuery,
          payload: NextTurn.Update,
          success: NextTurn.State,
          error: [HttpApiError.BadRequest, ApiNotFoundError, NextTurnConflict, NextTurnUnsupported],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "session.nextTurn.update",
            summary: "Set or clear the session's next-turn override",
            description:
              "Sets (`value`: a profile) or clears (`value`: null) the override when `ifOwnerEpoch` and `ifRevision` " +
              "still match. 409 returns the owner's current state; 503 means this engine does not own the session.",
          }),
        ),
        HttpApiEndpoint.get("cybersecPreservationStatus", SessionPaths.cybersecPreservation, {
          params: { sessionID: SessionID },
          query: WorkspaceRoutingQuery,
          success: CybersecPreservation.Status,
          error: [HttpApiError.BadRequest, ApiNotFoundError, ServiceUnavailableError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "session.cybersecPreservation.status",
            summary: "Get session cybersec preservation preference",
          }),
        ),
        HttpApiEndpoint.put("cybersecPreservationUpdate", SessionPaths.cybersecPreservation, {
          params: { sessionID: SessionID },
          query: WorkspaceRoutingQuery,
          payload: Schema.Struct({ preference: CybersecPreservation.Preference }),
          success: CybersecPreservation.Status,
          error: [HttpApiError.BadRequest, ApiNotFoundError, ServiceUnavailableError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "session.cybersecPreservation.update",
            summary: "Set session cybersec preservation preference",
          }),
        ),
        HttpApiEndpoint.get("children", SessionPaths.children, {
          params: { sessionID: SessionID },
          query: WorkspaceRoutingQuery,
          success: described(Schema.Array(Session.Info), "List of children"),
          error: [HttpApiError.BadRequest, ApiNotFoundError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "session.children",
            summary: "Get session children",
            description: "Retrieve all child sessions that were forked from the specified parent session.",
          }),
        ),
        HttpApiEndpoint.get("todo", SessionPaths.todo, {
          params: { sessionID: SessionID },
          query: WorkspaceRoutingQuery,
          success: described(Schema.Array(Todo.Info), "Todo list"),
          error: [HttpApiError.BadRequest, ApiNotFoundError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "session.todo",
            summary: "Get session todos",
            description: "Retrieve the todo list associated with a specific session, showing tasks and action items.",
          }),
        ),
        HttpApiEndpoint.get("runtime", SessionPaths.runtime, {
          params: { sessionID: SessionID },
          query: WorkspaceRoutingQuery,
          success: described(SessionRuntime.Info, "Session runtime"),
          error: [HttpApiError.BadRequest, ApiNotFoundError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "session.runtime",
            summary: "Get session runtime",
            description:
              "How long the session has worked over every turn, from each prompt to its last step's end, counting a running turn up to now.",
          }),
        ),
        HttpApiEndpoint.get("diff", SessionPaths.diff, {
          params: { sessionID: SessionID },
          query: DiffQuery,
          success: described(Schema.Array(Snapshot.FileDiff), "Successfully retrieved diff"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "session.diff",
            summary: "Get message diff",
            description: "Get the file changes (diff) that resulted from a specific user message in the session.",
          }),
        ),
        HttpApiEndpoint.get("messages", SessionPaths.messages, {
          params: { sessionID: SessionID },
          query: MessagesQuery,
          success: described(Schema.Array(SessionV1.WithParts), "List of messages"),
          error: [HttpApiError.BadRequest, ApiNotFoundError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "session.messages",
            summary: "Get session messages",
            description: "Retrieve all messages in a session, including user prompts and AI responses.",
          }),
        ),
        HttpApiEndpoint.get("message", SessionPaths.message, {
          params: { sessionID: SessionID, messageID: MessageID },
          query: WorkspaceRoutingQuery,
          success: described(SessionV1.WithParts, "Message"),
          error: [HttpApiError.BadRequest, ApiNotFoundError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "session.message",
            summary: "Get message",
            description: "Retrieve a specific message from a session by its message ID.",
          }),
        ),
        HttpApiEndpoint.post("create", SessionPaths.create, {
          query: WorkspaceRoutingQuery,
          payload: [HttpApiSchema.NoContent, Session.CreateInput],
          success: described(Session.Info, "Successfully created session"),
          error: [HttpApiError.BadRequest, ConflictError, ...executionHomeRefusals],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "session.create",
            summary: "Create session",
            description: "Create a new OpenCode session for interacting with AI assistants and managing conversations.",
          }),
        ),
        HttpApiEndpoint.delete("remove", SessionPaths.remove, {
          params: { sessionID: SessionID },
          query: WorkspaceRoutingQuery,
          success: described(Schema.Boolean, "Successfully deleted session"),
          error: [
            HttpApiError.BadRequest,
            ApiNotFoundError,
            OwnerSealedError,
            ProtectedMessageHistoryError,
            SessionTransferPendingError,
            ConflictError,
          ],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "session.delete",
            summary: "Delete session",
            description: "Delete a session and permanently remove all associated data, including messages and history.",
          }),
        ),
        HttpApiEndpoint.patch("update", SessionPaths.update, {
          params: { sessionID: SessionID },
          query: WorkspaceRoutingQuery,
          payload: UpdatePayload,
          success: described(Session.Info, "Successfully updated session"),
          error: [HttpApiError.BadRequest, ApiNotFoundError, InvalidRequestError, SessionModelMovedError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "session.update",
            summary: "Update session",
            description: "Update properties of an existing session, such as title or other metadata. Set time.archived to 0 to unarchive it.",
          }),
        ),
        HttpApiEndpoint.post("fork", SessionPaths.fork, {
          params: { sessionID: SessionID },
          query: WorkspaceRoutingQuery,
          payload: [HttpApiSchema.NoContent, ForkPayload],
          success: described(Session.Info, "200"),
          error: [
            HttpApiError.BadRequest,
            ApiNotFoundError,
            OwnerSealedError,
            ProtectedMessageHistoryError,
            ConflictError,
            ...executionHomeRefusals,
          ],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "session.fork",
            summary: "Fork session",
            description: "Create a new session by forking an existing session at a specific message point.",
          }),
        ),
        HttpApiEndpoint.post("abort", SessionPaths.abort, {
          params: { sessionID: SessionID },
          query: AbortQuery,
          success: described(Schema.Boolean, "Aborted session"),
          error: HttpApiError.BadRequest,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "session.abort",
            summary: "Abort session",
            description: "Abort an active session and stop any ongoing AI processing or command execution.",
          }),
        ),
        HttpApiEndpoint.get("exactAbortTarget", SessionPaths.exactAbort, {
          params: { sessionID: SessionID },
          query: WorkspaceRoutingQuery,
          success: Schema.Struct({ version: Schema.Literal(1), target: Schema.NullOr(ExactAbortTarget) }),
          error: HttpApiError.BadRequest,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "session.exactAbortTarget",
            summary: "Read the process-local exact abort target",
            description: "Returns the selected input's current admission, or null, without waking the session.",
          }),
        ),
        HttpApiEndpoint.post("exactAbort", SessionPaths.exactAbort, {
          params: { sessionID: SessionID },
          query: WorkspaceRoutingQuery,
          payload: ExactAbortPayload.annotate({ identifier: "ExactAbortPayload" }),
          success: ExactAbortResult,
          error: [HttpApiError.BadRequest, HttpApiError.InternalServerError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "session.exactAbort",
            summary: "Abort only the named admission",
            description: "Accepted means this exact turn was claimed for interruption, not that it has settled.",
          }),
        ),
        HttpApiEndpoint.get("exactResubmitCapability", SessionPaths.exactResubmit, {
          params: { sessionID: SessionID },
          query: WorkspaceRoutingQuery,
          success: Schema.Struct({ version: Schema.Literal(1), supported: Schema.Boolean }),
          error: HttpApiError.BadRequest,
        }),
        HttpApiEndpoint.post("exactResubmit", SessionPaths.exactResubmit, {
          params: { sessionID: SessionID },
          query: WorkspaceRoutingQuery,
          payload: ExactResubmitPayload,
          success: ExactResubmitResult,
          error: [HttpApiError.BadRequest, HttpApiError.InternalServerError],
        }),
        HttpApiEndpoint.post("exactRecover", SessionPaths.exactRecover, {
          params: { sessionID: SessionID },
          query: WorkspaceRoutingQuery,
          payload: ExactRecoverPayload,
          success: ExactRecoverResult,
          error: [HttpApiError.BadRequest, HttpApiError.InternalServerError],
        }),
        HttpApiEndpoint.post("init", SessionPaths.init, {
          params: { sessionID: SessionID },
          query: WorkspaceRoutingQuery,
          payload: InitPayload,
          success: described(Schema.Boolean, "200"),
          error: [
            HttpApiError.BadRequest,
            PromptAdmissionError,
            HttpApiError.InternalServerError,
            ApiNotFoundError,
            OwnerSealedError,
            SessionArchivedError,
            ProtectedMessageHistoryError,
            ConflictError,
            ...executionHomeRefusals,
          ],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "session.init",
            summary: "Initialize session",
            description:
              "Analyze the current application and create an AGENTS.md file with project-specific agent configurations.",
          }),
        ),
        HttpApiEndpoint.post("share", SessionPaths.share, {
          params: { sessionID: SessionID },
          query: WorkspaceRoutingQuery,
          success: described(Session.Info, "Successfully shared session"),
          error: [HttpApiError.InternalServerError, ApiNotFoundError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "session.share",
            summary: "Share session",
            description: "Create a shareable link for a session, allowing others to view the conversation.",
          }),
        ),
        HttpApiEndpoint.delete("unshare", SessionPaths.share, {
          params: { sessionID: SessionID },
          query: WorkspaceRoutingQuery,
          success: described(Session.Info, "Successfully unshared session"),
          error: [HttpApiError.InternalServerError, ApiNotFoundError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "session.unshare",
            summary: "Unshare session",
            description: "Remove the shareable link for a session, making it private again.",
          }),
        ),
        HttpApiEndpoint.post("summarize", SessionPaths.summarize, {
          params: { sessionID: SessionID },
          query: WorkspaceRoutingQuery,
          payload: SummarizePayload,
          success: described(Schema.Boolean, "Summarized session"),
          error: [
            HttpApiError.BadRequest,
            HttpApiError.InternalServerError,
            ApiNotFoundError,
            SessionBusyError,
            OwnerSealedError,
            ProtectedMessageHistoryError,
            ConflictError,
            ...executionHomeRefusals,
          ],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "session.summarize",
            summary: "Summarize session",
            description: "Generate a concise summary of the session using AI compaction to preserve key information.",
          }),
        ),
        HttpApiEndpoint.post("prompt", SessionPaths.prompt, {
          params: { sessionID: SessionID },
          query: WorkspaceRoutingQuery,
          payload: PromptPayload,
          success: described(SessionV1.WithParts, "Created message"),
          error: [
            HttpApiError.BadRequest,
            PromptAdmissionError,
            HttpApiError.InternalServerError,
            ApiNotFoundError,
            OwnerSealedError,
            SessionArchivedError,
            ProtectedMessageHistoryError,
            ConflictError,
            ...executionHomeRefusals,
          ],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "session.prompt",
            summary: "Send message",
            description: "Create and send a new message to a session, streaming the AI response.",
          }),
        ),
        HttpApiEndpoint.post("promptAsync", SessionPaths.promptAsync, {
          params: { sessionID: SessionID },
          query: WorkspaceRoutingQuery,
          payload: PromptPayload,
          success: described(HttpApiSchema.NoContent, "Prompt accepted"),
          error: [
            HttpApiError.BadRequest,
            PromptAdmissionError,
            ApiNotFoundError,
            OwnerSealedError,
            SessionArchivedError,
            ProtectedMessageHistoryError,
            ...executionHomeRefusals,
          ],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "session.prompt_async",
            summary: "Send async message",
            description:
              "Return after the user message is durably admitted, without waiting for the AI response. Execution-home refusals return 409; other admission failures can return PromptAdmissionError. Later failures are reported as session events.",
          }),
        ),
        HttpApiEndpoint.post("command", SessionPaths.command, {
          params: { sessionID: SessionID },
          query: WorkspaceRoutingQuery,
          payload: CommandPayload,
          success: described(SessionV1.WithParts, "Created message"),
          error: [
            HttpApiError.BadRequest,
            PromptAdmissionError,
            HttpApiError.InternalServerError,
            ApiNotFoundError,
            OwnerSealedError,
            SessionArchivedError,
            ProtectedMessageHistoryError,
            ConflictError,
            ...executionHomeRefusals,
          ],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "session.command",
            summary: "Send command",
            description: "Send a new command to a session for execution by the AI assistant.",
          }),
        ),
        HttpApiEndpoint.post("shell", SessionPaths.shell, {
          params: { sessionID: SessionID },
          query: WorkspaceRoutingQuery,
          payload: ShellPayload,
          success: described(SessionV1.WithParts, "Created message"),
          error: [
            HttpApiError.BadRequest,
            HttpApiError.InternalServerError,
            ApiNotFoundError,
            SessionBusyError,
            OwnerSealedError,
            SessionArchivedError,
            ProtectedMessageHistoryError,
            ConflictError,
            ...executionHomeRefusals,
          ],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "session.shell",
            summary: "Run shell command",
            description: "Execute a shell command within the session context and return the AI's response.",
          }),
        ),
        HttpApiEndpoint.post("revert", SessionPaths.revert, {
          params: { sessionID: SessionID },
          query: WorkspaceRoutingQuery,
          payload: RevertPayload,
          success: described(Session.Info, "Updated session"),
          error: [HttpApiError.BadRequest, ApiNotFoundError, SessionBusyError, OwnerSealedError, ProtectedMessageHistoryError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "session.revert",
            summary: "Revert message",
            description:
              "Revert a specific message in a session, undoing its effects and restoring the previous state. Pass `files: false` to revert only the messages and leave every file untouched.",
          }),
        ),
        HttpApiEndpoint.post("applyRevert", SessionPaths.applyRevert, {
          params: { sessionID: SessionID },
          query: WorkspaceRoutingQuery,
          success: described(Session.Info, "Updated session"),
          error: [HttpApiError.BadRequest, ApiNotFoundError, SessionBusyError, OwnerSealedError, ProtectedMessageHistoryError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "session.applyRevert",
            summary: "Apply pending revert",
            description:
              "Permanently remove the pending reverted messages and parts and clear the revert marker without admitting input or starting an AI turn. Files remain in their current state. An idle session without a pending revert is unchanged.",
          }),
        ),
        HttpApiEndpoint.post("unrevert", SessionPaths.unrevert, {
          params: { sessionID: SessionID },
          query: WorkspaceRoutingQuery,
          success: described(Session.Info, "Updated session"),
          error: [HttpApiError.BadRequest, ApiNotFoundError, SessionBusyError, OwnerSealedError, ProtectedMessageHistoryError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "session.unrevert",
            summary: "Restore reverted messages",
            description: "Restore all previously reverted messages in a session.",
          }),
        ),
        HttpApiEndpoint.post("permissionRespond", SessionPaths.permissions, {
          params: { sessionID: SessionID, permissionID: PermissionV1.ID },
          query: WorkspaceRoutingQuery,
          payload: PermissionResponsePayload,
          success: described(Schema.Boolean, "Permission processed successfully"),
          error: [HttpApiError.BadRequest, ApiNotFoundError, PermissionNotFoundError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "permission.respond",
            summary: "Respond to permission",
            description: "Approve or deny a permission request from the AI assistant.",
            deprecated: true,
          }),
        ),
        HttpApiEndpoint.delete("deleteMessage", SessionPaths.deleteMessage, {
          params: { sessionID: SessionID, messageID: MessageID },
          query: WorkspaceRoutingQuery,
          success: described(Schema.Boolean, "Successfully deleted message"),
          error: [HttpApiError.BadRequest, ApiNotFoundError, SessionBusyError, OwnerSealedError, ProtectedMessageHistoryError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "session.deleteMessage",
            summary: "Delete message",
            description:
              "Permanently delete a specific message and all of its parts from a session without reverting file changes.",
          }),
        ),
        HttpApiEndpoint.post("unqueue", SessionPaths.unqueue, {
          params: { sessionID: SessionID, messageID: MessageID },
          query: WorkspaceRoutingQuery,
          success: described(SessionV1.WithParts, "The removed prompt"),
          error: [HttpApiError.BadRequest, ApiNotFoundError, PromptNotQueuedError, OwnerSealedError, ProtectedMessageHistoryError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "session.unqueue",
            summary: "Unqueue prompt",
            description:
              "Remove a prompt waiting behind the running turn before the turn reads it, without interrupting the turn. Fails with 409 when no turn is running or the turn has already read the prompt.",
          }),
        ),
        HttpApiEndpoint.post("sendNow", SessionPaths.sendNow, {
          params: { sessionID: SessionID },
          query: WorkspaceRoutingQuery,
          success: described(
            Schema.Struct({ sessionID: SessionID, messageIDs: Schema.Array(MessageID) }),
            "The queued messages the new turn reads, oldest first",
          ),
          error: [
            HttpApiError.BadRequest,
            ApiNotFoundError,
            SendNowRefusedError,
            OwnerSealedError,
            ProtectedMessageHistoryError,
            ConflictError,
            ...executionHomeRefusals,
          ],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "session.sendNow",
            summary: "Send now",
            description:
              "Start a turn that reads every message stored after the last assistant message, such as notes delivered without starting a turn. Queued messages keep their IDs and content; the turn runs in the background and appends its own messages, as the turn of a prompt does. Fails with 409 when a turn is already running, nothing is queued, or the session is paused or archived.",
          }),
        ),
        HttpApiEndpoint.post("pause", SessionPaths.pause, {
          params: { sessionID: SessionID },
          query: WorkspaceRoutingQuery,
          payload: [HttpApiSchema.NoContent, PausePayload],
          success: described(SessionPrompt.PauseResult, "The session's pause"),
          error: [HttpApiError.BadRequest, ApiNotFoundError, OwnerSealedError, ProtectedMessageHistoryError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "session.pause",
            summary: "Pause after this step",
            description:
              "Let the running tool and the current model response finish, record the tool calls the model asks for afterwards without running them, and stop at the step boundary. The session holds every prompt that does not ask to unpause, survives a restart, and pauses its subagent sessions too. A pause already in place is returned unchanged, except that a person's pause takes over one a program set; a pause never aborts.",
          }),
        ),
        HttpApiEndpoint.post("unpause", SessionPaths.unpause, {
          params: { sessionID: SessionID },
          query: WorkspaceRoutingQuery,
          payload: [HttpApiSchema.NoContent, UnpausePayload],
          success: described(SessionPrompt.UnpauseResult, "Unpaused"),
          error: [
            HttpApiError.BadRequest,
            ApiNotFoundError,
            PauseChangedError,
            OwnerSealedError,
            ProtectedMessageHistoryError,
            ConflictError,
            ...executionHomeRefusals,
          ],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "session.unpause",
            summary: "Unpause session",
            description:
              "Run the deferred tool calls in order through the normal permission path, then continue the turn with no new user message and answer the prompts held while paused. With expectedPauseAt or expectedPauseSource, the archive check, pause clear, and turn admission share one write transaction. A selection rewrite shares that transaction unless a step is still streaming; then the selection applies only to a continuation after commit. A changed or missing pause, stale history, or a session archived before admission returns 409 PauseChangedError without changing the pause or starting the turn. Without either expectation, unpause returns 409 PauseChangedError only when it has a selection and the history kept changing while it was read; the pause then stays.",
          }),
        ),
        HttpApiEndpoint.post("discard", SessionPaths.discard, {
          params: { sessionID: SessionID },
          query: WorkspaceRoutingQuery,
          payload: [HttpApiSchema.NoContent, DiscardPayload],
          success: described(SessionPrompt.DiscardResult, "Discarded deferred tool calls"),
          error: [
            HttpApiError.BadRequest,
            ApiNotFoundError,
            SessionBusyError,
            PauseChangedError,
            OwnerSealedError,
            ProtectedMessageHistoryError,
          ],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "session.discard",
            summary: "Discard deferred tool calls",
            description:
              "Give every tool call a pause deferred the result 'not run: discarded by /discard' instead of running it. The session stays paused. Fails with 409 while the paused step is still running. Optional expectedPauseAt and expectedPauseSource are checked atomically before changes; a changed or missing pause, or a history that kept changing while it was read, returns 409 PauseChangedError without changing state or tool parts.",
          }),
        ),
        HttpApiEndpoint.delete("deletePart", SessionPaths.deletePart, {
          params: { sessionID: SessionID, messageID: MessageID, partID: PartID },
          query: WorkspaceRoutingQuery,
          success: described(Schema.Boolean, "Successfully deleted part"),
          error: [HttpApiError.BadRequest, ApiNotFoundError, OwnerSealedError, ProtectedMessageHistoryError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "part.delete",
            description: "Delete a part from a message.",
          }),
        ),
        HttpApiEndpoint.patch("updatePart", SessionPaths.updatePart, {
          params: { sessionID: SessionID, messageID: MessageID, partID: PartID },
          query: WorkspaceRoutingQuery,
          payload: SessionV1.Part,
          success: described(SessionV1.Part, "Successfully updated part"),
          error: [HttpApiError.BadRequest, ApiNotFoundError, OwnerSealedError, ProtectedMessageHistoryError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "part.update",
            description: "Update a part in a message.",
          }),
        ),
      )
      .annotateMerge(
        OpenApi.annotations({
          title: "session",
          description: "Experimental HttpApi session routes.",
        }),
      )
      .middleware(InstanceContextMiddleware)
      .middleware(WorkspaceRoutingMiddleware)
      .middleware(Authorization),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "opencode experimental HttpApi",
      version: "0.0.1",
      description: "Experimental HttpApi surface for selected instance routes.",
    }),
  )
