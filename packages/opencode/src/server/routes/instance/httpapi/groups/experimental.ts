import { AccountID, OrgID } from "@/account/schema"
import { MCP } from "@/mcp"
import { BackgroundActivityEvent } from "@opencode-ai/schema/background-activity"

import { Session } from "@/session/session"
import { SessionID } from "@/session/schema"
import { Worktree } from "@/worktree"
import { NonNegativeInt } from "@opencode-ai/core/schema"
import { Schema } from "effect"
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
  ConflictError,
  ExecutionHomeElsewhereError,
  OwnerSealedError,
  ProtectedMessageHistoryError,
  SendNowRefusedError,
} from "../errors"
import { described } from "./metadata"
import { QueryBoolean } from "./query"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"

const ConsoleStateResponse = Schema.Struct({
  consoleManagedProviders: Schema.mutable(Schema.Array(Schema.String)),
  activeOrgName: Schema.optionalKey(Schema.String),
  switchableOrgCount: NonNegativeInt,
}).annotate({ identifier: "ConsoleState" })

const CapabilitiesResponse = Schema.Struct({
  backgroundSubagents: Schema.Boolean,
}).annotate({ identifier: "ExperimentalCapabilities" })

const ConsoleOrgOption = Schema.Struct({
  accountID: Schema.String,
  accountEmail: Schema.String,
  accountUrl: Schema.String,
  orgID: Schema.String,
  orgName: Schema.String,
  active: Schema.Boolean,
})

const ConsoleOrgList = Schema.Struct({
  orgs: Schema.Array(ConsoleOrgOption),
})

export const ConsoleSwitchPayload = Schema.Struct({
  accountID: AccountID,
  orgID: OrgID,
})

const ToolIDs = Schema.Array(Schema.String).annotate({ identifier: "ToolIDs" })
const ToolListItem = Schema.Struct({
  id: Schema.String,
  description: Schema.String,
  parameters: Schema.Unknown,
}).annotate({ identifier: "ToolListItem" })
const ToolList = Schema.Array(ToolListItem).annotate({ identifier: "ToolList" })
export const ToolListQuery = Schema.Struct({
  ...WorkspaceRoutingQueryFields,
  provider: ProviderV2.ID,
  model: ModelV2.ID,
})

export const BackgroundCancelQuery = Schema.Struct({
  ...WorkspaceRoutingQueryFields,
  toolResultForSessionID: Schema.optionalKey(SessionID),
  requestedBySessionID: Schema.optionalKey(SessionID),
})

const WorktreeList = Schema.Array(Schema.String)
const WorktreeErrorName = Schema.Union([
  Schema.Literal("WorktreeNotGitError"),
  Schema.Literal("WorktreeNameGenerationFailedError"),
  Schema.Literal("WorktreeCreateFailedError"),
  Schema.Literal("WorktreeStartCommandFailedError"),
  Schema.Literal("WorktreeRemoveFailedError"),
  Schema.Literal("WorktreeResetFailedError"),
  Schema.Literal("WorktreeListFailedError"),
])
export class WorktreeApiError extends Schema.ErrorClass<WorktreeApiError>("WorktreeError")(
  {
    name: WorktreeErrorName,
    data: Schema.Struct({ message: Schema.String }),
  },
  { httpApiStatus: 400 },
) {}
export const SessionListQuery = Schema.Struct({
  ...WorkspaceRoutingQueryFields,
  roots: Schema.optional(QueryBoolean),
  start: Schema.optional(Schema.NumberFromString),
  cursor: Schema.optional(Schema.NumberFromString),
  search: Schema.optional(Schema.String),
  limit: Schema.optional(Schema.NumberFromString),
  archived: Schema.optional(QueryBoolean),
})

