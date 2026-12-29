import { expect } from "bun:test"
import { auth } from "@modelcontextprotocol/sdk/client/auth.js"
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Effect } from "effect"
import { McpAuth } from "../../src/mcp/auth"
import { McpOAuthPendingProvider, McpOAuthProvider } from "../../src/mcp/oauth-provider"
import { testEffect } from "../lib/effect"

const it = testEffect(LayerNode.compile(LayerNode.group([McpAuth.node])))
const mcpUrl = "https://context.example/mcp"
const sseUrl = "https://context.example/sse"

for (const mode of ["direct", "pending"] as const) {
  it.live(`${mode} OAuth credentials retain their issuer after storage`, () =>
    Effect.gen(function* () {
      const store = yield* McpAuth.Service
      const name = crypto.randomUUID()
      const callbacks = { onRedirect: () => {} }
      const pending = mode === "pending" ? new McpOAuthPendingProvider(name, mcpUrl, {}, callbacks, store) : undefined
      const writer = pending ?? new McpOAuthProvider(name, mcpUrl, {}, callbacks, store)
      const issuer = "https://login.example/tenant"

      yield* Effect.promise(() =>
        writer.saveClientInformation({ client_id: "registered-client", redirect_uris: [writer.redirectUrl], issuer }),
      )
      yield* Effect.promise(() =>
        writer.saveTokens({ access_token: "access", refresh_token: "refresh", token_type: "Bearer", issuer }),
      )
      if (pending) yield* Effect.promise(() => pending.commit())

      const reader = new McpOAuthProvider(name, mcpUrl, {}, callbacks, store)
      expect(yield* Effect.promise(() => reader.clientInformation())).toMatchObject({
        client_id: "registered-client",
        issuer,
      })
      expect(yield* Effect.promise(() => reader.tokens())).toMatchObject({ access_token: "access", issuer })
    }),
  )
}

// Refresh tokens are bound to the client they were issued to and are single-use, as on oauth-dh-ldap.
function endpoint() {
  const grants = new Map<string, string>()
  const refreshes: { refreshToken: string; clientId: string; granted: boolean }[] = []
  let registered = 0
  const fetchFn: FetchLike = async (input, init) => {
    const request = new Request(input, init)
    const url = new URL(request.url)
    if (url.pathname.includes("oauth-protected-resource"))
      return Response.json({ resource: `${url.origin}/`, authorization_servers: [url.origin] })
    if (url.pathname.includes("oauth-authorization-server"))
      return Response.json({
        issuer: url.origin,
        authorization_endpoint: new URL("/authorize", url).href,
        token_endpoint: new URL("/token", url).href,
        registration_endpoint: new URL("/register", url).href,
        response_types_supported: ["code"],
        code_challenge_methods_supported: ["S256"],
      })
    if (url.pathname === "/register")
      return Response.json(
        { client_id: `registered-${++registered}`, redirect_uris: ["http://127.0.0.1:19876/mcp/oauth/callback"] },
        { status: 201 },
      )
    if (url.pathname !== "/token") throw new Error(`Unexpected synthetic request: ${url}`)
    const body = new URLSearchParams(await request.text())
    const refreshToken = body.get("refresh_token") ?? ""
    const clientId = body.get("client_id") ?? ""
    const granted = grants.get(refreshToken) === clientId
    grants.delete(refreshToken)
    refreshes.push({ refreshToken, clientId, granted })
    if (!granted) return Response.json({ error: "invalid_grant" }, { status: 400 })
    const next = refreshes.filter((refresh) => refresh.granted).length + 1
    grants.set(`refresh-${next}`, clientId)
    return Response.json({
      access_token: `access-${next}`,
      refresh_token: `refresh-${next}`,
      token_type: "Bearer",
      expires_in: 3600,
    })
  }
  return { grants, refreshes, fetchFn }
}

function signedIn(store: McpAuth.Interface, name: string, clientId: string) {
  return store.set(
    name,
    { tokens: { accessToken: "access-1", refreshToken: "refresh-1" }, clientInfo: { clientId } },
    mcpUrl,
  )
}

