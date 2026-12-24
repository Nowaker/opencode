import { describe, expect, test } from "bun:test"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { Effect } from "effect"
import { MeridianRouting } from "../../src/provider/meridian-routing"
import { createProviderFixture } from "../fixture/phase2-provider-fixture"
import { it } from "../lib/effect"

const trust = {
  claudeInferenceURL: "http://127.0.0.1:3457/v1/messages",
  chatgptAvailabilityURL: "http://127.0.0.1:3458/profiles/route-availability",
  availabilityTimeoutMs: 60_000,
}

function model(providerID: string, npm: string, url = "") {
  return {
    providerID: ProviderV2.ID.make(providerID),
    api: { id: "claude-opus-5-5", npm, url },
    variants: { high: { effort: "high" } },
  }
}

describe("MeridianRouting.routeProvider", () => {
  test("Vibeterm's restricted Claude provider routes like anthropic, so a spent route can auto-switch", () => {
    expect(MeridianRouting.routeProvider("anthropic-restricted")).toBe("claude")
    const transport = MeridianRouting.transportFor(trust, model("anthropic-restricted", "@ai-sdk/anthropic"))
    expect(transport?.type).toBe("claude")
    expect(transport?.wireModel).toBe("claude-opus-5-5")
  })

  test("anthropic-cybersec stays off the auto-switch routes: security work is never moved to GPT", () => {
    expect(MeridianRouting.routeProvider("anthropic-cybersec")).toBeUndefined()
  })
})

describe("managed proxy route binding", () => {
  const origin = "http://meridian-proxy.localhost:3450"
  const claude = model("anthropic", "@ai-sdk/anthropic", origin)
  const gpt = model("openai", "@ai-sdk/openai", `${origin}/v1`)
  const managed = { version: 1, origin, inferencePaths: { anthropic: "/messages", openai: "/v1/responses" } } as const

  test.each([
    "http://other.localhost:3450", "http://meridian-proxy.localhost",
    "http://meridian-proxy.localhost:03450", `${origin}/`, `${origin}?`, `${origin}#`,
    "http://user@meridian-proxy.localhost:3450", "http://MERIDIAN-PROXY.localhost:3450",
  ])("rejects a non-exact origin %s", (origin) => {
    expect(MeridianRouting.transportFor({ dataProxy: { ...managed, origin } }, claude)).toBeUndefined()
  })

  test("requires a binding for the exact provider ID and family", () => {
    expect(MeridianRouting.transportFor({}, claude)).toBeUndefined()
    expect(MeridianRouting.transportFor({ dataProxy: managed }, claude, undefined, `${origin}/different-mount`)).toBeUndefined()
    expect(MeridianRouting.transportFor({ dataProxy: managed }, model("anthropic-meridian", "@ai-sdk/anthropic"))).toBeUndefined()
    expect(MeridianRouting.transportFor({ dataProxy: { ...managed, inferencePaths: { anthropic: "/v1/responses" } } }, claude)).toBeUndefined()
    expect(MeridianRouting.transportFor({ dataProxy: { ...managed, inferencePaths: { openai: "/messages" } } }, gpt)).toBeUndefined()
  })

  test("explicit endpoint overrides win separately for each family", () => {
    const resolved = { ...trust, dataProxy: managed }
    expect(MeridianRouting.transportFor(resolved, claude)?.endpoint.href).toBe(trust.claudeInferenceURL)
    expect(MeridianRouting.transportFor(resolved, gpt, undefined, "http://127.0.0.1:3458/v1")?.endpoint.href).toBe("http://127.0.0.1:3458/v1/responses")
  })

  test.each([
    { url: `${origin}/v1/messages` },
    { url: "http://meridian-proxy.localhost:3451/messages" },
    { url: `${origin}/messages`, proxy: "http://127.0.0.1:1" },
  ])(
    "blocks an unmatched or opaque managed wire route before dispatch: %j",
    async ({ url, proxy }) => {
      const transport = MeridianRouting.transportFor({ dataProxy: managed }, claude, {
        effort: "high", singleDispatch: true, dispatch: (send) => send(),
      })
      if (!transport) throw new Error("Expected bound transport")
      expect(transport.endpoint.href).toBe(`${origin}/messages`)
      const send = MeridianRouting.wrapFetch(async () => new Response(null, { status: 200 }), transport)
      const init = { method: "POST", proxy, body: JSON.stringify({ model: claude.api.id, output_config: { effort: "high" } }) }
      await expect(send(url, init)).rejects.toBeInstanceOf(MeridianRouting.DispatchBlocked)
    },
  )
})

