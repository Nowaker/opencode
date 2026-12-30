import { expect, spyOn, test } from "bun:test"
import { Database } from "@opencode-ai/core/database/database"
import { WorkspaceTable } from "@opencode-ai/core/control-plane/workspace.sql"
import { Flag } from "@opencode-ai/core/flag/flag"
import { SessionTable } from "@opencode-ai/core/session/sql"
import { WorkspaceV2 } from "@opencode-ai/core/workspace"
import { createOpencodeClient } from "@opencode-ai/sdk/v2"
import { eq } from "drizzle-orm"
import { Effect, Fiber, Layer, Schema } from "effect"
import { FetchHttpClient, HttpClient, HttpRouter } from "effect/unstable/http"
import { HttpApi, HttpApiBuilder, HttpApiEndpoint, HttpApiGroup } from "effect/unstable/httpapi"
import { layerWebSocketConstructorGlobal } from "effect/unstable/socket/Socket"
import { Workspace } from "@/control-plane/workspace"
import { registerAdapter } from "@/control-plane/adapters"
import { AppRuntime } from "@/effect/app-runtime"
import { markExactResubmitOwnerRequest } from "@/owner/exact-resubmit-request"
import { QuestionID } from "@/question/schema"
import { Server } from "@/server/server"
import { WorkspaceRoutingMiddleware, WorkspaceRoutingQuery, workspaceRoutingLayer } from "@/server/routes/instance/httpapi/middleware/workspace-routing"
import { isExactLocalWorkspaceRoute, isLocalWorkspaceRoute } from "@/server/shared/workspace-routing"
import { MessageID, SessionID } from "@/session/schema"
import { SessionPrompt } from "@/session/prompt"
import { Session } from "@/session/session"
import { NotFoundError } from "@/storage/storage"
import { resetDatabase } from "../fixture/db"
import { tmpdir } from "../fixture/fixture"
import { awaitWithTimeout, testEffect } from "../lib/effect"
import { TestLLMServer } from "../lib/llm-server"
import { testProviderConfig } from "../lib/test-provider"
import { testHttpServer } from "../lib/http-server"

const OpenApiNode = Schema.Record(Schema.String, Schema.Unknown)
const openApiNode = Schema.decodeUnknownSync(OpenApiNode)

test("public exact-abort GET requires a target that is either an admission or null", async () => {
  const spec = await Server.openapi()
  const resolve = (input: unknown, seen = new Set<string>()): ReturnType<typeof openApiNode> => {
    const schema = openApiNode(input)
    const ref = schema.$ref
    if (typeof ref !== "string") return schema
    const prefix = "#/components/schemas/"
    if (!ref.startsWith(prefix) || seen.has(ref)) throw new Error(`Unresolvable OpenAPI schema reference: ${ref}`)
    seen.add(ref)
    return resolve(spec.components.schemas[ref.slice(prefix.length)], seen)
  }
  const success = spec.paths["/session/{sessionID}/exact-abort"]?.get?.responses["200"]
  const body = resolve(success?.content?.["application/json"]?.schema)
  expect(body.required).toContain("target")

  const target = resolve(openApiNode(body.properties).target)
  const alternatives = Schema.decodeUnknownSync(Schema.Array(OpenApiNode))(target.anyOf ?? target.oneOf ?? [target])
  const branches = alternatives.map((branch) => resolve(branch))
  expect(branches.map((branch) => branch.type)).toEqual(expect.arrayContaining(["object", "null"]))
  const admission = branches.find((branch) => branch.type === "object")
  expect(admission?.required).toEqual(expect.arrayContaining(["ownerGeneration", "admissionID", "messageID"]))
  const properties = openApiNode(admission?.properties)
  for (const field of ["ownerGeneration", "admissionID", "messageID"]) {
    expect(resolve(properties[field]).type).toBe("string")
  }
})

test("public exact-abort POST requires a JSON request body", async () => {
  const spec = await Server.openapi()
  const body = spec.paths["/session/{sessionID}/exact-abort"]?.post?.requestBody
  expect(body?.content["application/json"]?.schema).toBeDefined()
  expect(body?.required).toBe(true)
  expect(body?.content["application/json"]?.schema.$ref).toBe("#/components/schemas/ExactAbortPayload")
  const payload = spec.components.schemas.ExactAbortPayload
  const fields = ["admissionID", "fence", "messageID", "ownerGeneration", "version"]
  expect(Object.keys(openApiNode(payload?.properties)).sort()).toEqual(fields)
  expect(Schema.decodeUnknownSync(Schema.Array(Schema.String))(payload?.required).toSorted()).toEqual(fields)
})

