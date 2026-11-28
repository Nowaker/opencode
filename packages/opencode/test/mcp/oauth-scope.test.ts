import { expect } from "bun:test"
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js"
import { StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Effect } from "effect"
import { MCP } from "../../src/mcp"
import { McpAuth } from "../../src/mcp/auth"
import { oauthMcp } from "../fixture/oauth-mcp"
import { testEffect } from "../lib/effect"

const it = testEffect(LayerNode.compile(LayerNode.group([MCP.node, McpAuth.node])))
const external = { callbackMode: "external", redirectUri: "https://portal.example/api/mcp/oauth/callback" } as const

const challengeFirst = {
  challengeScope: "tools:read tools:write",
  resourceScopes: ["tools:read", "tools:admin"],
} as const
const prmOnly = {
  resourceScopes: ["tools:read", "tools:admin"],
  authorizationServerScopes: ["tools:read", "tools:admin", "offline_access"],
} as const

for (const scenario of [
  {
    name: "uses the configured scope over both the challenge and PRM",
    discovery: challengeFirst,
    oauth: { scope: "tools:read" },
    expectedScope: "tools:read",
  },
  {
    name: "uses the challenge over PRM when no scope is configured",
    discovery: challengeFirst,
    oauth: {},
    expectedScope: "tools:read tools:write",
  },
  {
    name: "uses the configured scope without adding PRM scopes or offline_access",
    discovery: prmOnly,
    oauth: { scope: "tools:read" },
    expectedScope: "tools:read",
  },
  {
    name: "uses PRM with offline_access when neither config nor the challenge sets a scope",
    discovery: prmOnly,
    oauth: {},
    expectedScope: "tools:read tools:admin offline_access",
  },
] as const) {
  it.instance(`initial authorization ${scenario.name}`, () =>
    Effect.gen(function* () {
      const server = yield* oauthMcp(false, [], scenario.discovery)
      const mcp = yield* MCP.Service
      const name = crypto.randomUUID()
      yield* mcp.add(name, { type: "remote", url: server.url, enabled: false, oauth: scenario.oauth })

      const { authorizationUrl } = yield* mcp.startAuth(name, external)
      yield* Effect.promise(() => server.authorize(authorizationUrl))

      expect({
        authorization: server.authorizationScopes,
        registration: server.registrationScopes,
      }).toEqual({
        authorization: [[scenario.expectedScope]],
        registration: [scenario.expectedScope],
      })
    }),
  )
}

for (const scenario of [
  { name: "lowercase scope outside config", parameters: 'scope="tools:read tools:write"', allowed: false },
  { name: "mixed-case scope outside config", parameters: 'Scope="tools:read tools:write"', allowed: false },
  {
    name: "allowed scope with a diagnostic mentioning another scope",
    parameters: 'error_description="Check Scope=tools:write in the docs", scope="tools:read"',
    allowed: true,
  },
]) {
  it.instance(`MCP client handles a scope challenge: ${scenario.name}`, () =>
    Effect.gen(function* () {
      const server = yield* oauthMcp()
      const mcp = yield* MCP.Service
      const name = crypto.randomUUID()
      yield* mcp.add(name, { type: "remote", url: server.url, enabled: false, oauth: { scope: "tools:read" } })
      const start = yield* mcp.startAuth(name, external)
      const callback = yield* Effect.promise(() => server.authorize(start.authorizationUrl))
      expect(yield* mcp.finishAuth(name, callback.code, callback)).toEqual({ status: "connected" })
      const client = (yield* mcp.clients())[name]
      if (!client) throw new Error("Missing connected client")

      server.challengeNextOperation(scenario.parameters)
      const error = yield* Effect.tryPromise({
        try: () => client.listTools(),
        catch: (error) => error,
      }).pipe(Effect.flip)

      expect(server.exchanges).toHaveLength(1)
      if (scenario.allowed) {
        expect(error).toBeInstanceOf(UnauthorizedError)
        return
      }
      expect(error).toBeInstanceOf(StreamableHTTPError)
      expect(error).toMatchObject({
        code: 403,
        message: "Streamable HTTP error: Server requires scopes outside the configured OAuth scope",
      })
    }),
  )
}
