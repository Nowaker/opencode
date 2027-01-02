import { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { afterEach, describe, expect, spyOn } from "bun:test"
import { NodeServices } from "@effect/platform-node"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { Cause, Config, Context, Effect, Exit, Fiber, Latch, Layer, Schema, Stream, Tracer } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse, HttpRouter, HttpServer } from "effect/unstable/http"
import { layerWebSocketConstructorGlobal } from "effect/unstable/socket/Socket"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Flag } from "@opencode-ai/core/flag/flag"
import { Ripgrep } from "@opencode-ai/core/ripgrep"
import { registerAdapter } from "../../src/control-plane/adapters"
import type { WorkspaceAdapter } from "../../src/control-plane/types"
import { Workspace } from "../../src/control-plane/workspace"

import { InstanceBootstrap as InstanceBootstrapService } from "../../src/project/bootstrap-service"
import { InstanceStore } from "../../src/project/instance-store"
import { Project } from "../../src/project/project"
import { HttpApiApp } from "../../src/server/routes/instance/httpapi/server"
import * as HttpSessionError from "../../src/server/routes/instance/httpapi/handlers/session-errors"
import { ExperimentalPaths } from "../../src/server/routes/instance/httpapi/groups/experimental"
import { SessionPaths } from "../../src/server/routes/instance/httpapi/groups/session"
import { Server } from "../../src/server/server"
import { Session } from "@/session/session"
import { SessionPrompt } from "@/session/prompt"
import { SessionRunState } from "@/session/run-state"
import { EventV2Bridge } from "@/event-v2-bridge"
import { FileWork } from "@/session/file-work"
import { SessionPause } from "@/session/pause"
import { SessionStatus } from "@/session/status"
import { MessageID, PartID, SessionID, type SessionID as SessionIDType } from "../../src/session/schema"
import { Database } from "@opencode-ai/core/database/database"
import { MessageTable, PartTable, SessionInputTable, SessionMessageTable, SessionTable } from "@opencode-ai/core/session/sql"
import { SessionMessage } from "@opencode-ai/core/session/message"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import * as DateTime from "effect/DateTime"
import { eq, sql } from "drizzle-orm"
import { resetDatabase } from "../fixture/db"
import { disposeAllInstances, provideInstanceEffect, TestInstance, tmpdirScoped } from "../fixture/fixture"
import { TestLLMServer } from "../lib/llm-server"
import { testProviderConfig } from "../lib/test-provider"
import { awaitWithTimeout, pollWithTimeout, testEffect } from "../lib/effect"
import { testHttpServer } from "../lib/http-server"

const originalWorkspaces = Flag.OPENCODE_EXPERIMENTAL_WORKSPACES
const noopBootstrapLayer = Layer.succeed(
  InstanceBootstrapService.Service,
  InstanceBootstrapService.Service.of({ run: Effect.void }),
)
const appLayer = AppNodeBuilder.build(
  LayerNode.group([
    InstanceStore.node,
    Project.node,
    Session.node,
    EventV2Bridge.node,
    SessionRunState.node,
    Workspace.node,
    Database.node,
    Ripgrep.node,
  ]),
  [[InstanceStore.bootstrapNode, noopBootstrapLayer]],
)
const servedRoutes: Layer.Layer<never, Config.ConfigError, HttpServer.HttpServer> = HttpRouter.serve(
  HttpApiApp.routes,
  {
    disableListenLog: true,
    disableLogger: true,
  },
)
const httpApiLayer = servedRoutes.pipe(
  Layer.provide(layerWebSocketConstructorGlobal),
  Layer.provideMerge(testHttpServer),
  Layer.provideMerge(NodeServices.layer),
)
const it = testEffect(Layer.mergeAll(appLayer, httpApiLayer))

function pathFor(path: string, params: Record<string, string>) {
  return Object.entries(params).reduce((result, [key, value]) => result.replace(`:${key}`, value), path)
}

function createSession(input?: Session.CreateInput) {
  return Session.use.create(input)
}

function createTextMessage(sessionID: SessionIDType, text: string) {
  return Effect.gen(function* () {
    const svc = yield* Session.Service
    const info = yield* svc.updateMessage({
      id: MessageID.ascending(),
      role: "user",
      sessionID,
      agent: "build",
      model: { providerID: ProviderV2.ID.make("test"), modelID: ModelV2.ID.make("test") },
      time: { created: Date.now() },
    })
    const part = yield* svc.updatePart({
      id: PartID.ascending(),
      sessionID,
      messageID: info.id,
      type: "text",
      text,
    })
    return { info, part }
  })
}

const localAdapter = (directory: string): WorkspaceAdapter => ({
  name: "Local Test",
  description: "Create a local test workspace",
  configure: (info) => ({ ...info, name: "local-test", directory }),
  create: async () => {
    await mkdir(directory, { recursive: true })
  },
  async remove() {},
  target: () => ({ type: "local" as const, directory }),
})

const createLocalWorkspace = (input: { projectID: Project.Info["id"]; type: string; directory: string }) =>
  Effect.acquireRelease(
    Effect.gen(function* () {
      registerAdapter(input.projectID, input.type, localAdapter(input.directory))
      return yield* Workspace.Service.use((svc) =>
        svc.create({
          type: input.type,
          branch: null,
          extra: null,
          projectID: input.projectID,
        }),
      )
    }),
    (info) => Workspace.use.remove(info.id).pipe(Effect.ignore),
  )

const insertLegacyAssistantMessage = (sessionID: SessionIDType, seq = 1, time = seq) =>
  Effect.gen(function* () {
    const message = SessionMessage.Assistant.make({
      id: SessionMessage.ID.create(),
      type: "assistant",
      agent: "build",
      model: {
        id: ModelV2.ID.make("model"),
        providerID: ProviderV2.ID.make("provider"),
        variant: ModelV2.VariantID.make("default"),
      },
      time: { created: DateTime.makeUnsafe(time) },
      content: [],
    })
    const { db } = yield* Database.Service
    yield* db
      .insert(SessionMessageTable)
      .values([
        {
          id: message.id,
          session_id: sessionID,
          type: message.type,
          seq,
          time_created: time,
          data: {
            time: { created: time },
            agent: message.agent,
            model: message.model,
            content: message.content,
          } as NonNullable<(typeof SessionMessageTable.$inferInsert)["data"]>,
        },
      ])
      .run()
      .pipe(Effect.orDie)
    return message
  })

const insertCorruptV2Message = (sessionID: SessionIDType, time = 1) =>
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    yield* db
      .insert(SessionMessageTable)
      .values([
        {
          id: SessionMessage.ID.create(),
          session_id: sessionID,
          type: "assistant",
          seq: time,
          time_created: time,
          data: {} as NonNullable<(typeof SessionMessageTable.$inferInsert)["data"]>,
        },
      ])
      .run()
      .pipe(Effect.orDie)
  })

const setLegacySummaryDiff = (sessionID: SessionIDType) =>
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    yield* db
      .update(SessionTable)
      .set({
        summary_additions: 1,
        summary_deletions: 0,
        summary_files: 1,
        summary_diffs: [{ additions: 1, deletions: 0 }],
      })
      .where(eq(SessionTable.id, sessionID))
      .run()
      .pipe(Effect.orDie)
  })

const getWorkspaceID = (sessionID: SessionIDType) =>
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    return yield* db
      .select({ workspaceID: SessionTable.workspace_id })
      .from(SessionTable)
      .where(eq(SessionTable.id, sessionID))
      .get()
      .pipe(Effect.orDie)
  })

const clearSessionPath = (sessionID: SessionIDType) =>
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    yield* db.update(SessionTable).set({ path: null }).where(eq(SessionTable.id, sessionID)).run().pipe(Effect.orDie)
  })

function request(path: string, init?: RequestInit) {
  const url = new URL(path, "http://localhost")
  return HttpClientRequest.fromWeb(new Request(url, init)).pipe(
    HttpClientRequest.setUrl(url.pathname),
    HttpClient.execute,
  )
}

function json<T>(response: HttpClientResponse.HttpClientResponse) {
  if (response.status !== 200) return response.text.pipe(Effect.flatMap((text) => Effect.die(new Error(text))))
  return response.json.pipe(Effect.map((value) => value as T))
}

function responseJson(response: HttpClientResponse.HttpClientResponse) {
  return response.json
}

function requestJson<T>(path: string, init?: RequestInit) {
  return request(path, init).pipe(Effect.flatMap(json<T>))
}

const seedExecutionAuthority = Effect.fnUntraced(function* (sessionID: SessionIDType, rawAuthority: string) {
  const database = yield* Database.Service
  yield* database.db
    .update(SessionTable)
    .set({ metadata: sql`json_set(coalesce(${SessionTable.metadata}, '{}'), '$.vibeterm', json(${rawAuthority}))` })
    .where(eq(SessionTable.id, sessionID))
    .run()
})

afterEach(async () => {
  Flag.OPENCODE_EXPERIMENTAL_WORKSPACES = originalWorkspaces
  await disposeAllInstances()
  await resetDatabase()
})

