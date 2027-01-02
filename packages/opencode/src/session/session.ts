import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { Slug } from "@opencode-ai/core/util/slug"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { serviceUse } from "@opencode-ai/core/effect/service-use"
import path from "path"
import { BackgroundJob } from "@/background/job"
import { ShellJobRecord } from "@/tool/shell/job-record"
import { Decimal } from "decimal.js"
import type { ProviderMetadata, Usage } from "@opencode-ai/llm"
import { InstallationVersion } from "@opencode-ai/core/installation/version"
import { Database } from "@opencode-ai/core/database/database"
import { DatabaseTransaction } from "@opencode-ai/core/database/transaction"
import { SessionMaintenance } from "@opencode-ai/core/database/session-maintenance"
import { EventV2Bridge } from "@/event-v2-bridge"
import { SessionV2 } from "@opencode-ai/core/session"
import * as SessionExecutionLocal from "@opencode-ai/core/session/execution/local"
import { locationServiceMapLayer } from "@opencode-ai/core/location-services"

import { NotFoundError } from "@/storage/storage"
import { OwnerQuiescence } from "@/owner/quiescence"
import { MessageHistoryState } from "@/session/message-history-state"
import { eq } from "drizzle-orm"
import { getColumns } from "drizzle-orm"
import { and } from "drizzle-orm"
import { gte } from "drizzle-orm"
import { isNull } from "drizzle-orm"
import { desc } from "drizzle-orm"
import { like } from "drizzle-orm"
import { sql } from "drizzle-orm"
import { inArray } from "drizzle-orm"
import { lt } from "drizzle-orm"
import { or } from "drizzle-orm"
import type { SQL } from "drizzle-orm"
import { MessageTable, PartTable, SessionTable } from "@opencode-ai/core/session/sql"
import { ProjectTable } from "@opencode-ai/core/project/sql"
import { MessageV2 } from "./message-v2"
import { SessionAbort } from "./abort"
import { MachineProvenance } from "./machine-provenance"
import { hasApprovedCallbackClaim, mergeMetadata } from "@opencode-ai/schema/machine-provenance"
import { MovedPromptAliases } from "./moved-prompt-aliases"
import { ApprovedCallbackClaim } from "./approved-callback-claim"
import { AutoSwitchSchema } from "./auto-switch-schema"
import { CybersecPreservation } from "./cybersec-preservation"
import { NextTurn } from "./next-turn"
import { LiveEvents } from "./live-events"
import type { InstanceContext } from "../project/instance-context"
import { InstanceState } from "@/effect/instance-state"
import { isRecord } from "@/util/record"
import { Snapshot } from "@/snapshot"
import { ProjectV2 } from "@opencode-ai/core/project"
import { WorkspaceV2 } from "@opencode-ai/core/workspace"
import { SessionID, MessageID, PartID } from "./schema"
import { SessionTitle } from "./title"

import type { Provider } from "@/provider/provider"
import { Global } from "@opencode-ai/core/global"
import { Effect, Layer, Option, Context, Schema, Types } from "effect"
import { NonNegativeInt, optional } from "@opencode-ai/core/schema"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { SessionMessage } from "@opencode-ai/schema/session-message"
import type { SessionPauseEvent } from "@opencode-ai/schema/session-pause-event"

const parentTitlePrefix = "New session - "
const childTitlePrefix = "Child session - "

export function isDefaultTitle(title: string) {
  return new RegExp(
    `^(${parentTitlePrefix}|${childTitlePrefix})\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$`,
  ).test(title)
}

type SessionRow = typeof SessionTable.$inferSelect
const sessionColumns = getColumns(SessionTable)

export function fromRow(row: SessionRow): Info {
  const vibeterm = row.metadata?.vibeterm
  const transferSourceHold = isRecord(vibeterm) ? vibeterm.transferSourceHold : undefined
  const summary =
    row.summary_additions !== null || row.summary_deletions !== null || row.summary_files !== null
      ? {
          additions: row.summary_additions ?? 0,
          deletions: row.summary_deletions ?? 0,
          files: row.summary_files ?? 0,
          diffs: row.summary_diffs ?? undefined,
        }
      : undefined
  const share = row.share_url ? { url: row.share_url } : undefined
  const revert = row.revert
    ? {
        messageID: MessageID.make(row.revert.messageID),
        partID: row.revert.partID ? PartID.make(row.revert.partID) : undefined,
        snapshot: row.revert.snapshot,
        diff: row.revert.diff,
        kept: row.revert.kept?.map((id) => MessageID.make(id)),
      }
    : undefined
  return {
    id: row.id,
    slug: row.slug,
    projectID: row.project_id,
    workspaceID: row.workspace_id ?? undefined,
    directory: row.directory,
    path: row.path ?? undefined,
    parentID: row.parent_id ?? undefined,
    title: row.title,
    agent: row.agent ?? undefined,
    model: row.model
      ? {
          id: ModelV2.ID.make(row.model.id),
          providerID: ProviderV2.ID.make(row.model.providerID),
          variant: row.model.variant,
        }
      : undefined,
    version: row.version,
    summary,
    cost: row.cost,
    tokens: {
      input: row.tokens_input,
      output: row.tokens_output,
      reasoning: row.tokens_reasoning,
      cache: {
        read: row.tokens_cache_read,
        write: row.tokens_cache_write,
      },
    },
    share,
    metadata: mergeMetadata(row.id, row.metadata ?? undefined,
      transferSourceHold === undefined ? undefined : { vibeterm: { transferSourceHold } }),
    revert,
    permission: row.permission ? [...row.permission] : undefined,
    time: {
      created: row.time_created,
      updated: row.time_updated,
      compacting: row.time_compacting ?? undefined,
      archived: row.time_archived ?? undefined,
    },
  }
}

export function toRow(info: Info) {
  return {
    id: info.id,
    project_id: info.projectID,
    workspace_id: info.workspaceID,
    parent_id: info.parentID,
    slug: info.slug,
    directory: info.directory,
    path: info.path,
    title: info.title,
    agent: info.agent,
    model: info.model,
    version: info.version,
    share_url: info.share?.url,
    summary_additions: info.summary?.additions,
    summary_deletions: info.summary?.deletions,
    summary_files: info.summary?.files,
    summary_diffs: info.summary?.diffs,
    metadata: info.metadata,
    cost: info.cost ?? 0,
    tokens_input: (info.tokens ?? EmptyTokens).input,
    tokens_output: (info.tokens ?? EmptyTokens).output,
    tokens_reasoning: (info.tokens ?? EmptyTokens).reasoning,
    tokens_cache_read: (info.tokens ?? EmptyTokens).cache.read,
    tokens_cache_write: (info.tokens ?? EmptyTokens).cache.write,
    revert: info.revert
      ? {
          messageID: SessionMessage.ID.make(info.revert.messageID),
          partID: info.revert.partID,
          snapshot: info.revert.snapshot,
          diff: info.revert.diff,
          kept: info.revert.kept?.map((id) => SessionMessage.ID.make(id)),
        }
      : null,
    permission: info.permission,
    time_created: info.time.created,
    time_updated: info.time.updated,
    time_compacting: info.time.compacting,
    time_archived: info.time.archived,
  }
}

