import { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { Agent } from "@/agent/agent"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { EventV2Bridge } from "@/event-v2-bridge"
import { Command } from "@/command"
import { OwnerQuiescence } from "@/owner/quiescence"
import { Permission } from "@/permission"
import { SessionShare } from "@/share/session"
import { Session } from "@/session/session"
import { AutoSwitch } from "@/session/auto-switch"
import { CybersecPreservation } from "@/session/cybersec-preservation"
import { NextTurn } from "@/session/next-turn"
import { CybersecPreservationEvent } from "@opencode-ai/schema/cybersec-preservation-event"
import { Provider } from "@/provider/provider"
import { SessionCompaction } from "@/session/compaction"
import { MessageHistoryState } from "@/session/message-history-state"
import { MessageV2 } from "@/session/message-v2"
import { SqlErrorMessage } from "@/session/sql-error"
import { RequestStop } from "@/session/request-stop"
import { SessionPrompt } from "@/session/prompt"
import { SessionRevert } from "@/session/revert"
import { SessionRunState } from "@/session/run-state"
import { SessionStatus } from "@/session/status"
import { SessionPause } from "@/session/pause"
import { SessionArchive } from "@/session/archive"
import { MachineProvenance } from "@/session/machine-provenance"
import { SessionSummary } from "@/session/summary"
import { Todo } from "@/session/todo"
import { SessionRuntime } from "@/session/runtime"
import { Busy } from "@/busy"
import { MessageID, SessionID } from "@/session/schema"
import { NamedError } from "@opencode-ai/core/util/error"
import { Cause, Deferred, Effect, Exit, Option, Schema, Scope } from "effect"
import * as Stream from "effect/Stream"
import { InstanceState } from "@/effect/instance-state"
import { HttpEffect, HttpServerRequest, HttpServerResponse } from "effect/unstable/http"
import { HttpApiBuilder, HttpApiError, HttpApiSchema } from "effect/unstable/httpapi"
import { InstanceHttpApi } from "../api"
import {
  AbortQuery,
  CommandPayload,
  DiffQuery,
  ExactAbortPayload,
  ExactRecoverPayload,
  ExactResubmitPayload,
  ForkPayload,
  InitPayload,
  ListQuery,
  MessagesQuery,
  PausePayload,
  PermissionResponsePayload,
  PromptPayload,
  UnpausePayload,
  RevertPayload,
  ShellPayload,
  SummarizePayload,
  UpdatePayload,
} from "../groups/session"
import {
  AutoSwitchConflict,
  AutoSwitchUnavailable,
  InvalidRequestError,
  NextTurnConflict,
  NextTurnUnsupported,
  notFound,
  PermissionNotFoundError,
  ConflictError,
  PromptAdmissionError,
  PromptNotQueuedError,
  sendNowRefused,
  ServiceUnavailableError,
  SessionModelMovedError,
} from "../errors"
import * as SessionError from "./session-errors"
import { makePartHandlers } from "./session-parts"
import { localExactControl } from "../middleware/workspace-routing"
import { consumeExactResubmitOwnerRequest } from "@/owner/exact-resubmit-request"

const tryParseJson = (text: string) =>
  Effect.try({
    try: () => JSON.parse(text) as unknown,
    catch: () => new HttpApiError.BadRequest({}),
  })

const decodeExactAbort = Schema.decodeUnknownOption(ExactAbortPayload, { onExcessProperty: "error" })
const decodeExactResubmit = Schema.decodeUnknownOption(ExactResubmitPayload, { onExcessProperty: "error" })
const decodeExactRecover = Schema.decodeUnknownOption(ExactRecoverPayload, { onExcessProperty: "error" })

const preservationUnavailable = () =>
  new ServiceUnavailableError({ message: "Session cybersec preservation owner unavailable" })

// MessageV2 gives every message and part all of its keys, absent ones as undefined, to keep object shapes few. The
// success schema would encode those as null, which no client's types allow.
function withoutAbsent<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined)) as T
}

function projectHistory(message: SessionV1.WithParts): SessionV1.WithParts {
  const info = message.info.role === "user"
    ? { ...message.info, promptOrigin: MessageV2.storedPromptOrigin(message.info) }
    : message.info
  return { info: withoutAbsent(info), parts: message.parts.map(withoutAbsent) }
}