test("generated exact-abort client sends the named payload as the root JSON body", async () => {
  const requests: Request[] = []
  const fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(input instanceof Request ? input : new Request(input, init))
      return Response.json({ kind: "accepted" })
    },
    { preconnect: globalThis.fetch.preconnect },
  ) satisfies typeof globalThis.fetch
  const sdk = createOpencodeClient({ baseUrl: "http://exact-abort.fixture.invalid", fetch })
  type ParametersOfExactAbort = Parameters<typeof sdk.session.exactAbort>[0]
  type Rejects<T extends never> = T
  type _RejectsIncompleteExactAbort = Rejects<Extract<
    | { sessionID: string }
    | { sessionID: string; exactAbortPayload: { version: 1 } }
    | { sessionID: string; version: 1 },
    ParametersOfExactAbort
  >>
  const sessionID = SessionID.create()
  const directory = "/fixture/project"
  const workspace = "wrk_fixture"
  const payload = {
    version: 1,
    ownerGeneration: "owner-generation-fixture",
    admissionID: "admission-fixture",
    messageID: MessageID.ascending(),
    fence: { machineId: "fixture-owner", authority: { kind: "execution", epoch: 0 }, deadlineMs: 123456789 },
  } as const
  await sdk.session.exactAbort({ sessionID, directory, workspace, exactAbortPayload: payload })

  expect(requests).toHaveLength(1)
  const [request] = requests
  expect(request.method).toBe("POST")
  const url = new URL(request.url)
  expect(url.pathname).toBe(`/session/${sessionID}/exact-abort`)
  expect(Object.fromEntries(url.searchParams)).toEqual({ directory, workspace })
  expect(await request.json()).toEqual(payload)
})

const it = testEffect(TestLLMServer.layer)
const routing = testEffect(testHttpServer)

test("exact resubmission is callable only through the in-process owner transport", async () => {
  await using tmp = await tmpdir()
  const previous = process.env.VIBETERM_MACHINE_ID
  const machineId = "http-exact-resubmit-fixture"
  process.env.VIBETERM_MACHINE_ID = machineId
  try {
    const app = Server.Default().app
    const headers = { "x-opencode-directory": tmp.path, "content-type": "application/json" }
    const created = await app.request("/session", { method: "POST", headers, body: "{}" })
    expect(created.status).toBe(200)
    const { id } = Schema.decodeUnknownSync(Schema.Struct({ id: SessionID }))(await created.json())
    const path = `/session/${id}/exact-resubmit`
    const body = {
      version: 1,
      expectedPauseAt: 1,
      expectedPauseSource: { kind: "tool" },
      retryUserID: MessageID.ascending(),
      refusedAssistantID: MessageID.ascending(),
      operationID: "exact-resubmit-fixture",
      messageID: MessageID.ascending(),
      selection: { agent: "build", model: { providerID: "test", modelID: "test-model" } },
      fence: { machineId, authority: { kind: "execution", epoch: 0 }, deadlineMs: Number.MAX_SAFE_INTEGER },
    }
    const request = (marked: boolean, suffix = "", payload?: object) => {
      const req = new Request(`http://localhost${path}${suffix}`, {
        method: payload ? "POST" : "GET",
        headers,
        body: payload && JSON.stringify(payload),
      })
      return app.fetch(marked ? markExactResubmitOwnerRequest(req) : req)
    }
    const unsupported = { version: 1, supported: false }
    const unverified = { kind: "refused", code: "unverified" }
    expect(await (await request(false)).json()).toEqual(unsupported)
    expect(await (await request(false, "", body)).json()).toEqual(unverified)
    expect(await (await request(true)).json()).toEqual({ version: 1, supported: true })
    expect(await (await request(true, "?workspace=wrk_override")).json()).toEqual(unsupported)
    expect(await (await request(true, "?workspace=wrk_override", body)).json()).toEqual(unverified)
    expect((await request(true, "", { ...body, sessionID: id })).status).toBe(400)
    expect((await request(true, "", { ...body, version: 2 })).status).toBe(400)
    const refused = await request(true, "", { ...body, fence: { ...body.fence, machineId: "not-the-fixture-owner" } })
    expect(refused.status).toBe(200)
    expect(await refused.json()).toEqual({ kind: "refused", code: "wrong-home" })
    expect((await Server.openapi()).paths["/session/{sessionID}/exact-resubmit"]).toBeUndefined()

    const recover = (marked: boolean, payload: object, suffix = "") => {
      const req = new Request(`http://localhost/session/${id}/exact-recover${suffix}`, { method: "POST", headers, body: JSON.stringify(payload) })
      return app.fetch(marked ? markExactResubmitOwnerRequest(req) : req)
    }
    const recoverBody = { version: 1, fence: body.fence }
    expect(await (await recover(false, recoverBody)).json()).toEqual(unverified)
    expect(await (await recover(true, recoverBody, "?workspace=wrk_override")).json()).toEqual(unverified)
    expect((await recover(true, { ...recoverBody, operationID: "extra" })).status).toBe(400)
    expect((await recover(true, { ...recoverBody, version: 2 })).status).toBe(400)
    const elsewhere = await recover(true, { ...recoverBody, fence: { ...body.fence, machineId: "not-the-fixture-owner" } })
    expect(elsewhere.status).toBe(200)
    expect(await elsewhere.json()).toEqual({ kind: "refused", code: "wrong-home" })
    expect((await Server.openapi()).paths["/session/{sessionID}/exact-recover"]).toBeUndefined()
  } finally {
    if (previous === undefined) delete process.env.VIBETERM_MACHINE_ID
    else process.env.VIBETERM_MACHINE_ID = previous
    await resetDatabase()
  }
})