export const RunningCall = Schema.Struct({
  id: Schema.String.annotate({
    description:
      "The job, which `experimental.background.cancel` takes. For a subagent (`tool` is `task`), the ID its launch gave the model. For what a plugin runs, the plugin's ID",
  }),
  tool: Schema.String,
  command: Schema.String.annotate({ description: "The command, what another tool was asked, or the title of a subagent, on one line" }),
  leftByStop: Schema.Boolean.annotate({
    description: "It moved by itself during the turn a person then stopped, so its end starts no turn",
  }),
  childSessionID: Schema.optional(Schema.String).annotate({ description: "The session of a background subagent" }),
  run: Schema.optional(Schema.String).annotate({
    description: "Names the current run of a background subagent. It is another one once the subagent has been continued",
  }),
}).annotate({ identifier: "BackgroundCall" })
export const StoppedCall = Schema.Struct({
  ...RunningCall.fields,
  ended: Schema.Boolean.annotate({
    description:
      "True for a command whose process is gone, for a call that had ended by itself and for a subagent whose turn is over or that its plugin told to stop. Otherwise it was only told to stop: a command or a subagent had not ended after 10 seconds, and another tool can ignore it",
  }),
  unknown: Schema.optional(Schema.Literal(true)).annotate({
    description:
      "Nobody knows this ID, so `ended` is false: it ended before and is forgotten, or never was the session's. `tool` and `command` are empty then",
  }),
  continued: Schema.optional(Schema.Boolean).annotate({
    description: "The stop named an earlier run of this subagent, so nothing was stopped",
  }),
}).annotate({ identifier: "BackgroundCallStopped" })
export const StopLeftPayload = Schema.Struct({
  calls: Schema.optional(
    Schema.Array(Schema.Union([Schema.String, Schema.Struct({ id: Schema.String, run: Schema.optional(Schema.String) })])),
  ).annotate({
    description:
      "Stop exactly these, by ID, also what somebody put in the background on purpose. A stop that comes late then cannot end the calls of a later turn. A continued subagent keeps its ID, so send its `run` along: a later run is not stopped",
  }),
})

export const ExperimentalPaths = {
  capabilities: "/experimental/capabilities",
  console: "/experimental/console",
  consoleOrgs: "/experimental/console/orgs",
  consoleSwitch: "/experimental/console/switch",
  tool: "/experimental/tool",
  toolIDs: "/experimental/tool/ids",
  worktree: "/experimental/worktree",
  worktreeReset: "/experimental/worktree/reset",
  session: "/experimental/session",
  sessionBackground: "/experimental/session/:sessionID/background",
  sessionRunning: "/experimental/session/:sessionID/background/running",
  sessionStopLeft: "/experimental/session/:sessionID/background/stop",
  sessionBackgroundChanged: "/experimental/session/:sessionID/background/changed",
  sessionBackgroundWake: "/experimental/session/:sessionID/background/:itemID/wake",
  backgroundCancel: "/experimental/background/:jobID/cancel",
  resource: "/experimental/resource",
} as const