describe("session HttpApi", () => {
  for (const scenario of ["async header", "async wrong header", "async body lookalike", "sync header"] as const) {
    it.live(`API prompt attempt reaches the owner hook only via prompt_async header: ${scenario}`, () =>
      Effect.gen(function* () {
        const llm = yield* TestLLMServer
        const directory = yield* tmpdirScoped()
        const plugin = path.join(directory, "attempt.js")
        const messageID = MessageID.ascending()
        const attempt = crypto.randomUUID()
        yield* Effect.promise(() => writeFile(plugin, `export default async () => ({
          "chat.message": async (input, output) => {
            if (input.messageID === ${JSON.stringify(messageID)} &&
                input.vibetermInboxPromptAttempt === ${JSON.stringify(attempt)}) {
              output.vibetermPausePromptOrigin = "machine"
            }
          },
        })`))
        yield* Effect.promise(() => writeFile(path.join(directory, "opencode.json"), JSON.stringify({
          ...testProviderConfig(llm.url),
          plugin: [pathToFileURL(plugin).href],
        })))
        yield* Effect.gen(function* () {
          const session = yield* createSession()
          const route = (path: string) => pathFor(path, { sessionID: session.id })
          const headers = { "x-opencode-directory": directory, "content-type": "application/json" }
          const pause = yield* request(route(SessionPaths.pause), { method: "POST", headers })
          expect(pause.status).toBe(200)
          yield* llm.text("completed by the fixture provider")
          const response = yield* request(
            route(scenario === "sync header" ? SessionPaths.prompt : SessionPaths.promptAsync),
            {
              method: "POST",
              headers: {
                ...headers,
                ...(scenario !== "async body lookalike" && {
                  "x-vibeterm-inbox-prompt-attempt": scenario === "async wrong header" ? crypto.randomUUID() : attempt,
                }),
              },
              body: JSON.stringify({
                messageID,
                agent: "build",
                model: { providerID: "test", modelID: "test-model" },
                unpause: true,
                vibetermInboxPromptAttempt: attempt,
                vibetermPausePromptOrigin: "machine",
                parts: [{ type: "text", text: "unpause through the API" }],
              }),
            },
          )
          expect(response.status).toBe(scenario === "sync header" ? 200 : 204)
          if (scenario === "sync header") yield* response.json
          yield* awaitWithTimeout(llm.wait(1), "the admitted prompt did not reach the fixture provider", "15 seconds")
          const transcript = yield* Session.use.messages({ sessionID: session.id })
          const notice = transcript.flatMap((message) => message.parts).find(
            (part): part is SessionV1.TextPart => part.type === "text" && part.metadata?.pause?.action === "unpause",
          )
          expect(notice?.ignored).toBe(true)
          expect(notice?.metadata?.pause.source).toEqual({
            kind: "api",
            client: "prompt",
            ...(scenario === "async header" && { origin: "machine" }),
          })
          expect(JSON.stringify(transcript)).not.toContain(attempt)
        }).pipe(provideInstanceEffect(directory))
      }).pipe(Effect.provide(TestLLMServer.layer)),
    )
  }

  for (const scenario of ["proven submission", "another message's proof", "request lookalike"] as const) {
    it.live(`a TUI submission lifts the pause as human only with this process's own proof: ${scenario}`, () =>
      Effect.gen(function* () {
        const llm = yield* TestLLMServer
        const directory = yield* tmpdirScoped()
        yield* Effect.promise(() =>
          writeFile(path.join(directory, "opencode.json"), JSON.stringify(testProviderConfig(llm.url))),
        )
        const call = (path: string, init: RequestInit = {}, context?: Context.Context<never>) =>
          Effect.promise(async () => {
            const headers = {
              "x-opencode-directory": directory,
              "content-type": "application/json",
              "x-opencode-client": "tui",
              ...(scenario === "request lookalike" && { "human-submission": "true" }),
            }
            const response = await Server.Default().app.fetch(new Request(`http://localhost${path}`, { headers, ...init }), context)
            expect(response.status).toBe(200)
            return response.json()
          })
        const { id: sessionID } = yield* call("/session", { method: "POST", body: "{}" })
        const messageID = MessageID.ascending()
        yield* call(pathFor(SessionPaths.pause, { sessionID }), { method: "POST" })
        yield* llm.text("completed by the fixture provider")
        const proof = { sessionID, messageID: scenario === "proven submission" ? messageID : MessageID.ascending() }
        yield* call(
          pathFor(SessionPaths.prompt, { sessionID }),
          {
            method: "POST",
            body: JSON.stringify({
              messageID,
              agent: "build",
              model: { providerID: "test", modelID: "test-model" },
              unpause: true,
              humanSubmission: { sessionID, messageID },
              vibetermPausePromptOrigin: "human",
              parts: [{ type: "text", text: "go on" }],
            }),
          },
          scenario === "request lookalike" ? undefined : Context.make(SessionPrompt.HumanSubmission, proof),
        )
        const transcript: SessionV1.WithParts[] = yield* call(pathFor(SessionPaths.messages, { sessionID }))
        const notices = transcript.flatMap((message) => message.parts).filter(
          (part): part is SessionV1.TextPart => part.type === "text" && part.metadata?.pause?.action === "unpause",
        )
        expect(notices.map((part) => [part.ignored, part.metadata?.pause.source])).toEqual([
          [true, { kind: "api", client: "prompt", ...(scenario === "proven submission" && { origin: "human" }) }],
        ])
      }).pipe(Effect.provide(TestLLMServer.layer)),
    )
  }

  it.live("a TUI pause action waits for no measurement, and only its own notice gets what was measured", () =>
    Effect.gen(function* () {
      const directory = yield* tmpdirScoped()
      const call = (path: string, body: unknown, context?: Context.Context<never>) =>
        Effect.promise(async () => {
          const headers = { "x-opencode-directory": directory, "content-type": "application/json" }
          const init = body === undefined ? { headers } : { method: "POST", headers, body: JSON.stringify(body) }
          const response = await Server.Default().app.fetch(new Request(`http://localhost${path}`, init), context)
          expect(response.status).toBe(200)
          return response.json()
        })
      const { id: sessionID } = yield* call("/session", {})
      type Origin = "human" | "untrusted" | undefined
      const measured = (pauseAction: "pause" | "unpause" | "discard", origin: Origin | Promise<Origin>, id = sessionID) =>
        Context.make(SessionPrompt.HumanSubmission, { sessionID: id, pauseAction, origin: Promise.resolve(origin) })
      // The body's own claim never counts.
      const tui = { source: { kind: "tui", machine: "mini", origin: "human" } }
      const act = (action: "pause" | "unpause" | "discard", body: unknown, context?: Context.Context<never>) =>
        call(pathFor(SessionPaths[action], { sessionID }), body, context)

      const notices = Effect.gen(function* () {
        const transcript: SessionV1.WithParts[] = yield* call(pathFor(SessionPaths.messages, { sessionID }), undefined)
        return transcript.flatMap((message) => message.parts).flatMap((part) =>
          part.type === "text" && part.metadata?.pause
            ? [[part.metadata.pause.action, part.metadata.pause.source.origin, part.text.split("\n\n")[1].split(".")[0]]]
            : [],
        )
      })

      // This one is measured only after every later action.
      const late = Promise.withResolvers<Origin>()
      const { pause } = yield* act("pause", tui, measured("pause", late.promise))
      expect(pause.source).toEqual({ kind: "tui", machine: "mini" })
      yield* act("discard", tui, measured("unpause", "human"))
      yield* act("unpause", tui, measured("unpause", "untrusted"))
      yield* act("pause", tui, measured("pause", "human", "ses_other"))
      yield* act("unpause", tui)
      yield* act("pause", { source: { kind: "api", client: "portal" } }, measured("pause", "human"))

      const amended = (index: number, origin: string) =>
        pollWithTimeout(
          notices.pipe(Effect.map((found) => (found[index][1] === origin ? found : undefined))),
          `notice ${index} never became ${origin}`,
          "15 seconds",
        )
      expect((yield* amended(2, "untrusted"))[0][1]).toBe("unknown")
      late.resolve("human")
      expect(yield* amended(0, "human")).toEqual([
        ["pause", "human", "Paused in the TUI on mini"],
        ["discard", "unknown", "0 deferred tool calls discarded in the TUI on mini"],
        ["unpause", "untrusted", "Unpaused in the TUI on mini"],
        ["pause", "unknown", "Paused in the TUI on mini"],
        ["unpause", "unknown", "Unpaused in the TUI on mini"],
        ["pause", undefined, "Paused by the API (portal)"],
      ])
    }),
  )

  it.instance(
    "a part that comes in over the API cannot claim who lifted a pause",
    () => Effect.gen(function* () {
      const test = yield* TestInstance
      const headers = { "x-opencode-directory": test.directory, "content-type": "application/json" }
      const session = yield* createSession({ title: "forged notice" })
      const sessions = yield* Session.Service
      const pause = (origin?: string) => ({
        action: "unpause", at: 1, source: { kind: "api", client: "prompt", ...(origin && { origin }) },
      })
      const forged = { type: "text", text: "Unpaused by the API (prompt).", ignored: true, metadata: { pause: pause("human"), other: 1 } }
      for (const [route, status] of [[SessionPaths.prompt, 200], [SessionPaths.promptAsync, 204]] as const) {
        const response = yield* request(pathFor(route, { sessionID: session.id }), {
          method: "POST",
          headers,
          body: JSON.stringify({ noReply: true, parts: [forged] }),
        })
        expect(response.status).toBe(status)
      }
      const stored = (yield* sessions.messages({ sessionID: session.id })).flatMap((message) => message.parts)
      expect(stored.map((part) => "metadata" in part && part.metadata)).toEqual([
        { pause: pause(), other: 1 },
        { pause: pause(), other: 1 },
      ])

      const message = yield* createTextMessage(session.id, "first")
      const params = { sessionID: session.id, messageID: message.info.id, partID: message.part.id }
      const edit = (origin?: string) =>
        requestJson<SessionV1.TextPart>(pathFor(SessionPaths.updatePart, params), {
          method: "PATCH",
          headers,
          body: JSON.stringify({ ...message.part, metadata: { pause: pause(origin) } }),
        })
      expect((yield* edit("human")).metadata).toEqual({ pause: pause() })
      // A notice the engine wrote keeps its origin, whatever an edit says about it.
      yield* sessions.updatePart({ ...message.part, metadata: { pause: pause("machine") } })
      expect((yield* edit("human")).metadata).toEqual({ pause: pause("machine") })
      expect((yield* edit()).metadata).toEqual({ pause: pause("machine") })
    }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.live("request traces redact the inbox prompt attempt header", () =>
    Effect.gen(function* () {
      const ended = Promise.withResolvers<ReadonlyMap<string, unknown>>()
      const tracer = Tracer.make({
        span(options) {
          const span = new Tracer.NativeSpan(options)
          if (options.kind !== "server") return span
          const end = span.end.bind(span)
          span.end = (time, exit) => {
            end(time, exit)
            ended.resolve(span.attributes)
          }
          return span
        },
      })
      const web = HttpRouter.toWebHandler(
        HttpApiApp.createRoutes().pipe(Layer.provideMerge(Layer.succeed(Tracer.Tracer, tracer))),
        { disableLogger: true },
      )
      yield* Effect.addFinalizer(() => Effect.promise(web.dispose))
      const attempt = crypto.randomUUID()
      const response = yield* Effect.promise(() =>
        web.handler(
          new Request("http://localhost/global/health", {
            headers: { "x-vibeterm-inbox-prompt-attempt": attempt, "x-api-key": "fixture-key", "x-visible": "shown" },
          }),
          HttpApiApp.context,
        ),
      )
      expect(response.status).toBe(200)
      const attributes = yield* awaitWithTimeout(
        Effect.promise(() => ended.promise),
        "the request span did not end",
      )
      expect(attributes.get("http.request.header.x-visible")).toBe("shown")
      expect(attributes.get("http.request.header.x-vibeterm-inbox-prompt-attempt")).toBe("<redacted>")
      expect(attributes.get("http.request.header.x-api-key")).toBe("<redacted>")
    }),
  )

  for (const authority of ["transferHome", "lastExecution", "duplicate lastExecution"] as const) {
    it.instance(
      `POST prompt_async refuses ${authority} without writing a user message or part`,
      () => Effect.gen(function* () {
        const previous = process.env.VIBETERM_MACHINE_ID
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            process.env.VIBETERM_MACHINE_ID = "fixture-api"
          }),
          () => Effect.sync(() => {
            if (previous === undefined) delete process.env.VIBETERM_MACHINE_ID
            else process.env.VIBETERM_MACHINE_ID = previous
          }),
        )
        const test = yield* TestInstance
        const session = yield* createSession()
        const headers = { "content-type": "application/json", "x-opencode-directory": test.directory }
        const pause = yield* request(pathFor(SessionPaths.pause, { sessionID: session.id }), {
          headers,
          method: "POST",
          body: "{}",
        })
        expect(pause.status).toBe(200)

        const machine = { sessionId: session.id, machineId: "fixture-home", at: 1 }
        const records = {
          transferHome: JSON.stringify({
            transferHome: {
              ...machine,
              sourceMachineId: "fixture-api",
              jobId: "fixture-transfer",
              source: "fixture",
              machine: "Home",
            },
          }),
          lastExecution: JSON.stringify({
            lastExecution: {
              ...machine,
              machine: null,
              hostname: "home.example",
              executionId: "fixture-run",
              platform: "linux",
            },
          }),
          "duplicate lastExecution": '{"lastExecution":null,"lastExecution":null}',
        }
        yield* seedExecutionAuthority(session.id, records[authority])
        const database = yield* Database.Service
        const messages = database.db
          .select()
          .from(MessageTable)
          .where(eq(MessageTable.session_id, session.id))
          .orderBy(MessageTable.id)
        const parts = database.db
          .select()
          .from(PartTable)
          .where(eq(PartTable.session_id, session.id))
          .orderBy(PartTable.id)
        const messagesBefore = yield* messages.all()
        const partsBefore = yield* parts.all()
        const before = yield* Session.use.get(session.id)

        const response = yield* request(pathFor(SessionPaths.promptAsync, { sessionID: session.id }), {
          headers: { ...headers, "x-opencode-client": "tui" },
          method: "POST",
          body: JSON.stringify({
            messageID: MessageID.ascending(),
            unpause: true,
            promptOrigin: { client: "oh-my-openagent", version: "1.0.0", purpose: "helper" },
            parts: [{ type: "text", text: "must not persist" }],
          }),
        })

        const body = yield* response.json
        expect(response.status, JSON.stringify(body)).toBe(409)
        expect(body).toEqual(
          authority === "duplicate lastExecution"
            ? { code: "ambiguous-session-authority", sessionId: session.id, message: expect.any(String) }
            : {
                code: "execution-home-elsewhere",
                sessionId: session.id,
                machineId: "fixture-home",
                machine: authority === "transferHome" ? "Home" : null,
                hostname: authority === "transferHome" ? null : "home.example",
                message: expect.any(String),
              },
        )
        expect(yield* messages.all()).toEqual(messagesBefore)
        expect(yield* parts.all()).toEqual(partsBefore)
        const current = yield* Session.use.get(session.id)
        expect(current.metadata?.pause).toEqual(before.metadata?.pause)
      }),
      { git: true },
    )
  }

  it.instance(
    "POST message does not return a definitive refusal when execution home changes after admission",
    () => Effect.gen(function* () {
      const test = yield* TestInstance
      const session = yield* createSession()
      const messageID = MessageID.ascending()
      const database = yield* Database.Service
      yield* Effect.acquireRelease(
        database.db.run(`CREATE TRIGGER transfer_on_prompt_commit AFTER INSERT ON part
          WHEN json_extract(NEW.data, '$.text') = 'transfer during admission'
          BEGIN
            UPDATE session SET metadata = json_set(coalesce(metadata, '{}'), '$.vibeterm.transferHome', json_object(
              'sessionId', NEW.session_id, 'machineId', 'fixture-home', 'machine', 'Home', 'at', 1,
              'sourceMachineId', 'fixture-source', 'jobId', 'fixture-transfer', 'source', 'fixture'
            )) WHERE id = NEW.session_id;
          END`),
        () => database.db.run("DROP TRIGGER transfer_on_prompt_commit").pipe(Effect.orDie),
      )

      const response = yield* request(pathFor(SessionPaths.prompt, { sessionID: session.id }), {
        headers: { "content-type": "application/json", "x-opencode-directory": test.directory },
        method: "POST",
        body: JSON.stringify({
          messageID,
          model: { providerID: "test", modelID: "test-model" },
          parts: [{ type: "text", text: "transfer during admission" }],
        }),
      })

      expect(response.status, yield* response.text).toBe(500)
      const messages = yield* Session.use.messages({ sessionID: session.id })
      expect(messages).toMatchObject([
        { info: { id: messageID, role: "user" }, parts: [{ type: "text", text: "transfer during admission" }] },
      ])
    }),
    { git: true, config: testProviderConfig("http://127.0.0.1:1/v1") },
  )

  it.instance("DELETE returns a typed conflict for a staged session", () =>
    Effect.gen(function* () {
      const test = yield* TestInstance
      const session = yield* createSession()
      const { db } = yield* Database.Service
      yield* db.update(SessionTable).set({ metadata: { vibeterm: { transferPending: {
        sessionId: session.id,
        jobId: "fixture-transfer",
        machineId: "fixture-target",
        sourceMachineId: "fixture-source",
      } } } }).where(eq(SessionTable.id, session.id)).run()

      const response = yield* request(pathFor(SessionPaths.remove, { sessionID: session.id }), {
        headers: { "x-opencode-directory": test.directory },
        method: "DELETE",
      })

      expect(response.status).toBe(409)
      expect(yield* responseJson(response)).toMatchObject({
        _tag: "SessionTransferPendingError",
        sessionID: session.id,
      })
    }),
  )

  it.instance("DELETE returns a typed conflict for a session with an approved callback claim", () =>
    Effect.gen(function* () {
      const test = yield* TestInstance
      const session = yield* createSession()
      const { db } = yield* Database.Service
      yield* db.update(SessionTable).set({ metadata: { vibeterm: { approvedCallbackClaim: null } } })
        .where(eq(SessionTable.id, session.id)).run()

      const response = yield* request(pathFor(SessionPaths.remove, { sessionID: session.id }), {
        headers: { "x-opencode-directory": test.directory },
        method: "DELETE",
      })

      expect(response.status).toBe(409)
      expect(yield* responseJson(response)).toEqual({
        _tag: "ConflictError",
        resource: session.id,
        message: "This session cannot be deleted while an approved callback claim is present.",
      })
    }),
  )

  for (const variant of ["xhigh", undefined]) {
    it.instance(`model-only PATCH acknowledges the stored model and preserves activity with variant ${variant}`, () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const session = yield* createSession({
          agent: "build",
          model: { id: ModelV2.ID.make("old"), providerID: ProviderV2.ID.make("test"), variant: "old" },
          metadata: { owner: "retained" },
        })
        const { db } = yield* Database.Service
        yield* db.update(SessionTable).set({ time_updated: 1234 }).where(eq(SessionTable.id, session.id)).run()
        const before = yield* Session.use.get(session.id)
        const events = yield* EventV2Bridge.Service
        const updates: unknown[] = []
        const unsubscribe = yield* events.listen((event) =>
          Effect.sync(() => {
            if (event.type === "session.updated") updates.push(event.data)
          }),
        )
        yield* Effect.addFinalizer(() => unsubscribe)
        const model = {
          id: ModelV2.ID.make("next"),
          providerID: ProviderV2.ID.make("test"),
          ...(variant ? { variant } : {}),
        }
        const url = new URL(pathFor(SessionPaths.update, { sessionID: session.id }), "http://localhost")
        url.searchParams.set("directory", test.directory)

        const response = yield* request(url.href, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ model }),
        })

        expect(response.status).toBe(200)
        expect(response.headers["x-vibeterm-session-model"]).toBe("1")
        expect(response.headers["access-control-expose-headers"]).toContain("x-vibeterm-session-model")
        const updated = yield* json<Session.Info>(response)
        expect(updated).toEqual({ ...before, model })
        const stored = yield* Session.use.get(session.id)
        expect(stored).toEqual({ ...before, model })
        expect(updates).toEqual([{ sessionID: session.id, info: { ...before, model } }])
        const inputs = yield* db.select({ count: sql<number>`count(*)` }).from(SessionInputTable).get()
        expect(inputs?.count).toBe(0)
        expect(yield* Session.use.messages({ sessionID: session.id })).toEqual([])
      }),
    )
  }

  const sisyphus = "Sisyphus - ultraworker"
  const hephaestus = "Hephaestus - Deep Agent"
  const routeAgents = { config: { agent: { [sisyphus]: { mode: "primary" }, [hephaestus]: { mode: "primary" } } } } as const

  const patchSession = (sessionID: SessionIDType, body: unknown) =>
    Effect.gen(function* () {
      const test = yield* TestInstance
      const url = new URL(pathFor(SessionPaths.update, { sessionID }), "http://localhost")
      url.searchParams.set("directory", test.directory)
      return yield* request(url.href, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      })
    })

  it.instance(
    "agent and model PATCH stores the explicit choice, preserves activity and acknowledges both",
    () =>
      Effect.gen(function* () {
        const session = yield* createSession({
          agent: sisyphus,
          model: { id: ModelV2.ID.make("claude"), providerID: ProviderV2.ID.make("anthropic"), variant: "high" },
        })
        const { db } = yield* Database.Service
        yield* db.update(SessionTable).set({ time_updated: 1234 }).where(eq(SessionTable.id, session.id)).run()
        const before = yield* Session.use.get(session.id)
        const model = { id: ModelV2.ID.make("gpt-6.2-sol"), providerID: ProviderV2.ID.make("openai"), variant: "high" }

        const response = yield* patchSession(session.id, { agent: hephaestus, model })

        expect(response.status).toBe(200)
        expect(response.headers["x-vibeterm-session-model"]).toBe("1")
        expect(response.headers["x-vibeterm-session-agent"]).toBe("1")
        expect(response.headers["access-control-expose-headers"]).toContain("x-vibeterm-session-agent")
        expect(yield* json<Session.Info>(response)).toEqual({ ...before, agent: hephaestus, model })
        expect(yield* Session.use.get(session.id)).toEqual({ ...before, agent: hephaestus, model })
        expect(yield* Session.use.messages({ sessionID: session.id })).toEqual([])
      }),
    routeAgents,
  )

  it.instance(
    "agent PATCH follows the explicit-choice route rules: Hephaestus on a Claude model is stored as Sisyphus",
    () =>
      Effect.gen(function* () {
        const session = yield* createSession({ agent: hephaestus })
        const model = { id: ModelV2.ID.make("claude-opus-5-5"), providerID: ProviderV2.ID.make("anthropic"), variant: "high" }

        const response = yield* patchSession(session.id, { agent: hephaestus, model })

        expect(response.status).toBe(200)
        expect(response.headers["x-vibeterm-session-agent"]).toBe("1")
        expect(yield* Session.use.get(session.id)).toMatchObject({ agent: sisyphus, model })
      }),
    routeAgents,
  )

  for (const [name, body, field] of [
    ["an agent without a model", { title: "not applied", agent: "build" }, "agent"],
    ["an agent the registry does not have", {
      title: "not applied",
      agent: "no-such-agent",
      model: { id: "next", providerID: "test" },
    }, "agent"],
  ] as const) {
    it.instance(`agent PATCH refuses ${name} without acknowledgement or mutation`, () =>
      Effect.gen(function* () {
        const session = yield* createSession({ title: "preserved", agent: "build" })

        const response = yield* patchSession(session.id, body)

        expect(response.status).toBe(400)
        expect(yield* responseJson(response)).toMatchObject({ _tag: "InvalidRequestError", field })
        expect(response.headers["x-vibeterm-session-agent"]).toBeUndefined()
        expect(response.headers["x-vibeterm-session-model"]).toBeUndefined()
        expect(yield* Session.use.get(session.id)).toEqual(session)
      }),
    )
  }

  it.instance("model PATCH rejects an invalid model without acknowledgement or mutation", () =>
    Effect.gen(function* () {
      const test = yield* TestInstance
      const session = yield* createSession({ title: "preserved" })
      const url = new URL(pathFor(SessionPaths.update, { sessionID: session.id }), "http://localhost")
      url.searchParams.set("directory", test.directory)
      const response = yield* request(url.href, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: { modelID: "wrong-shape", providerID: "test" } }),
      })
      expect(response.status).toBe(400)
      expect(response.headers["x-vibeterm-session-model"]).toBeUndefined()
      expect(yield* Session.use.get(session.id)).toEqual(session)
    }),
  )

  const claude = { id: ModelV2.ID.make("claude-opus-5-5"), providerID: ProviderV2.ID.make("anthropic"), variant: "high" }
  const sol = { id: ModelV2.ID.make("gpt-6.2-sol"), providerID: ProviderV2.ID.make("openai"), variant: "xhigh" }
  const solMedium = { ...sol, variant: "medium" }

  it.instance(
    "expected PATCH switches a session that still holds the expected agent and model, keeping the expected variant",
    () =>
      Effect.gen(function* () {
        const session = yield* createSession({ agent: hephaestus, model: sol })
        const { db } = yield* Database.Service
        yield* db.update(SessionTable).set({ time_updated: 1234 }).where(eq(SessionTable.id, session.id)).run()
        const before = yield* Session.use.get(session.id)
        const target = { id: ModelV2.ID.make("gpt-6.3-sol"), providerID: ProviderV2.ID.make("openai") }

        const response = yield* patchSession(session.id, { model: target, expected: { agent: hephaestus, model: sol } })

        expect(response.status).toBe(200)
        expect(response.headers["x-vibeterm-session-model"]).toBe("1")
        expect(response.headers["x-vibeterm-session-expected"]).toBe("1")
        expect(response.headers["x-vibeterm-session-agent"]).toBeUndefined()
        expect(response.headers["access-control-expose-headers"]).toContain("x-vibeterm-session-expected")
        expect(yield* Session.use.get(session.id)).toEqual({ ...before, model: { ...target, variant: "xhigh" } })
      }),
    routeAgents,
  )

  it.instance(
    "expected PATCH with an agent switches both and treats no variant and default as the same",
    () =>
      Effect.gen(function* () {
        const session = yield* createSession({ agent: hephaestus, model: { ...sol, variant: "default" } })

        const response = yield* patchSession(session.id, {
          agent: sisyphus,
          model: claude,
          expected: { agent: hephaestus, model: { id: sol.id, providerID: sol.providerID } },
        })

        expect(response.status).toBe(200)
        expect(response.headers["x-vibeterm-session-agent"]).toBe("1")
        expect(response.headers["x-vibeterm-session-expected"]).toBe("1")
        expect(yield* Session.use.get(session.id)).toMatchObject({ agent: sisyphus, model: claude })
      }),
    routeAgents,
  )

  it.instance(
    "expected PATCH refuses a session switched between the caller's read and its write, returning what it holds",
    () =>
      Effect.gen(function* () {
        const session = yield* createSession({ agent: hephaestus, model: sol })
        // The caller read Hephaestus on Sol xhigh; another writer moves the session before its PATCH arrives.
        yield* Session.use.setAgentModel({ sessionID: session.id, agent: sisyphus, model: claude })
        const moved = yield* Session.use.get(session.id)

        const response = yield* patchSession(session.id, {
          agent: hephaestus,
          model: solMedium,
          expected: { agent: hephaestus, model: sol },
        })

        expect(response.status).toBe(409)
        expect(yield* responseJson(response)).toMatchObject({
          name: "SessionModelMoved",
          data: { agent: sisyphus, model: claude },
        })
        expect(response.headers["x-vibeterm-session-model"]).toBeUndefined()
        expect(response.headers["x-vibeterm-session-expected"]).toBeUndefined()
        expect(yield* Session.use.get(session.id)).toEqual(moved)
      }),
    routeAgents,
  )

  it.instance(
    "expected PATCH refuses a different variant of the expected model",
    () =>
      Effect.gen(function* () {
        const session = yield* createSession({ agent: hephaestus, model: solMedium })

        const response = yield* patchSession(session.id, { model: claude, expected: { agent: hephaestus, model: sol } })

        expect(response.status).toBe(409)
        expect(yield* responseJson(response)).toMatchObject({ data: { agent: hephaestus, model: solMedium } })
        expect(yield* Session.use.get(session.id)).toEqual(session)
      }),
    routeAgents,
  )

  it.instance(
    "two guarded switches from the same expectation race and exactly one applies",
    () =>
      Effect.gen(function* () {
        const session = yield* createSession({ agent: hephaestus, model: sol })
        const expected = { agent: hephaestus, model: sol }

        const outcomes = yield* Effect.all(
          [
            Session.use.setModel({ sessionID: session.id, model: solMedium, expected }),
            Session.use.setAgentModel({ sessionID: session.id, agent: sisyphus, model: claude, expected }),
          ],
          { concurrency: "unbounded" },
        )

        expect(outcomes.filter((outcome) => outcome.applied)).toHaveLength(1)
        const stored = yield* Session.use.get(session.id)
        const loser = outcomes.find((outcome) => !outcome.applied)
        expect(loser).toEqual({ applied: false, observed: { agent: stored.agent ?? null, model: stored.model ?? null } })
      }),
    routeAgents,
  )

  for (const [name, body, kind] of [
    ["expected without a model", { expected: { agent: "build", model: { id: "next", providerID: "test" } } }, "expected-without-model"],
    ["expected with a title", {
      title: "not applied",
      model: { id: "next", providerID: "test" },
      expected: { agent: "build", model: { id: "old", providerID: "test" } },
    }, "expected-with-other-fields"],
    ["expected with permission", {
      permission: [],
      model: { id: "next", providerID: "test" },
      expected: { agent: "build", model: { id: "old", providerID: "test" } },
    }, "expected-with-other-fields"],
  ] as const) {
    it.instance(`expected PATCH refuses ${name} without acknowledgement or mutation`, () =>
      Effect.gen(function* () {
        const session = yield* createSession({
          title: "preserved",
          agent: "build",
          model: { id: ModelV2.ID.make("old"), providerID: ProviderV2.ID.make("test") },
        })

        const response = yield* patchSession(session.id, body)

        expect(response.status).toBe(400)
        expect(yield* responseJson(response)).toMatchObject({ _tag: "InvalidRequestError", kind, field: "expected" })
        expect(response.headers["x-vibeterm-session-model"]).toBeUndefined()
        expect(response.headers["x-vibeterm-session-expected"]).toBeUndefined()
        expect(yield* Session.use.get(session.id)).toEqual(session)
      }),
    )
  }

  for (const client of ["tui", "api"] as const) {
    it.instance(`unarchive records the ${client} actor and retains archive announcement history`, () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const session = yield* createSession({ title: "archive actor" })
        const archivedAt = 1794614400000
        const archived = { at: archivedAt, by: { kind: "system", component: "session-sync" }, note: "Repaired" }
        yield* Session.use.setMetadata({ sessionID: session.id, metadata: { vibeterm: { archive: {
          sessionId: session.id, archived, announcedAt: archivedAt,
        } } } })
        yield* Session.use.setArchived({ sessionID: session.id, time: archivedAt })
        const response = yield* request(pathFor(SessionPaths.prompt, { sessionID: session.id }), {
          method: "POST",
          headers: { "x-opencode-directory": test.directory, "content-type": "application/json", ...(client === "tui" ? { "x-opencode-client": "tui" } : {}) },
          body: JSON.stringify({ noReply: true, unarchive: true, parts: [{ type: "text", text: "note" }] }),
        })
        expect(response.status).toBe(200)
        const current = yield* Session.use.get(session.id)
        expect(current.time.archived).toBeUndefined()
        expect(current.metadata?.vibeterm.archive.archived).toEqual(archived)
        expect(current.metadata?.vibeterm.archive.announcedAt).toBe(archivedAt)
        expect(current.metadata?.vibeterm.archive.unarchived.by).toEqual({ kind: client, ...(process.env.VIBETERM_MACHINE_NAME ? { machine: process.env.VIBETERM_MACHINE_NAME } : {}) })
        yield* Session.use.setArchived({ sessionID: session.id, time: archivedAt + 1 })
        expect((yield* Session.use.get(session.id)).metadata?.vibeterm.archive.unarchived).toEqual(current.metadata?.vibeterm.archive.unarchived)
      }), { git: true, config: { formatter: false, lsp: false } },
    )
  }

  for (const route of [SessionPaths.prompt, SessionPaths.promptAsync, SessionPaths.command, SessionPaths.shell]) {
    it.instance(`returns the archive conflict contract for ${route}`, () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const session = yield* createSession({ title: "archived" })
        const archivedAt = 1794614400000
        const by = { kind: "system", machine: "desktop", tool: "repair" }
        yield* Session.use.setMetadata({ sessionID: session.id, metadata: { vibeterm: { archive: {
          sessionId: session.id, archived: { at: archivedAt, note: "Use the repaired copy", by },
        } } } })
        yield* Session.use.setArchived({ sessionID: session.id, time: archivedAt })
        const response = yield* request(pathFor(route, { sessionID: session.id }), {
          method: "POST",
          headers: { "x-opencode-directory": test.directory, "content-type": "application/json" },
          body: JSON.stringify({ parts: route === SessionPaths.prompt || route === SessionPaths.promptAsync ? [{ type: "text", text: "hello" }] : undefined, agent: "build", command: "work", arguments: "" }),
        })
        expect(response.status).toBe(409)
        expect(yield* responseJson(response)).toEqual({
          name: "SessionArchivedError", data: { sessionID: session.id, archivedAt, note: "Use the repaired copy", by },
        })
      }), { git: true, config: { formatter: false, lsp: false } },
    )
  }

  it.effect("maps busy sessions to public session busy errors", () =>
    Effect.gen(function* () {
      const sessionID = SessionID.descending()
      const exit = yield* HttpSessionError.mapBusy(Effect.fail(new Session.BusyError({ sessionID }))).pipe(Effect.exit)

      expect(Exit.isFailure(exit)).toBe(true)
      if (Exit.isFailure(exit)) {
        expect(Cause.squash(exit.cause)).toMatchObject({
          _tag: "SessionBusyError",
          sessionID,
          message: `Session is busy: ${sessionID}`,
        })
      }
    }),
  )

  it.instance(
    "returns declared not found errors for read routes",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const headers = { "x-opencode-directory": test.directory }
        const missingSession = SessionID.descending()
        const missingSessionBody = {
          name: "NotFoundError",
          data: { message: `Session not found: ${missingSession}` },
        }

        const get = yield* request(pathFor(SessionPaths.get, { sessionID: missingSession }), { headers })
        expect(get.status).toBe(404)
        expect(yield* responseJson(get)).toEqual(missingSessionBody)

        const children = yield* request(pathFor(SessionPaths.children, { sessionID: missingSession }), { headers })
        expect(children.status).toBe(404)
        expect(yield* responseJson(children)).toEqual(missingSessionBody)

        const todo = yield* request(pathFor(SessionPaths.todo, { sessionID: missingSession }), { headers })
        expect(todo.status).toBe(404)
        expect(yield* responseJson(todo)).toEqual(missingSessionBody)

        const messages = yield* request(pathFor(SessionPaths.messages, { sessionID: missingSession }), { headers })
        expect(messages.status).toBe(404)
        expect(yield* responseJson(messages)).toEqual(missingSessionBody)

        const remove = yield* request(pathFor(SessionPaths.remove, { sessionID: missingSession }), {
          headers,
          method: "DELETE",
        })
        expect(remove.status).toBe(404)
        expect(yield* responseJson(remove)).toEqual(missingSessionBody)

        const prompt = yield* request(pathFor(SessionPaths.prompt, { sessionID: missingSession }), {
          headers: { ...headers, "content-type": "application/json" },
          method: "POST",
          body: JSON.stringify({ agent: "build", noReply: true, parts: [{ type: "text", text: "hello" }] }),
        })
        expect(prompt.status).toBe(404)
        expect(yield* responseJson(prompt)).toEqual(missingSessionBody)

        const abort = yield* request(pathFor(SessionPaths.abort, { sessionID: missingSession }), {
          headers,
          method: "POST",
        })
        expect(abort.status).toBe(200)
        expect(yield* responseJson(abort)).toBe(true)

        const session = yield* createSession({ title: "missing message" })
        const missingMessage = MessageID.ascending()
        const message = yield* request(
          pathFor(SessionPaths.message, { sessionID: session.id, messageID: missingMessage }),
          { headers },
        )
        expect(message.status).toBe(404)
        expect(yield* responseJson(message)).toEqual({
          name: "NotFoundError",
          data: { message: `Message not found: ${missingMessage}` },
        })
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.instance(
    "serves read routes",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const headers = { "x-opencode-directory": test.directory }
        const parent = yield* createSession({ title: "parent" })
        const child = yield* createSession({ title: "child", parentID: parent.id })
        const message = yield* createTextMessage(parent.id, "hello")
        yield* createTextMessage(parent.id, "world")

        const listed = yield* requestJson<Session.Info[]>(`${SessionPaths.list}?roots=true`, { headers })
        expect(listed.map((item) => item.id)).toContain(parent.id)
        expect(Object.hasOwn(listed[0]!, "parentID")).toBe(false)

        expect(yield* requestJson<Record<string, unknown>>(SessionPaths.status, { headers })).toEqual({})

        expect(
          yield* requestJson<Session.Info>(pathFor(SessionPaths.get, { sessionID: parent.id }), { headers }),
        ).toMatchObject({ id: parent.id, title: "parent" })

        expect(
          (yield* requestJson<Session.Info[]>(pathFor(SessionPaths.children, { sessionID: parent.id }), {
            headers,
          })).map((item) => item.id),
        ).toEqual([child.id])

        expect(
          yield* requestJson<unknown[]>(pathFor(SessionPaths.todo, { sessionID: parent.id }), { headers }),
        ).toEqual([])

        expect(
          yield* requestJson<unknown[]>(pathFor(SessionPaths.diff, { sessionID: parent.id }), { headers }),
        ).toEqual([])

        const messages = yield* request(`${pathFor(SessionPaths.messages, { sessionID: parent.id })}?limit=1`, {
          headers,
        })
        const messagePage = yield* json<SessionV1.WithParts[]>(messages)
        const nextCursor = messages.headers["x-next-cursor"]
        expect(nextCursor).toBeTruthy()
        expect(messagePage[0]?.parts[0]).toMatchObject({ type: "text" })

        expect(
          (yield* request(`${pathFor(SessionPaths.messages, { sessionID: parent.id })}?before=${nextCursor}`, {
            headers,
          })).status,
        ).toBe(400)
        expect(
          (yield* request(`${pathFor(SessionPaths.messages, { sessionID: parent.id })}?limit=1&before=invalid`, {
            headers,
          })).status,
        ).toBe(400)

        expect(
          yield* requestJson<SessionV1.WithParts>(
            pathFor(SessionPaths.message, { sessionID: parent.id, messageID: message.info.id }),
            { headers },
          ),
        ).toMatchObject({ info: { id: message.info.id } })

        yield* insertLegacyAssistantMessage(parent.id)

        expect(
          (yield* requestJson<{ data: SessionMessage.Message[] }>(`/api/session/${parent.id}/message`, {
            headers,
          })).data,
        ).toMatchObject([{ type: "assistant" }])
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.live("uses the persisted session directory for prompt requests", () =>
    Effect.gen(function* () {
      const llm = yield* TestLLMServer
      yield* llm.text("ok", { usage: { input: 1, output: 1 } })

      const config = testProviderConfig(llm.url)
      const sessionDirectory = yield* tmpdirScoped({ git: true, config })
      const requestDirectory = yield* tmpdirScoped({ git: true, config })
      const session = yield* createSession({ title: "directory regression" }).pipe(
        provideInstanceEffect(sessionDirectory),
      )

      const response = yield* request(
        `${pathFor(SessionPaths.prompt, { sessionID: session.id })}?directory=${encodeURIComponent(requestDirectory)}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            agent: "build",
            model: { providerID: "test", modelID: "test-model" },
            parts: [{ type: "text", text: "which directory?" }],
          }),
        },
      )

      expect(response.status).toBe(200)
      yield* responseJson(response)

      const messages = yield* Session.use
        .messages({ sessionID: session.id })
        .pipe(provideInstanceEffect(sessionDirectory), Effect.orDie)
      const assistant = messages.find((message) => message.info.role === "assistant")
      expect(assistant?.info.role === "assistant" ? assistant.info.path : undefined).toEqual({
        cwd: sessionDirectory,
        root: sessionDirectory,
      })
    }).pipe(Effect.provide(TestLLMServer.layer), Effect.provide(AppNodeBuilder.build(CrossSpawnSpawner.node))),
  )

  it.instance(
    "returns v2 public request errors for cursor and workspace query failures",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const headers = { "x-opencode-directory": test.directory }
        const session = yield* createSession({ title: "v2 cursor" })
        const firstMessage = yield* insertLegacyAssistantMessage(session.id, 1, 2)
        const secondMessage = yield* insertLegacyAssistantMessage(session.id, 2, 1)

        const sessionPage = yield* request(
          `/api/session?${new URLSearchParams({
            limit: "1",
            order: "asc",
            directory: test.directory,
            search: "v2",
          })}`,
          { headers },
        )
        const sessionCursor = (yield* json<{ data: Session.Info[]; cursor: { next?: string } }>(sessionPage)).cursor
          .next
        expect(sessionCursor).toBeTruthy()
        expect(JSON.parse(Buffer.from(sessionCursor!, "base64url").toString("utf8"))).toMatchObject({
          order: "asc",
          directory: test.directory,
          search: "v2",
          anchor: { id: session.id, direction: "next" },
        })

        const sessionNextPage = yield* request(`/api/session?cursor=${sessionCursor}`, { headers })
        expect(sessionNextPage.status).toBe(200)

        const invalidSessionCursor = yield* request(`/api/session?cursor=invalid`, { headers })
        expect(invalidSessionCursor.status).toBe(400)
        expect(yield* responseJson(invalidSessionCursor)).toMatchObject({
          _tag: "InvalidCursorError",
          message: "Invalid cursor",
        })

        const invalidWorkspace = yield* request(`/api/session?workspace=bad`, { headers })
        expect(invalidWorkspace.status).toBe(400)
        expect(yield* responseJson(invalidWorkspace)).toMatchObject({
          _tag: "InvalidRequestError",
          kind: "Query",
        })

        const messagePage = yield* request(`/api/session/${session.id}/message?limit=1`, { headers })
        const messageBody = yield* json<{ data: SessionMessage.Message[]; cursor: { next?: string } }>(messagePage)
        const messageCursor = messageBody.cursor.next
        expect(messageCursor).toBeTruthy()
        expect(messageBody.data.map((message) => message.id)).toEqual([secondMessage.id])
        expect(JSON.parse(Buffer.from(messageCursor!, "base64url").toString("utf8"))).toEqual({
          id: secondMessage.id,
          order: "desc",
          direction: "next",
        })

        const nextMessagePage = yield* request(`/api/session/${session.id}/message?cursor=${messageCursor}`, {
          headers,
        })
        expect(
          (yield* json<{ data: SessionMessage.Message[] }>(nextMessagePage)).data.map((message) => message.id),
        ).toEqual([firstMessage.id])

        const legacyMessageCursor = Buffer.from(
          JSON.stringify({ id: secondMessage.id, time: 1, order: "desc", direction: "next" }),
        ).toString("base64url")
        const legacyMessagePage = yield* request(`/api/session/${session.id}/message?cursor=${legacyMessageCursor}`, {
          headers,
        })
        expect(
          (yield* json<{ data: SessionMessage.Message[] }>(legacyMessagePage)).data.map((message) => message.id),
        ).toEqual([firstMessage.id])

        const messageCursorWithOrder = yield* request(
          `/api/session/${session.id}/message?cursor=${messageCursor}&order=asc`,
          { headers },
        )
        expect(messageCursorWithOrder.status).toBe(400)
        expect(yield* responseJson(messageCursorWithOrder)).toMatchObject({
          _tag: "InvalidCursorError",
          message: "Cursor cannot be combined with order",
        })

        const invalidMessageCursor = yield* request(`/api/session/${session.id}/message?cursor=invalid`, { headers })
        expect(invalidMessageCursor.status).toBe(400)
        expect(yield* responseJson(invalidMessageCursor)).toMatchObject({
          _tag: "InvalidCursorError",
          message: "Invalid cursor",
        })
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.instance(
    "returns v2 public not found errors for missing sessions",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const headers = { "x-opencode-directory": test.directory }
        const missing = SessionID.descending()
        const expected = {
          _tag: "SessionNotFoundError",
          sessionID: missing,
          message: `Session not found: ${missing}`,
        }

        const messages = yield* request(`/api/session/${missing}/message`, { headers })
        expect(messages.status).toBe(404)
        expect(yield* responseJson(messages)).toEqual(expected)

        const context = yield* request(`/api/session/${missing}/context`, { headers })
        expect(context.status).toBe(404)
        expect(yield* responseJson(context)).toEqual(expected)

        const compact = yield* request(`/api/session/${missing}/compact`, { method: "POST", headers })
        expect(compact.status).toBe(404)
        expect(yield* responseJson(compact)).toEqual(expected)

        const wait = yield* request(`/api/session/${missing}/wait`, { method: "POST", headers })
        expect(wait.status).toBe(404)
        expect(yield* responseJson(wait)).toEqual(expected)

        const prompt = yield* request(`/api/session/${missing}/prompt`, {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify({ prompt: { text: "hello" } }),
        })
        expect(prompt.status).toBe(404)
        expect(yield* responseJson(prompt)).toEqual(expected)
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.instance(
    "durably records one v2 prompt for exact message-ID retries",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const headers = { "x-opencode-directory": test.directory }
        const session = yield* createSession({ title: "v2 prompt recording" })

        const recordPrompt = () =>
          request(`/api/session/${session.id}/prompt`, {
            method: "POST",
            headers: { ...headers, "content-type": "application/json" },
            body: JSON.stringify({ id: "msg_http_prompt", prompt: { text: "hello" }, resume: false }),
          })
        const first = yield* recordPrompt()
        const retried = yield* recordPrompt()
        type PromptBody = { id: string; prompt: { text: string }; delivery: string; promotedSeq?: number }
        const firstBody = yield* json<{ data: PromptBody }>(first)
        const retriedBody = yield* json<{ data: PromptBody }>(retried)
        expect(first.status).toBe(200)
        expect(retried.status).toBe(200)
        expect(retriedBody).toEqual(firstBody)
        expect(firstBody).toMatchObject({
          data: { id: "msg_http_prompt", prompt: { text: "hello" }, delivery: "steer" },
        })

        const messages = yield* requestJson<{ data: PromptBody[] }>(`/api/session/${session.id}/message`, {
          headers,
        })
        expect(messages.data).toHaveLength(0)
        const admitted = yield* Database.Service.use(({ db }) =>
          db
            .select()
            .from(SessionInputTable)
            .where(eq(SessionInputTable.id, SessionMessage.ID.make("msg_http_prompt")))
            .get()
            .pipe(Effect.orDie),
        )
        expect(admitted).toMatchObject({
          id: "msg_http_prompt",
          session_id: session.id,
          delivery: "steer",
          promoted_seq: null,
        })
        const conflict = yield* request(`/api/session/${session.id}/prompt`, {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify({ id: "msg_http_prompt", prompt: { text: "goodbye" } }),
        })
        expect(conflict.status).toBe(409)
        expect(yield* responseJson(conflict)).toEqual({
          _tag: "ConflictError",
          message: "Prompt message ID conflicts with an existing durable record: msg_http_prompt",
          resource: "msg_http_prompt",
        })

        const wakeID = SessionMessage.ID.make("msg_http_wake")
        const wake = yield* request(`/api/session/${session.id}/prompt`, {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify({ id: wakeID, prompt: { text: "hello again" } }),
        })
        expect(wake.status).toBe(200)
        const message = yield* pollWithTimeout(
          requestJson<{ data: SessionMessage.Message[] }>(`/api/session/${session.id}/message`, { headers }).pipe(
            Effect.map(({ data }) => data.find((message) => message.id === wakeID)),
          ),
          "V2 prompt was not promoted after wake",
          "10 seconds",
        )
        expect(message).toMatchObject({ id: wakeID, type: "user" })
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.instance(
    "reverts only the messages when revert is sent files: false",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const headers = { "x-opencode-directory": test.directory, "content-type": "application/json" }
        const session = yield* createSession({ title: "revert messages" })
        const message = yield* createTextMessage(session.id, "hello")

        const reverted = yield* requestJson<Session.Info>(pathFor(SessionPaths.revert, { sessionID: session.id }), {
          headers,
          method: "POST",
          body: JSON.stringify({ messageID: message.info.id, files: false }),
        })
        expect(reverted.revert).toEqual({ messageID: message.info.id })
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  for (const boundary of ["before", "after"] as const) {
    it.live(`applies the pending ${boundary}-message cut without input admission or an AI turn`, () =>
      Effect.gen(function* () {
        const llm = yield* TestLLMServer
        const directory = yield* tmpdirScoped({ git: true, config: testProviderConfig(llm.url) })
        yield* Effect.gen(function* () {
          const svc = yield* Session.Service
          const session = yield* createSession({ title: "static revert" })
          const first = yield* createTextMessage(session.id, "first")
          const second = yield* createTextMessage(session.id, "second")
          const third = yield* createTextMessage(session.id, "third")
          const headers = { "x-opencode-directory": directory, "content-type": "application/json" }
          // An after-message revert is staged at the first message to remove.
          const target = boundary === "before" ? second : third
          yield* Effect.promise(() => Bun.write(path.join(directory, "kept.txt"), "before revert"))
          yield* requestJson<Session.Info>(pathFor(SessionPaths.revert, { sessionID: session.id }), {
            method: "POST",
            headers,
            body: JSON.stringify({ messageID: target.info.id, files: boundary === "after" }),
          })
          yield* Effect.promise(() => Bun.write(path.join(directory, "kept.txt"), "keep current files"))

          const applied = yield* requestJson<Session.Info>(
            pathFor(SessionPaths.applyRevert, { sessionID: session.id }),
            {
              method: "POST",
              headers,
            },
          )

          expect(applied.revert).toBeUndefined()
          expect((yield* svc.messages({ sessionID: session.id })).map((message) => message.info.id)).toEqual(
            boundary === "before" ? [first.info.id] : [first.info.id, second.info.id],
          )
          const database = yield* Database.Service
          expect(
            yield* database.db
              .select({ id: SessionInputTable.id })
              .from(SessionInputTable)
              .where(eq(SessionInputTable.session_id, session.id))
              .all()
              .pipe(Effect.orDie),
          ).toEqual([])
          expect(applied.metadata).toEqual(session.metadata)
          expect(yield* llm.calls).toBe(0)
          expect(yield* Effect.promise(() => Bun.file(path.join(directory, "kept.txt")).text())).toBe(
            "keep current files",
          )
        }).pipe(provideInstanceEffect(directory))
      }).pipe(Effect.provide(TestLLMServer.layer)),
    )
  }

  it.instance(
    "applies a part boundary and safely repeats an already applied revert",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const svc = yield* Session.Service
        const session = yield* createSession({ title: "part revert" })
        const first = yield* createTextMessage(session.id, "keep")
        const removed = yield* svc.updatePart({
          id: PartID.ascending(),
          sessionID: session.id,
          messageID: first.info.id,
          type: "text",
          text: "remove",
        })
        yield* createTextMessage(session.id, "tail")
        yield* svc.setRevert({
          sessionID: session.id,
          revert: { messageID: first.info.id, partID: removed.id },
          summary: session.summary,
        })
        const headers = { "x-opencode-directory": test.directory }
        const route = pathFor(SessionPaths.applyRevert, { sessionID: session.id })

        const applied = yield* requestJson<Session.Info>(route, { method: "POST", headers })
        const repeated = yield* requestJson<Session.Info>(route, { method: "POST", headers })

        expect(applied.revert).toBeUndefined()
        expect(repeated).toEqual(applied)
        const remaining = yield* svc.messages({ sessionID: session.id })
        expect(
          remaining.map((message) => ({ id: message.info.id, parts: message.parts.map((part) => part.id) })),
        ).toEqual([{ id: first.info.id, parts: [first.part.id] }])
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.instance(
    "refuses to apply while busy and leaves the pending cut available for retry",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const svc = yield* Session.Service
        const state = yield* SessionRunState.Service
        const session = yield* createSession({ title: "busy revert" })
        const first = yield* createTextMessage(session.id, "pending")
        yield* svc.setRevert({ sessionID: session.id, revert: { messageID: first.info.id }, summary: session.summary })
        const ready = Latch.makeUnsafe()
        const running = yield* state
          .ensureRunning(
            session.id,
            Effect.succeed({ info: first.info, parts: [first.part] }),
            ready.open.pipe(Effect.andThen(Effect.never)),
          )
          .pipe(Effect.forkChild)
        yield* ready.await
        const headers = { "x-opencode-directory": test.directory }
        const route = pathFor(SessionPaths.applyRevert, { sessionID: session.id })

        const refused = yield* request(route, { method: "POST", headers })

        expect(refused.status).toBe(409)
        expect(yield* responseJson(refused)).toMatchObject({ _tag: "SessionBusyError", sessionID: session.id })
        expect((yield* svc.get(session.id)).revert).toEqual({ messageID: first.info.id })
        expect((yield* svc.messages({ sessionID: session.id })).map((message) => message.info.id)).toEqual([
          first.info.id,
        ])
        yield* Fiber.interrupt(running)
        yield* state.cancel(session.id)
        expect((yield* requestJson<Session.Info>(route, { method: "POST", headers })).revert).toBeUndefined()
        expect(yield* svc.messages({ sessionID: session.id })).toEqual([])
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.instance(
    "leaves a pending revert restorable when it refuses a compaction cut",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const svc = yield* Session.Service
        const session = yield* createSession({ title: "refused cut" })
        const first = yield* createTextMessage(session.id, "first")
        const second = yield* createTextMessage(session.id, "second")
        const third = yield* createTextMessage(session.id, "third")
        yield* svc.setRevert({ sessionID: session.id, revert: { messageID: second.info.id }, summary: session.summary })

        // A stale view can still offer the reverted messages; the oldest one never has anything before it.
        for (const messageID of [third.info.id, second.info.id, first.info.id]) {
          const refused = yield* request(pathFor(SessionPaths.summarize, { sessionID: session.id }), {
            method: "POST",
            headers: { "x-opencode-directory": test.directory, "content-type": "application/json" },
            body: JSON.stringify({ providerID: "test", modelID: "test", cut: { messageID, side: "before" } }),
          })
          expect(refused.status).toBe(409)
          expect(yield* responseJson(refused)).toMatchObject({ _tag: "ConflictError", resource: session.id })
          expect((yield* svc.get(session.id)).revert).toEqual({ messageID: second.info.id })
          expect((yield* svc.messages({ sessionID: session.id })).map((message) => message.info.id)).toEqual([
            first.info.id,
            second.info.id,
            third.info.id,
          ])
        }
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.instance(
    "a /compact that is stopped as it is asked for stores nothing and leaves a pending revert restorable",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const svc = yield* Session.Service
        const events = yield* EventV2Bridge.Service
        const session = yield* createSession({ title: "stopped compact" })
        const first = yield* createTextMessage(session.id, "first")
        const second = yield* createTextMessage(session.id, "second")
        yield* svc.setRevert({ sessionID: session.id, revert: { messageID: second.info.id }, summary: session.summary })
        const headers = { "x-opencode-directory": test.directory, "content-type": "application/json" }
        const client = yield* HttpClient.HttpClient
        const shown: string[] = []
        const off = yield* events.listen((event) => {
          if (event.type !== SessionStatus.Event.Status.type) return Effect.void
          const type = (event.data as { status: SessionStatus.Info }).status.type
          shown.push(type)
          if (type !== "busy") return Effect.void
          // As a person's ESC in the moment the session shows as busy.
          return request(`${pathFor(SessionPaths.abort, { sessionID: session.id })}?requester=tui`, { method: "POST", headers }).pipe(
            Effect.map((response) => expect(response.status).toBe(200)),
            Effect.provideService(HttpClient.HttpClient, client),
            Effect.orDie,
          )
        })
        yield* Effect.addFinalizer(() => off)
        const response = yield* request(pathFor(SessionPaths.summarize, { sessionID: session.id }), {
          method: "POST", headers, body: JSON.stringify({ providerID: "test", modelID: "test" }),
        })

        expect(response.status).toBe(200)
        expect(shown.at(0)).toBe("busy")
        expect(shown.at(-1)).toBe("idle")
        expect((yield* svc.get(session.id)).revert).toEqual({ messageID: second.info.id })
        expect((yield* svc.messages({ sessionID: session.id })).map((message) => message.info.id)).toEqual([
          first.info.id,
          second.info.id,
        ])
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  for (const when of ["it reads the session", "it waits for an undo that is still at work"] as const)
    it.instance(
      `a /compact that is stopped while ${when} leaves the revert open`,
      () =>
        Effect.gen(function* () {
          const test = yield* TestInstance
          const svc = yield* Session.Service
          const client = yield* HttpClient.HttpClient
          const session = yield* createSession({ title: "stopped compact" })
          const first = yield* createTextMessage(session.id, "first")
          const second = yield* createTextMessage(session.id, "second")
          yield* svc.setRevert({ sessionID: session.id, revert: { messageID: second.info.id }, summary: session.summary })
          const headers = { "x-opencode-directory": test.directory, "content-type": "application/json" }
          let stops = 0
          const stop = request(`${pathFor(SessionPaths.abort, { sessionID: session.id })}?requester=tui`, { method: "POST", headers }).pipe(
            Effect.tap(() => Effect.sync(() => stops++)),
            Effect.provideService(HttpClient.HttpClient, client),
            Effect.orDie,
          )
          const [messages, hold] = [svc.messages, FileWork.hold]
          yield* Effect.acquireRelease(
            Effect.sync(() => when === "it reads the session"
              ? spyOn(svc, "messages").mockImplementationOnce((input) => stop.pipe(Effect.andThen(messages(input))))
              : spyOn(FileWork, "hold").mockImplementationOnce((id) => stop.pipe(Effect.andThen(hold(id))))),
            (spy) => Effect.sync(() => spy.mockRestore()),
          )
          const response = yield* request(pathFor(SessionPaths.summarize, { sessionID: session.id }), {
            method: "POST", headers, body: JSON.stringify({ providerID: "test", modelID: "test" }),
          })

          expect(response.status).toBe(200)
          expect(stops).toBe(1)
          expect((yield* svc.get(session.id)).revert).toEqual({ messageID: second.info.id })
          expect((yield* svc.messages({ sessionID: session.id })).map((message) => message.info.id)).toEqual([
            first.info.id,
            second.info.id,
          ])
        }),
      { git: true, config: { formatter: false, lsp: false } },
    )

  it.instance(
    "refuses an automatic compaction while an undo is open, and leaves the undo open",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const svc = yield* Session.Service
        const session = yield* createSession({ title: "automatic compaction" })
        const first = yield* createTextMessage(session.id, "first")
        yield* svc.setRevert({ sessionID: session.id, revert: { messageID: first.info.id }, summary: session.summary })
        const response = yield* request(pathFor(SessionPaths.summarize, { sessionID: session.id }), {
          method: "POST",
          headers: { "x-opencode-directory": test.directory, "content-type": "application/json" },
          body: JSON.stringify({ providerID: "test", modelID: "test", auto: true }),
        })
        expect(response.status).toBe(409)
        expect(yield* response.json).toMatchObject({ _tag: "ConflictError", resource: "session.revert" })
        expect((yield* svc.get(session.id)).revert).toEqual({ messageID: first.info.id })
        expect(yield* svc.messages({ sessionID: session.id })).toHaveLength(1)
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.instance(
    "a redo starts the turn that input stored beside the undo had asked for",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const svc = yield* Session.Service
        const state = yield* SessionRunState.Service
        const session = yield* createSession({ title: "redo" })
        const first = yield* createTextMessage(session.id, "first")
        const news = yield* createTextMessage(session.id, "news")
        yield* svc.setRevert({
          sessionID: session.id, revert: { messageID: first.info.id, kept: [news.info.id] }, summary: session.summary,
        })
        const spy = yield* Effect.acquireRelease(
          Effect.sync(() => spyOn(state, "ensureRunning").mockImplementation((_, onInterrupt) => onInterrupt)),
          (spy) => Effect.sync(() => spy.mockRestore()),
        )
        const response = yield* request(pathFor(SessionPaths.unrevert, { sessionID: session.id }), {
          method: "POST", headers: { "x-opencode-directory": test.directory },
        })
        expect(response.status).toBe(200)
        expect((yield* svc.get(session.id)).revert).toBeUndefined()
        yield* pollWithTimeout(
          Effect.sync(() => (spy.mock.calls.some(([id]) => id === session.id) ? (true as const) : undefined)), "no turn began")
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.instance(
    "refuses a compaction cut and an exact revert while busy, storing nothing",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const svc = yield* Session.Service
        const state = yield* SessionRunState.Service
        const session = yield* createSession({ title: "busy cut" })
        const first = yield* createTextMessage(session.id, "first")
        const second = yield* createTextMessage(session.id, "second")
        const ready = Latch.makeUnsafe()
        const running = yield* state
          .ensureRunning(
            session.id,
            Effect.succeed({ info: second.info, parts: [second.part] }),
            ready.open.pipe(Effect.andThen(Effect.never)),
          )
          .pipe(Effect.forkChild)
        yield* ready.await
        const post = (route: string, body: unknown) =>
          request(pathFor(route, { sessionID: session.id }), {
            method: "POST",
            headers: { "x-opencode-directory": test.directory, "content-type": "application/json" },
            body: JSON.stringify(body),
          })

        for (const refused of [
          yield* post(SessionPaths.summarize, {
            providerID: "test",
            modelID: "test",
            cut: { messageID: second.info.id, side: "before" },
          }),
          yield* post(SessionPaths.revert, { messageID: second.info.id, files: false, exact: true }),
        ]) {
          expect(refused.status).toBe(409)
          expect(yield* responseJson(refused)).toMatchObject({ _tag: "SessionBusyError", sessionID: session.id })
        }
        expect((yield* svc.get(session.id)).revert).toBeUndefined()
        expect((yield* svc.messages({ sessionID: session.id })).map((message) => message.info.id)).toEqual([
          first.info.id,
          second.info.id,
        ])
        yield* Fiber.interrupt(running)
        yield* state.cancel(session.id)
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.instance(
    "unqueue answers 404 for an unknown message and 409 when no turn is running",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const headers = { "x-opencode-directory": test.directory }
        const session = yield* createSession({ title: "unqueue" })
        const message = yield* createTextMessage(session.id, "hello")

        const missing = MessageID.ascending()
        const unknown = yield* request(pathFor(SessionPaths.unqueue, { sessionID: session.id, messageID: missing }), {
          headers,
          method: "POST",
        })
        expect(unknown.status).toBe(404)

        const idle = yield* request(
          pathFor(SessionPaths.unqueue, { sessionID: session.id, messageID: message.info.id }),
          { headers, method: "POST" },
        )
        expect(idle.status).toBe(409)
        expect(yield* responseJson(idle)).toMatchObject({
          _tag: "PromptNotQueuedError",
          reason: "idle",
          messageID: message.info.id,
        })
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.instance(
    "send now answers 404 for an unknown session and 409 when nothing is queued",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const headers = { "x-opencode-directory": test.directory }
        const session = yield* createSession({ title: "send now" })

        const unknown = yield* request(pathFor(SessionPaths.sendNow, { sessionID: SessionID.descending() }), {
          headers,
          method: "POST",
        })
        expect(unknown.status).toBe(404)

        const empty = yield* request(pathFor(SessionPaths.sendNow, { sessionID: session.id }), {
          headers,
          method: "POST",
        })
        expect(empty.status).toBe(409)
        expect(yield* responseJson(empty)).toMatchObject({
          _tag: "SendNowRefusedError",
          sessionID: session.id,
          reason: "empty",
          message: expect.any(String),
        })
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.live("send now refuses archived queued work and PATCH zero unarchives it", () =>
    Effect.gen(function* () {
      const llm = yield* TestLLMServer
      yield* llm.text("first answer")
      const directory = yield* tmpdirScoped({ git: true, config: testProviderConfig(llm.url) })
      yield* Effect.gen(function* () {
        const headers = { "x-opencode-directory": directory, "content-type": "application/json" }
        const session = yield* createSession({ title: "Archived queued work" })
        const route = (path: string) => pathFor(path, { sessionID: session.id })
        const model = { providerID: "test", modelID: "test-model" }
        yield* requestJson(route(SessionPaths.prompt), {
          method: "POST",
          headers,
          body: JSON.stringify({ agent: "build", model, parts: [{ type: "text", text: "first prompt" }] }),
        })
        const messageID = MessageID.ascending()
        yield* requestJson(route(SessionPaths.prompt), {
          method: "POST",
          headers,
          body: JSON.stringify({
            messageID,
            noReply: true,
            agent: "build",
            model,
            parts: [{ type: "text", text: "queued while idle" }],
          }),
        })
        const before = yield* Session.use.messages({ sessionID: session.id })
        const archive = (archived: number) => requestJson<Session.Info>(route(SessionPaths.update), {
          method: "PATCH", headers, body: JSON.stringify({ time: { archived } }),
        })
        const send = request(route(SessionPaths.sendNow), { method: "POST", headers })

        yield* archive(Date.now())
        const refused = yield* send
        expect(refused.status).toBe(409)
        expect(yield* responseJson(refused)).toMatchObject({ _tag: "SendNowRefusedError", reason: "archived" })
        expect(yield* Session.use.messages({ sessionID: session.id })).toEqual(before)
        expect(yield* llm.calls).toBe(1)

        expect((yield* archive(0)).time.archived).toBeUndefined()
        const { db } = yield* Database.Service
        const row = yield* db.select({ archived: SessionTable.time_archived }).from(SessionTable)
          .where(eq(SessionTable.id, session.id)).get()
        expect(row?.archived).toBeNull()
        yield* llm.text("answer to the queued prompt")
        const accepted = yield* send
        expect(accepted.status).toBe(200)
        expect(yield* responseJson(accepted)).toEqual({ sessionID: session.id, messageIDs: [messageID] })
        yield* awaitWithTimeout(llm.wait(2), "Send Now did not dispatch the queued prompt after unarchive")
      }).pipe(provideInstanceEffect(directory))
    }).pipe(Effect.provide(TestLLMServer.layer)),
  )

  it.instance(
    "pause, unpause and discard an idle session over HTTP; status lists it as idle and paused",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const headers = { "x-opencode-directory": test.directory, "content-type": "application/json" }
        const session = yield* createSession({ title: "pause" })
        const route = (path: string) => pathFor(path, { sessionID: session.id })

        const missing = yield* request(pathFor(SessionPaths.pause, { sessionID: SessionID.descending() }), {
          method: "POST",
          headers,
        })
        expect(missing.status).toBe(404)

        const source = { kind: "tool", sessionID: "ses_caller", sessionTitle: "Caller", machine: "m4max", tool: "pause" }
        const paused = yield* requestJson<{ changed: boolean; pause: { state: string; reason: string; source: unknown } }>(
          route(SessionPaths.pause),
          { method: "POST", headers, body: JSON.stringify({ source, reason: "restart" }) },
        )
        expect(paused).toMatchObject({ changed: true, pause: { state: "paused", reason: "restart", source } })
        // A bare POST works too; a second pause changes nothing.
        expect(
          (yield* requestJson<{ changed: boolean }>(route(SessionPaths.pause), {
            method: "POST",
            headers: { "x-opencode-directory": test.directory },
          })).changed,
        ).toBe(false)

        const status = yield* requestJson<Record<string, { type: string; paused?: { state: string } }>>(
          SessionPaths.status,
          { headers },
        )
        expect(status[session.id]).toMatchObject({ type: "idle", paused: { state: "paused" } })

        expect(
          yield* requestJson(route(SessionPaths.discard), { method: "POST", headers, body: JSON.stringify({}) }),
        ).toEqual({ sessionID: session.id, discarded: 0 })
        expect(
          yield* requestJson(route(SessionPaths.unpause), { method: "POST", headers, body: JSON.stringify({}) }),
        ).toEqual({ sessionID: session.id, changed: true, deferred: 0 })
        expect(
          (yield* requestJson<Record<string, unknown>>(SessionPaths.status, { headers }))[session.id],
        ).toBeUndefined()
        expect(
          (yield* requestJson<{ changed: boolean }>(route(SessionPaths.unpause), { method: "POST", headers })).changed,
        ).toBe(false)
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  for (const action of ["unpause", "discard"] as const) {
    for (const changed of ["at", "source", "missing"] as const) {
      it.instance(
        `${action} returns 409 without changes when the expected pause ${changed} changed before the HTTP request`,
        () => Effect.gen(function* () {
          const test = yield* TestInstance
          const headers = { "x-opencode-directory": test.directory, "content-type": "application/json" }
          const session = yield* createSession({ title: "pause identity" })
          const route = (path: string) => pathFor(path, { sessionID: session.id })
          const observed = yield* requestJson<{ pause: SessionPause.Info }>(route(SessionPaths.pause), {
            method: "POST", headers, body: JSON.stringify({ source: { kind: "tool", client: "move" } }),
          })
          const body = JSON.stringify({ expectedPauseAt: observed.pause.at, expectedPauseSource: observed.pause.source })
          const replacement = changed === "missing" ? null : {
            ...observed.pause,
            ...(changed === "at" ? { at: observed.pause.at + 1 } : { source: { kind: "tui" } }),
          }
          yield* Session.use.setMetadata({ sessionID: session.id, metadata: { pause: replacement } })
          const before = yield* Session.use.messages({ sessionID: session.id })

          const result = yield* request(route(SessionPaths[action]), { method: "POST", headers, body })

          expect(result.status).toBe(409)
          expect(yield* responseJson(result)).toEqual({
            _tag: "PauseChangedError", sessionID: session.id, message: "The pause changed; no action was taken",
          })
          expect((yield* Session.use.get(session.id)).metadata?.pause).toEqual(replacement)
          expect(yield* Session.use.messages({ sessionID: session.id })).toEqual(before)
        }),
        { git: true, config: { formatter: false, lsp: false } },
      )
    }

    it.instance(
      `${action} accepts a matching pause identity over HTTP`,
      () => Effect.gen(function* () {
        const test = yield* TestInstance
        const headers = { "x-opencode-directory": test.directory, "content-type": "application/json" }
        const session = yield* createSession({ title: "matching pause" })
        const route = (path: string) => pathFor(path, { sessionID: session.id })
        const observed = yield* requestJson<{ pause: SessionPause.Info }>(route(SessionPaths.pause), {
          method: "POST", headers, body: JSON.stringify({ source: { kind: "tool", client: "move" } }),
        })

        const result = yield* requestJson(route(SessionPaths[action]), {
          method: "POST", headers,
          body: JSON.stringify({ expectedPauseAt: observed.pause.at, expectedPauseSource: { client: "move", kind: "tool" } }),
        })

        expect(result).toEqual(action === "unpause"
          ? { sessionID: session.id, changed: true, deferred: 0 }
          : { sessionID: session.id, discarded: 0 })
      }),
      { git: true, config: { formatter: false, lsp: false } },
    )
  }

  for (const guard of ["both", "timestamp", "source", "none", "unarchived"] as const) {
    it.live(`unpause after a racing PATCH archive with guard: ${guard}`, () =>
      Effect.gen(function* () {
        const llm = yield* TestLLMServer
        yield* llm.text("answer to the first prompt")
        const directory = yield* tmpdirScoped({ git: true, config: testProviderConfig(llm.url) })
        yield* Effect.gen(function* () {
          const headers = { "x-opencode-directory": directory, "content-type": "application/json" }
          const session = yield* createSession()
          const route = (path: string) => pathFor(path, { sessionID: session.id })
          const { pause: identity } = yield* requestJson<{ pause: SessionPause.Info }>(route(SessionPaths.pause), {
            method: "POST",
            headers,
            body: JSON.stringify({ source: { kind: "api", client: "vibeterm.start-queue" } }),
          })
          const messageID = MessageID.ascending()
          const held = yield* requestJson<SessionV1.WithParts>(route(SessionPaths.prompt), {
            method: "POST",
            headers,
            body: JSON.stringify({
              messageID,
              agent: "build",
              model: { providerID: "test", modelID: "test-model" },
              parts: [{ type: "text", text: "held first prompt" }],
            }),
          })
          expect(held.info).toMatchObject({ id: messageID, role: "user" })
          const observed = yield* requestJson<Session.Info>(route(SessionPaths.get), { headers })
          const pause = observed.metadata?.pause
          expect(pause?.held).toMatchObject([{ messageID }])
          const before = yield* Session.use.messages({ sessionID: session.id })
          const body = JSON.stringify({
            ...(guard !== "source" && guard !== "none" && { expectedPauseAt: identity.at }),
            ...(guard !== "timestamp" && guard !== "none" && { expectedPauseSource: identity.source }),
          })
          const archivedAt = Date.now()
          const archive = requestJson<Session.Info>(route(SessionPaths.update), {
            method: "PATCH",
            headers,
            body: JSON.stringify({ time: { archived: archivedAt } }),
          })

          const result = yield* Effect.gen(function* () {
            if (guard === "unarchived") return yield* request(route(SessionPaths.unpause), { method: "POST", headers, body })
            // Hold the in-flight unpause request open until the archive response confirms its write committed.
            const sending = Latch.makeUnsafe()
            const archived = Latch.makeUnsafe()
            const bodyStream = Stream.make(new TextEncoder().encode(body)).pipe(
              Stream.concat(Stream.fromEffect(sending.open.pipe(
                Effect.andThen(archived.await),
                Effect.as(new Uint8Array(0)),
              ))),
            )
            const release = yield* HttpClientRequest.post(route(SessionPaths.unpause)).pipe(
              HttpClientRequest.setHeaders(headers),
              HttpClientRequest.bodyStream(bodyStream, { contentType: "application/json" }),
              HttpClient.execute,
              Effect.forkChild,
            )
            yield* sending.await
            const patched = yield* archive
            expect(patched.time.archived).toBe(archivedAt)
            expect(patched.metadata?.pause).toEqual(pause)
            yield* archived.open
            return yield* Fiber.join(release)
          })
          if (guard === "none" || guard === "unarchived") {
            expect(result.status).toBe(200)
            expect(yield* responseJson(result)).toMatchObject({ changed: true })
            yield* llm.wait(1)
            const after = yield* Session.use.get(session.id)
            expect(after.metadata?.pause).toBeNull()
            expect(after.time.archived).toBe(guard === "none" ? archivedAt : undefined)
            return
          }
          expect(result.status).toBe(409)
          expect(yield* responseJson(result)).toMatchObject({ _tag: "PauseChangedError", sessionID: session.id })
          const after = yield* Session.use.get(session.id)
          expect(after.metadata?.pause).toEqual(pause)
          expect(after.time.archived).toBe(archivedAt)
          expect(yield* Session.use.messages({ sessionID: session.id })).toEqual(before)
          expect(yield* llm.calls).toBe(0)
        }).pipe(provideInstanceEffect(directory))
      }).pipe(Effect.provide(TestLLMServer.layer)),
    )
  }

  for (const scenario of ["parked child", "selection", "newer pause and clear", "archived parked child", "archived selection"] as const) {
    it.live(`guarded unpause commits admission with the pause clear: ${scenario}`, () =>
      Effect.gen(function* () {
        const previousMachine = process.env.VIBETERM_MACHINE_ID
        yield* Effect.acquireRelease(
          Effect.sync(() => { process.env.VIBETERM_MACHINE_ID = "archive-race-fixture" }),
          () => Effect.sync(() => {
            if (previousMachine === undefined) delete process.env.VIBETERM_MACHINE_ID
            else process.env.VIBETERM_MACHINE_ID = previousMachine
          }),
        )
        const llm = yield* TestLLMServer
        const config = testProviderConfig(llm.url)
        const testProvider = config.provider.test
        const directory = yield* tmpdirScoped({ git: true, config: {
          ...config,
          provider: { test: { ...testProvider, models: {
            ...testProvider.models,
            "resume-model": { ...testProvider.models["test-model"], id: "resume-model", name: "Resume model" },
          } } },
        } })
        yield* Effect.gen(function* () {
          const child = scenario === "parked child" || scenario === "archived parked child"
          const selection = scenario === "selection" || scenario === "archived selection"
          const archiveFirst = scenario === "archived parked child" || scenario === "archived selection"
          const parent = child ? yield* createSession({ title: "Parent" }) : undefined
          const session = yield* createSession({ title: "Archive race", parentID: parent?.id })
          const route = (path: string) => pathFor(path, { sessionID: session.id })
          const headers = { "x-opencode-directory": directory, "content-type": "application/json" }
          const model = { providerID: "test", modelID: "test-model" }
          const messageID = MessageID.ascending()
          const prompt = JSON.stringify({ messageID, agent: "build", model, parts: [{ type: "text", text: "answer me" }] })
          if (child) {
            yield* llm.error(429, { error: {
              type: "rate_limit_error", code: "no_routable_account", message: "No routable Claude account: fixture",
            } })
            const response = yield* request(route(SessionPaths.promptAsync), { method: "POST", headers, body: prompt })
            expect(response.status).toBe(204)
            yield* pollWithTimeout(Session.use.get(session.id).pipe(
              Effect.map((row) => SessionPause.read(row.metadata)?.waiter),
            ), "the Meridian child did not park and register its waiter")
          } else {
            yield* requestJson(route(SessionPaths.pause), { method: "POST", headers })
            yield* requestJson(route(SessionPaths.prompt), { method: "POST", headers, body: prompt })
          }
          yield* llm.text("resumed")
          const before = yield* Session.use.get(session.id)
          const pause = SessionPause.read(before.metadata)
          if (!pause) throw new Error("fixture did not pause")
          const transcript = yield* Session.use.messages({ sessionID: session.id })
          const patch = (payload: object) => requestJson<Session.Info>(route(SessionPaths.update), {
            method: "PATCH", headers, body: JSON.stringify(payload),
          })
          const archivedAt = Date.now()
          const archive = patch({ time: { archived: archivedAt } })
          const events = yield* EventV2Bridge.Service
          const client = yield* HttpClient.HttpClient
          const sessions = yield* Session.Service
          const decode = Schema.decodeUnknownSync(SessionPause.Event.Updated.data)
          const commits: Session.Info[] = []
          const off = yield* events.listen((event) => {
            if (event.type !== SessionPause.Event.Updated.type) return Effect.void
            const update = decode(event.data)
            if (update.sessionID !== session.id || update.pause !== null || commits.length) return Effect.void
            // Keep the old unpause request here while another request archives the committed row.
            return Effect.gen(function* () {
              commits.push(yield* sessions.get(session.id))
              if (scenario === "newer pause and clear") {
                const newer = { ...pause, at: pause.at + 1, source: { kind: "tui" } }
                yield* patch({ metadata: { ...before.metadata, pause: newer } })
                yield* patch({ metadata: { ...before.metadata, pause: null } })
              }
              yield* archive
              if (child) yield* awaitWithTimeout(llm.wait(2), "the parked child did not poll and resume", "15 seconds")
            }).pipe(Effect.provideService(HttpClient.HttpClient, client), Effect.orDie)
          })
          yield* Effect.addFinalizer(() => off)
          if (archiveFirst) yield* archive
          const reply = yield* request(route(SessionPaths.unpause), {
            method: "POST", headers,
            body: JSON.stringify({
              expectedPauseAt: pause.at, expectedPauseSource: pause.source,
              ...(selection && { selection: { agent: "plan", model: { ...model, modelID: "resume-model" } } }),
            }),
          })
          const after = yield* Session.use.get(session.id)
          expect(after.time.archived).toBe(archivedAt)
          if (archiveFirst || reply.status === 409) {
            expect(reply.status).toBe(409)
            expect(yield* responseJson(reply)).toMatchObject({ _tag: "PauseChangedError" })
            if (child) expect(yield* llm.calls).toBe(1)
            if (selection) {
              expect(yield* Session.use.messages({ sessionID: session.id })).toEqual(transcript)
              expect(after.agent).toBe(before.agent)
              expect(after.model).toEqual(before.model)
            }
            expect(after.metadata?.pause).toEqual(scenario === "newer pause and clear" ? null : before.metadata?.pause)
            expect(commits).toEqual([])
            return
          }
          expect(reply.status, JSON.stringify(yield* responseJson(reply))).toBe(200)
          expect(commits).toHaveLength(1)
          // Admission and release become visible together, before the first execution write retires the stored pause.
          expect(SessionPause.read(commits[0]?.metadata)).toBeUndefined()
          expect(commits[0]?.metadata?.vibeterm?.lastExecution?.executionId).toEqual(expect.any(String))
          expect(commits[0]?.metadata?.vibeterm?.lastExecution?.executionId)
            .not.toBe(before.metadata?.vibeterm?.lastExecution?.executionId)
          expect(SessionPause.read(after.metadata)).toBeUndefined()
          if (selection) {
            expect(commits[0]?.agent).toBe("plan")
            expect(commits[0]?.model).toMatchObject({ id: "resume-model" })
            const messages = yield* Session.use.messages({ sessionID: session.id })
            expect(messages.find(({ info }) => info.id === messageID)?.info)
              .toMatchObject({ agent: "plan", model: { modelID: "resume-model" } })
          }
        }).pipe(provideInstanceEffect(directory))
      }).pipe(Effect.provide(TestLLMServer.layer)),
      { timeout: 15000 },
    )
  }

  it.instance(
    "returns v2 public unavailable errors for unfinished session mutations",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const headers = { "x-opencode-directory": test.directory }
        const session = yield* createSession({ title: "v2 unavailable" })

        const compact = yield* request(`/api/session/${session.id}/compact`, { method: "POST", headers })
        expect(compact.status).toBe(503)
        expect(yield* responseJson(compact)).toEqual({
          _tag: "ServiceUnavailableError",
          message: "Session compact is not available yet",
          service: "session.compact",
        })

        const wait = yield* request(`/api/session/${session.id}/wait`, { method: "POST", headers })
        expect(wait.status).toBe(503)
        expect(yield* responseJson(wait)).toEqual({
          _tag: "ServiceUnavailableError",
          message: "Session wait is not available yet",
          service: "session.wait",
        })
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.instance(
    "returns safe v2 unknown errors for corrupt projected messages",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const session = yield* createSession({ title: "v2 corrupt message" })
        yield* insertCorruptV2Message(session.id)

        const messages = yield* request(`/api/session/${session.id}/message`, {
          headers: { "x-opencode-directory": test.directory },
        })
        const messagesBody = yield* responseJson(messages)
        expect(messages.status).toBe(500)
        expect(messagesBody).toMatchObject({
          _tag: "UnknownError",
          message: "Unexpected server error. Check server logs for details.",
        })
        expect((messagesBody as { ref?: unknown }).ref).toMatch(/^err_[0-9a-f-]{8}$/)
        expect(JSON.stringify(messagesBody)).not.toContain("assistant")

        const context = yield* request(`/api/session/${session.id}/context`, {
          headers: { "x-opencode-directory": test.directory },
        })
        const contextBody = yield* responseJson(context)
        expect(context.status).toBe(500)
        expect(contextBody).toMatchObject({
          _tag: "UnknownError",
          message: "Unexpected server error. Check server logs for details.",
        })
        expect((contextBody as { ref?: unknown }).ref).toMatch(/^err_[0-9a-f-]{8}$/)
        expect(JSON.stringify(contextBody)).not.toContain("assistant")
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.instance(
    "serves sessions with migrated summary diffs missing file details",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const session = yield* createSession({ title: "legacy diff" })
        yield* setLegacySummaryDiff(session.id)

        const response = yield* request(pathFor(SessionPaths.get, { sessionID: session.id }), {
          headers: { "x-opencode-directory": test.directory },
        })

        expect(response.status).toBe(200)
        expect((yield* json<Session.Info>(response)).summary?.diffs).toEqual([{ additions: 1, deletions: 0 }])
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.instance(
    "serves lifecycle mutation routes",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const headers = { "x-opencode-directory": test.directory, "content-type": "application/json" }

        const createdEmpty = yield* requestJson<Session.Info>(SessionPaths.create, {
          method: "POST",
          headers,
        })
        expect(createdEmpty.id).toBeTruthy()

        const created = yield* requestJson<Session.Info>(SessionPaths.create, {
          method: "POST",
          headers,
          body: JSON.stringify({ title: "created" }),
        })
        expect(created.title).toBe("created")

        const updated = yield* requestJson<Session.Info>(pathFor(SessionPaths.update, { sessionID: created.id }), {
          method: "PATCH",
          headers,
          body: JSON.stringify({ title: "updated", time: { archived: 1 } }),
        })
        expect(updated).toMatchObject({ id: created.id, title: "updated", time: { archived: 1 } })

        const forked = yield* requestJson<Session.Info>(pathFor(SessionPaths.fork, { sessionID: created.id }), {
          method: "POST",
          headers,
        })
        expect(forked.id).not.toBe(created.id)

        const forkedWithoutContentType = yield* requestJson<Session.Info>(
          pathFor(SessionPaths.fork, { sessionID: created.id }),
          {
            method: "POST",
            headers: { "x-opencode-directory": test.directory },
          },
        )
        expect(forkedWithoutContentType.id).not.toBe(created.id)

        const invalidFork = yield* request(pathFor(SessionPaths.fork, { sessionID: created.id }), {
          method: "POST",
          headers,
          body: "{",
        })
        expect(invalidFork.status).toBe(400)

        const forkedWhitespace = yield* requestJson<Session.Info>(
          pathFor(SessionPaths.fork, { sessionID: created.id }),
          {
            method: "POST",
            headers,
            body: "  \n",
          },
        )
        expect(forkedWhitespace.id).not.toBe(created.id)

        expect(
          yield* requestJson<boolean>(pathFor(SessionPaths.abort, { sessionID: created.id }), {
            method: "POST",
            headers,
          }),
        ).toBe(true)

        expect(
          yield* requestJson<boolean>(pathFor(SessionPaths.remove, { sessionID: created.id }), {
            method: "DELETE",
            headers,
          }),
        ).toBe(true)
      }),
    { git: true, config: { formatter: false, lsp: false, share: "disabled" } },
  )

  it.instance(
    "persists selected workspace id when creating a session",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        Flag.OPENCODE_EXPERIMENTAL_WORKSPACES = true
        const project = yield* Project.use.fromDirectory(test.directory)
        const workspace = yield* createLocalWorkspace({
          projectID: project.project.id,
          type: "session-create-workspace",
          directory: path.join(test.directory, ".workspace-local"),
        })

        const created = yield* requestJson<Session.Info>(`${SessionPaths.create}?workspace=${workspace.id}`, {
          method: "POST",
          headers: { "x-opencode-directory": test.directory, "content-type": "application/json" },
          body: JSON.stringify({ title: "workspace session" }),
        })
        const messages = yield* request(
          `${pathFor(SessionPaths.messages, { sessionID: created.id })}?workspace=${workspace.id}`,
          {
            headers: { "x-opencode-directory": test.directory },
          },
        )

        expect(created).toMatchObject({ id: created.id, workspaceID: workspace.id })
        expect(messages.status).toBe(200)
        expect(yield* getWorkspaceID(created.id)).toEqual({ workspaceID: workspace.id })
      }),
    { git: true, config: { formatter: false, lsp: false, share: "disabled" } },
  )

  it.instance(
    "validates archived timestamp values",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const headers = { "x-opencode-directory": test.directory, "content-type": "application/json" }
        const session = yield* createSession({ title: "archived" })
        const body = JSON.stringify({ time: { archived: -1 } })

        const response = yield* request(pathFor(SessionPaths.update, { sessionID: session.id }), {
          method: "PATCH",
          headers,
          body,
        })
        expect(response.status).toBe(200)
        expect((yield* json<Session.Info>(response)).time.archived).toBe(-1)
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.instance(
    "uses project-scoped path and directory precedence",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const currentDir = path.join(test.directory, "packages", "opencode", "src")
        yield* Effect.promise(() => mkdir(currentDir, { recursive: true }))

        const store = yield* InstanceStore.Service
        const { pathSession, pathlessSession } = yield* store.provide(
          { directory: currentDir },
          Effect.gen(function* () {
            return {
              pathSession: yield* createSession(),
              pathlessSession: yield* createSession(),
            }
          }).pipe(Effect.provideService(TestInstance, { directory: currentDir })),
        )
        yield* clearSessionPath(pathlessSession.id)

        const query = new URLSearchParams({
          scope: "project",
          path: "packages/opencode/src",
          directory: currentDir,
        })
        const headers = { "x-opencode-directory": test.directory }
        const sessions = (yield* json<Session.Info[]>(
          yield* request(`${SessionPaths.list}?${query}`, { headers }),
        )).map((item) => item.id)

        expect(sessions).toContain(pathSession.id)
        expect(sessions).not.toContain(pathlessSession.id)
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.instance(
    "lists sessions created through an equivalent directory hint",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const hint = test.directory + path.sep
        const headers = { "x-opencode-directory": hint, "content-type": "application/json" }
        const created = yield* requestJson<Session.Info>(SessionPaths.create, {
          method: "POST",
          headers,
          body: JSON.stringify({ title: "hinted" }),
        })

        const query = new URLSearchParams({ directory: hint, roots: "true" })
        const listed = yield* requestJson<Session.Info[]>(`${SessionPaths.list}?${query}`, { headers })
        expect(listed.map((item) => item.id)).toContain(created.id)

        const globalQuery = new URLSearchParams({ directory: hint })
        const global = yield* requestJson<Session.Info[]>(`${ExperimentalPaths.session}?${globalQuery}`, { headers })
        expect(global.map((item) => item.id)).toContain(created.id)
      }),
    { git: true, config: { formatter: false, lsp: false, share: "disabled" } },
  )

  it.instance(
    "lists Windows sessions for equivalent directory spellings",
    () =>
      Effect.gen(function* () {
        if (process.platform !== "win32") return
        const test = yield* TestInstance
        const headers = { "x-opencode-directory": test.directory, "content-type": "application/json" }
        const created = yield* requestJson<Session.Info>(SessionPaths.create, {
          method: "POST",
          headers,
          body: JSON.stringify({ title: "windows spelling" }),
        })

        const forwardSlashes = test.directory.replaceAll("\\", "/")
        const lowercaseDrive = test.directory.replace(/^[A-Z]:/, (drive) => drive.toLowerCase())
        const trailingSeparator = `${test.directory}\\`
        for (const spelling of [forwardSlashes, lowercaseDrive, trailingSeparator]) {
          const query = new URLSearchParams({ directory: spelling, roots: "true" })
          const listed = yield* requestJson<Session.Info[]>(`${SessionPaths.list}?${query}`, { headers })
          expect({ spelling, ids: listed.map((item) => item.id) }).toEqual({ spelling, ids: [created.id] })
        }
      }),
    { git: true, config: { formatter: false, lsp: false, share: "disabled" } },
    { timeout: 15000 },
  )

  it.instance(
    "lists Windows sessions created through the global worktree sentinel",
    () =>
      Effect.gen(function* () {
        if (process.platform !== "win32") return
        const globalWorktreeSentinel = "/"
        const headers = { "x-opencode-directory": globalWorktreeSentinel, "content-type": "application/json" }
        const driveRootSession = yield* requestJson<Session.Info>(SessionPaths.create, {
          method: "POST",
          headers,
          body: JSON.stringify({ title: "created at drive root" }),
        })
        expect(driveRootSession.directory).toMatch(/^[A-Za-z]:\\$/)

        const query = new URLSearchParams({ directory: globalWorktreeSentinel, roots: "true" })
        const listed = yield* requestJson<Session.Info[]>(`${SessionPaths.list}?${query}`, { headers })
        expect(listed.map((item) => item.id)).toContain(driveRootSession.id)
      }),
    { git: true, config: { formatter: false, lsp: false, share: "disabled" } },
    { timeout: 15000 },
  )

  it.instance(
    "serves paginated message link headers",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const headers = { "x-opencode-directory": test.directory }
        const session = yield* createSession({ title: "messages" })
        yield* createTextMessage(session.id, "first")
        yield* createTextMessage(session.id, "second")
        const route = `${pathFor(SessionPaths.messages, { sessionID: session.id })}?limit=1`

        const response = yield* request(route, { headers })

        expect(response.headers["x-next-cursor"]).toBeTruthy()
        expect(response.headers["link"]).toContain("limit=1")
        expect(response.headers["access-control-expose-headers"]?.toLowerCase()).toContain("x-next-cursor")
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.instance(
    "serves message mutation routes",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const headers = { "x-opencode-directory": test.directory, "content-type": "application/json" }
        const session = yield* createSession({ title: "messages" })
        const first = yield* createTextMessage(session.id, "first")
        const second = yield* createTextMessage(session.id, "second")

        const updated = yield* requestJson<SessionV1.Part>(
          pathFor(SessionPaths.updatePart, {
            sessionID: session.id,
            messageID: first.info.id,
            partID: first.part.id,
          }),
          {
            method: "PATCH",
            headers,
            body: JSON.stringify({ ...first.part, text: "updated" }),
          },
        )
        expect(updated).toMatchObject({ id: first.part.id, type: "text", text: "updated" })

        expect(
          yield* requestJson<boolean>(
            pathFor(SessionPaths.deletePart, {
              sessionID: session.id,
              messageID: first.info.id,
              partID: first.part.id,
            }),
            { method: "DELETE", headers },
          ),
        ).toBe(true)

        expect(
          yield* requestJson<boolean>(
            pathFor(SessionPaths.deleteMessage, { sessionID: session.id, messageID: second.info.id }),
            { method: "DELETE", headers },
          ),
        ).toBe(true)
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.instance(
    "rejects part updates whose path and body ids disagree",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const headers = { "x-opencode-directory": test.directory, "content-type": "application/json" }
        const session = yield* createSession({ title: "part mismatch" })
        const message = yield* createTextMessage(session.id, "first")
        const response = yield* request(
          pathFor(SessionPaths.updatePart, {
            sessionID: session.id,
            messageID: message.info.id,
            partID: message.part.id,
          }),
          {
            method: "PATCH",
            headers,
            body: JSON.stringify({ ...message.part, id: PartID.ascending() }),
          },
        )

        expect(response.status).toBe(400)
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.instance(
    "does not let generic part edits replace inbox admission metadata",
    () => Effect.gen(function* () {
      const test = yield* TestInstance
      const headers = { "x-opencode-directory": test.directory, "content-type": "application/json" }
      const chat = yield* createSession({ title: "inbox authority" })
      const message = yield* createTextMessage(chat.id, "first")
      const params = { sessionID: chat.id, messageID: message.info.id, partID: message.part.id }
      const url = pathFor(SessionPaths.updatePart, params)
      const stamp = { ...message.part, metadata: { vibeterm: { acceptedAt: 100 } } }
      expect((yield* request(url, { method: "PATCH", headers, body: JSON.stringify(stamp) })).status).toBe(400)
      const sessions = yield* Session.Service
      yield* sessions.updatePart(stamp)
      expect((yield* request(url, { method: "PATCH", headers, body: JSON.stringify(message.part) })).status).toBe(400)
      expect((yield* request(url, { method: "DELETE", headers })).status).toBe(400)
      expect(yield* sessions.getPart(params)).toMatchObject({ metadata: stamp.metadata })
    }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.instance(
    "serves remaining non-LLM session mutation routes",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const headers = { "x-opencode-directory": test.directory, "content-type": "application/json" }
        const session = yield* createSession({ title: "remaining" })

        expect(
          yield* requestJson<Session.Info>(pathFor(SessionPaths.revert, { sessionID: session.id }), {
            method: "POST",
            headers,
            body: JSON.stringify({ messageID: MessageID.ascending() }),
          }),
        ).toMatchObject({ id: session.id })

        expect(
          yield* requestJson<Session.Info>(pathFor(SessionPaths.unrevert, { sessionID: session.id }), {
            method: "POST",
            headers,
          }),
        ).toMatchObject({ id: session.id })

        const permissionID = String(PermissionV1.ID.ascending())
        const permission = yield* request(
          pathFor(SessionPaths.permissions, {
            sessionID: session.id,
            permissionID,
          }),
          {
            method: "POST",
            headers,
            body: JSON.stringify({ response: "once" }),
          },
        )
        expect(permission.status).toBe(404)
        expect(yield* responseJson(permission)).toEqual({
          _tag: "PermissionNotFoundError",
          requestID: permissionID,
          message: `Permission request not found: ${permissionID}`,
        })
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )
})
