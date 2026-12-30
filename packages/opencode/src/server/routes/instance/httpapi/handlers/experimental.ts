import { Account } from "@/account/account"
import { Agent } from "@/agent/agent"
import { BackgroundActivity } from "@/background/activity"
import { BackgroundJob } from "@/background/job"
import { ToolBackground } from "@/tool/background"
import { Config } from "@/config/config"
import { InstanceState } from "@/effect/instance-state"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { MCP } from "@/mcp"
import { Project } from "@/project/project"
import { BackgroundTask } from "@/session/background-task"
import { SessionPrompt } from "@/session/prompt"
import { Session } from "@/session/session"
import { SessionRunState } from "@/session/run-state"
import { SessionStatus } from "@/session/status"
import type { SessionID } from "@/session/schema"
import { ToolJsonSchema } from "@/tool/json-schema"
import { ToolRegistry } from "@/tool/registry"
import { ShellJobRecord } from "@/tool/shell/job-record"
import { ShellID } from "@/tool/shell/id"
import { Worktree } from "@/worktree"
import { Database } from "@opencode-ai/core/database/database"
import { Effect, Option } from "effect"
import * as HttpServerResponse from "effect/unstable/http/HttpServerResponse"
import { HttpApiBuilder, HttpApiError } from "effect/unstable/httpapi"
import type { BackgroundActivityEvent } from "@opencode-ai/schema/background-activity"
import { InstanceHttpApi } from "../api"
import { ConflictError, notFound, sendNowRefused } from "../errors"
import * as SessionError from "./session-errors"
import {
  BackgroundCancelQuery,
  ConsoleSwitchPayload,
  SessionListQuery,
  StopLeftPayload,
  ToolListQuery,
  WorktreeApiError,
} from "../groups/experimental"

function mapWorktreeError<A, R>(self: Effect.Effect<A, Worktree.Error, R>) {
  return self.pipe(
    Effect.mapError((error) => new WorktreeApiError({ name: error._tag, data: { message: error.message } })),
  )
}