it.live("a connect configured with another URL leaves the stored sign-in alone", () =>
  Effect.gen(function* () {
    const store = yield* McpAuth.Service
    const name = crypto.randomUUID()
    const http = endpoint()
    yield* signedIn(store, name, "client-mcp")
    http.grants.set("refresh-1", "client-mcp")
    const stale = new McpOAuthProvider(name, sseUrl, {}, { onRedirect: () => {} }, store)

    expect(yield* Effect.promise(() => auth(stale, { serverUrl: sseUrl, fetchFn: http.fetchFn }))).toBe("REDIRECT")

    const entry = yield* store.get(name)
    expect(entry?.serverUrl).toBe(mcpUrl)
    expect(entry?.tokens?.accessToken).toBe("access-1")
    expect(entry?.clientInfo?.clientId).toBe("client-mcp")
    expect(http.refreshes).toEqual([])
  }),
)

it.live("the process that loses a refresh race keeps the winner's tokens", () =>
  Effect.gen(function* () {
    const store = yield* McpAuth.Service
    const name = crypto.randomUUID()
    const http = endpoint()
    yield* signedIn(store, name, "client-1")
    http.grants.set("refresh-1", "client-1")
    const held: PromiseWithResolvers<void>[] = []
    const bothHeld = Promise.withResolvers<void>()
    const fetchFn: FetchLike = async (input, init) => {
      if (new URL(String(input)).pathname !== "/token" || held.length === 2) return http.fetchFn(input, init)
      const turn = Promise.withResolvers<void>()
      held.push(turn)
      if (held.length === 2) bothHeld.resolve()
      await turn.promise
      return http.fetchFn(input, init)
    }
    const connects = [0, 1].map(() =>
      auth(new McpOAuthProvider(name, mcpUrl, {}, { onRedirect: () => {} }, store), { serverUrl: mcpUrl, fetchFn }),
    )

    const outcomes = yield* Effect.promise(async () => {
      await bothHeld.promise
      held[0].resolve()
      await Promise.race(connects)
      held[1].resolve()
      return Promise.all(connects)
    })

    expect(outcomes).toEqual(["AUTHORIZED", "AUTHORIZED"])
    expect(http.refreshes).toEqual([
      { refreshToken: "refresh-1", clientId: "client-1", granted: true },
      { refreshToken: "refresh-1", clientId: "client-1", granted: false },
      { refreshToken: "refresh-2", clientId: "client-1", granted: true },
    ])
    expect((yield* store.get(name))?.tokens?.accessToken).toBe("access-3")
  }),
)

it.live("invalidation removes only the credentials the provider used", () =>
  Effect.gen(function* () {
    const store = yield* McpAuth.Service
    const name = crypto.randomUUID()
    yield* signedIn(store, name, "client-1")
    const provider = new McpOAuthProvider(name, mcpUrl, {}, { onRedirect: () => {} }, store)
    yield* Effect.promise(() => provider.clientInformation())
    yield* Effect.promise(() => provider.tokens())
    yield* store.updateTokens(name, { accessToken: "access-2", refreshToken: "refresh-2" }, mcpUrl)

    yield* Effect.promise(() => provider.invalidateCredentials("tokens"))
    yield* Effect.promise(() => provider.invalidateCredentials("all"))
    expect((yield* store.get(name))?.tokens?.accessToken).toBe("access-2")

    yield* Effect.promise(() => provider.tokens())
    yield* Effect.promise(() => provider.invalidateCredentials("tokens"))
    const entry = yield* store.get(name)
    expect(entry?.tokens).toBeUndefined()
    expect(entry?.clientInfo?.clientId).toBe("client-1")
  }),
)

it.live("a registration for another URL replaces only an unsigned registration and keeps the pending state", () =>
  Effect.gen(function* () {
    const store = yield* McpAuth.Service
    const name = crypto.randomUUID()
    yield* store.updateClientInfo(name, { clientId: "client-sse" }, sseUrl)
    yield* store.updateOAuthState(name, "pending-state")

    yield* store.updateClientInfo(name, { clientId: "client-mcp" }, mcpUrl)

    expect(yield* store.get(name)).toEqual({
      oauthState: "pending-state",
      clientInfo: { clientId: "client-mcp" },
      serverUrl: mcpUrl,
    })
  }),
)
