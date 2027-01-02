import { afterEach, describe, expect, mock } from "bun:test"
import path from "node:path"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Effect, Layer } from "effect"
import { Session as SessionNs } from "@/session/session"
import { disposeAllInstances, TestInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"
import { httpApiLayer, requestInDirectory } from "./httpapi-layer"

const it = testEffect(Layer.mergeAll(LayerNode.compile(SessionNs.node), httpApiLayer))

afterEach(async () => {
  mock.restore()
  await disposeAllInstances()
})

describe("session action routes", () => {
  it.instance(
    "session routes expose metadata on create, update, get, and fork",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const headers = { "Content-Type": "application/json" }

        const created = yield* requestInDirectory("/session", test.directory, {
          method: "POST",
          headers,
          body: JSON.stringify({
            title: "meta-session",
            metadata: { source: "sdk", trace: { id: "abc" } },
          }),
        })
        expect(created.status).toBe(200)

        const session = (yield* created.json) as SessionNs.Info
        expect(session.metadata).toEqual({ source: "sdk", trace: { id: "abc" } })

        const updated = yield* requestInDirectory(`/session/${session.id}`, test.directory, {
          method: "PATCH",
          headers,
          body: JSON.stringify({ metadata: { source: "sdk", trace: { id: "def" }, tags: ["one"] } }),
        })
        expect(updated.status).toBe(200)

        const next = (yield* updated.json) as SessionNs.Info
        expect(next.metadata).toEqual({ source: "sdk", trace: { id: "def" }, tags: ["one"] })

        const fetched = yield* requestInDirectory(`/session/${session.id}`, test.directory)
        expect(fetched.status).toBe(200)
        expect(((yield* fetched.json) as SessionNs.Info).metadata).toEqual(next.metadata)

        const forked = yield* requestInDirectory(`/session/${session.id}/fork`, test.directory, {
          method: "POST",
          headers,
          body: JSON.stringify({}),
        })
        expect(forked.status).toBe(200)

        const fork = (yield* forked.json) as SessionNs.Info
        expect(fork.metadata).toEqual({
          ...next.metadata,
          vibeterm: {
            lineage: { sessionId: fork.id, kind: "native-fork", originalObjectId: session.id },
            copyRequest: { sessionId: fork.id, route: "http" },
          },
        })

        for (const route of ["", "x".repeat(129), 7]) {
          const refused = yield* requestInDirectory(`/session/${session.id}/fork`, test.directory, {
            method: "POST",
            headers,
            body: JSON.stringify({ route }),
          })
          expect(refused.status).toBe(400)
        }

        const reset = yield* requestInDirectory(`/session/${session.id}`, test.directory, {
          method: "PATCH",
          headers,
          body: JSON.stringify({ metadata: {} }),
        })
        expect(reset.status).toBe(200)
        expect(((yield* reset.json) as SessionNs.Info).metadata).toEqual({})

        yield* SessionNs.Service.use((svc) => svc.remove(fork.id).pipe(Effect.ignore))
        yield* SessionNs.Service.use((svc) => svc.remove(session.id).pipe(Effect.ignore))
      }),
    { git: true },
  )

  it.instance(
    "abort route returns success",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const session = yield* Effect.acquireRelease(SessionNs.use.create({}), (created) =>
          SessionNs.use.remove(created.id).pipe(Effect.ignore),
        )

        const res = yield* requestInDirectory(`/session/${session.id}/abort`, test.directory, { method: "POST" })

        expect(res.status).toBe(200)
        expect(yield* res.json).toBe(true)
      }),
    { git: true },
  )

  it.instance(
    "an abort that names requests ends the ones that come after it, and no other",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const session = yield* Effect.acquireRelease(SessionNs.use.create({}), (created) =>
          SessionNs.use.remove(created.id).pipe(Effect.ignore),
        )
        const post = (route: string, body: unknown, request?: string) =>
          requestInDirectory(`/session/${session.id}/${route}`, test.directory, {
            method: "POST",
            headers: { "Content-Type": "application/json", ...(request && { "x-opencode-request-id": request }) },
            body: JSON.stringify(body),
          })
        const shell = (name: string) =>
          post("shell", { agent: "build", model: { providerID: "test", modelID: "model" }, command: `touch ${name}` }, name)

        const stopped = yield* post("abort?endsTurn=true&onlyRequests=true&requests=first,compact", {})
        expect(yield* stopped.json).toBe(true)
        expect((yield* shell("first")).status).toBe(200)
        expect((yield* shell("second")).status).toBe(200)
        expect((yield* post("summarize", { providerID: "test", modelID: "model" }, "compact")).status).toBe(200)

        const ran = ["first", "second"].map((name) => Bun.file(path.join(test.directory, name)).exists())
        expect(yield* Effect.promise(() => Promise.all(ran))).toEqual([false, true])
        const stored = yield* SessionNs.use.messages({ sessionID: session.id })
        expect(stored.flatMap(({ parts }) => parts).filter((part) => part.type === "compaction")).toEqual([])
      }),
    { git: true },
  )

  it.instance(
    "an abort says when it kept what rests in a pause",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const session = yield* Effect.acquireRelease(SessionNs.use.create({}), (created) =>
          SessionNs.use.remove(created.id).pipe(Effect.ignore),
        )
        const kept = (query: string) =>
          requestInDirectory(`/session/${session.id}/abort?endsTurn=true${query}`, test.directory, { method: "POST" }).pipe(
            Effect.map((response) => response.headers["x-opencode-paused-turn"]),
          )
        expect(yield* kept("&keepsPausedTurn=true")).toBeUndefined()
        yield* requestInDirectory(`/session/${session.id}/pause`, test.directory, { method: "POST" })
        expect(yield* kept("&keepsPausedTurn=true")).toBe("kept")
        expect(yield* kept("")).toBeUndefined()
      }),
    { git: true },
  )

  it.instance(
    "experimental background route is a no-op without synchronous subagents",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const session = yield* Effect.acquireRelease(SessionNs.use.create({}), (created) =>
          SessionNs.use.remove(created.id).pipe(Effect.ignore),
        )

        const res = yield* requestInDirectory(`/experimental/session/${session.id}/background`, test.directory, {
          method: "POST",
        })

        expect(res.status).toBe(200)
        expect(yield* res.json).toBe(false)
      }),
    { git: true },
  )
})
