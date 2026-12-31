import { describe, expect } from "bun:test"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Effect } from "effect"
import { Config } from "@/config/config"
import { MCP } from "../../src/mcp/index"
import { TestConfig } from "../fixture/config"
import { testEffect } from "../lib/effect"

const resolved = "Bearer resolved-fixture-value"
const redacted = "MCP connection failed for a server using a config secret"

// The server echoes the resolved header in its error body, so an unredacted failure can carry it.
const rejecting = Effect.acquireRelease(
  Effect.sync(() =>
    Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) => new Response(`rejected ${request.headers.get("authorization")}`, { status: 500 }),
    }),
  ),
  (server) => Effect.promise(() => server.stop(true)),
)

const target = { url: "" }

const mcpWith = (sensitive: boolean) =>
  testEffect(
    LayerNode.compile(MCP.node, [
      [
        Config.node,
        TestConfig.layer({
          get: () =>
            Effect.sync(() => ({
              mcp: {
                echo: {
                  type: "remote" as const,
                  url: target.url,
                  oauth: false as const,
                  headers: { Authorization: resolved },
                },
              },
            })),
          mcpHasSecret: () => Effect.succeed(sensitive),
        }),
      ],
    ]),
  )

const echoStatus = Effect.gen(function* () {
  const server = yield* rejecting
  target.url = server.url.toString()
  const mcp = yield* MCP.Service
  return (yield* mcp.status()).echo
})

describe("mcp secret redaction", () => {
  mcpWith(true).instance("replaces the failure of a server using a config secret with a fixed reason", () =>
    Effect.gen(function* () {
      const status = yield* echoStatus
      expect(status).toEqual({ status: "failed", error: redacted })
      expect(JSON.stringify(status)).not.toContain("resolved-fixture-value")
    }),
  )

  mcpWith(false).instance("keeps the transport failure of a server without config secrets", () =>
    Effect.gen(function* () {
      const status = yield* echoStatus
      expect(status).toMatchObject({ status: "failed" })
      expect(status).not.toEqual({ status: "failed", error: redacted })
    }),
  )
})
