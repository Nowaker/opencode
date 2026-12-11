import { describe, expect, test } from "bun:test"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { Effect } from "effect"
import { MeridianRefusal } from "../../src/provider/meridian-refusal"
import { MeridianRouting } from "../../src/provider/meridian-routing"
import { createProviderFixture } from "../fixture/phase2-provider-fixture"
import { it } from "../lib/effect"

const trust = {
  claudeInferenceURL: "http://127.0.0.1:3457/v1/messages",
  chatgptAvailabilityURL: "http://127.0.0.1:3458/profiles/route-availability",
}

function model(providerID: string, npm: string) {
  return {
    providerID,
    api: { id: "claude-opus-5-5", npm },
    variants: { high: { effort: "high" } },
  } as unknown as Parameters<typeof MeridianRouting.transportFor>[1]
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

const managedAlias = "http://meridian-proxy.localhost:3450/v1"
for (const reply of [
  "503 refusal", "429 refusal", "without proxy witness", "old proxy", "old proxy 429", "nested proxy witness",
  "non-JSON content type", "later dispatch", "pinned request", "wrong port", "wrong host",
] as const) {
  test(`implicit ChatGPT capture is park-only at the managed proxy: ${reply}`, async () => {
    const gpt = {
      providerID: ProviderV2.ID.make("openai"),
      api: { id: "gpt-wire", npm: "@ai-sdk/openai", url: "" },
      variants: {},
    }
    const base = reply === "wrong port" ? managedAlias.replace(":3450", ":3451")
      : reply === "wrong host" ? managedAlias.replace("meridian-proxy.localhost", "other.localhost") : managedAlias
    const endpoint = `${base}/responses`
    const candidate = MeridianRouting.sourceTransportFor(reply === "429 refusal" ? trust : {}, gpt, base)
    if (reply === "wrong port" || reply === "wrong host") {
      expect(candidate).toBeUndefined()
      return
    }
    if (!candidate) throw new Error("Expected the managed Responses route to be captured")
    const send = MeridianRouting.wrapFetch(async (_input, init) => {
      const sent = new Headers(init?.headers)
      expect(sent.get(MeridianRefusal.header)).toBe(reply === "pinned request" ? null : "1")
      const headers = new Headers({ [MeridianRefusal.header]: "1" })
      headers.set("x-meridian-proxy", "outer")
      if (reply !== "without proxy witness") headers.set("x-meridian-proxy-impl", "vibeterm")
      if (reply === "503 refusal" || reply === "429 refusal" || reply === "without proxy witness" ||
        reply === "non-JSON content type" || reply === "later dispatch" || reply === "pinned request")
        headers.set("x-vibeterm-route-refusal-verified", "outer")
      if (reply === "nested proxy witness") headers.set("x-vibeterm-route-refusal-verified", "inner")
      if (reply === "non-JSON content type") headers.set("content-type", "text/plain")
      const quota = reply === "429 refusal" || reply === "old proxy 429"
      const response = Response.json({ error: {
        type: quota ? "rate_limit_error" : "overloaded_error",
        code: quota ? "no_routable_account" : "chatgpt_route_unavailable",
        message: "No pool available",
        request_id: sent.get("x-request-id"),
        route_refusal: {
          version: 1, phase: "before_inference", sent: false, provider: "chatgpt",
          model: "gpt-wire", variant: "medium", reason: quota ? "quota_exhausted" : "pool_unavailable",
        },
      } }, { status: quota ? 429 : 503, headers })
      return Object.defineProperty(response, "url", { value: endpoint })
    }, candidate)
    const init = {
      method: "POST",
      body: JSON.stringify({ model: "gpt-wire", reasoning: { effort: "medium" } }),
      headers: reply === "pinned request" ? { "x-meridian-profile": "pinned" } : undefined,
    }
    if (reply === "later dispatch") {
      const first = await send(endpoint, init).catch((error: unknown) => error)
      expect(MeridianRefusal.chatgptParkOf(first)?.route).toEqual({ endpoint, model: "gpt-wire", effort: "medium" })
    }
    const result = await send(endpoint, init).catch((error: unknown) => error)
    expect(MeridianRouting.refusalOf(result)).toBeUndefined()
    if (reply !== "503 refusal" && reply !== "429 refusal") {
      if (reply === "pinned request") expect(result).toBeInstanceOf(Response)
      else expect(MeridianRefusal.isUnverifiedChatgptRefusal(result)).toBe(true)
      expect(MeridianRefusal.chatgptParkOf(result)).toBeUndefined()
      return
    }
    expect(MeridianRefusal.chatgptParkOf(result)?.route).toEqual({ endpoint, model: "gpt-wire", effort: "medium" })
  })
}

for (const row of [
  { providerID: "anthropic", provider: "claude", preference: "on", expected: "on" },
  { providerID: "anthropic", provider: "claude", preference: "off", expected: "off" },
  { providerID: "anthropic", provider: "claude", preference: "inherit", expected: undefined },
  { providerID: "anthropic-restricted", provider: "claude", preference: "off", expected: undefined },
  { providerID: "anthropic-meridian", provider: "claude", preference: "on", expected: undefined },
  { providerID: "openai", provider: "chatgpt", preference: "on", expected: undefined },
] as const) {
  it.live(`availability GET for ${row.providerID} with ${row.preference} sends preservation ${row.expected ?? "absent"}`, () =>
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
      }

      const availability = yield* MeridianRouting.probe(input).pipe(
        Effect.provideService(MeridianRouting.Trust, {
          claudeInferenceURL: new URL("/v1/messages", fixture.url).href,
          chatgptAvailabilityURL: new URL("/profiles/route-availability", fixture.url).href,
          availabilityAPIKey: "fixture-probe-key",
        }),
      )

      expect(availability).toEqual(expect.any(Number))
      expect(fixture.unexpected).toEqual([])
      expect([...direct.captured, ...direct.unexpected]).toEqual([])
      expect(fixture.captured.map((request) => ({
        method: request.method,
        path: request.path,
        query: request.query,
        apiKey: request.headers["x-api-key"],
        preservation: request.headers["x-meridian-cybersec-preservation"],
      }))).toEqual([{
        method: "GET",
        path: "/profiles/route-availability",
        query: { provider: row.provider, model: modelID, variant: "high" },
        apiKey: "fixture-probe-key",
        preservation: row.expected,
      }])
    }),
  )
}