export const sessionHandlers = HttpApiBuilder.group(InstanceHttpApi, "session", (handlers) =>
  Effect.gen(function* () {
    const session = yield* Session.Service
    const shareSvc = yield* SessionShare.Service
    const promptSvc = yield* SessionPrompt.Service
    const revertSvc = yield* SessionRevert.Service
    const compactSvc = yield* SessionCompaction.Service
    const runState = yield* SessionRunState.Service
    const agentSvc = yield* Agent.Service
    const permissionSvc = yield* Permission.Service
    const statusSvc = yield* SessionStatus.Service
    const pauseSvc = yield* SessionPause.Service
    const todoSvc = yield* Todo.Service
    const summary = yield* SessionSummary.Service
    const events = yield* EventV2Bridge.Service
    const scope = yield* Scope.Scope
    const { deletePart, updatePart } = yield* makePartHandlers

    const list = Effect.fn("SessionHttpApi.list")(function* (ctx: { query: typeof ListQuery.Type }) {
      const directory = ctx.query.directory ? yield* InstanceState.directory : undefined
      return yield* session.list({
        directory: ctx.query.scope === "project" ? undefined : directory,
        scope: ctx.query.scope,
        path: ctx.query.path,
        roots: ctx.query.roots,
        start: ctx.query.start,
        search: ctx.query.search,
        limit: ctx.query.limit,
      })
    })

    // A session paused before this process started is in the database only; it is listed as idle and paused.
    const status = Effect.fn("SessionHttpApi.status")(function* () {
      const live = yield* statusSvc.list()
      const paused = yield* pauseSvc.list()
      return {
        ...Object.fromEntries([...paused].map(([id, pause]) => [id, { type: "idle" as const, paused: pause }])),
        ...Object.fromEntries(live),
      }
    })

    const requireSession = Effect.fn("SessionHttpApi.requireSession")(function* (sessionID: SessionID) {
      return yield* SessionError.mapStorageNotFound(session.get(sessionID))
    })

    const nextTurnUnsupported = (sessionID: SessionID) =>
      new NextTurnUnsupported({ version: 1, kind: "unsupported", sessionID, reason: "owner-unavailable" })

    // The host's pickers offer the choices; the engine checks what it would run: a primary agent, a model it serves
    // and that model's variant.
    // The profile as it will run, its agent by name rather than by config key; undefined when it cannot run.
    const runnableProfile = Effect.fn("SessionHttpApi.runnableProfile")(function* (input: NextTurn.Profile) {
      if (!NextTurn.chosen(input)) return undefined
      const agent = input.agent === undefined ? undefined : yield* agentSvc.get(input.agent)
      if (input.agent !== undefined && (!agent || agent.mode === "subagent")) return undefined
      const profile = agent ? { ...input, agent: agent.name } : input
      if (!profile.model) return profile
      const provider = yield* Provider.Service
      const model = yield* provider.getModel(profile.model.providerID, profile.model.modelID).pipe(Effect.option)
      if (Option.isNone(model)) return undefined
      return profile.variant === undefined || model.value.variants?.[profile.variant] ? profile : undefined
    })

    const get = Effect.fn("SessionHttpApi.get")(function* (ctx: { params: { sessionID: SessionID } }) {
      return yield* requireSession(ctx.params.sessionID)
    })

    const children = Effect.fn("SessionHttpApi.children")(function* (ctx: { params: { sessionID: SessionID } }) {
      yield* requireSession(ctx.params.sessionID)
      return yield* session.children(ctx.params.sessionID)
    })

    const todo = Effect.fn("SessionHttpApi.todo")(function* (ctx: { params: { sessionID: SessionID } }) {
      yield* requireSession(ctx.params.sessionID)
      return yield* todoSvc.get(ctx.params.sessionID)
    })

    const runtime = Effect.fn("SessionHttpApi.runtime")(function* (ctx: { params: { sessionID: SessionID } }) {
      yield* requireSession(ctx.params.sessionID)
      const since = Busy.since(ctx.params.sessionID, "session.turn")
      return yield* SessionRuntime.read(ctx.params.sessionID, since === undefined ? undefined : { since, now: Date.now() })
    })

    const diff = Effect.fn("SessionHttpApi.diff")(function* (ctx: {
      params: { sessionID: SessionID }
      query: typeof DiffQuery.Type
    }) {
      return yield* summary.diff({ sessionID: ctx.params.sessionID, messageID: ctx.query.messageID })
    })

    const messages = Effect.fn("SessionHttpApi.messages")(function* (ctx: {
      params: { sessionID: SessionID }
      query: typeof MessagesQuery.Type
    }) {
      const anchor = ctx.query.after ?? ctx.query.before
      if (ctx.query.before && ctx.query.after) return yield* new HttpApiError.BadRequest({})
      if (ctx.query.after && ctx.query.order === "desc") return yield* new HttpApiError.BadRequest({})
      if (ctx.query.before && ctx.query.order === "asc") return yield* new HttpApiError.BadRequest({})
      if (anchor && ctx.query.limit === undefined) return yield* new HttpApiError.BadRequest({})
      if (anchor && !anchor.startsWith("msg")) {
        yield* Effect.try({
          try: () => MessageV2.cursor.decode(anchor),
          catch: () => new HttpApiError.BadRequest({}),
        })
      }
      yield* requireSession(ctx.params.sessionID)
      if (ctx.query.limit === undefined || ctx.query.limit === 0) {
        return (yield* SessionError.mapStorageNotFound(session.messages({ sessionID: ctx.params.sessionID })))
          .map(projectHistory)
      }

      const page = yield* SessionError.mapStorageNotFound(
        MessageV2.page({
          sessionID: ctx.params.sessionID,
          limit: ctx.query.limit,
          before: ctx.query.before,
          after: ctx.query.after,
          order: ctx.query.order,
        }),
      )
      const total = yield* MessageV2.total(ctx.params.sessionID)
      if (!page.cursor) {
        // Returning the items, not a jsonUnsafe response, keeps them going
        // through the success schema, so a corrupt stored row is still a 400.
        yield* HttpEffect.appendPreResponseHandler((_request, response) =>
          Effect.succeed(
            response.status >= 400
              ? response
              : HttpServerResponse.setHeaders(response, {
                  "Access-Control-Expose-Headers": "X-Total-Count",
                  "X-Total-Count": total.toString(),
                }),
          ),
        )
        return page.items.map(projectHistory)
      }

      const request = yield* HttpServerRequest.HttpServerRequest
      // toURL() honors the Host + x-forwarded-proto headers, so the Link
      // header echoes the real origin instead of a hard-coded localhost.
      const url = Option.getOrElse(HttpServerRequest.toURL(request), () => new URL(request.url, "http://localhost"))
      const direction = ctx.query.after !== undefined || ctx.query.order === "asc" ? "after" : "before"
      url.searchParams.set("limit", ctx.query.limit.toString())
      url.searchParams.delete("order")
      url.searchParams.delete(direction === "after" ? "before" : "after")
      url.searchParams.set(direction, page.cursor)
      return HttpServerResponse.jsonUnsafe(page.items.map(projectHistory), {
        headers: {
          "Access-Control-Expose-Headers": "Link, X-Next-Cursor, X-Total-Count",
          Link: `<${url.toString()}>; rel="next"`,
          "X-Next-Cursor": page.cursor,
          "X-Total-Count": total.toString(),
        },
      })
    })

    const message = Effect.fn("SessionHttpApi.message")(function* (ctx: {
      params: { sessionID: SessionID; messageID: MessageID }
    }) {
      return yield* SessionError.mapStorageNotFound(
        MessageV2.get({ sessionID: ctx.params.sessionID, messageID: ctx.params.messageID }),
      ).pipe(Effect.map(projectHistory))
    })

    const create = Effect.fn("SessionHttpApi.create")(function* (ctx: { payload?: Session.CreateInput }) {
      return yield* shareSvc.create(ctx.payload).pipe(Effect.mapError(SessionError.executionConflict))
    })

    const createRaw = Effect.fn("SessionHttpApi.createRaw")(function* (ctx: {
      request: HttpServerRequest.HttpServerRequest
    }) {
      const body = yield* Effect.orDie(ctx.request.text)
      if (body.trim().length === 0) return yield* create({})

      const json = yield* tryParseJson(body)
      const decoded = yield* Schema.decodeUnknownEffect(Session.CreateInput)(json).pipe(
        Effect.mapError(() => new HttpApiError.BadRequest({})),
      )
      const payload = decoded
        ? {
            ...decoded,
            permission: decoded.permission ? [...decoded.permission] : undefined,
          }
        : decoded
      return yield* create({ payload })
    })

    const remove = Effect.fn("SessionHttpApi.remove")(function* (ctx: { params: { sessionID: SessionID } }) {
      yield* session.remove(ctx.params.sessionID).pipe(
        Effect.mapError((error) =>
          error._tag === "NotFoundError" ? notFound(error.message) : SessionError.removalConflict(error),
        ),
      )
      return true
    })

    const update = Effect.fn("SessionHttpApi.update")(function* (ctx: {
      params: { sessionID: SessionID }
      payload: typeof UpdatePayload.Type
    }) {
      const expected = ctx.payload.expected
      // Checked before the session is read, so a caller can learn this engine guards switches without touching any row.
      if (expected !== undefined) yield* expectedOnlyWithModel(ctx.payload)
      const current = yield* requireSession(ctx.params.sessionID)
      const agent = ctx.payload.agent === undefined ? undefined : yield* explicitAgent(ctx.payload.agent, ctx.payload.model)
      if (ctx.payload.title !== undefined) {
        yield* session.setTitle({ sessionID: ctx.params.sessionID, title: ctx.payload.title })
      }
      if (ctx.payload.metadata !== undefined) {
        yield* session.setMetadata({ sessionID: ctx.params.sessionID, metadata: ctx.payload.metadata })
      }
      if (ctx.payload.permission !== undefined) {
        yield* session.setPermission({
          sessionID: ctx.params.sessionID,
          permission: Permission.merge(current.permission ?? [], ctx.payload.permission),
        })
      }
      const archived = ctx.payload.time?.archived
      if (archived !== undefined) {
        yield* session.setArchived({ sessionID: ctx.params.sessionID, time: archived === 0 ? undefined : archived })
      }
      if (ctx.payload.model !== undefined) {
        const model = expected && ctx.payload.model.variant === undefined && expected.model.variant !== undefined
          ? { ...ctx.payload.model, variant: expected.model.variant }
          : ctx.payload.model
        const outcome = agent === undefined
          ? yield* session.setModel({ sessionID: ctx.params.sessionID, model, expected })
          : yield* session.setAgentModel({ sessionID: ctx.params.sessionID, agent, model, expected })
        if (!outcome.applied) {
          return yield* new SessionModelMovedError({ name: "SessionModelMoved", data: outcome.observed })
        }
        // Receipts tell a caller this engine applied the field; an older engine ignores `agent` or `expected` and sends only the model one.
        const receipts = [
          "x-vibeterm-session-model",
          ...(agent === undefined ? [] : ["x-vibeterm-session-agent"]),
          ...(expected === undefined ? [] : ["x-vibeterm-session-expected"]),
        ]
        yield* HttpEffect.appendPreResponseHandler((_request, response) =>
          Effect.succeed(
            response.status >= 400
              ? response
              : HttpServerResponse.setHeaders(response, {
                  ...Object.fromEntries(receipts.map((header) => [header, "1"])),
                  "access-control-expose-headers": receipts.join(", "),
                }),
          ),
        )
      }
      return yield* requireSession(ctx.params.sessionID)
    })

    // A guarded switch is the model (and agent) alone, so a refusal never leaves another field written.
    const expectedOnlyWithModel = Effect.fnUntraced(function* (payload: typeof UpdatePayload.Type) {
      if (payload.model === undefined)
        return yield* new InvalidRequestError({
          message: "expected must be given together with model",
          kind: "expected-without-model",
          field: "expected",
        })
      const mixed = (["title", "metadata", "permission", "time"] as const).filter((field) => payload[field] !== undefined)
      if (mixed.length > 0)
        return yield* new InvalidRequestError({
          message: `expected switches the model and agent alone; remove ${mixed.join(", ")}`,
          kind: "expected-with-other-fields",
          field: "expected",
        })
    })

    // The agent an explicit agent-and-model choice runs as, by the rules a prompt naming both follows.
    const explicitAgent = Effect.fnUntraced(function* (requested: string, model: typeof UpdatePayload.Type["model"]) {
      if (model === undefined)
        return yield* new InvalidRequestError({
          message: "agent must be given together with model",
          kind: "agent-without-model",
          field: "agent",
        })
      const route = { providerID: model.providerID, modelID: model.id }
      const counterpart = AutoSwitch.claudeCounterpart(requested, route)
      const name = counterpart && (yield* agentSvc.get(counterpart)) ? counterpart : requested
      const found =
        (yield* agentSvc.get(name)) ??
        (AutoSwitch.gptCounterpart(name, route) ? yield* agentSvc.get("Sisyphus - ultraworker") : undefined)
      if (found) return found.name
      return yield* new InvalidRequestError({
        message: `Agent not found: "${requested}".`,
        kind: "unknown-agent",
        field: "agent",
      })
    })

    const fork = Effect.fn("SessionHttpApi.fork")(function* (ctx: {
      params: { sessionID: SessionID }
      payload?: typeof ForkPayload.Type
    }) {
      return yield* session.fork({
        sessionID: ctx.params.sessionID,
        messageID: ctx.payload?.messageID,
        id: ctx.payload?.id,
        unsettled: ctx.payload?.unsettled,
        history: ctx.payload?.history,
        parentID: ctx.payload?.parentID,
        title: ctx.payload?.title,
        permission: ctx.payload?.permission,
        route: ctx.payload?.route ?? "http",
      }).pipe(
        Effect.catchTag("NotFoundError", (error) => Effect.fail(notFound(error.message))),
        SessionError.mapProtectedHistory,
        SessionError.mapExecutionHome,
      )
    })

    const forkRaw = Effect.fn("SessionHttpApi.forkRaw")(function* (ctx: {
      params: { sessionID: SessionID }
      request: HttpServerRequest.HttpServerRequest
    }) {
      const body = yield* Effect.orDie(ctx.request.text)
      if (body.trim().length === 0) return yield* fork({ params: ctx.params })

      const json = yield* tryParseJson(body)
      const payload = yield* Schema.decodeUnknownEffect(ForkPayload)(json).pipe(
        Effect.mapError(() => new HttpApiError.BadRequest({})),
      )
      return yield* fork({ params: ctx.params, payload })
    })

    // What the client calls the request, so that an abort can name it.
    const named = <A, E, R>(work: Effect.Effect<A, E, R>) =>
      Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
        work.pipe(Effect.provideService(RequestStop.Current, request.headers[RequestStop.Header])))

    const abort = Effect.fn("SessionHttpApi.abort")(function* (ctx: {
      params: { sessionID: SessionID }
      query: typeof AbortQuery.Type
    }) {
      const requester = ctx.query.requester ?? "api"
      const kept = yield* promptSvc.cancelRequests(ctx.params.sessionID, {
        requester,
        endsTurn: requester !== "api" || ctx.query.endsTurn === true,
        keepsPausedTurn: ctx.query.keepsPausedTurn === true,
        requests: ctx.query.requests?.split(",").filter((request) => request !== "") ?? [],
        onlyRequests: ctx.query.onlyRequests === true,
      })
      if (kept)
        yield* HttpEffect.appendPreResponseHandler((_request, response) =>
          Effect.succeed(HttpServerResponse.setHeaders(response, {
            "Access-Control-Expose-Headers": "X-Opencode-Paused-Turn",
            "X-Opencode-Paused-Turn": "kept",
          })),
        )
      return true
    })

    const exactAbortTarget = Effect.fn("SessionHttpApi.exactAbortTarget")(function* (sessionID: SessionID) {
      const unavailable = { version: 1, target: null } as const
      const route = yield* localExactControl
      if (route?.sessionID !== sessionID) return unavailable
      const local = yield* session.requireExecutionHome(sessionID).pipe(
        Effect.orElseSucceed(() => undefined),
        Effect.catchDefect(() => Effect.succeed(undefined)),
      )
      if (!local || local.workspaceID !== undefined || local.time.archived !== undefined) return unavailable
      return { version: 1 as const, target: yield* runState.exactTarget(sessionID) }
    })

    const exactAbort = Effect.fn("SessionHttpApi.exactAbort")(function* (ctx: {
      params: { sessionID: SessionID }
      request: HttpServerRequest.HttpServerRequest
    }) {
      const body = yield* ctx.request.text.pipe(Effect.mapError(() => new HttpApiError.BadRequest({})))
      const payload = decodeExactAbort(yield* tryParseJson(body))
      if (Option.isNone(payload)) return yield* new HttpApiError.BadRequest({})
      const route = yield* localExactControl
      if (route?.sessionID !== ctx.params.sessionID) return { kind: "refused", code: "unverified" } as const
      return yield* promptSvc.exactAbort(ctx.params.sessionID, payload.value, payload.value.fence).pipe(
        Effect.mapError(() => new HttpApiError.InternalServerError({})),
      )
    })

    const exactResubmit = Effect.fn("SessionHttpApi.exactResubmit")(function* (ctx: {
      params: { sessionID: SessionID }
      request: HttpServerRequest.HttpServerRequest
    }) {
      if (!consumeExactResubmitOwnerRequest(ctx.request.source)) return { kind: "refused", code: "unverified" } as const
      const body = yield* ctx.request.text.pipe(Effect.mapError(() => new HttpApiError.BadRequest({})))
      const payload = decodeExactResubmit(yield* tryParseJson(body))
      if (Option.isNone(payload)) return yield* new HttpApiError.BadRequest({})
      const route = yield* localExactControl
      if (route?.sessionID !== ctx.params.sessionID) return { kind: "refused", code: "unverified" } as const
      const { version: _version, ...input } = payload.value
      return yield* promptSvc.resubmitParkedChild({ ...input, sessionID: ctx.params.sessionID })
    })

    const exactRecover = Effect.fn("SessionHttpApi.exactRecover")(function* (ctx: {
      params: { sessionID: SessionID }
      request: HttpServerRequest.HttpServerRequest
    }) {
      if (!consumeExactResubmitOwnerRequest(ctx.request.source)) return { kind: "refused", code: "unverified" } as const
      const body = yield* ctx.request.text.pipe(Effect.mapError(() => new HttpApiError.BadRequest({})))
      const payload = decodeExactRecover(yield* tryParseJson(body))
      if (Option.isNone(payload)) return yield* new HttpApiError.BadRequest({})
      const route = yield* localExactControl
      if (route?.sessionID !== ctx.params.sessionID) return { kind: "refused", code: "unverified" } as const
      return yield* promptSvc.recoverParkedChild({ sessionID: ctx.params.sessionID, fence: payload.value.fence })
    })

    const init = Effect.fn("SessionHttpApi.init")(function* (ctx: {
      params: { sessionID: SessionID }
      payload: typeof InitPayload.Type
    }) {
      yield* requireSession(ctx.params.sessionID)
      yield* promptSvc
        .command({
          sessionID: ctx.params.sessionID,
          messageID: ctx.payload.messageID,
          model: `${ctx.payload.providerID}/${ctx.payload.modelID}`,
          command: Command.Default.INIT,
          arguments: "",
        })
        .pipe(SessionError.mapPromptRequest)
      return true
    })

    // share/unshare errors aren't all client-induced — storage and network
    // failures from SessionShare are real possibilities. Map to a typed 500
    // (matches the legacy route behavior which routed any failure through
    // ErrorMiddleware → NamedError.Unknown 500) instead of blanket-mapping
    // every failure to a 400 BadRequest.
    const share = Effect.fn("SessionHttpApi.share")(function* (ctx: { params: { sessionID: SessionID } }) {
      yield* requireSession(ctx.params.sessionID)
      yield* shareSvc.share(ctx.params.sessionID).pipe(Effect.mapError(() => new HttpApiError.InternalServerError({})))
      return yield* requireSession(ctx.params.sessionID)
    })

    const unshare = Effect.fn("SessionHttpApi.unshare")(function* (ctx: { params: { sessionID: SessionID } }) {
      yield* requireSession(ctx.params.sessionID)
      yield* shareSvc
        .unshare(ctx.params.sessionID)
        .pipe(Effect.mapError(() => new HttpApiError.InternalServerError({})))
      return yield* requireSession(ctx.params.sessionID)
    })

    const summarize = Effect.fn("SessionHttpApi.summarize")(function* (ctx: {
      params: { sessionID: SessionID }
      payload: typeof SummarizePayload.Type
    }) {
      // Settling the undo deletes its messages for good, which only a person may ask for. Refused before the session shows
      // as busy, for the reason below.
      if ((yield* requireSession(ctx.params.sessionID)).revert && ctx.payload.auto === true)
        return yield* new ConflictError({
          message: "An undo is open in this session, and an automatic compaction would make it permanent",
          resource: "session.revert",
        })
      const cut = ctx.payload.cut && { sessionID: ctx.params.sessionID, ...ctx.payload.cut }
      // Refused before the session shows as busy: plugins take the idle status behind it for the end of a turn.
      // Cleanup deletes a pending revert's messages for good, so a cut that will be refused is refused before it.
      if (cut) yield* SessionError.mapCompactionCut(cut.sessionID, compactSvc.checkCut(cut))
      yield* session.requireExecutionHome(ctx.params.sessionID).pipe(Effect.mapError(SessionError.executionConflict))
      const request = Effect.fnUntraced(function* (stopped: () => boolean) {
        const messages = yield* SessionError.mapStorageNotFound(session.messages({ sessionID: ctx.params.sessionID }))
        const { revert } = yield* requireSession(ctx.params.sessionID)
        const reverted = revert ? messages.findIndex(({ info }) => info.id === revert.messageID) : -1
        const defaultAgent = yield* agentSvc.defaultAgent()
        const currentAgent =
          messages.findLast(
            ({ info }, index) =>
              info.role === "user" && !MessageV2.isOneTurn(info) &&
              // Without the messages that settling the revert is about to delete.
              (reverted < 0 || index < reverted || (index === reverted && !!revert?.partID) || revert?.kept?.includes(info.id)),
          )?.info.agent ?? defaultAgent

        const target = {
          sessionID: ctx.params.sessionID,
          agent: currentAgent,
          model: {
            providerID: ctx.payload.providerID,
            modelID: ctx.payload.modelID,
          },
        }
        // Last, because reading a long session takes a while: a compaction that is stopped by then leaves the revert open.
        yield* revertSvc.settle(ctx.params.sessionID, stopped)
        if (stopped()) return
        return yield* cut
          ? SessionError.mapCompactionCut(cut.sessionID, compactSvc.cut({ ...target, ...cut }))
          : compactSvc
              .create({ ...target, auto: ctx.payload.auto ?? false })
              .pipe(Effect.mapError(SessionError.executionConflict))
      })
      yield* promptSvc.compact(ctx.params.sessionID, request).pipe(
        Effect.mapError((error) => MachineProvenance.isExecutionError(error) ? new HttpApiError.InternalServerError({}) : error),
        SessionError.mapProtectedHistory,
      )
      return true
    })

    const promptInput = (sessionID: SessionID, payload: typeof PromptPayload.Type) => ({
      ...payload,
      sessionID,
      parts: payload.parts.map((part) => SessionPause.withoutClaimedOrigin(part)),
    })

    const prompt = Effect.fn("SessionHttpApi.prompt")(function* (ctx: {
      params: { sessionID: SessionID }
      payload: typeof PromptPayload.Type
    }) {
      yield* requireSession(ctx.params.sessionID)
      const message = yield* promptSvc
        .prompt(promptInput(ctx.params.sessionID, ctx.payload))
        .pipe(SessionError.mapPromptRequest)
      return HttpServerResponse.stream(Stream.make(JSON.stringify(message)).pipe(Stream.encodeText), {
        contentType: "application/json",
      })
    })

    const promptAsync = Effect.fn("SessionHttpApi.promptAsync")(function* (ctx: {
      params: { sessionID: SessionID }
      payload: typeof PromptPayload.Type
    }) {
      yield* requireSession(ctx.params.sessionID)
      const admission = yield* Deferred.make<void, SessionPrompt.AdmissionError>()
      const client = yield* SessionError.archiveClient
      const request = yield* HttpServerRequest.HttpServerRequest
      const attempt = request.headers[SessionPrompt.InboxPromptAttemptHeader]
      yield* promptSvc.prompt(promptInput(ctx.params.sessionID, ctx.payload), admission).pipe(
        Effect.provideService(SessionArchive.Client, client),
        Effect.provideService(SessionPrompt.InboxPromptAttempt, attempt ? { admission, value: attempt } : undefined),
        Effect.catchTag("ProtectedMessageHistoryError", (error) => Deferred.fail(admission, error)),
        Effect.onError((cause) => Deferred.failCause(admission, Cause.die(Cause.squash(cause)))),
        Effect.catchCause((cause) =>
          Effect.gen(function* () {
            const error = Cause.squash(cause)
            if (error instanceof SessionArchive.Error) return
            const refused = error instanceof SessionPrompt.AdmissionRejected
            // A refusal of the admission itself is the caller's response; one that comes after it reaches the caller only here.
            if (refused || MachineProvenance.isExecutionError(error)) {
              if (Exit.isFailure(yield* Effect.exit(Deferred.await(admission)))) return
              if (refused) yield* Effect.logWarning("prompt_async refused after admission", { sessionID: ctx.params.sessionID, cause })
            } else {
              yield* Effect.logError("prompt_async failed", { sessionID: ctx.params.sessionID, cause })
            }
            yield* events.publish(Session.Event.Error, {
              sessionID: ctx.params.sessionID,
              error: new NamedError.Unknown({
                message: refused || MachineProvenance.isExecutionError(error) || error instanceof MachineProvenance.ExecutionHomeChangedAfterAdmission
                  ? error.message
                  : SqlErrorMessage.message(error) ?? Cause.pretty(cause),
              }).toObject(),
            })
          }),
        ),
        (work) => OwnerQuiescence.fork(work, scope, true, true),
        OwnerQuiescence.subject(ctx.params.sessionID),
      )
      yield* Deferred.await(admission).pipe(
        Effect.mapError((error) => {
          if (error instanceof SessionArchive.Error || error._tag === "ProtectedMessageHistoryError") return error
          if (MachineProvenance.isExecutionError(error) && error._tag !== "TransferPending")
            return SessionError.executionHomeRefusal(error)
          return new PromptAdmissionError({
            name: "PromptAdmissionError",
            data: { message: error.message, possiblyAccepted: false },
          })
        }),
        SessionError.mapArchive,
        SessionError.mapProtectedHistory,
      )
      return HttpApiSchema.NoContent.make()
    })

    const command = Effect.fn("SessionHttpApi.command")(function* (ctx: {
      params: { sessionID: SessionID }
      payload: typeof CommandPayload.Type
    }) {
      yield* requireSession(ctx.params.sessionID)
      return yield* promptSvc
        .command({ ...ctx.payload, sessionID: ctx.params.sessionID })
        .pipe(SessionError.mapPromptRequest)
    })

    const shell = Effect.fn("SessionHttpApi.shell")(function* (ctx: {
      params: { sessionID: SessionID }
      payload: typeof ShellPayload.Type
    }) {
      yield* requireSession(ctx.params.sessionID)
      return yield* promptSvc.shell({ ...ctx.payload, sessionID: ctx.params.sessionID }).pipe(
        SessionError.mapBusy,
        SessionError.mapArchive,
        SessionError.mapProtectedHistory,
        Effect.catchTag("ExecutionHomeChangedAfterAdmission", () => Effect.fail(new HttpApiError.InternalServerError({}))),
        SessionError.mapExecutionHome,
      )
    })

    const revert = Effect.fn("SessionHttpApi.revert")(function* (ctx: {
      params: { sessionID: SessionID }
      payload: typeof RevertPayload.Type
    }) {
      yield* requireSession(ctx.params.sessionID)
      return yield* revertSvc.revert({ sessionID: ctx.params.sessionID, ...ctx.payload }).pipe(
        SessionError.mapBusy,
        Effect.catchTag("UndoRefused", () => Effect.fail(new HttpApiError.BadRequest({}))),
        SessionError.mapProtectedHistory,
      )
    })

    const applyRevert = Effect.fn("SessionHttpApi.applyRevert")(function* (ctx: { params: { sessionID: SessionID } }) {
      yield* requireSession(ctx.params.sessionID)
      return yield* revertSvc.apply(ctx.params).pipe(SessionError.mapBusy, SessionError.mapProtectedHistory)
    })

    const unrevert = Effect.fn("SessionHttpApi.unrevert")(function* (ctx: { params: { sessionID: SessionID } }) {
      yield* requireSession(ctx.params.sessionID)
      const kept: MessageID[] = []
      const redone = yield* revertSvc
        .unrevert(ctx.params, (ids) => kept.push(...ids))
        .pipe(SessionError.mapBusy, SessionError.mapProtectedHistory)
      yield* promptSvc.answerKept(ctx.params.sessionID, kept)
      return redone
    })

    const permissionRespond = Effect.fn("SessionHttpApi.permissionRespond")(function* (ctx: {
      params: { sessionID: SessionID; permissionID: PermissionV1.ID }
      payload: typeof PermissionResponsePayload.Type
    }) {
      yield* requireSession(ctx.params.sessionID)
      yield* permissionSvc.reply({ requestID: ctx.params.permissionID, reply: ctx.payload.response }).pipe(
        Effect.catchTag("Permission.NotFoundError", (error) =>
          Effect.fail(
            new PermissionNotFoundError({
              requestID: String(error.requestID),
              message: `Permission request not found: ${error.requestID}`,
            }),
          ),
        ),
      )
      return true
    })

    const deleteMessage = Effect.fn("SessionHttpApi.deleteMessage")(
      function* (ctx: { params: { sessionID: SessionID; messageID: MessageID } }) {
        yield* MessageHistoryState.assertWritable(yield* requireSession(ctx.params.sessionID))
        yield* SessionError.mapBusy(runState.assertNotBusy(ctx.params.sessionID))
        yield* session.removeMessage(ctx.params)
        return true
      },
      OwnerQuiescence.activity,
      SessionError.mapProtectedHistory,
    )

    const unqueue = Effect.fn("SessionHttpApi.unqueue")(function* (ctx: {
      params: { sessionID: SessionID; messageID: MessageID }
    }) {
      yield* requireSession(ctx.params.sessionID)
      return yield* promptSvc.unqueue(ctx.params).pipe(
        Effect.catchTag("NotFoundError", (error) => Effect.fail(notFound(error.message))),
        Effect.catchTag("SessionPromptNotQueuedError", (error) =>
          Effect.fail(
            new PromptNotQueuedError({
              sessionID: error.sessionID,
              messageID: error.messageID,
              reason: error.reason,
              message: {
                started: "The running turn has already picked up this prompt",
                unqueued: "This prompt is already being unqueued",
                idle: "This prompt is not queued behind a running turn",
              }[error.reason],
            }),
          ),
        ),
        SessionError.mapProtectedHistory,
      )
    })

    const sendNow = Effect.fn("SessionHttpApi.sendNow")(function* (ctx: { params: { sessionID: SessionID } }) {
      yield* requireSession(ctx.params.sessionID)
      const messageIDs = yield* promptSvc.sendNow(ctx.params.sessionID).pipe(
        SessionError.mapExecutionHome,
        Effect.catchTag("SessionSendNowRefusedError", (error) =>
          Effect.fail(sendNowRefused(error)),
        ),
        SessionError.mapProtectedHistory,
      )
      return { sessionID: ctx.params.sessionID, messageIDs }
    })

    // These routes take an empty body as well as JSON, so a bare POST pauses, unpauses or discards.
    const optionalBody = <A>(schema: Schema.Decoder<A>) =>
      Effect.fn("SessionHttpApi.optionalBody")(function* (request: HttpServerRequest.HttpServerRequest) {
        const body = yield* Effect.orDie(request.text)
        if (body.trim().length === 0) return undefined
        const json = yield* tryParseJson(body)
        return yield* Schema.decodeUnknownEffect(schema)(json).pipe(Effect.mapError(() => new HttpApiError.BadRequest({})))
      })
    const pauseBody = optionalBody(PausePayload)
    const unpauseBody = optionalBody(UnpausePayload)

    const pause = Effect.fn("SessionHttpApi.pause")(function* (ctx: {
      params: { sessionID: SessionID }
      request: HttpServerRequest.HttpServerRequest
    }) {
      const payload = yield* pauseBody(ctx.request)
      yield* requireSession(ctx.params.sessionID)
      return yield* promptSvc.pause({ ...payload, sessionID: ctx.params.sessionID }).pipe(SessionError.mapProtectedHistory)
    })

    const unpause = Effect.fn("SessionHttpApi.unpause")(function* (ctx: {
      params: { sessionID: SessionID }
      request: HttpServerRequest.HttpServerRequest
    }) {
      const payload = yield* unpauseBody(ctx.request)
      yield* requireSession(ctx.params.sessionID)
      return yield* promptSvc.unpause({ ...payload, sessionID: ctx.params.sessionID }).pipe(
        SessionError.mapPauseChanged,
        SessionError.mapProtectedHistory,
        SessionError.mapExecutionHome,
      )
    })

    const discard = Effect.fn("SessionHttpApi.discard")(function* (ctx: {
      params: { sessionID: SessionID }
      request: HttpServerRequest.HttpServerRequest
    }) {
      const payload = yield* unpauseBody(ctx.request)
      yield* requireSession(ctx.params.sessionID)
      return yield* promptSvc.discard({ ...payload, sessionID: ctx.params.sessionID }).pipe(
        SessionError.mapBusy,
        SessionError.mapPauseChanged,
        SessionError.mapProtectedHistory,
      )
    })

    return handlers
      .handle("list", list)
      .handle("status", status)
      .handle("get", get)
      .handle("autoSwitchStatus", (ctx) => Provider.Service.use((provider) =>
        AutoSwitch.read(session, ctx.params.sessionID).pipe(Effect.provideService(AutoSwitch.Providers, provider)),
      ))
      .handle("autoSwitchUpdate", (ctx) =>
        Effect.gen(function* () {
          const provider = yield* Provider.Service
          const result = yield* AutoSwitch.mutate(session, ctx.params.sessionID, ctx.payload).pipe(
            Effect.provideService(AutoSwitch.Providers, provider),
          )
          if (result.statusCode === 409) return yield* new AutoSwitchConflict(result.status)
          if (result.statusCode === 503) return yield* new AutoSwitchUnavailable(result.status)
          return result.status
        }),
      )
      .handle("nextTurnStatus", (ctx) =>
        Effect.gen(function* () {
          const state = yield* NextTurn.read(session, yield* requireSession(ctx.params.sessionID))
          return state ?? (yield* nextTurnUnsupported(ctx.params.sessionID))
        }),
      )
      .handle("nextTurnUpdate", (ctx) =>
        Effect.gen(function* () {
          const value = ctx.payload.value && (yield* runnableProfile(ctx.payload.value))
          if (value === undefined) return yield* new HttpApiError.BadRequest({})
          const result = yield* SessionError.mapStorageNotFound(NextTurn.mutate(session, ctx.params.sessionID, { ...ctx.payload, value }))
          if (result.kind === "unsupported") return yield* nextTurnUnsupported(ctx.params.sessionID)
          if (result.kind === "conflict") return yield* new NextTurnConflict({ error: result.error, state: result.state })
          return result.state
        }),
      )
      .handle("cybersecPreservationStatus", (ctx) =>
        Effect.gen(function* () {
          const current = yield* requireSession(ctx.params.sessionID)
          if (!(yield* AutoSwitch.inScope(session, current))) return yield* preservationUnavailable()
          return CybersecPreservation.stored(current)
        }),
      )
      .handle("cybersecPreservationUpdate", (ctx) =>
        AutoSwitch.withOwnerDispatch(ctx.params.sessionID)(
          Effect.gen(function* () {
            const sessionID = ctx.params.sessionID
            const result = yield* SessionError.mapStorageNotFound(
              session.setCybersecPreservation({
                sessionID,
                preference: ctx.payload.preference,
                current: (row) => AutoSwitch.inScope(session, row),
              }),
            )
            if (!result) return yield* preservationUnavailable()
            if (result.changed) {
              yield* events.publish(CybersecPreservationEvent.Updated, {
                version: 1,
                sessionID,
                revision: result.status.revision,
              })
            }
            return result.status
          }).pipe(Effect.uninterruptible),
        ),
      )
      .handle("children", children)
      .handle("todo", todo)
      .handle("runtime", runtime)
      .handle("diff", diff)
      .handle("messages", messages)
      .handle("message", message)
      .handleRaw("create", createRaw)
      .handle("remove", remove)
      .handle("update", update)
      .handleRaw("fork", forkRaw)
      .handle("abort", abort)
      .handle("exactAbortTarget", (ctx) => exactAbortTarget(ctx.params.sessionID))
      .handleRaw("exactAbort", exactAbort)
      .handleRaw("exactResubmitCapability", ({ params, request }) => localExactControl.pipe(
        Effect.map((route) => ({
          version: 1 as const,
          supported: consumeExactResubmitOwnerRequest(request.source) && route?.sessionID === params.sessionID,
        })),
      ))
      .handleRaw("exactResubmit", exactResubmit)
      .handleRaw("exactRecover", exactRecover)
      .handle("init", init)
      .handle("share", share)
      .handle("unshare", unshare)
      .handle("summarize", (ctx) => OwnerQuiescence.activity(named(summarize(ctx))).pipe(SessionError.mapProtectedHistory))
      .handle("prompt", prompt)
      .handle("promptAsync", promptAsync)
      .handle("command", (ctx) => named(command(ctx)))
      .handle("shell", (ctx) => named(shell(ctx)))
      .handle("revert", revert)
      .handle("applyRevert", applyRevert)
      .handle("unrevert", unrevert)
      .handle("unqueue", unqueue)
      .handle("sendNow", sendNow)
      .handleRaw("pause", pause)
      .handleRaw("unpause", (ctx) => named(unpause(ctx)))
      .handleRaw("discard", discard)
      .handle("permissionRespond", permissionRespond)
      .handle("deleteMessage", deleteMessage)
      .handle("deletePart", deletePart)
      .handle("updatePart", updatePart)
  }),
)