function getForkedTitle(title: string): string {
  const match = title.match(/^(.+) \(fork #(\d+)\)$/)
  if (match) {
    const base = match[1]
    const num = parseInt(match[2], 10)
    return `${base} (fork #${num + 1})`
  }
  return `${title} (fork #1)`
}

// A tool the fork caught mid-run has started but its outcome is unknown. It gets the state an abort leaves,
// marked interrupted so the forked session never treats it as pending work.
function settlePart(part: SessionV1.Part, end: number): SessionV1.Part {
  if (part.type === "tool" && (part.state.status === "pending" || part.state.status === "running"))
    return {
      ...part,
      state: {
        status: "error",
        input: part.state.input,
        error: "Session was forked while this tool was running: the command executed, its result is unknown",
        metadata: { ...(part.state.status === "running" ? part.state.metadata : {}), interrupted: true, forked: true },
        time: { start: part.state.status === "running" ? part.state.time.start : end, end },
      },
    }
  if ((part.type === "text" || part.type === "reasoning") && part.time && part.time.end === undefined)
    return { ...part, time: { ...part.time, end } }
  return part
}

// Work the source session still has in the background reports its end there only. The answer the call got so far
// promises that report, so without this the copy would wait for it.
const disownBackgroundWork = Effect.fnUntraced(function* (background: BackgroundJob.Interface, part: SessionV1.Part) {
  if (part.type !== "tool" || part.state.status !== "completed" || part.state.metadata.background !== true) return part
  const id: unknown = part.state.metadata.jobId
  if (typeof id !== "string" || (yield* background.get(id))?.status !== "running") return part
  const output = `${part.state.output}\n\nThis session is a copy made while ${id} was running. It belongs to the original session, and only that one is told how it ends: do not wait for it here.`
  return { ...part, state: { ...part.state, output } }
})

export function withoutRoutingJournals(metadata: Info["metadata"]) {
  if (!metadata) return undefined
  const { movedPromptAliases, answeredMovedPrompts, ...rest } = metadata
  const incoming: unknown = rest.vibeterm
  if (!isRecord(incoming)) return rest
  if (!("autoSwitch" in incoming || "autoSwitchEpisode" in incoming || "cybersecPreservation" in incoming ||
    "nextTurn" in incoming || "transferSourceHold" in incoming || hasApprovedCallbackClaim(metadata))) {
    return rest
  }
  const { autoSwitch, autoSwitchEpisode, cybersecPreservation, nextTurn, approvedCallbackClaim, transferSourceHold, ...vibeterm } = incoming
  return { ...rest, vibeterm }
}

type ForkAsked = { readonly route: string; readonly messageId?: MessageID }

function forkMetadata(metadata: Info["metadata"], sessionId: SessionID, forkedFrom: SessionID, asked?: ForkAsked) {
  const result = structuredClone(metadata) ?? {}
  const lineage: unknown = result.vibeterm?.lineage
  result.vibeterm = {
    ...result.vibeterm,
    lineage: {
      sessionId,
      kind: "native-fork",
      originalObjectId: forkedFrom,
      ...(typeof lineage === "object" && lineage !== null && "sessionId" in lineage && lineage.sessionId === forkedFrom
        ? { sourceLineage: lineage }
        : {}),
    },
  }
  // Only the caller knows what made this copy; the source's own record says how the source was made.
  delete result.vibeterm.copyRequest
  if (asked) result.vibeterm.copyRequest = { sessionId, ...asked }
  delete result.vibeterm.lastExecution
  delete result.vibeterm.transferHome
  delete result.vibeterm.transferPending
  delete result.vibeterm.transferReplica
  delete result.vibeterm.transferSourceHold
  // A pause belongs to the session that was paused, never to its copy.
  delete result.pause
  delete result.parkedChildResubmissions
  return result
}

function sessionPath(worktree: string, cwd: string) {
  return path.relative(path.resolve(worktree), cwd).replaceAll("\\", "/")
}

const Summary = Schema.Struct({
  additions: Schema.Finite,
  deletions: Schema.Finite,
  files: Schema.Finite,
  diffs: optional(Schema.Array(Snapshot.FileDiff)),
})

const Tokens = Schema.Struct({
  input: Schema.Finite,
  output: Schema.Finite,
  reasoning: Schema.Finite,
  cache: Schema.Struct({
    read: Schema.Finite,
    write: Schema.Finite,
  }),
})

const EmptyTokens = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }

const Share = Schema.Struct({
  url: Schema.String,
})

// Legacy HTTP accepted negative values here. Keep archive timestamps permissive
// while excluding non-finite values that cannot round-trip through JSON.
export const ArchivedTimestamp = Schema.Finite

const Time = Schema.Struct({
  created: NonNegativeInt,
  updated: NonNegativeInt,
  compacting: optional(NonNegativeInt),
  archived: optional(ArchivedTimestamp),
})

const Revert = Schema.Struct({
  messageID: MessageID,
  partID: optional(PartID),
  snapshot: optional(Schema.String),
  diff: optional(Schema.String),
  kept: optional(Schema.Array(MessageID)).annotate({
    description: "Messages stored since the revert that start no turn, such as notices. They are not part of it and stay",
  }),
})

export const Model = Schema.Struct({
  id: ModelV2.ID,
  providerID: ProviderV2.ID,
  variant: optional(Schema.String),
})

export const Metadata = Schema.Record(Schema.String, Schema.Any).annotate({
  description: "Session metadata; vibeterm.lastExecution is the latest actual same-session runner admission, ordered by at, executionId, machineId.",
})

export const Info = Schema.Struct({
  id: SessionID,
  slug: Schema.String,
  projectID: ProjectV2.ID,
  workspaceID: optional(WorkspaceV2.ID),
  directory: Schema.String,
  path: optional(Schema.String),
  parentID: optional(SessionID),
  summary: optional(Summary),
  cost: optional(Schema.Finite),
  tokens: optional(Tokens),
  share: optional(Share),
  title: Schema.String,
  agent: optional(Schema.String),
  model: optional(Model),
  version: Schema.String,
  metadata: optional(Metadata),
  time: Time,
  permission: optional(PermissionV1.Ruleset),
  revert: optional(Revert),
}).annotate({ identifier: "Session" })
export type Info = Types.DeepMutable<Schema.Schema.Type<typeof Info>>

export const ProjectInfo = Schema.Struct({
  id: ProjectV2.ID,
  name: optional(Schema.String),
  worktree: Schema.String,
}).annotate({ identifier: "ProjectSummary" })
export type ProjectInfo = Types.DeepMutable<Schema.Schema.Type<typeof ProjectInfo>>

export const GlobalInfo = Schema.Struct({
  ...Info.fields,
  project: Schema.NullOr(ProjectInfo),
}).annotate({ identifier: "GlobalSession" })
export type GlobalInfo = Types.DeepMutable<Schema.Schema.Type<typeof GlobalInfo>>

export const CreateInput = Schema.optional(
  Schema.Struct({
    parentID: Schema.optional(SessionID),
    title: Schema.optional(Schema.String),
    agent: Schema.optional(Schema.String),
    model: Schema.optional(Model),
    metadata: Schema.optional(Metadata),
    permission: Schema.optional(PermissionV1.Ruleset),
    workspaceID: Schema.optional(WorkspaceV2.ID),
    titleModel: Schema.optional(SessionTitle.ModelChoice).annotate({
      description: "The model that writes this session's generated title instead of the configured one. Unused with a title",
    }),
  }),
)
export type CreateInput = Types.DeepMutable<Schema.Schema.Type<typeof CreateInput>>

// v2's fork copies only settled history; `unsettled` lets a v1 caller ask for that ("exclude") or for a
// settled copy of the in-flight assistant message ("settle"). Omitted keeps the raw copy older callers get.
export const ForkUnsettled = Schema.Literals(["exclude", "settle"]).annotate({
  description:
    "How to copy an assistant message that is still streaming: exclude drops it, settle copies it completed with every unfinished tool marked interrupted. Omitted copies it as is.",
})
export type ForkUnsettled = Schema.Schema.Type<typeof ForkUnsettled>

export const ForkHistory = Schema.Literals(["all", "context"]).annotate({
  description:
    "Which messages to copy: all of them, or context, the part the next turn reads (from the latest compaction on, with its kept tail). Defaults to all.",
})
export type ForkHistory = Schema.Schema.Type<typeof ForkHistory>

function zeroTokens<T extends { cache: object }>(tokens: T): T {
  return { ...tokens, input: 0, output: 0, reasoning: 0, cache: { ...tokens.cache, read: 0, write: 0 }, ...("total" in tokens && { total: 0 }) }
}

export const ForkInput = Schema.Struct({
  sessionID: SessionID,
  messageID: Schema.optional(MessageID),
  id: Schema.optional(
    SessionID.annotate({
      description: "ID for the new session, so a caller can name it before the copy finishes. Generated when omitted.",
    }),
  ),
  unsettled: Schema.optional(ForkUnsettled),
  history: Schema.optional(ForkHistory),
  parentID: Schema.optional(
    SessionID.annotate({
      description: "Session the copy belongs to as a child, the way a subagent's session does. A top-level session when omitted.",
    }),
  ),
  title: Schema.optional(
    Schema.String.annotate({ description: "Title of the copy. Defaults to the source's title with a fork number." }),
  ),
  permission: Schema.optional(
    PermissionV1.Ruleset.annotate({ description: "Permission rules of the copy, as session.create takes them. None when omitted." }),
  ),
  route: Schema.optional(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)).annotate({
      description: "What asks for the copy, such as tui:fork-dialog, kept in the copy's metadata. Defaults to http.",
    }),
  ),
})
export type ForkInput = Schema.Schema.Type<typeof ForkInput>
export const GetInput = SessionID
export const ChildrenInput = SessionID
export const RemoveInput = SessionID
export const SetTitleInput = Schema.Struct({ sessionID: SessionID, title: Schema.String })
export const SetArchivedInput = Schema.Struct({
  sessionID: SessionID,
  time: Schema.optional(ArchivedTimestamp),
})
export const SetMetadataInput = Schema.Struct({
  sessionID: SessionID,
  metadata: Metadata,
})
export const SetPermissionInput = Schema.Struct({
  sessionID: SessionID,
  permission: PermissionV1.Ruleset,
})
export const SetRevertInput = Schema.Struct({
  sessionID: SessionID,
  revert: Schema.optional(Revert),
  summary: Schema.optional(Summary),
})
export const MessagesInput = Schema.Struct({
  sessionID: SessionID,
  limit: Schema.optional(NonNegativeInt),
})
export type ListInput = {
  directory?: string
  scope?: "project"
  path?: string
  workspaceID?: WorkspaceV2.ID
  roots?: boolean
  start?: number
  search?: string
  limit?: number
}