routing.live("exact paths do not look up the requested workspace, but legacy settlement does", () =>
  Effect.gen(function* () {
    const previous = Flag.OPENCODE_WORKSPACE_ID
    yield* Effect.addFinalizer(() => Effect.sync(() => { Flag.OPENCODE_WORKSPACE_ID = previous }))
    Flag.OPENCODE_WORKSPACE_ID = undefined
    const api = HttpApi.make("exact-workspace-probe").add(
      HttpApiGroup.make("probe").add(
        HttpApiEndpoint.get("read", "/session/:sessionID/exact-abort", {
          params: { sessionID: SessionID }, query: WorkspaceRoutingQuery, success: Schema.Boolean,
        }),
        HttpApiEndpoint.post("abort", "/session/:sessionID/exact-abort", {
          params: { sessionID: SessionID }, query: WorkspaceRoutingQuery, success: Schema.Boolean,
        }),
        HttpApiEndpoint.post("settle", "/question/:requestID/settle-exact", {
          params: { requestID: QuestionID }, query: WorkspaceRoutingQuery, success: Schema.Boolean,
        }),
        HttpApiEndpoint.post("legacy", "/question/:requestID/reject", {
          params: { requestID: QuestionID }, query: WorkspaceRoutingQuery, success: Schema.Boolean,
        }),
      ).middleware(WorkspaceRoutingMiddleware),
    )
    const handlers = HttpApiBuilder.group(api, "probe", (handlers) => handlers
      .handle("read", () => Effect.succeed(true))
      .handle("abort", () => Effect.succeed(true))
      .handle("settle", () => Effect.succeed(true))
      .handle("legacy", () => Effect.succeed(true)),
    )
    const requested: string[] = []
    const workspace = Layer.mock(Workspace.Service)({
      get: (id) => Effect.sync(() => {
        requested.push(id)
        return undefined
      }),
    })
    yield* HttpApiBuilder.layer(api).pipe(
      Layer.provide(handlers),
      Layer.provide(workspaceRoutingLayer),
      Layer.provide([workspace, FetchHttpClient.layer, layerWebSocketConstructorGlobal,
        Layer.mock(Session.Service)({ get: () => Effect.fail(new NotFoundError({ message: "Probe session absent" })) }),
      ]),
      HttpRouter.serve,
      Layer.build,
    )
    const query = "?workspace=wrk_lookup_probe"
    for (const response of yield* Effect.all([
      HttpClient.get(`/session/ses_probe/exact-abort${query}`),
      HttpClient.post(`/session/ses_probe/exact-abort${query}`),
      HttpClient.post(`/question/que_probe/settle-exact${query}`),
    ])) {
      expect(response.status).toBe(200)
      expect(yield* response.json).toBe(true)
    }
    expect(requested).toEqual([])

    expect((yield* HttpClient.post(`/question/que_probe/reject${query}`)).status).toBe(500)
    expect(requested).toEqual(["wrk_lookup_probe"])
  }),
)

