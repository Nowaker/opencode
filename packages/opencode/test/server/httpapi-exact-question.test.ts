import { expect, test } from "bun:test"
import { Database } from "@opencode-ai/core/database/database"
import { SessionTable } from "@opencode-ai/core/session/sql"
import { WorkspaceV2 } from "@opencode-ai/core/workspace"
import { eq } from "drizzle-orm"
import { Effect, Fiber, Schema } from "effect"
import { HttpClient } from "effect/unstable/http"
import { AppRuntime } from "@/effect/app-runtime"
import { EventV2Bridge } from "@/event-v2-bridge"
import { InstanceStore } from "@/project/instance-store"
import { Question } from "@/question"
import { Server } from "@/server/server"
import { MessageID } from "@/session/schema"
import { Session } from "@/session/session"
import { resetDatabase } from "../fixture/db"
import { TestInstance, tmpdir } from "../fixture/fixture"
import { awaitWithTimeout, pollWithTimeout, testEffect } from "../lib/effect"
import { httpApiLayer, requestInDirectory } from "./httpapi-layer"

const it = testEffect(httpApiLayer)

test("public exact-question settlement POST requires a JSON request body", async () => {
  const spec = await Server.openapi()
  const body = spec.paths["/question/{requestID}/settle-exact"]?.post?.requestBody
  expect(body?.content["application/json"]?.schema).toBeDefined()
  expect(body?.required).toBe(true)
})

it.live("exact question capability is local even when workspace routing would fail", () =>
  Effect.gen(function* () {
    const response = yield* HttpClient.get("/question/exact-control?workspace=wrk_missing_exact_question")
    expect(response.status).toBe(200)
    expect(yield* response.json).toEqual({ version: 1 })
  }),
)

it.instance("a valid exact settlement returns a structured refusal rather than falling back to request-ID rejection", () =>
  Effect.gen(function* () {
    const test = yield* TestInstance
    const response = yield* settleRequest(test.directory, expiredReject)
    expect(response.status).toBe(200)
    expect(yield* response.json).toEqual({ kind: "refused", code: "unverified" })
  }),
)