export type GlobalListInput = {
  directory?: string
  roots?: boolean
  start?: number
  cursor?: number
  search?: string
  limit?: number
  archived?: boolean
}

export const Event = {
  Created: SessionV1.Event.Created,
  Updated: SessionV1.Event.Updated,
  Deleted: SessionV1.Event.Deleted,
  Diff: SessionV1.Event.Diff,
  Error: SessionV1.Event.Error,
}

export function plan(input: { slug: string; time: { created: number } }, instance: InstanceContext) {
  const base = instance.project.vcs
    ? path.join(instance.worktree, ".opencode", "plans")
    : path.join(Global.Path.data, "plans")
  return path.join(base, [input.time.created, input.slug].join("-") + ".md")
}

export const getUsage = (input: { model: Provider.Model; usage: Usage; metadata?: ProviderMetadata }) => {
  const finite = (value: number) => (Number.isFinite(value) ? value : 0)
  const safe = (value: number) => Math.max(0, finite(value))
  const inputTokens = safe(input.usage.inputTokens ?? 0)
  const outputTokens = safe(input.usage.outputTokens ?? 0)
  const reasoningTokens = safe(input.usage.reasoningTokens ?? 0)

  const cacheReadInputTokens = safe(input.usage.cacheReadInputTokens ?? 0)
  const cacheWriteInputTokens = safe(
    Number(
      input.usage.cacheWriteInputTokens ??
        input.metadata?.["anthropic"]?.["cacheCreationInputTokens"] ??
        // google-vertex-anthropic returns metadata under "vertex" key
        // (AnthropicMessagesLanguageModel custom provider key from 'vertex.anthropic.messages')
        input.metadata?.["vertex"]?.["cacheCreationInputTokens"] ??
        // @ts-expect-error
        input.metadata?.["bedrock"]?.["usage"]?.["cacheWriteInputTokens"] ??
        // @ts-expect-error
        input.metadata?.["venice"]?.["usage"]?.["cacheCreationInputTokens"] ??
        0,
    ),
  )

  // AI SDK v6 normalized inputTokens to include cached tokens across all providers
  // (including Anthropic/Bedrock which previously excluded them). Always subtract cache
  // tokens to get the non-cached input count for separate cost calculation.
  const adjustedInputTokens = safe(inputTokens - cacheReadInputTokens - cacheWriteInputTokens)

  const total = input.usage.totalTokens

  const tokens = {
    total,
    input: adjustedInputTokens,
    output: safe(outputTokens - reasoningTokens),
    reasoning: reasoningTokens,
    cache: {
      write: cacheWriteInputTokens,
      read: cacheReadInputTokens,
    },
  }

  // Only the answer's own `usage.speed` proves that Claude fast mode ran, so an answer without it is priced as
  // regular. It names no model either: what ran is recorded only when the answer said it.
  const standard = input.model.standard
  const answered = input.metadata?.["anthropic"]?.["usage"]
  const speed = isRecord(answered) ? answered.speed : undefined
  const cost = standard && speed !== "fast" ? standard.cost : input.model.cost
  const effectiveModelID =
    standard && (speed === "fast" ? input.model.id : speed === "standard" ? ModelV2.ID.make(standard.id) : undefined)
  const contextTokens = inputTokens
  // The catalog repeats a model's own tier as `experimentalOver200K`, whatever size that one starts at, so those
  // rates count only for a model without tiers.
  const costInfo =
    cost?.tiers
      ?.filter((item) => item.tier.type === "context" && contextTokens > item.tier.size)
      .sort((a, b) => b.tier.size - a.tier.size)[0] ??
    (!cost?.tiers?.length && cost?.experimentalOver200K && contextTokens > 200_000 ? cost.experimentalOver200K : cost)
  const totalNanoAiu = input.metadata?.["copilot"]?.["totalNanoAiu"]
  return {
    cost:
      typeof totalNanoAiu === "number" && Number.isFinite(totalNanoAiu) && totalNanoAiu >= 0
        ? new Decimal(totalNanoAiu).div(100_000_000_000).toNumber()
        : safe(
            new Decimal(0)
              .add(new Decimal(tokens.input).mul(finite(costInfo?.input ?? 0)).div(1_000_000))
              .add(new Decimal(tokens.output).mul(finite(costInfo?.output ?? 0)).div(1_000_000))
              .add(new Decimal(tokens.cache.read).mul(finite(costInfo?.cache?.read ?? 0)).div(1_000_000))
              .add(new Decimal(tokens.cache.write).mul(finite(costInfo?.cache?.write ?? 0)).div(1_000_000))
              // TODO: update models.dev to have better pricing model, for now:
              // charge reasoning tokens at the same rate as output tokens
              .add(new Decimal(tokens.reasoning).mul(finite(costInfo?.output ?? 0)).div(1_000_000))
              .toNumber(),
          ),
    tokens,
    ...(effectiveModelID && { effectiveModelID }),
  }
}

export class BusyError extends Schema.TaggedErrorClass<BusyError>()("SessionBusyError", {
  sessionID: SessionID,
}) {}

export class ApprovedCallbackClaimError extends Schema.TaggedErrorClass<ApprovedCallbackClaimError>()(
  "ApprovedCallbackClaimError",
  { sessionID: SessionID, message: Schema.String },
) {}

export type NotFound = NotFoundError
export type RemovalError = MessageHistoryState.Error | MachineProvenance.TransferPending | ApprovedCallbackClaimError