test("exact routes stay local without widening the legacy forwarding classifications", () => {
  const cases = [
    ["GET", "/session/ses_a/exact-abort", true, true],
    ["POST", "/session/ses_a/exact-abort", true, true],
    ["GET", "/session/ses_a/exact-resubmit", true, true],
    ["POST", "/session/ses_a/exact-resubmit", true, true],
    ["POST", "/session/ses_a/exact-resubmit/", false, false],
    ["POST", "/session/ses_a/exact-recover", true, true],
    ["GET", "/session/ses_a/exact-recover", false, true],
    ["POST", "/session/ses_a/exact-recover/", false, false],
    ["POST", "/question/que_a/settle-exact", true, true],
    ["GET", "/session/ses_a/exact-abort/extra", false, true],
    ["POST", "/session/ses_a/exact-abort/", false, false],
    ["POST", "/session/ses_a/extra/exact-abort", false, false],
    ["POST", "/session//exact-abort", false, false],
    ["POST", "/question/que_a/settle-exact\n", false, false],
    ["GET", "/question/que_a/settle-exact", false, false],
    ["PUT", "/session/ses_a/exact-abort", false, false],
    ["POST", "/session/ses_a/abort", false, false],
    ["POST", "/question/que_a/reply", false, false],
    ["POST", "/question/que_a/reject", false, false],
    ["GET", "/session/status", false, false],
    ["PUT", "/session/ses_a/auto-switch", false, true],
    ["GET", "/session", false, true],
  ] as const

  for (const [method, path, exact, local] of cases) {
    expect({ method, path, exact: isExactLocalWorkspaceRoute(method, path), local: isLocalWorkspaceRoute(method, path) })
      .toEqual({ method, path, exact, local })
  }
})