export const ExperimentalApi = HttpApi.make("experimental")
  .add(
    HttpApiGroup.make("experimental")
      .add(
        HttpApiEndpoint.get("capabilities", ExperimentalPaths.capabilities, {
          query: WorkspaceRoutingQuery,
          success: described(CapabilitiesResponse, "Experimental capabilities"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "experimental.capabilities.get",
            summary: "Get experimental capabilities",
            description: "Get experimental features enabled on the OpenCode server.",
          }),
        ),
        HttpApiEndpoint.get("console", ExperimentalPaths.console, {
          query: WorkspaceRoutingQuery,
          success: described(ConsoleStateResponse, "Active Console provider metadata"),
          error: HttpApiError.InternalServerError,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "experimental.console.get",
            summary: "Get active Console provider metadata",
            description: "Get the active Console org name and the set of provider IDs managed by that Console org.",
          }),
        ),
        HttpApiEndpoint.get("consoleOrgs", ExperimentalPaths.consoleOrgs, {
          query: WorkspaceRoutingQuery,
          success: described(ConsoleOrgList, "Switchable Console orgs"),
          error: HttpApiError.InternalServerError,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "experimental.console.listOrgs",
            summary: "List switchable Console orgs",
            description: "Get the available Console orgs across logged-in accounts, including the current active org.",
          }),
        ),
        HttpApiEndpoint.post("consoleSwitch", ExperimentalPaths.consoleSwitch, {
          query: WorkspaceRoutingQuery,
          payload: ConsoleSwitchPayload,
          success: described(Schema.Boolean, "Switch success"),
          error: HttpApiError.BadRequest,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "experimental.console.switchOrg",
            summary: "Switch active Console org",
            description: "Persist a new active Console account/org selection for the current local OpenCode state.",
          }),
        ),
        HttpApiEndpoint.get("tool", ExperimentalPaths.tool, {
          query: ToolListQuery,
          success: described(ToolList, "Tools"),
          error: HttpApiError.BadRequest,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "tool.list",
            summary: "List tools",
            description:
              "Get a list of available tools with their JSON schema parameters for a specific provider and model combination.",
          }),
        ),
        HttpApiEndpoint.get("toolIDs", ExperimentalPaths.toolIDs, {
          query: WorkspaceRoutingQuery,
          success: described(ToolIDs, "Tool IDs"),
          error: HttpApiError.BadRequest,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "tool.ids",
            summary: "List tool IDs",
            description:
              "Get a list of all available tool IDs, including both built-in tools and dynamically registered tools.",
          }),
        ),
        HttpApiEndpoint.get("worktree", ExperimentalPaths.worktree, {
          query: WorkspaceRoutingQuery,
          success: described(WorktreeList, "List of worktree directories"),
          error: WorktreeApiError,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "worktree.list",
            summary: "List worktrees",
            description: "List all sandbox worktrees for the current project.",
          }),
        ),
        HttpApiEndpoint.post("worktreeCreate", ExperimentalPaths.worktree, {
          disableCodecs: true,
          query: WorkspaceRoutingQuery,
          payload: [HttpApiSchema.NoContent, Worktree.CreateInput],
          success: described(Worktree.Info, "Worktree created"),
          error: WorktreeApiError,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "worktree.create",
            summary: "Create worktree",
            description: "Create a new git worktree for the current project and run any configured startup scripts.",
          }),
        ),
        HttpApiEndpoint.delete("worktreeRemove", ExperimentalPaths.worktree, {
          query: WorkspaceRoutingQuery,
          payload: Worktree.RemoveInput,
          success: described(Schema.Boolean, "Worktree removed"),
          error: WorktreeApiError,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "worktree.remove",
            summary: "Remove worktree",
            description: "Remove a git worktree and delete its branch.",
          }),
        ),
        HttpApiEndpoint.post("worktreeReset", ExperimentalPaths.worktreeReset, {
          query: WorkspaceRoutingQuery,
          payload: Worktree.ResetInput,
          success: described(Schema.Boolean, "Worktree reset"),
          error: WorktreeApiError,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "worktree.reset",
            summary: "Reset worktree",
            description: "Reset a worktree branch to the primary default branch.",
          }),
        ),
        HttpApiEndpoint.get("session", ExperimentalPaths.session, {
          query: SessionListQuery,
          success: described(Schema.Array(Session.GlobalInfo), "List of sessions"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "experimental.session.list",
            summary: "List sessions",
            description:
              "Get a list of all OpenCode sessions across projects, sorted by most recently updated. Archived sessions are excluded by default.",
          }),
        ),
        HttpApiEndpoint.post("sessionBackground", ExperimentalPaths.sessionBackground, {
          params: { sessionID: SessionID },
          query: WorkspaceRoutingQuery,
          success: described(Schema.Boolean, "Backgrounded subagents"),
          error: HttpApiError.BadRequest,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "experimental.session.background",
            summary: "Background subagents",
            description:
              "Detach any synchronous subagents currently blocking the session and continue them in the background.",
          }),
        ),
        HttpApiEndpoint.get("sessionRunning", ExperimentalPaths.sessionRunning, {
          params: { sessionID: SessionID },
          query: WorkspaceRoutingQuery,
          success: described(Schema.Array(RunningCall), "What the session runs in the background"),
          error: HttpApiError.BadRequest,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "experimental.session.running",
            summary: "List background work",
            description:
              "The bash commands and other tool calls a session runs in the background, oldest first, then the subagents that work for it in the background. What else plugins run comes last, such as monitors and subagents that wait in a queue. Ask after an abort what still runs.",
          }),
        ),
        HttpApiEndpoint.post("sessionStopLeft", ExperimentalPaths.sessionStopLeft, {
          params: { sessionID: SessionID },
          query: WorkspaceRoutingQuery,
          payload: [HttpApiSchema.NoContent, StopLeftPayload],
          success: described(Schema.Array(StoppedCall), "Every call it told to stop, and every ID in `calls`, and whether it has ended"),
          error: HttpApiError.BadRequest,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "experimental.session.stopLeft",
            summary: "Stop what a stopped turn left running",
            description:
              "Stop the calls that moved to the background by themselves during the turn a person then stopped (`leftByStop`). Work somebody put in the background on purpose goes on, and once another turn has begun nothing is stopped. With `calls`, stop exactly those instead, whoever put them in the background; a subagent stops together with those it launched, and what a plugin runs is stopped by that plugin.",
          }),
        ),
        HttpApiEndpoint.get("sessionBackgroundList", ExperimentalPaths.sessionBackground, {
          params: { sessionID: SessionID },
          query: WorkspaceRoutingQuery,
          success: described(Schema.Array(BackgroundActivityEvent.Item), "What runs outside the session's turn"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "experimental.background.list",
            summary: "List background items",
            description:
              "List what runs for a session outside its turn: its own background commands and whatever plugins run, such as subagents and monitors. An ended item is listed until the model has read its result.",
          }),
        ),
        HttpApiEndpoint.post("sessionBackgroundChanged", ExperimentalPaths.sessionBackgroundChanged, {
          params: { sessionID: SessionID },
          query: WorkspaceRoutingQuery,
          success: described(Schema.Boolean, "Viewers were told"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "experimental.background.changed",
            summary: "Report changed background items",
            description:
              "For the plugin that runs background items: publish session.background.changed, so viewers list the session's items again.",
          }),
        ),
        HttpApiEndpoint.post("sessionBackgroundWake", ExperimentalPaths.sessionBackgroundWake, {
          params: { sessionID: SessionID, itemID: Schema.String },
          query: WorkspaceRoutingQuery,
          payload: Schema.Struct({ wake: BackgroundActivityEvent.Wake }),
          success: described(BackgroundActivityEvent.Switched, "What the item's result does now"),
          error: [
            HttpApiError.BadRequest,
            ApiNotFoundError,
            SendNowRefusedError,
            OwnerSealedError,
            ProtectedMessageHistoryError,
            ConflictError,
            ExecutionHomeElsewhereError,
            AmbiguousSessionAuthorityError,
          ],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "experimental.background.wake",
            summary: "Switch what a background item's result does",
            description:
              "Choose whether an item's result starts a turn or is read with the next message. Answers with what will really happen; late is true when the result had already started a turn or been read. Switching a result that is already stored to start a turn starts it now. Fails with 404 when nobody delivers a result for the item, and with 409 when a stored result cannot start a turn because the session is paused or archived.",
          }),
        ),
        HttpApiEndpoint.post("backgroundCancel", ExperimentalPaths.backgroundCancel, {
          params: { jobID: Schema.String },
          query: BackgroundCancelQuery,
          success: described(Schema.Boolean, "Whether a running job was stopped"),
          error: [HttpApiError.BadRequest, ConflictError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "experimental.background.cancel",
            summary: "Cancel a background job",
            description:
              "Stop a running background job. An optional toolResultForSessionID scopes the stop to a running background Bash job of that session and marks a winning stop as reported by background_cancel. For a person's stop, an optional requestedBySessionID scopes it to a running background Bash job of that session without that mark; a job of another session answers 409. Returns true only when this request stopped the job.",
          }),
        ),
        HttpApiEndpoint.get("resource", ExperimentalPaths.resource, {
          query: WorkspaceRoutingQuery,
          success: described(Schema.Record(Schema.String, MCP.Resource), "MCP resources"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "experimental.resource.list",
            summary: "Get MCP resources",
            description: "Get all available MCP resources from connected servers. Optionally filter by name.",
          }),
        ),
      )
      .annotateMerge(
        OpenApi.annotations({
          title: "experimental",
          description: "Experimental HttpApi read-only routes.",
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
