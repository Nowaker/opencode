import { expect } from "bun:test"
import { Effect, Schema } from "effect"
import path from "node:path"
import type { rpc } from "@/cli/tui/worker"
import { Server } from "@/server/server"
import { NextTurn } from "@/session/next-turn"
import { SessionID } from "@/session/schema"
import { Session } from "@/session/session"
import { Rpc } from "@/util/rpc"
import { tmpdir } from "../fixture/fixture"
import { it } from "../lib/effect"

const nextTurn = (id: SessionID) => `/session/${id}/next-turn`
const sandbox = () => tmpdir({
  git: true,
  config: { formatter: false, lsp: false, agent: { planner: { name: "Planner - Long Name", mode: "primary", prompt: "Plan." } } },
})
const readState = Schema.decodeUnknownSync(NextTurn.State)

function json(method: "POST" | "PUT" | "PATCH", body: object): RequestInit {
  return { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) }
}

const nativeWorker = Effect.fnUntraced(function* () {
  const tmp = yield* Effect.acquireRelease(Effect.promise(sandbox), (dir) =>
    Effect.promise(() => dir[Symbol.asyncDispose]()),
  )
  const worker = yield* Effect.acquireRelease(
    Effect.sync(() => new Worker(new URL("../../src/cli/tui/worker.ts", import.meta.url), {
      env: { ...process.env, OPENCODE_DB: path.join(tmp.path, "sessions.db") },
    })),
    (worker) => Effect.sync(() => worker.terminate()),
  )
  const rpcClient = Rpc.client<typeof rpc>(worker)
  const baseUrl = yield* Effect.promise(async () =>
    (await rpcClient.call("server", { hostname: "127.0.0.1", port: 0 })).url,
  )
  const request = (pathname: string, init?: RequestInit) => Effect.promise((signal) => {
    const headers = new Headers(init?.headers)
    headers.set("x-opencode-directory", tmp.path)
    return fetch(new URL(pathname, baseUrl), { ...init, headers, signal, redirect: "error" })
  })
  const body = (response: Response) => Effect.promise((): Promise<unknown> => response.json())
  const create = Effect.fnUntraced(function* () {
    const response = yield* request("/session", json("POST", {}))
    return Schema.decodeUnknownSync(Session.Info)(yield* body(response))
  })
  const bind = (id: SessionID) => Effect.promise(() => rpcClient.call("bindAutoSwitchOwner", { sessionID: id }))
  return { request, body, create, bind }
})

it.live("serves the next-turn override to the session's owner only, behind epoch and revision", () =>
  Effect.gen(function* () {
    const spec = yield* Effect.promise(Server.openapi)
    const route = spec.paths["/session/{sessionID}/next-turn"]
    expect(route?.get?.responses["200"]).toBeDefined()
    expect(route?.put?.requestBody?.required).toBe(true)

    const worker = yield* nativeWorker()
    expect(yield* worker.body(yield* worker.request("/global/health"))).toMatchObject({ nextTurnProfile: 1 })
    const root = yield* worker.create()
    const unowned = yield* worker.request(nextTurn(root.id))
    expect(unowned.status).toBe(503)
    expect(yield* worker.body(unowned)).toEqual({ version: 1, kind: "unsupported", sessionID: root.id, reason: "owner-unavailable" })
    expect(yield* worker.bind(root.id)).toBe(true)
    expect((yield* worker.request(nextTurn(SessionID.descending()))).status).toBe(404)

    const empty = readState(yield* worker.body(yield* worker.request(nextTurn(root.id))))
    expect(empty).toMatchObject({ version: 1, kind: "ready", sessionID: root.id, revision: "0", pending: null })
    const replaces = { ifOwnerEpoch: empty.ownerEpoch, ifRevision: empty.revision }
    for (const value of [{}, { agent: "no-such-agent" }, { agent: "explore" }]) {
      expect((yield* worker.request(nextTurn(root.id), json("PUT", { ...replaces, value }))).status).toBe(400)
    }

    const set = yield* worker.request(nextTurn(root.id), json("PUT", { ...replaces, value: { agent: "plan" } }))
    expect(set.status).toBe(200)
    const pending = readState(yield* worker.body(set))
    expect(pending).toMatchObject({ revision: "1", pending: { profile: { agent: "plan" } } })
    expect(readState(yield* worker.body(yield* worker.request(nextTurn(root.id))))).toEqual(pending)

    const stale = yield* worker.request(nextTurn(root.id), json("PUT", { ...replaces, value: null }))
    expect(stale.status).toBe(409)
    expect(yield* worker.body(stale)).toEqual({ error: "stale_revision", state: pending })
    const moved = yield* worker.request(nextTurn(root.id), json("PUT", { ifOwnerEpoch: "other", ifRevision: "1", value: null }))
    expect(moved.status).toBe(409)
    expect(yield* worker.body(moved)).toEqual({ error: "owner_changed", state: pending })

    const forged = yield* worker.request(`/session/${root.id}`, json("PATCH", {
      metadata: { vibeterm: { nextTurn: { sessionId: root.id, revision: 7, pending: null } } },
    }))
    expect(forged.status).toBe(200)
    expect(readState(yield* worker.body(yield* worker.request(nextTurn(root.id))))).toEqual(pending)

    // An agent asked for by its config key is stored under the name it runs as.
    const keyed = yield* worker.request(nextTurn(root.id), json("PUT", { ...replaces, ifRevision: "1", value: { agent: "planner" } }))
    expect(readState(yield* worker.body(keyed))).toMatchObject({ revision: "2", pending: { profile: { agent: "Planner - Long Name" } } })

    const cleared = yield* worker.request(nextTurn(root.id), json("PUT", { ...replaces, ifRevision: "2", value: null }))
    expect(readState(yield* worker.body(cleared))).toMatchObject({ revision: "3", pending: null })
  }),
  25_000,
)