export interface Interface {
  readonly list: (input?: ListInput) => Effect.Effect<Info[]>
  readonly listGlobal: (input?: GlobalListInput) => Effect.Effect<GlobalInfo[]>
  readonly create: (input?: {
    parentID?: SessionID
    title?: string
    agent?: string
    model?: Schema.Schema.Type<typeof Model>
    metadata?: typeof Metadata.Type
    permission?: PermissionV1.Ruleset
    workspaceID?: WorkspaceV2.ID
    titleModel?: SessionTitle.ModelChoice
  }) => Effect.Effect<Info, MachineProvenance.ExecutionError>
  readonly fork: (input: ForkInput) => Effect.Effect<Info, NotFound | MessageHistoryState.Error | MachineProvenance.ExecutionError>
  readonly touch: (sessionID: SessionID) => Effect.Effect<void, MachineProvenance.ExecutionError>
  readonly get: (id: SessionID) => Effect.Effect<Info, NotFound>
  readonly requireExecutionHome: (id: SessionID) => Effect.Effect<Info, MachineProvenance.ExecutionError>
  readonly setTitle: (input: {
    readonly sessionID: SessionID
    readonly title: string
    readonly onlyIfDefault?: true
  }) => Effect.Effect<void>
  readonly withArchiveWrite: <A, E, R>(sessionID: SessionID, work: Effect.Effect<A, E, R>) =>
    Effect.Effect<A, E | NotFound | MessageHistoryState.Error, R>
  readonly setArchived: (input: { sessionID: SessionID; time?: number }) => Effect.Effect<void, MessageHistoryState.Error>
  readonly setMetadata: (input: typeof SetMetadataInput.Type) => Effect.Effect<void>
  readonly recordPromptMoves: (sessionID: SessionID, moves: ReadonlyMap<string, MessageID>) => Effect.Effect<void>
  readonly finishPromptMoves: (sessionID: SessionID, targets: ReadonlySet<MessageID>) => Effect.Effect<void>
  readonly setPauseMetadata: (sessionID: SessionID, pause: SessionPauseEvent.Info | null, options?: { readonly touch?: false }) => Effect.Effect<void>
  readonly setCybersecPreservation: (input: {
    readonly sessionID: SessionID
    readonly preference: CybersecPreservation.Preference
    readonly current: (session: Info) => Effect.Effect<boolean>
  }) => Effect.Effect<{ readonly status: CybersecPreservation.Status; readonly changed: boolean } | undefined, NotFound>
  readonly updateAutoSwitch: (input: {
    readonly sessionID: SessionID
    readonly revision: number
    readonly current: (session: Info) => Effect.Effect<boolean>
    readonly preference: typeof AutoSwitchSchema.Preference.Type
    readonly returnPreference?: typeof AutoSwitchSchema.Preference.Type
    readonly episode: AutoSwitchSchema.Episode | undefined
  }) => Effect.Effect<boolean>
  /** Replaces the next-turn override when its stored revision is still `revision`; false when it moved on. */
  readonly updateNextTurn: (input: {
    readonly sessionID: SessionID
    readonly revision: number
    readonly pending: NextTurn.Pending | null
    readonly current: (session: Info) => Effect.Effect<boolean>
  }) => Effect.Effect<boolean>
  /** With `expected`, writes only while the session still holds it, decided under the session write lock. */
  readonly setModel: (input: {
    sessionID: SessionID
    model: NonNullable<Info["model"]>
    expected?: ExpectedModel
  }) => Effect.Effect<ModelSwitch>
  /** Without `time`, the choice is not activity: timestamps stay as they are, as with setModel. */
  readonly setAgentModel: (input: {
    sessionID: SessionID
    agent: string
    model: NonNullable<Info["model"]>
    time?: number
    expected?: ExpectedModel
  }) => Effect.Effect<ModelSwitch>
  readonly setPermission: (input: { sessionID: SessionID; permission: PermissionV1.Ruleset }) => Effect.Effect<void>
  readonly setRevert: (input: {
    sessionID: SessionID
    revert: Info["revert"]
    summary: Info["summary"]
  }) => Effect.Effect<void>
  readonly clearRevert: (sessionID: SessionID) => Effect.Effect<void>
  readonly setSummary: (input: { sessionID: SessionID; summary: Info["summary"] }) => Effect.Effect<void>
  readonly setShare: (input: { sessionID: SessionID; share: Info["share"] }) => Effect.Effect<void>
  readonly setWorkspace: (input: { sessionID: SessionID; workspaceID: Info["workspaceID"] }) => Effect.Effect<void>
  readonly diff: (sessionID: SessionID) => Effect.Effect<Snapshot.FileDiff[]>
  readonly messages: (input: {
    sessionID: SessionID
    limit?: number
    includeDiffBodies?: boolean
  }) => Effect.Effect<SessionV1.WithParts[], NotFound>
  readonly children: (parentID: SessionID) => Effect.Effect<Info[]>
  readonly remove: (sessionID: SessionID) => Effect.Effect<void, NotFound | RemovalError>
  readonly removeMany: (sessionIDs: readonly SessionID[]) => Effect.Effect<void, RemovalError>
  readonly updateMessage: <T extends SessionV1.Info>(msg: T) => Effect.Effect<T>
  readonly createMessage: <T extends SessionV1.Info>(msg: T) => Effect.Effect<T, MachineProvenance.ExecutionError>
  /** Check admission against the current session row under the execution write lock. */
  readonly recordExecution: (
    sessionID: SessionID,
    admit?: (session: Info) => Effect.Effect<boolean>,
  ) => Effect.Effect<boolean, MachineProvenance.ExecutionError>
  readonly removeMessage: (input: { sessionID: SessionID; messageID: MessageID }) => Effect.Effect<MessageID>
  readonly removePart: (input: { sessionID: SessionID; messageID: MessageID; partID: PartID }) => Effect.Effect<PartID>
  readonly getPart: (input: {
    sessionID: SessionID
    messageID: MessageID
    partID: PartID
  }) => Effect.Effect<SessionV1.Part | undefined>
  readonly updatePart: <T extends typeof SessionV1.Part.Type>(part: T) => Effect.Effect<T>
  readonly updatePartDelta: (input: {
    sessionID: SessionID
    messageID: MessageID
    partID: PartID
    field: string
    delta: string
  }) => Effect.Effect<void>
  /** Finds the first message matching the predicate, searching newest-first. */
  readonly findMessage: (
    sessionID: SessionID,
    predicate: (msg: SessionV1.WithParts) => boolean,
  ) => Effect.Effect<Option.Option<SessionV1.WithParts>, NotFound>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/Session") {}

export const use = serviceUse(Service)

/** The agent and model a guarded switch requires the session to still hold; no variant and `default` are the same. */
export type ExpectedModel = { readonly agent: string; readonly model: NonNullable<Info["model"]> }
/** A guarded switch's outcome; when it did not apply, the agent and model its locked read saw. */
export type ModelSwitch =
  | { readonly applied: true }
  | { readonly applied: false; readonly observed: { readonly agent: string | null; readonly model: NonNullable<Info["model"]> | null } }

const decodeFormat = Schema.decodeUnknownSync(SessionV1.Format)

const sameVariant = (a: string | undefined, b: string | undefined) =>
  (a === "default" ? undefined : a) === (b === "default" ? undefined : b)

/** Whether `current` still holds `expected`'s agent, provider, model and variant. */
export const holdsExpected = (current: Info, expected: ExpectedModel) =>
  current.agent === expected.agent &&
  current.model?.providerID === expected.model.providerID &&
  current.model.id === expected.model.id &&
  sameVariant(current.model.variant, expected.model.variant)

export type Patch = Omit<Partial<Info>, "time" | "share" | "summary" | "revert" | "permission"> & {
  time?: Partial<Info["time"]>
  share?: Info["share"] | null
  summary?: Info["summary"] | null
  revert?: Info["revert"] | null
  permission?: Info["permission"] | null
}

const layer: Layer.Layer<
  Service,
  never,
  BackgroundJob.Service | RuntimeFlags.Service | Database.Service | EventV2Bridge.Service | LiveEvents.Service
> = Layer.effect(
  Service,
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    const database = yield* Database.Service
    const background = yield* BackgroundJob.Service
    const events = yield* EventV2Bridge.Service
    const live = yield* LiveEvents.Service
    const flags = yield* RuntimeFlags.Service

    const createNext = Effect.fn("Session.createNext")(function* <E extends NotFound | MessageHistoryState.Error>(input: {
      id?: SessionID
      title?: string
      agent?: string
      model?: Schema.Schema.Type<typeof Model>
      parentID?: SessionID
      workspaceID?: WorkspaceV2.ID
      directory: string
      path?: string
      metadata?: typeof Metadata.Type
      forkedFrom?: SessionID
      forkAsked?: ForkAsked
      permission?: PermissionV1.Ruleset
    }, beforePersist: Effect.Effect<void, E>) {
      const ctx = yield* InstanceState.context
      const id = SessionID.descending(input.id)
      const { messageHistory, ...incoming } = input.metadata ?? {}
      const metadata = withoutRoutingJournals(input.metadata && incoming)
      const result: Info = {
        id,
        slug: Slug.create(),
        version: InstallationVersion,
        projectID: ctx.project.id,
        directory: input.directory,
        path: input.path,
        workspaceID: input.workspaceID,
        parentID: input.parentID,
        title: input.title ?? (input.parentID ? childTitlePrefix : parentTitlePrefix) + new Date().toISOString(),
        agent: input.agent,
        model: input.model,
        metadata: input.forkedFrom ? forkMetadata(metadata, id, input.forkedFrom, input.forkAsked) : metadata,
        permission: input.permission ? [...input.permission] : undefined,
        cost: 0,
        tokens: EmptyTokens,
        time: {
          created: Date.now(),
          updated: Date.now(),
        },
      }
      const persist = Effect.fnUntraced(function* (info: Info) {
        yield* Effect.logInfo("created", info)
        yield* beforePersist
        yield* events.publish(SessionV1.Event.Created, { sessionID: info.id, info })
        return info
      })
      const parentID = input.parentID
      if (!parentID) {
        if (!input.forkedFrom) return yield* persist(result)
        return yield* live.guard(id, DatabaseTransaction.batch(db, persist(result))).pipe(Effect.catchTag("SqlError", Effect.die))
      }

      return yield* live.guard(
        id,
        DatabaseTransaction.batch(
          db,
          Effect.gen(function* () {
            const parent = yield* db
               .select(MachineProvenance.executionAuthority)
              .from(SessionTable)
              .where(eq(SessionTable.id, parentID))
              .get()
              .pipe(Effect.orDie)
             if (parent) yield* MachineProvenance.assertExecutionHome(parentID, parent)
            const vibeterm = parent?.metadata?.vibeterm
            const stored = Schema.decodeUnknownOption(AutoSwitchSchema.StoredPreference)(
              isRecord(vibeterm) ? vibeterm.autoSwitch : undefined,
            )
            const autoSwitch = Option.isSome(stored) && stored.value.sessionId === parentID ? stored.value : undefined
            const preference = autoSwitch?.preference ?? "inherit"
            const returnPreference = autoSwitch?.returnPreference ?? "inherit"
            const copyAutoSwitch = preference !== "inherit" || returnPreference !== "inherit"
            const preservation = CybersecPreservation.stored({ id: parentID, metadata: parent?.metadata ?? undefined })
            if (!copyAutoSwitch && preservation.preference === "inherit") return yield* persist(result)

            return yield* persist({
              ...result,
              metadata: {
                ...result.metadata,
                vibeterm: {
                  ...result.metadata?.vibeterm,
                  ...(copyAutoSwitch && {
                    autoSwitch: {
                      sessionId: id,
                      revision: 1,
                      preference,
                      ...(returnPreference !== "inherit" && { returnPreference }),
                    },
                  }),
                  ...(preservation.preference !== "inherit" && {
                    cybersecPreservation: { sessionId: id, preference: preservation.preference, revision: 1 },
                  }),
                },
              },
            })
          }),
        ),
      ).pipe(Effect.catchTag("SqlError", Effect.die))
    })

    const getRow = (id: SessionID) => Effect.gen(function* () {
      yield* SessionMaintenance.assertCurrent(db, id).pipe(Effect.orDie)
      const row = yield* db.select().from(SessionTable).where(eq(SessionTable.id, id)).get().pipe(Effect.orDie)
      if (!row) return yield* Effect.fail(new NotFoundError({ message: `Session not found: ${id}` }))
      return row
    })
    const get = Effect.fn("Session.get")((id: SessionID) => getRow(id).pipe(Effect.map(fromRow)))

    const requireExecutionHome = Effect.fn("Session.requireExecutionHome")(function* (id: SessionID) {
      yield* SessionMaintenance.assertCurrent(db, id).pipe(Effect.orDie)
      const row = yield* db.select({ ...sessionColumns, ...MachineProvenance.executionAuthority })
        .from(SessionTable).where(eq(SessionTable.id, id)).get().pipe(Effect.orDie)
      if (!row) return yield* Effect.die(new NotFoundError({ message: `Session not found: ${id}` }))
      yield* MachineProvenance.assertExecutionHome(id, row)
      return fromRow(row)
    })

    const list = Effect.fn("Session.list")(function* (input?: ListInput) {
      const ctx = yield* InstanceState.context
      return yield* listByProject(db, {
        projectID: ctx.project.id,
        experimentalWorkspaces: flags.experimentalWorkspaces,
        ...input,
      })
    })

    const listGlobal = Effect.fn("Session.listGlobal")(function* (input?: GlobalListInput) {
      const conditions: SQL[] = []
      if (input?.directory) conditions.push(eq(SessionTable.directory, input.directory))
      if (input?.roots) conditions.push(isNull(SessionTable.parent_id))
      if (input?.start) conditions.push(gte(SessionTable.time_updated, input.start))
      if (input?.cursor) conditions.push(lt(SessionTable.time_updated, input.cursor))
      if (input?.search) conditions.push(like(SessionTable.title, `%${input.search}%`))
      if (!input?.archived) conditions.push(isNull(SessionTable.time_archived))

      const query =
        conditions.length > 0
          ? db
              .select()
              .from(SessionTable)
              .where(and(...conditions))
          : db.select().from(SessionTable)
      const rows = yield* query
        .orderBy(desc(SessionTable.time_updated), desc(SessionTable.id))
        .limit(input?.limit ?? 100)
        .all()
        .pipe(Effect.orDie)
      const ids = [...new Set(rows.map((row) => row.project_id))]
      const projects = new Map<string, ProjectInfo>()
      if (ids.length > 0) {
        const items = yield* db
          .select({ id: ProjectTable.id, name: ProjectTable.name, worktree: ProjectTable.worktree })
          .from(ProjectTable)
          .where(inArray(ProjectTable.id, ids))
          .all()
          .pipe(Effect.orDie)
        for (const item of items) {
          projects.set(item.id, {
            id: item.id,
            name: item.name ?? undefined,
            worktree: item.worktree,
          })
        }
      }
      return rows.map((row) => ({ ...fromRow(row), project: projects.get(row.project_id) ?? null }))
    })

    const childRows = (parentID: SessionID) =>
      db
        .select()
        .from(SessionTable)
        .where(and(eq(SessionTable.parent_id, parentID)))
        .all()
        .pipe(Effect.orDie)
    const children = Effect.fn("Session.children")((parentID: SessionID) =>
      childRows(parentID).pipe(Effect.map((rows) => rows.map(fromRow))),
    )

    const planRemoval = (roots: readonly SessionRow[], covered?: ReadonlySet<SessionID>) =>
      Effect.gen(function* () {
        const ids = new Set<SessionID>()
        const postorder: Info[] = []
        const visit = (row: SessionRow): Effect.Effect<void, RemovalError> =>
          Effect.gen(function* () {
            if (ids.has(row.id)) return
            const info = fromRow(row)
            yield* MessageHistoryState.assertWritable(info)
            // Only the pending hold blocks deletion. Released replicas can be
            // removed even though they cannot admit execution here.
            yield* MachineProvenance.assertNotStagedForRemoval(row)
            if (hasApprovedCallbackClaim(row.metadata)) {
              return yield* new ApprovedCallbackClaimError({
                sessionID: row.id,
                message: "This session cannot be deleted while an approved callback claim is present.",
              })
            }
            if (covered && !covered.has(info.id)) {
              return yield* new MessageHistoryState.Error({
                sessionID: info.id,
                code: "protected-message-history",
                message: "The session tree changed during removal; retry the deletion.",
              })
            }
            ids.add(info.id)
            yield* Effect.forEach(yield* childRows(info.id), visit, { discard: true })
            postorder.push(info)
          })
        yield* Effect.forEach(roots, visit, { discard: true })
        return { ids, postorder }
      })

    const removeSessions = <E>(loadRoots: Effect.Effect<readonly SessionRow[], E>) =>
      OwnerQuiescence.activity(Effect.gen(function* () {
        const { ids } = yield* planRemoval(yield* loadRoots)
        // A broken session can be removed without instance state; job cancellation must precede the SQL write lock.
        const hasInstance = yield* InstanceState.directory.pipe(Effect.as(true), Effect.catchCause(() => Effect.succeed(false)))
        if (hasInstance) yield* Effect.forEach(ids, (id) => cancelBackgroundJobs(background, id), { discard: true })
        yield* ShellJobRecord.stopRemaining(ids)

        // Acquire the publication guards before SQLite. The bridge reuses them for every deletion event.
        const batch = DatabaseTransaction.batch(db, Effect.gen(function* () {
          const { postorder } = yield* planRemoval(yield* loadRoots, ids)
          for (const info of postorder) {
            yield* events.publish(SessionV1.Event.Deleted, { sessionID: info.id, info })
            yield* events.remove(info.id)
          }
          yield* DatabaseTransaction.afterCommit(Effect.sync(() => MessageV2.forgetSessionParts(ids)))
        })).pipe(Effect.catchTag("SqlError", Effect.die))
        yield* [...ids].sort().reduceRight((work, id) => live.guard(id, work), batch)
      }))

    const remove = Effect.fn("Session.remove")((sessionID: SessionID) =>
      removeSessions(getRow(sessionID).pipe(Effect.map((row) => [row]))),
    )

    const removeMany = Effect.fn("Session.removeMany")((sessionIDs: readonly SessionID[]) =>
      removeSessions(Effect.forEach(sessionIDs, (id) => Effect.option(getRow(id))).pipe(
        Effect.map((roots) => roots.flatMap(Option.toArray)),
      )),
    )

    const updateMessage = <T extends SessionV1.Info>(msg: T): Effect.Effect<T> =>
      Effect.gen(function* () {
        // The event takes a format only as an instance of its class, and one read back from the database is plain.
        const info = msg.role === "user" && msg.format ? { ...msg, format: decodeFormat(msg.format) } : msg
        yield* events.publish(SessionV1.Event.MessageUpdated, { sessionID: msg.sessionID, info }, {
          commit: () => DatabaseTransaction.afterCommit(Effect.sync(() => {
            MessageV2.forgetInfo(msg.id)
            SessionAbort.noteStored(msg.sessionID, msg.time.created)
          })),
        })
        return msg
      }).pipe(Effect.withSpan("Session.updateMessage"))

    const createMessage: Interface["createMessage"] = (msg) => {
      const persist = Effect.gen(function* () {
        yield* updateMessage(MachineProvenance.create(msg))
        const stored = yield* db.select({ data: MessageTable.data }).from(MessageTable)
          .where(eq(MessageTable.id, msg.id)).get().pipe(Effect.orDie)
        return Object.assign(msg, { vibeterm: stored?.data.vibeterm })
      })
      const admission =
        msg.role === "user"
          ? live.guard(
              msg.sessionID,
              DatabaseTransaction.batch(db, requireExecutionHome(msg.sessionID).pipe(Effect.andThen(persist))),
            )
          : persist
      return admission.pipe(Effect.catchTag("SqlError", Effect.die), Effect.withSpan("Session.createMessage"))
    }

  const updatePart = <T extends typeof SessionV1.Part.Type>(part: T): Effect.Effect<T> =>
      Effect.gen(function* () {
        MessageV2.forgetPart(part.id)
        yield* events.publish(SessionV1.Event.PartUpdated, {
          sessionID: part.sessionID,
          part: structuredClone(part),
          time: Date.now(),
        }, {
          // A read during the write may have put the old row back.
          commit: () => DatabaseTransaction.afterCommit(Effect.sync(() => MessageV2.forgetPart(part.id))),
        })
        return part
      }).pipe(Effect.withSpan("Session.updatePart"))

    const getPart: Interface["getPart"] = Effect.fn("Session.getPart")(function* (input) {
      const row = yield* db
        .select()
        .from(PartTable)
        .where(
          and(
            eq(PartTable.session_id, input.sessionID),
            eq(PartTable.message_id, input.messageID),
            eq(PartTable.id, input.partID),
          ),
        )
        .get()
        .pipe(Effect.orDie)
      if (!row) return
      return {
        ...row.data,
        id: row.id,
        sessionID: row.session_id,
        messageID: row.message_id,
      } as SessionV1.Part
    })

    const create = Effect.fn("Session.create")(function* (input?: {
      parentID?: SessionID
      title?: string
      agent?: string
      model?: Schema.Schema.Type<typeof Model>
      metadata?: typeof Metadata.Type
      permission?: PermissionV1.Ruleset
      workspaceID?: WorkspaceV2.ID
      titleModel?: SessionTitle.ModelChoice
    }) {
      const ctx = yield* InstanceState.context
      const workspace = yield* InstanceState.workspaceID
      return yield* createNext({
        parentID: input?.parentID,
        directory: ctx.directory,
        path: sessionPath(ctx.worktree, ctx.directory),
        title: input?.title,
        agent: input?.agent,
        model: input?.model,
        metadata:
          input?.titleModel && !input.title ? SessionTitle.withChosenModel(input.metadata, input.titleModel) : input?.metadata,
        permission: input?.permission,
        workspaceID: input?.workspaceID ?? workspace,
      }, Effect.void)
    })

    const fork = Effect.fn("Session.fork")(function* (input: ForkInput) {
      const ctx = yield* InstanceState.context
      const original = yield* get(input.sessionID)
      // Native forks copy raw messages, not the visible history projection.
      yield* MessageHistoryState.assertWritable(original)
      if (input.id && Option.isSome(yield* get(input.id).pipe(Effect.option)))
        return yield* Effect.die(new Error(`Session already exists: ${input.id}`))
      const msgs = yield* messages({ sessionID: input.sessionID, includeDiffBodies: true })
      // A message that is gone cuts nothing: everything is copied, and the record names no cut.
      const target = input.messageID ? msgs.findIndex((msg) => msg.info.id === input.messageID) : msgs.length
      const copied = msgs.slice(0, target < 0 ? msgs.length : target)
      const context =
        input.history === "context" ? new Set(MessageV2.filterCompacted([...copied].reverse()).map((msg) => msg.info.id)) : undefined
      const eligible = copied.filter((msg) =>
        input.unsettled !== "exclude" || msg.info.role !== "assistant" || msg.info.time.completed,
      )
      const originals = new Set<MessageID>()
      const dependencies = new Set<MessageID>()
      for (const { info } of eligible) {
        if (info.role !== "user") continue
        if (!info.resubmittedFrom) {
          originals.add(info.id)
          continue
        }
        if (context && !context.has(info.id)) continue
        if (!originals.has(info.resubmittedFrom))
          return yield* Effect.die(new Error(`Cannot fork message ${info.id}: original prompt ${info.resubmittedFrom} is not available before it`))
        if (context && !context.has(info.resubmittedFrom)) dependencies.add(info.resubmittedFrom)
      }
      // Keep an omitted original available by ID, but not as a separate turn in the model context.
      const selected = eligible.filter(({ info }) => !context || context.has(info.id) || dependencies.has(info.id))
      if (dependencies.size && MessageV2.filterCompacted([...selected].reverse()).some(({ info }) => dependencies.has(info.id)))
        return yield* Effect.die(new Error("Cannot fork context: an original prompt needed by a resubmission would become visible"))
      const title = input.title ?? getForkedTitle(original.title)
      const session = yield* createNext({
        id: input.id,
        parentID: input.parentID,
        permission: input.permission,
        directory: ctx.directory,
        path: sessionPath(ctx.worktree, ctx.directory),
        workspaceID: original.workspaceID,
        title,
        metadata: original.metadata,
        forkedFrom: input.sessionID,
        forkAsked: input.route ? { route: input.route, ...(input.messageID && target >= 0 && { messageId: input.messageID }) } : undefined,
      }, get(input.sessionID).pipe(Effect.flatMap(MessageHistoryState.assertWritable)))
      const idMap = new Map<string, MessageID>()
      const settledAt = Date.now()

      for (const msg of selected) {
        const streaming = msg.info.role === "assistant" && !msg.info.time.completed
        const settle = streaming && input.unsettled === "settle"
        const newID = MessageID.ascending()
        idMap.set(msg.info.id, newID)

        const parentID = msg.info.role === "assistant" && msg.info.parentID ? idMap.get(msg.info.parentID) : undefined
        // The source session already counted this usage; a copy that kept it would be counted again.
        const cloned = yield* updateMessage({
          ...msg.info,
          ...(msg.info.role === "user" && { promptOrigin: MessageV2.storedPromptOrigin(msg.info) }),
          ...(msg.info.role === "user" && msg.info.resubmittedFrom && {
            resubmittedFrom: idMap.get(msg.info.resubmittedFrom),
          }),
          ...(msg.info.role === "assistant" && { cost: 0, tokens: zeroTokens(msg.info.tokens) }),
          ...(settle && { time: { ...msg.info.time, completed: settledAt } }),
          sessionID: session.id,
          id: newID,
          vibeterm: MachineProvenance.copy(msg.info, newID),
          ...(parentID && { parentID }),
        })

        for (const part of msg.parts) {
          const p: SessionV1.Part = {
            ...(yield* disownBackgroundWork(background, settle ? settlePart(part, settledAt) : part)),
            id: PartID.ascending(),
            messageID: cloned.id,
            sessionID: session.id,
          }
          if (p.type === "compaction") {
            if (p.tail_start_id) p.tail_start_id = idMap.get(p.tail_start_id)
            if (p.cut) p.cut = idMap.get(p.cut)
            if (p.continuation_message_id) p.continuation_message_id = idMap.get(p.continuation_message_id)
          }
          if (p.type === "step-finish") {
            p.cost = 0
            p.tokens = zeroTokens(p.tokens)
          }
          yield* updatePart(p)
        }
      }
      return session
    }, OwnerQuiescence.activity)

    const writeSession = <A, E, R>(
      sessionID: SessionID,
      work: Effect.Effect<A, E, R>,
      batch = DatabaseTransaction.batch,
    ) => live.guard(sessionID, batch(db, work)).pipe(Effect.orDie)

    const publishPatch = (sessionID: SessionID, update: Patch | ((current: Info) => Patch), when?: (current: Info) => boolean) =>
      Effect.gen(function* () {
        // The full-row projector must use a snapshot read under the same write lock.
        const current = yield* get(sessionID)
        if (when && !when(current)) return false
        const info = typeof update === "function" ? update(current) : update
        const next: Info = {
          ...current,
          ...info,
          time: info.time ? { ...current.time, ...info.time } : current.time,
          share: info.share === null ? undefined : (info.share ?? current.share),
          summary: info.summary === null ? undefined : (info.summary ?? current.summary),
          revert: info.revert === null ? undefined : (info.revert ?? current.revert),
          permission: info.permission === null ? undefined : (info.permission ?? current.permission),
        }
        yield* events.publish(SessionV1.Event.Updated, { sessionID, info: next })
        return true
      })

    const patch = (sessionID: SessionID, info: Patch, when?: (current: Info) => boolean) =>
      writeSession(sessionID, publishPatch(sessionID, info, when))

    const touch = Effect.fn("Session.touch")(function* (sessionID: SessionID) {
      const work = Effect.gen(function* () {
        const current = yield* requireExecutionHome(sessionID)
        yield* events.publish(SessionV1.Event.Updated, {
          sessionID,
          info: { ...current, time: { ...current.time, updated: Date.now() } },
        })
      })
      yield* live.guard(sessionID, DatabaseTransaction.boundedBatch(db, work)).pipe(Effect.catchTag("SqlError", Effect.die))
    })

    const setTitle: Interface["setTitle"] = Effect.fn("Session.setTitle")(function* (input) {
      yield* patch(
        input.sessionID,
        { title: input.title },
        input.onlyIfDefault ? (current) => isDefaultTitle(current.title) : undefined,
      )
    })

    // The expectation is checked by the same locked read the write projects from, so no switch lands in between.
    const guardedPatch = Effect.fnUntraced(function* (sessionID: SessionID, info: Patch, expected?: ExpectedModel) {
      if (!expected) {
        yield* patch(sessionID, info)
        return { applied: true } as const
      }
      let observed: Info | undefined
      const applied = yield* patch(sessionID, info, (current) => {
        observed = current
        return holdsExpected(current, expected)
      })
      if (applied) return { applied: true } as const
      return { applied: false, observed: { agent: observed?.agent ?? null, model: observed?.model ?? null } } as const
    })

    const setModel = Effect.fn("Session.setModel")(function* (input: {
      sessionID: SessionID
      model: NonNullable<Info["model"]>
      expected?: ExpectedModel
    }) {
      return yield* guardedPatch(input.sessionID, { model: input.model }, input.expected)
    })

    const withArchiveWrite: Interface["withArchiveWrite"] = (sessionID, work) =>
      live.guard(sessionID, DatabaseTransaction.batch(db, Effect.gen(function* () {
        const current = yield* get(sessionID)
        if (MessageHistoryState.sourceHold(current)) yield* MessageHistoryState.assertWritable(current)
        return yield* work
      })).pipe(Effect.catchTag("SqlError", Effect.die)))

    const setArchived = Effect.fn("Session.setArchived")((input: { sessionID: SessionID; time?: number }) =>
      withArchiveWrite(input.sessionID, Effect.gen(function* () {
        yield* publishPatch(input.sessionID, { time: { archived: input.time } }).pipe(Effect.orDie)
        if (input.time !== undefined) yield* DatabaseTransaction.afterCommit(stopKeptCommands(input.sessionID))
      })).pipe(Effect.catchTag("NotFoundError", Effect.die)),
    )

    /** Background commands that may outlive their opencode would run on for an archived session, which nobody opens. */
    const stopKeptCommands = Effect.fnUntraced(function* (sessionID: SessionID) {
      const kept = new Set((yield* ShellJobRecord.list).map(({ info }) => info.id))
      if (kept.size === 0) return
      const ids = new Set<SessionID>()
      const visit = (id: SessionID): Effect.Effect<void> =>
        Effect.gen(function* () {
          if (ids.has(id)) return
          ids.add(id)
          yield* Effect.forEach(yield* childRows(id), (row) => visit(row.id), { discard: true })
        })
      yield* visit(sessionID)
      const hasInstance = yield* InstanceState.directory.pipe(Effect.as(true), Effect.catchCause(() => Effect.succeed(false)))
      const jobs = hasInstance ? yield* background.list() : []
      yield* Effect.forEach(
        jobs.filter((job) => kept.has(job.id) && job.status === "running" && job.metadata?.background === true &&
          ids.has(SessionID.make(String(job.metadata.parentSessionId)))),
        (job) => background.cancel(job.id),
        { concurrency: "unbounded", discard: true },
      )
      yield* ShellJobRecord.stopRemaining(ids)
    })

    const storeMetadata = (sessionID: SessionID, metadata: NonNullable<Info["metadata"]>) =>
      db.update(SessionTable)
        .set({ metadata: ApprovedCallbackClaim.preserveInReplacement(metadata) })
        .where(eq(SessionTable.id, sessionID))
        .run()

    const setMetadata = Effect.fn("Session.setMetadata")(function* (input: typeof SetMetadataInput.Type) {
      yield* writeSession(
        input.sessionID,
        Effect.gen(function* () {
          // Generic metadata writers cannot replace the owner journals or roll back their revisions.
          const current = yield* get(input.sessionID)
          const { messageHistory: ignoredHistory, movedPromptAliases: ignoredAliases, answeredMovedPrompts: ignoredAnswered, ...incoming } = input.metadata
          const previous = current.metadata?.vibeterm
          const { autoSwitch, autoSwitchEpisode, cybersecPreservation, nextTurn, lastExecution, transferHome, transferPending, transferReplica, transferSourceHold } = previous ?? {}
          const {
            autoSwitch: ignoredPreference,
            autoSwitchEpisode: ignoredEpisode,
            cybersecPreservation: ignoredPreservation,
            nextTurn: ignoredNextTurn,
            lastExecution: ignoredExecution,
            transferHome: ignoredHome,
            transferPending: ignoredPending,
            transferReplica: ignoredReplica,
            transferSourceHold: ignoredSourceHold,
            approvedCallbackClaim: ignoredClaim,
            ...vibeterm
          } = incoming.vibeterm ?? previous ?? {}
          const metadata = {
            ...incoming,
            ...(current.metadata && Object.hasOwn(current.metadata, "messageHistory") && {
              messageHistory: current.metadata.messageHistory,
            }),
            ...(current.metadata && Object.hasOwn(current.metadata, "movedPromptAliases") && {
              movedPromptAliases: current.metadata.movedPromptAliases,
            }),
            ...(current.metadata && Object.hasOwn(current.metadata, "answeredMovedPrompts") && {
              answeredMovedPrompts: current.metadata.answeredMovedPrompts,
            }),
            ...((previous || incoming.vibeterm) && {
              vibeterm: {
                ...vibeterm,
                autoSwitch,
                autoSwitchEpisode,
                ...(cybersecPreservation !== undefined && { cybersecPreservation }),
                ...(nextTurn !== undefined && { nextTurn }),
                ...(lastExecution !== undefined && { lastExecution }),
                ...(transferHome !== undefined && { transferHome }),
                ...(transferPending !== undefined && { transferPending }),
                ...(transferReplica !== undefined && { transferReplica }),
                ...(transferSourceHold !== undefined && { transferSourceHold }),
              },
            }),
          }
          yield* storeMetadata(input.sessionID, metadata)
          yield* publishPatch(input.sessionID, { metadata, time: { updated: Date.now() } })
        }),
        DatabaseTransaction.boundedBatch,
      )
    })

    // Always with a new time: Vibeterm's continuation journal takes a metadata write that leaves the time alone for one
    // by a stranger, and then never applies the claim that waits there.
    const publishPromptMoves = (current: Info, metadata: Info["metadata"]) =>
      events.publish(SessionV1.Event.Updated, {
        sessionID: current.id,
        info: { ...current, metadata, time: { ...current.time, updated: Date.now() } },
      })

    const recordPromptMoves: Interface["recordPromptMoves"] = (sessionID, moves) =>
      writeSession(sessionID, Effect.gen(function* () {
        const current = yield* get(sessionID)
        yield* publishPromptMoves(current, MovedPromptAliases.advance(current.metadata, moves))
      }))

    const publishPromptRetirement = Effect.fnUntraced(function* (sessionID: SessionID, targets: ReadonlySet<string>) {
      const current = yield* get(sessionID)
      const metadata = MovedPromptAliases.retire(current.metadata, targets)
      if (metadata) yield* publishPromptMoves(current, metadata)
    })

    const finishPromptMoves: Interface["finishPromptMoves"] = (sessionID, targets) =>
      writeSession(sessionID, Effect.gen(function* () {
        const current = yield* get(sessionID)
        const metadata = MovedPromptAliases.finish(current.metadata, targets)
        if (metadata) yield* publishPromptMoves(current, metadata)
      }))

    const setPauseMetadata: Interface["setPauseMetadata"] = (sessionID, pause, options) =>
      writeSession(sessionID, publishPatch(sessionID, (current) => ({
        metadata: { ...current.metadata, pause },
        ...(options?.touch !== false && { time: { updated: Date.now() } }),
      }))).pipe(Effect.asVoid)

    const setCybersecPreservation: Interface["setCybersecPreservation"] = (input) =>
      live.guard(
        input.sessionID,
        DatabaseTransaction.batch(
          db,
          Effect.gen(function* () {
            const current = yield* get(input.sessionID)
            if (!(yield* input.current(current))) return
            const previous = CybersecPreservation.stored(current)
            if (previous.preference === input.preference) return { status: previous, changed: false }

            const status = { preference: input.preference, revision: previous.revision + 1 }
            const metadata = {
              ...current.metadata,
              vibeterm: {
                ...current.metadata?.vibeterm,
                cybersecPreservation: { sessionId: current.id, ...status },
              },
            }
            // The v1 projector gives existing Vibeterm keys precedence over the event payload.
            yield* storeMetadata(current.id, metadata).pipe(Effect.orDie)
            yield* events.publish(SessionV1.Event.Updated, { sessionID: current.id, info: { ...current, metadata } })
            return { status, changed: true }
          }),
        ),
      ).pipe(Effect.catchTag("SqlError", Effect.die))

    const updateAutoSwitch: Interface["updateAutoSwitch"] = (input) =>
      writeSession(
        input.sessionID,
        Effect.gen(function* () {
          const current = yield* get(input.sessionID)
          const decoded = Schema.decodeUnknownOption(AutoSwitchSchema.StoredPreference)(
            current.metadata?.vibeterm?.autoSwitch,
          )
          const revision =
            decoded._tag === "Some" && decoded.value.sessionId === current.id ? decoded.value.revision : 0
          if (revision !== input.revision || !(yield* input.current(current))) return false
          const metadata = {
            ...current.metadata,
            vibeterm: {
              ...current.metadata?.vibeterm,
              autoSwitch: { sessionId: current.id, revision: revision + 1, preference: input.preference,
                ...(input.returnPreference && { returnPreference: input.returnPreference }),
              },
              autoSwitchEpisode: input.episode,
            },
          }
          yield* storeMetadata(input.sessionID, metadata)
          yield* publishPatch(input.sessionID, { metadata })
          return true
        }),
      )

    const updateNextTurn: Interface["updateNextTurn"] = (input) =>
      writeSession(
        input.sessionID,
        Effect.gen(function* () {
          const current = yield* get(input.sessionID)
          const revision = NextTurn.stored(current).revision
          if (revision !== input.revision || !(yield* input.current(current))) return false
          const metadata = {
            ...current.metadata,
            vibeterm: { ...current.metadata?.vibeterm, nextTurn: NextTurn.record(current, revision + 1, input.pending) },
          }
          yield* storeMetadata(input.sessionID, metadata)
          yield* publishPatch(input.sessionID, { metadata })
          return true
        }),
      )

    const recordExecution: Interface["recordExecution"] = Effect.fn("Session.recordExecution")(function* (
      sessionID,
      admit,
    ) {
      return yield* live.guard(
        sessionID,
        DatabaseTransaction.boundedBatch(db, Effect.gen(function* () {
          const session = yield* requireExecutionHome(sessionID)
          if (admit && !(yield* admit(session))) return false
          const stamp = MachineProvenance.execution(sessionID)
          if (stamp || admit) {
            yield* publishPatch(sessionID, {
              ...(stamp && {
                metadata: { ...session.metadata, vibeterm: { ...session.metadata?.vibeterm, lastExecution: stamp } },
              }),
              time: { updated: stamp?.at ?? Date.now() },
            }).pipe(Effect.orDie)
          }
          return true
        })),
      ).pipe(Effect.catchTag("SqlError", Effect.die))
    })

    const setAgentModel = Effect.fn("Session.setAgentModel")(function* (input: {
      sessionID: SessionID
      agent: string
      model: NonNullable<Info["model"]>
      time?: number
      expected?: ExpectedModel
    }) {
      return yield* guardedPatch(
        input.sessionID,
        {
          agent: input.agent,
          model: input.model,
          ...(input.time !== undefined && { time: { updated: input.time } }),
        },
        input.expected,
      ).pipe(Effect.orDie)
    })

    const setPermission = Effect.fn("Session.setPermission")(function* (input: {
      sessionID: SessionID
      permission: PermissionV1.Ruleset
    }) {
      yield* patch(input.sessionID, { permission: [...input.permission], time: { updated: Date.now() } }).pipe(
        Effect.orDie,
      )
    })

    const setRevert = Effect.fn("Session.setRevert")(function* (input: {
      sessionID: SessionID
      revert: Info["revert"]
      summary: Info["summary"]
    }) {
      yield* patch(input.sessionID, {
        summary: input.summary,
        time: { updated: Date.now() },
        revert: input.revert,
      }).pipe(Effect.orDie)
    })

    const clearRevert = Effect.fn("Session.clearRevert")(function* (sessionID: SessionID) {
      yield* patch(sessionID, { time: { updated: Date.now() }, revert: null }).pipe(Effect.orDie)
    })

    const setSummary = Effect.fn("Session.setSummary")(function* (input: {
      sessionID: SessionID
      summary: Info["summary"]
    }) {
      yield* patch(input.sessionID, { time: { updated: Date.now() }, summary: input.summary }).pipe(Effect.orDie)
    })

    const setShare = Effect.fn("Session.setShare")(function* (input: { sessionID: SessionID; share: Info["share"] }) {
      yield* patch(input.sessionID, { share: input.share ?? null, time: { updated: Date.now() } }).pipe(Effect.orDie)
    })

    const setWorkspace = Effect.fn("Session.setWorkspace")(function* (input: {
      sessionID: SessionID
      workspaceID: Info["workspaceID"]
    }) {
      yield* patch(input.sessionID, { workspaceID: input.workspaceID, time: { updated: Date.now() } }).pipe(
        Effect.orDie,
      )
    })

    const diff = Effect.fn("Session.diff")(function* (sessionID: SessionID) {
      void sessionID
      return [] as Snapshot.FileDiff[]
    })

    const messages: Interface["messages"] = Effect.fn("Session.messages")(function* (input) {
      if (input.limit) {
        return (yield* MessageV2.page({ ...input, limit: input.limit }).pipe(
          Effect.provideService(Database.Service, database),
        )).items
      }

      const size = 50
      const result = [] as SessionV1.WithParts[]
      let before: string | undefined
      while (true) {
        const page = yield* MessageV2.page({ ...input, limit: size, before }).pipe(
          Effect.provideService(Database.Service, database),
        )
        if (page.items.length === 0) break
        for (let i = page.items.length - 1; i >= 0; i--) {
          const item = page.items[i]
          if (item) result.push(item)
        }
        if (!page.more || !page.cursor) break
        before = page.cursor
      }
      return result.reverse()
    })

    const removeMessage = Effect.fn("Session.removeMessage")(function* (input: {
      sessionID: SessionID
      messageID: MessageID
    }) {
      yield* DatabaseTransaction.batch(db, Effect.gen(function* () {
        yield* events.publish(SessionV1.Event.MessageRemoved, input)
        yield* publishPromptRetirement(input.sessionID, new Set([input.messageID]))
        yield* DatabaseTransaction.afterCommit(Effect.sync(() => MessageV2.forgetMessageParts(input.messageID)))
      })).pipe(Effect.orDie)
      return input.messageID
    })

    const removePart = Effect.fn("Session.removePart")(function* (input: {
      sessionID: SessionID
      messageID: MessageID
      partID: PartID
    }) {
      yield* events.publish(SessionV1.Event.PartRemoved, {
        sessionID: input.sessionID,
        messageID: input.messageID,
        partID: input.partID,
      })
      yield* DatabaseTransaction.afterCommit(Effect.sync(() => MessageV2.forgetPart(input.partID)))
      return input.partID
    })

    const updatePartDelta = Effect.fnUntraced(function* (input: {
      sessionID: SessionID
      messageID: MessageID
      partID: PartID
      field: string
      delta: string
    }) {
      yield* events.publish(MessageV2.Event.PartDelta, input)
    })

    /** Finds the first message matching the predicate, searching newest-first. */
    const findMessage: Interface["findMessage"] = Effect.fn("Session.findMessage")(function* (sessionID, predicate) {
      const size = 50
      let before: string | undefined
      while (true) {
        const page = yield* MessageV2.page({ sessionID, limit: size, before }).pipe(
          Effect.provideService(Database.Service, database),
        )
        if (page.items.length === 0) break
        for (let i = page.items.length - 1; i >= 0; i--) {
          const item = page.items[i]
          if (item && predicate(item)) return Option.some(item)
        }
        if (!page.more || !page.cursor) break
        before = page.cursor
      }
      return Option.none<SessionV1.WithParts>()
    })

    return Service.of({
      list,
      listGlobal,
      create,
      fork,
      touch,
      get,
      setTitle,
      withArchiveWrite,
      setArchived,
      setMetadata,
      recordPromptMoves,
      finishPromptMoves,
      setPauseMetadata,
      setCybersecPreservation,
      updateAutoSwitch,
      updateNextTurn,
      setModel,
      setAgentModel,
      setPermission,
      setRevert,
      clearRevert,
      setSummary,
      setShare,
      setWorkspace,
      diff,
      messages,
      children,
      remove,
      removeMany,
      updateMessage,
      createMessage,
      recordExecution,
      requireExecutionHome,
      removeMessage,
      removePart,
      updatePart,
      getPart,
      updatePartDelta,
      findMessage,
    })
  }),
)