it.live("HTTP exact abort discovers the selected prompt and only interrupts the exact fenced request", () =>
  Effect.gen(function* () {
    const llm = yield* TestLLMServer
    const tmp = yield* Effect.acquireRelease(
      Effect.promise(() => tmpdir({ config: { ...testProviderConfig(llm.url), snapshot: false, share: "disabled" } })),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    )
    const machineId = "http-exact-abort-test-owner"
    const previous = process.env.VIBETERM_MACHINE_ID
    const workspaceEnv = Flag.OPENCODE_WORKSPACE_ID
    yield* Effect.addFinalizer(() => Effect.promise(async () => {
      try {
        await resetDatabase()
      } finally {
        Flag.OPENCODE_WORKSPACE_ID = workspaceEnv
        if (previous === undefined) delete process.env.VIBETERM_MACHINE_ID
        else process.env.VIBETERM_MACHINE_ID = previous
      }
    }))
    process.env.VIBETERM_MACHINE_ID = machineId
    Flag.OPENCODE_WORKSPACE_ID = undefined
    const spec = yield* Effect.promise(() => Server.openapi())
    const registered = spec.paths["/session/{sessionID}/exact-abort"]
    if (!registered?.get || !registered.post) throw new Error("exact abort routes are not registered")
    const app = Server.Default().app
    const headers = { "x-opencode-directory": tmp.path, "content-type": "application/json" }
    const get = (path: string, overrides: Record<string, string> = {}) =>
      Effect.promise(() => Promise.resolve(app.request(path, { headers: { ...headers, ...overrides } })))
    const post = (path: string, body: object, overrides: Record<string, string> = {}) => Effect.promise((signal) =>
      Promise.resolve(app.request(path, { method: "POST", headers: { ...headers, ...overrides }, body: JSON.stringify(body), signal })),
    )
    const created = yield* post("/session", { title: "Exact abort test" })
    expect(created.status).toBe(200)
    const session = Schema.decodeUnknownSync(Schema.Struct({ id: SessionID }))(yield* Effect.promise(() => created.json()))
    const path = `/session/${session.id}/exact-abort`
    const idle = yield* get(path)
    expect(idle.status).toBe(200)
    expect(yield* Effect.promise(() => idle.json())).toEqual({ version: 1, target: null })

    yield* llm.hang
    const messageID = MessageID.ascending()
    const prompt = yield* post(`/session/${session.id}/message`, {
      messageID,
      model: { providerID: "test", modelID: "test-model" },
      parts: [{ type: "text", text: "Hold the test stream open" }],
    }).pipe(Effect.forkChild)
    yield* awaitWithTimeout(llm.wait(1), "the prompt did not reach the test provider", "10 seconds")
    const active = yield* get(path)
    expect(active.status).toBe(200)
    const found = Schema.decodeUnknownSync(Schema.Struct({
      version: Schema.Literal(1),
      target: Schema.Struct({ ownerGeneration: Schema.NonEmptyString, admissionID: Schema.NonEmptyString, messageID: MessageID }),
    }))(yield* Effect.promise(() => active.json()))
    expect(found.target.messageID).toBe(messageID)
    const fence = { machineId, authority: { kind: "execution", epoch: 0 }, deadlineMs: Number.MAX_SAFE_INTEGER }
    const payload = { version: 1, ...found.target, fence }

    for (const malformed of [
      { ...payload, version: 2 },
      { ...payload, unexpected: true },
      { ...payload, fence: { ...fence, authority: { ...fence.authority, jobId: "unexpected" } } },
    ]) {
      expect((yield* post(path, malformed)).status).toBe(400)
    }
    for (const mismatch of [
      { ownerGeneration: "another-process" },
      { admissionID: "another-admission" },
      { messageID: MessageID.ascending() },
    ]) {
      const stale = yield* post(path, { ...payload, ...mismatch })
      expect(stale.status).toBe(200)
      expect(yield* Effect.promise(() => stale.json())).toEqual({ kind: "refused", code: "stale" })
    }

    const expectUnavailable = (url: string, overrides?: Record<string, string>) => Effect.gen(function* () {
      const read = yield* get(url, overrides)
      expect(read.status).toBe(200)
      expect(yield* Effect.promise(() => read.json())).toEqual({ version: 1, target: null })
      const write = yield* post(url, payload, overrides)
      expect(write.status).toBe(200)
      expect(yield* Effect.promise(() => write.json())).toEqual({ kind: "refused", code: "unverified" })
    })
    yield* expectUnavailable(`${path}?workspace=wrk_missing_exact_abort`)
    yield* expectUnavailable(`${path}?workspace=`)
    yield* expectUnavailable(`${path}?workspace=invalid`)
    yield* expectUnavailable(path, { "x-opencode-workspace": "wrk_explicit_exact_abort" })
    yield* expectUnavailable(`/session/${SessionID.create()}/exact-abort`)
    delete process.env.VIBETERM_MACHINE_ID
    yield* expectUnavailable(path)
    process.env.VIBETERM_MACHINE_ID = machineId
    Flag.OPENCODE_WORKSPACE_ID = "wrk_ambient_exact_abort"
    yield* expectUnavailable(path)
    Flag.OPENCODE_WORKSPACE_ID = undefined

    const wrongHome = yield* post(path, { ...payload, fence: { ...fence, machineId: "another-machine" } })
    expect(wrongHome.status).toBe(200)
    expect(yield* Effect.promise(() => wrongHome.json())).toEqual({ kind: "refused", code: "wrong-home" })

    const workspaceID = WorkspaceV2.ID.ascending()
    const adapterType = `exact-abort-${workspaceID}`
    let targetCalls = 0
    yield* Effect.promise(() => AppRuntime.runPromise(Effect.gen(function* () {
      const sessions = yield* Session.Service
      const row = yield* sessions.get(session.id)
      const { db } = yield* Database.Service
      registerAdapter(row.projectID, adapterType, {
        name: "Exact abort remote witness",
        description: "A known workspace that exact controls must not target",
        configure: (info) => info,
        async create() {},
        async remove() {},
        target: () => {
          targetCalls++
          return { type: "remote", url: llm.url }
        },
      })
      yield* db.insert(WorkspaceTable).values({ id: workspaceID, type: adapterType, project_id: row.projectID }).run()
      yield* db.update(SessionTable).set({ workspace_id: workspaceID }).where(eq(SessionTable.id, session.id)).run()
    })))
    yield* expectUnavailable(`${path}?workspace=${workspaceID}`)
    yield* expectUnavailable(path)
    expect(targetCalls).toBe(0)
    expect(yield* llm.calls).toBe(1)
    yield* Effect.promise(() => AppRuntime.runPromise(Database.Service.use(({ db }) =>
      db.update(SessionTable).set({ workspace_id: null }).where(eq(SessionTable.id, session.id)).run(),
    )))
    const stillActive = yield* get(path)
    expect(yield* Effect.promise(() => stillActive.json())).toEqual(found)

    // The run state alone would leave behind the input a lifted pause was to go on with.
    const sessionPrompt = yield* Effect.promise(() => AppRuntime.runPromise(SessionPrompt.Service))
    const exactAbort = yield* Effect.acquireRelease(
      Effect.sync(() => spyOn(sessionPrompt, "exactAbort")),
      (spy) => Effect.sync(() => spy.mockRestore()),
    )
    const stop = yield* post(path, payload)
    expect(stop.status).toBe(200)
    expect(yield* Effect.promise(() => stop.json())).toEqual({ kind: "accepted" })
    expect(exactAbort.mock.calls.map(([id, target]) => [id, target.admissionID])).toEqual([[session.id, found.target.admissionID]])
    const settled = yield* awaitWithTimeout(Fiber.join(prompt), "the claimed prompt did not settle", "10 seconds")
    expect(settled.status).toBe(200)
    expect(yield* Effect.promise(() => settled.json())).toMatchObject({
      info: { parentID: messageID, error: { name: "MessageAbortedError", data: { cause: "cancel", requester: "api" } } },
    })
  }),
)