it.live("workspace-qualified exact reply and reject do not settle a real pending question", () =>
  Effect.gen(function* () {
    const directory = yield* Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(Effect.map((tmp) => tmp.path))
    const machineId = "http-exact-question-owner"
    const previous = process.env.VIBETERM_MACHINE_ID
    yield* Effect.addFinalizer(() => Effect.promise(async () => {
      try {
        await resetDatabase()
      } finally {
        if (previous === undefined) delete process.env.VIBETERM_MACHINE_ID
        else process.env.VIBETERM_MACHINE_ID = previous
      }
    }))
    process.env.VIBETERM_MACHINE_ID = machineId
    const session = yield* Effect.promise(() => AppRuntime.runPromise(InstanceStore.Service.use((store) =>
      store.provide({ directory }, Session.Service.use((sessions) => Effect.gen(function* () {
        const session = yield* sessions.create({ title: "Exact question owner" })
        yield* sessions.recordExecution(session.id)
        return session
      }))),
    )))
    const callID = "call_exact_workspace"
    const events: string[] = []
    const off = yield* Effect.promise(() => AppRuntime.runPromise(EventV2Bridge.Service.use((bridge) =>
      bridge.listen((event) => Effect.sync(() => {
        if (event.type === Question.Event.Replied.type || event.type === Question.Event.Rejected.type)
          events.push(event.type)
      })),
    )))
    yield* Effect.addFinalizer(() => Effect.promise(() => AppRuntime.runPromise(off)))
    const pending = yield* Effect.promise((signal) => AppRuntime.runPromise(InstanceStore.Service.use((store) =>
      store.provide({ directory }, Question.Service.use((svc) => svc.ask({
        sessionID: session.id,
        tool: { callID, messageID: MessageID.ascending() },
        questions: [{ header: "Action", question: "What should run?", options: [{ label: "Build", description: "Build it" }] }],
      }))),
    ), { signal })).pipe(Effect.forkChild)
    const app = Server.Default().app
    const headers = { "x-opencode-directory": directory, "content-type": "application/json" }
    const decodeList = Schema.decodeUnknownSync(Schema.Array(Question.Request))
    const list = Effect.promise(async () => decodeList(await (await app.request("/question", { headers })).json()))
    const entry = yield* pollWithTimeout(list.pipe(Effect.map((entries) => entries.find((item) => item.sessionID === session.id))),
      "fixture question did not become pending")
    const path = `/question/${entry.id}/settle-exact`
    const fence = { machineId, authority: { kind: "execution", epoch: 0 }, deadlineMs: Number.MAX_SAFE_INTEGER }
    const input = { version: 1, sessionID: session.id, expectedCallID: callID, fence }
    const reply = { ...input, action: "reply", answers: [["Build"]] }
    const reject = { ...input, action: "reject" }
    const settle = (url: string, body: object) => Effect.promise(() =>
      Promise.resolve(app.request(url, { headers, method: "POST", body: JSON.stringify(body) })),
    )
    const assertRefused = (url: string, body: object) => Effect.gen(function* () {
      const response = yield* settle(url, body)
      expect(response.status).toBe(200)
      expect(yield* Effect.promise(() => response.json())).toEqual({ kind: "refused", code: "unverified" })
    })

    yield* assertRefused(`${path}?workspace=wrk_missing_exact_question`, reply)
    yield* assertRefused(`${path}?workspace=`, reject)
    delete process.env.VIBETERM_MACHINE_ID
    yield* assertRefused(path, reject)
    process.env.VIBETERM_MACHINE_ID = machineId
    const setWorkspace = (workspace_id: WorkspaceV2.ID | null) => Effect.promise(() =>
      AppRuntime.runPromise(Database.Service.use(({ db }) =>
        db.update(SessionTable).set({ workspace_id }).where(eq(SessionTable.id, session.id)).run(),
      )),
    )
    yield* setWorkspace(WorkspaceV2.ID.ascending())
    yield* assertRefused(path, reply)
    yield* assertRefused(path, reject)
    yield* setWorkspace(null)

    const expired = yield* settle(path, { ...reject, fence: { ...fence, deadlineMs: 0 } })
    expect(expired.status).toBe(200)
    expect(yield* Effect.promise(() => expired.json())).toEqual({ kind: "refused", code: "expired" })
    expect((yield* list).map((item) => item.id)).toContain(entry.id)
    expect(events).toEqual([])
    const accepted = yield* settle(path, reply)
    expect(yield* Effect.promise(() => accepted.json())).toEqual({ kind: "accepted" })
    expect(yield* awaitWithTimeout(Fiber.join(pending), "exact reply did not release the fixture")).toEqual([["Build"]])
    expect(events).toEqual([Question.Event.Replied.type])
  }),
)

it.instance("exact question settlement rejects malformed, excess, and oversized inputs", () =>
  Effect.gen(function* () {
    const test = yield* TestInstance
    const cases = [
      { name: "unknown version", body: { ...expiredReject, version: 2 } },
      { name: "reply without answers", body: { ...expiredReject, action: "reply" } },
      { name: "reject with answers", body: { ...expiredReject, answers: [] } },
      { name: "extra top-level key", body: { ...expiredReject, allowUnverified: true } },
      {
        name: "extra nested proof key",
        body: {
          ...expiredReject,
          fence: { ...expiredReject.fence, authority: { kind: "execution", epoch: 0, jobId: "other" } },
        },
      },
      { name: "missing call ID", body: { ...expiredReject, expectedCallID: undefined } },
      { name: "oversized call ID", body: { ...expiredReject, expectedCallID: "x".repeat(513) } },
      {
        name: "oversized transfer ID",
        body: {
          ...expiredReject,
          fence: { ...expiredReject.fence, authority: { kind: "transfer", epoch: 1, jobId: "x".repeat(513) } },
        },
      },
      { name: "oversized answer", body: { ...expiredReject, action: "reply", answers: [["x".repeat(8193)]] } },
    ]
    for (const item of cases) {
      const response = yield* settleRequest(test.directory, item.body)
      expect({ name: item.name, status: response.status }).toEqual({ name: item.name, status: 400 })
    }
  }),
)

const expiredReject = {
  version: 1,
  sessionID: "ses_exact_question",
  expectedCallID: "call_fixture",
  fence: { machineId: "fixture-machine", authority: { kind: "execution", epoch: 0 }, deadlineMs: 0 },
  action: "reject",
} as const

const settleRequest = (directory: string, body: object) =>
  requestInDirectory("/question/que_fixture/settle-exact", directory, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
