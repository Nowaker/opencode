import { describe, expect, test } from "bun:test"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { MeridianRouting } from "../../src/provider/meridian-routing"
import { MeridianTiming } from "../../src/provider/meridian-timing"

describe("MeridianTiming.parse", () => {
  test("keeps summable stages in order, info apart, and ignores the rest", () => {
    expect(MeridianTiming.parse(
      'meridian.admit;dur=1.5, meridian.lock.session ; dur=20,meridian-info.total;dur=30;desc="all, of; it",' +
        ' meridian-info.attempts;desc="2", other;dur=4, meridian.park, meridian.retry;dur=-1, meridian.queue;dur=x',
    )).toEqual({
      stages: [{ name: "meridian.admit", ms: 1.5 }, { name: "meridian.lock.session", ms: 20 }],
      info: [{ name: "meridian-info.total", ms: 30, desc: "all, of; it" }, { name: "meridian-info.attempts", desc: "2" }],
      ignored: ["other;dur=4", "meridian.park", "meridian.retry;dur=-1", "meridian.queue;dur=x"],
    })
  })

  test("an absent or empty header has no entries", () => {
    expect(MeridianTiming.parse(null)).toEqual({ stages: [], info: [], ignored: [] })
    expect(MeridianTiming.parse(" , ")).toEqual({ stages: [], info: [], ignored: [] })
  })
})

describe("x-request-id on the Meridian transport", () => {
  const endpoint = "http://127.0.0.1:3457/v1/messages"
  const transport = MeridianRouting.transportFor({ claudeInferenceURL: endpoint }, {
    providerID: ProviderV2.ID.make("anthropic-meridian"),
    api: { id: "claude-opus-5-5", npm: "@ai-sdk/anthropic", url: "" },
    variants: { high: { effort: "high" } },
  })
  if (!transport) throw new Error("Expected a transport")
  const send = (headers: Record<string, string>) => {
    const seen: Headers[] = []
    const fetch = MeridianRouting.wrapFetch(async (_input, init) => {
      seen.push(new Headers(init?.headers))
      return new Response(null, { status: 200 })
    }, transport)
    return fetch(endpoint, { method: "POST", headers, body: JSON.stringify({ model: "claude-opus-5-5" }) }).then(() => seen[0])
  }

  test("a pinned request gets an id but still no refusal marker", async () => {
    const headers = await send({ "x-meridian-profile": "work" })
    expect(headers.get("x-request-id")).toMatch(/^[\da-f-]{36}$/)
    expect(headers.get("x-meridian-route-refusal")).toBeNull()
  })

  test("the caller's id is sent as it is, and an unpinned Claude request keeps its refusal marker", async () => {
    const headers = await send({ "x-request-id": "caller-1" })
    expect(headers.get("x-request-id")).toBe("caller-1")
    expect(headers.get("x-meridian-route-refusal")).toBe("1")
  })
})

describe("MeridianTiming.observe", () => {
  test("tells only the watching attempt when its request leaves and its headers arrive", async () => {
    const seen: string[] = []
    const stop = MeridianTiming.watch("attempt-1", {
      sent: () => seen.push("sent"),
      received: (response) => seen.push(`received ${response.headers.get("server-timing")}`),
      comment: () => seen.push("comment"),
    })
    const fetch = MeridianTiming.observe(async () => {
      seen.push("fetch")
      return new Response(null, { headers: { "server-timing": "meridian.admit;dur=1" } })
    })
    await fetch("http://127.0.0.1:1/v1/messages", { method: "POST", headers: { "x-request-id": "attempt-1" } })
    await fetch("http://127.0.0.1:1/v1/messages", { method: "POST", headers: { "x-request-id": "attempt-2" } })
    stop()
    await fetch("http://127.0.0.1:1/v1/messages", { method: "POST", headers: { "x-request-id": "attempt-1" } })
    expect(seen).toEqual(["sent", "fetch", "received meridian.admit;dur=1", "fetch", "fetch"])
  })
})

describe("Server-Timing comments in an event stream", () => {
  test("are read as the body passes, which reaches the caller byte for byte", async () => {
    const body = [
      ": keepalive\r\n\r\n",
      ": meridian-server-timing meridian.queue;dur=2;desc=sdk, meridian.lock.transcript;dur=3,",
      ' meridian-info.flush;desc="message-start"\n\n',
      'event: message_start\ndata: {"type":"message_start"}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"text":"hi"}}\n\n',
      ": meridian-server-timing meridian.late;dur=1\n\n",
    ]
    const bytes = new TextEncoder().encode(body.join(""))
    const timings: MeridianTiming.Timing[] = []
    const stop = MeridianTiming.watch("stream-1", { sent: () => {}, received: () => {}, comment: (timing) => timings.push(timing) })
    // Split mid-line and mid-character so the scanner has to join chunks.
    const fetch = MeridianTiming.observe(async () => new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        for (let at = 0; at < bytes.length; at += 7) controller.enqueue(bytes.slice(at, at + 7))
        controller.close()
      },
    }), { headers: { "content-type": "text/event-stream" } }))
    const response = await fetch("http://127.0.0.1:1/v1/messages", { method: "POST", headers: { "x-request-id": "stream-1" } })
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes)
    stop()
    expect(timings).toEqual([{
      stages: [{ name: "meridian.queue", ms: 2 }, { name: "meridian.lock.transcript", ms: 3 }],
      info: [{ name: "meridian-info.flush", desc: "message-start" }],
      ignored: [],
    }])
  })
})