const cancelBackgroundJobs = Effect.fn("Session.cancelBackgroundJobs")(function* (
  background: BackgroundJob.Interface,
  sessionID: SessionID,
) {
  const jobs = yield* background.list()
  yield* Effect.forEach(
    jobs.filter((job) => {
      if (job.status !== "running") return false
      if (job.id === sessionID) return true
      if (job.metadata?.sessionId === sessionID) return true
      return job.metadata?.parentSessionId === sessionID
    }),
    (job) => background.cancel(job.id),
    { concurrency: "unbounded", discard: true },
  )
})

function listByProject(
  db: Database.Interface["db"],
  input: ListInput & {
    projectID: ProjectV2.ID
    experimentalWorkspaces: boolean
  },
) {
  const conditions = [eq(SessionTable.project_id, input.projectID)]

  if (input.workspaceID) {
    conditions.push(eq(SessionTable.workspace_id, input.workspaceID))
  }
  if (input.path !== undefined) {
    if (input.path) {
      const conds = [
        eq(SessionTable.path, input.path),
        like(SessionTable.path, sql.param(`${input.path}/%`, SessionTable.path)),
      ]

      conditions.push(
        input.directory
          ? or(...conds, and(isNull(SessionTable.path), eq(SessionTable.directory, input.directory))!)!
          : or(...conds)!,
      )
    }
  } else if (input.scope !== "project") {
    if (input.directory) {
      conditions.push(eq(SessionTable.directory, input.directory))
    }
  }
  if (input.roots) {
    conditions.push(isNull(SessionTable.parent_id))
  }
  if (input.start) {
    conditions.push(gte(SessionTable.time_updated, input.start))
  }
  if (input.search) {
    conditions.push(like(SessionTable.title, `%${input.search}%`))
  }

  const limit = input.limit ?? 100

  return db
    .select()
    .from(SessionTable)
    .where(and(...conditions))
    .orderBy(desc(SessionTable.time_updated))
    .limit(limit)
    .all()
    .pipe(
      Effect.orDie,
      Effect.map((rows) => rows.map(fromRow)),
    )
}

export const node = LayerNode.make({
  service: Service,
  layer: layer,
  deps: [BackgroundJob.node, RuntimeFlags.node, Database.node, EventV2Bridge.node, LiveEvents.node],
})

export * as Session from "./session"