test.each([true, false])("only attests a tier-empty wire response with the local marker: %s", async (marked) => {
  const origin = "http://meridian-proxy.localhost:3450"
  const mount = `${origin}/loaner-tiers/v1/v1`
  const endpoint = `${mount}/messages`
  const tierModel = model("anthropic-prioritized", "@ai-sdk/anthropic", mount)
  const transport = MeridianRouting.transportFor({ claudeBaseURL: `${origin}/v1`, dataProxy: { version: 1, origin, inferencePaths: {} } }, tierModel)
  if (!transport) throw new Error("Expected trusted exact-tier transport")
  const response = Response.json({ error: { code: "loaner_tier_unavailable", reason: "tier_empty", message: "Tier empty" } }, {
    status: 503,
    headers: marked ? { "x-meridian-loaner-tier-refusal": "tier_empty" } : {},
  })
  Object.defineProperty(response, "url", { value: endpoint })
  const send = MeridianRouting.wrapFetch(async () => response, transport)
  const result = send(endpoint, {
    method: "POST",
    headers: { "x-meridian-loaner-tier": "prioritized" },
    body: JSON.stringify({ model: tierModel.api.id, output_config: { effort: "high" } }),
  })
  if (marked) await expect(result).rejects.toMatchObject({ statusCode: 503, isRetryable: false })
  else await expect(result).resolves.toBe(response)
})

for (const row of [
  { providerID: "anthropic", provider: "claude", preference: "on", expected: "on" },
  { providerID: "anthropic", provider: "claude", preference: "off", expected: "off" },
  { providerID: "anthropic", provider: "claude", preference: "inherit", expected: undefined },
  { providerID: "anthropic-restricted", provider: "claude", preference: "off", expected: undefined },
  { providerID: "anthropic-meridian", provider: "claude", preference: "on", expected: undefined },
  { providerID: "openai", provider: "chatgpt", preference: "on", expected: undefined },
  { providerID: "openai", provider: "chatgpt", preference: "on", expected: undefined, differentInstance: true },
  { providerID: "anthropic", provider: "claude", preference: "on", expected: "on", differentInstance: true },
] as const) {
  it.live(`availability GET for ${row.providerID} with ${row.preference}: ${"differentInstance" in row ? "refuses a different instance" : `sends preservation ${row.expected ?? "absent"}`}`, () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.acquireRelease(
        Effect.sync(() => createProviderFixture()),
        (server) => Effect.promise(() => server.close()),
      )
      const direct = yield* Effect.acquireRelease(
        Effect.sync(() => createProviderFixture()),
        (server) => Effect.promise(() => server.close()),
      )
      const isClaude = row.provider === "claude"
      const modelID = isClaude ? "claude-opus-5-5" : "gpt-6.2-sol"
      const inference = new URL(isClaude ? "/v1/messages" : "/v1/responses", direct.url)
      const input = {
        provider: row.provider,
        model: {
          providerID: ProviderV2.ID.make(row.providerID),
          api: { id: modelID, npm: isClaude ? "@ai-sdk/anthropic" : "@ai-sdk/openai", url: inference.href },
          variants: { portable: isClaude ? { effort: "high" } : { reasoningEffort: "high" } },
        },
        variant: "portable",
        cybersecPreservation: row.preference,
        configuredBase: new URL("/v1", "differentInstance" in row ? direct.url : fixture.url).href,
      }

      const availability = yield* MeridianRouting.probe(input).pipe(
        Effect.provideService(MeridianRouting.Trust, {
          claudeInferenceURL: new URL("/v1/messages", isClaude ? fixture.url : direct.url).href,
          chatgptBaseURL: fixture.url.origin,
          availabilityTimeoutMs: 60_000,
          dataProxy: { version: 1, origin: "http://meridian-proxy.localhost:3450", inferencePaths: { openai: "/v1/responses" } },
          availabilityAPIKey: "fixture-probe-key",
        }),
      )

      expect(availability).toEqual("differentInstance" in row ? undefined : expect.any(Number))
      expect(fixture.unexpected).toEqual([])
      expect([...direct.captured, ...direct.unexpected]).toEqual([])
      expect(fixture.captured.map((request) => ({
        method: request.method,
        path: request.path,
        query: request.query,
        apiKey: request.headers["x-api-key"],
        preservation: request.headers["x-meridian-cybersec-preservation"],
        require: request.headers["x-meridian-require"],
      }))).toEqual("differentInstance" in row ? [] : [{
        method: "GET",
        path: "/profiles/route-availability",
        query: { provider: row.provider, model: modelID, variant: "high" },
        apiKey: "fixture-probe-key",
        preservation: row.expected,
        require: row.providerID === "anthropic-restricted" ? "restricted" : undefined,
      }])
    }),
  )
}