export const experimentalHandlers = HttpApiBuilder.group(InstanceHttpApi, "experimental", (handlers) =>
  Effect.gen(function* () {
    const account = yield* Account.Service
    const agents = yield* Agent.Service
    const config = yield* Config.Service
    const mcp = yield* MCP.Service
    const project = yield* Project.Service
    const registry = yield* ToolRegistry.Service
    const worktreeSvc = yield* Worktree.Service
    const sessions = yield* Session.Service
    const background = yield* BackgroundJob.Service
    const activity = yield* BackgroundActivity.Service
    const flags = yield* RuntimeFlags.Service
    const subagents = {
      sessions,
      status: yield* SessionStatus.Service,
      runs: yield* SessionRunState.Service,
      db: (yield* Database.Service).db,
    }
    const { cancel, cancelRun } = yield* SessionPrompt.Service

    const capabilities = Effect.fn("ExperimentalHttpApi.capabilities")(function* () {
      return { backgroundSubagents: flags.experimentalBackgroundSubagents }
    })

    const getConsole = Effect.fn("ExperimentalHttpApi.console")(function* () {
      const [state, groups] = yield* Effect.all(
        [
          config.getConsoleState(),
          account.orgsByAccount().pipe(Effect.catch(() => Effect.fail(new HttpApiError.InternalServerError({})))),
        ],
        {
          concurrency: "unbounded",
        },
      )
      return {
        consoleManagedProviders: state.consoleManagedProviders,
        ...(state.activeOrgName ? { activeOrgName: state.activeOrgName } : {}),
        switchableOrgCount: groups.reduce((count, group) => count + group.orgs.length, 0),
      }
    })

    const listConsoleOrgs = Effect.fn("ExperimentalHttpApi.consoleOrgs")(function* () {
      const [groups, active] = yield* Effect.all(
        [
          account.orgsByAccount().pipe(Effect.catch(() => Effect.fail(new HttpApiError.InternalServerError({})))),
          account.active().pipe(Effect.catch(() => Effect.fail(new HttpApiError.InternalServerError({})))),
        ],
        {
          concurrency: "unbounded",
        },
      )
      const info = Option.getOrUndefined(active)
      return {
        orgs: groups.flatMap((group) =>
          group.orgs.map((org) => ({
            accountID: group.account.id,
            accountEmail: group.account.email,
            accountUrl: group.account.url,
            orgID: org.id,
            orgName: org.name,
            active: !!info && info.id === group.account.id && info.active_org_id === org.id,
          })),
        ),
      }
    })

    const switchConsole = Effect.fn("ExperimentalHttpApi.consoleSwitch")(function* (ctx: {
      payload: typeof ConsoleSwitchPayload.Type
    }) {
      yield* account
        .use(ctx.payload.accountID, Option.some(ctx.payload.orgID))
        .pipe(Effect.catch(() => Effect.fail(new HttpApiError.BadRequest({}))))
      return true
    })

    const tool = Effect.fn("ExperimentalHttpApi.tool")(function* (ctx: { query: typeof ToolListQuery.Type }) {
      const list = yield* registry.tools({
        providerID: ctx.query.provider,
        modelID: ctx.query.model,
        agent: yield* agents.defaultInfo(),
      })
      return list.map((item) => ({
        id: item.id,
        description: item.description,
        parameters: ToolJsonSchema.fromTool(item),
      }))
    })

    const toolIDs = Effect.fn("ExperimentalHttpApi.toolIDs")(function* () {
      return yield* registry.ids()
    })

    const worktree = Effect.fn("ExperimentalHttpApi.worktree")(function* () {
      const ctx = yield* InstanceState.context
      return yield* project.sandboxes(ctx.project.id)
    })

    const worktreeCreate = Effect.fn("ExperimentalHttpApi.worktreeCreate")(function* (ctx: {
      payload: typeof Worktree.CreateInput.Type | void
    }) {
      return yield* mapWorktreeError(worktreeSvc.create(ctx.payload ?? undefined))
    })

    const worktreeRemove = Effect.fn("ExperimentalHttpApi.worktreeRemove")(function* (input: {
      payload: Worktree.RemoveInput
    }) {
      const ctx = yield* InstanceState.context
      yield* mapWorktreeError(worktreeSvc.remove(input.payload))
      yield* project.removeSandbox(ctx.project.id, input.payload.directory)
      return true
    })

    const worktreeReset = Effect.fn("ExperimentalHttpApi.worktreeReset")(function* (ctx: {
      payload: Worktree.ResetInput
    }) {
      yield* mapWorktreeError(worktreeSvc.reset(ctx.payload))
      return true
    })

    const session = Effect.fn("ExperimentalHttpApi.session")(function* (ctx: { query: typeof SessionListQuery.Type }) {
      const limit = ctx.query.limit ?? 100
      const directory = ctx.query.directory ? yield* InstanceState.directory : undefined
      const all = yield* sessions.listGlobal({
        directory,
        roots: ctx.query.roots,
        start: ctx.query.start,
        cursor: ctx.query.cursor,
        search: ctx.query.search,
        limit: limit + 1,
        archived: ctx.query.archived,
      })
      const list = all.length > limit ? all.slice(0, limit) : all
      return HttpServerResponse.jsonUnsafe(list, {
        headers:
          all.length > limit && list.length > 0
            ? { "x-next-cursor": String(list[list.length - 1].time.updated) }
            : undefined,
      })
    })

    const sessionBackground = Effect.fn("ExperimentalHttpApi.sessionBackground")(function* (ctx: {
      params: { sessionID: SessionID }
    }) {
      if (!flags.experimentalBackgroundSubagents) return false
      const jobs = (yield* background.list()).filter(
        (job) =>
          job.type === "task" &&
          job.status === "running" &&
          job.metadata?.parentSessionId === ctx.params.sessionID &&
          job.metadata.background !== true,
      )
      const promoted = yield* Effect.forEach(jobs, (job) => background.promote(job.id), { concurrency: "unbounded" })
      return promoted.some((job) => job !== undefined)
    })

    const sessionBackgroundList = Effect.fn("ExperimentalHttpApi.sessionBackgroundList")(function* (ctx: {
      params: { sessionID: SessionID }
    }) {
      return yield* activity.list(ctx.params.sessionID)
    })

    const sessionBackgroundChanged = Effect.fn("ExperimentalHttpApi.sessionBackgroundChanged")(function* (ctx: {
      params: { sessionID: SessionID }
    }) {
      yield* activity.changed(ctx.params.sessionID)
      return true
    })

    const sessionBackgroundWake = Effect.fn("ExperimentalHttpApi.sessionBackgroundWake")(function* (ctx: {
      params: { sessionID: SessionID; itemID: string }
      payload: { wake: BackgroundActivityEvent.Wake }
    }) {
      const switched = yield* activity
        .setWake({ sessionID: ctx.params.sessionID, id: ctx.params.itemID, wake: ctx.payload.wake })
        .pipe(
          SessionError.mapExecutionHome,
          Effect.catchTag("SessionSendNowRefusedError", (error) =>
            Effect.fail(sendNowRefused(error, "The session is changing too quickly to switch this result; try again"))),
          SessionError.mapProtectedHistory,
        )
      if (!switched) return yield* notFound(`Nobody delivers a result for background item ${ctx.params.itemID}`)
      return switched
    })

    const backgroundCancel = Effect.fn("ExperimentalHttpApi.backgroundCancel")(function* (ctx: {
      params: { jobID: string }
      query: typeof BackgroundCancelQuery.Type
    }) {
      const { toolResultForSessionID, requestedBySessionID } = ctx.query
      const sessionID = toolResultForSessionID ?? requestedBySessionID
      const backgroundCall = (job: BackgroundJob.Info) =>
        (job.type === ShellID.ToolID || job.type === ToolBackground.JOB_TYPE) && job.metadata?.background === true
      if (toolResultForSessionID === undefined && requestedBySessionID !== undefined) {
        // A fork copies the call with the ID of its command or background work, which stays with the session that ran it.
        const job = yield* background.get(ctx.params.jobID)
        if (job?.status === "running" && backgroundCall(job) && job.metadata?.parentSessionId !== requestedBySessionID)
          return yield* new ConflictError({ message: "The call belongs to another session" })
        yield* activity.quiet(requestedBySessionID, new Map([[ctx.params.jobID, undefined]]))
      }
      const stopped = yield* background.cancel(
        ctx.params.jobID,
        sessionID === undefined
          ? undefined
          : {
              ...(toolResultForSessionID === undefined ? {} : { source: "background_cancel" }),
              matches: (job) => backgroundCall(job) && job.metadata?.parentSessionId === sessionID,
            },
      )
      if (stopped?.type !== ShellID.ToolID || stopped.metadata?.recorded !== true) return stopped !== undefined
      // Only a record says that nothing of such a command runs. One that could not be ended yet, had ended by itself or
      // whose record cannot be read is not confirmed as stopped; its session hears of it when it is over.
      return (yield* ShellJobRecord.find(stopped.id))?.ended?.status === "cancelled"
    })

    const sessionRunning = Effect.fn("ExperimentalHttpApi.sessionRunning")(function* (ctx: {
      params: { sessionID: SessionID }
    }) {
      const calls = [
        ...(yield* ToolBackground.running(background, ctx.params.sessionID)),
        ...(yield* BackgroundTask.running(subagents, ctx.params.sessionID)),
      ]
      return [...calls, ...(yield* activity.running(ctx.params.sessionID, calls))]
    })

    const sessionStopLeft = Effect.fn("ExperimentalHttpApi.sessionStopLeft")(function* (ctx: {
      params: { sessionID: SessionID }
      payload: typeof StopLeftPayload.Type | void
    }) {
      const calls =
        ctx.payload?.calls &&
        new Map(ctx.payload.calls.map((call) => (typeof call === "string" ? [call, undefined] : [call.id, call.run])))
      if (calls) yield* activity.quiet(ctx.params.sessionID, calls)
      const stopped = (yield* Effect.all(
        [
          ToolBackground.stopLeft(background, ctx.params.sessionID, calls),
          calls ? BackgroundTask.stop({ ...subagents, cancel, cancelRun }, ctx.params.sessionID, calls) : Effect.succeed([]),
        ],
        { concurrency: "unbounded" },
      )).flat()
      const left = new Map([...(calls ?? [])].filter(([id]) => !stopped.some((call) => call.id === id)))
      return [...stopped, ...(yield* activity.stop(ctx.params.sessionID, left))]
    })

    const resource = Effect.fn("ExperimentalHttpApi.resource")(function* () {
      return yield* mcp.resources()
    })

    return handlers
      .handle("capabilities", capabilities)
      .handle("console", getConsole)
      .handle("consoleOrgs", listConsoleOrgs)
      .handle("consoleSwitch", switchConsole)
      .handle("tool", tool)
      .handle("toolIDs", toolIDs)
      .handle("worktree", worktree)
      .handle("worktreeCreate", worktreeCreate)
      .handle("worktreeRemove", worktreeRemove)
      .handle("worktreeReset", worktreeReset)
      .handle("session", session)
      .handle("sessionBackground", sessionBackground)
      .handle("sessionRunning", sessionRunning)
      .handle("sessionStopLeft", sessionStopLeft)
      .handle("sessionBackgroundList", sessionBackgroundList)
      .handle("sessionBackgroundChanged", sessionBackgroundChanged)
      .handle("sessionBackgroundWake", sessionBackgroundWake)
      .handle("backgroundCancel", backgroundCancel)
      .handle("resource", resource)
  }),
)
