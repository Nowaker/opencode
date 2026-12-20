import { expect, test } from "bun:test"
import { Buffer } from "node:buffer"
import { createOpencodeClient } from "@opencode-ai/sdk/v2"
import { readFindHistoryPage } from "../../src/routes/session/find-history"

const sessionID = "ses_find"
const before = { id: "msg_26", time: 100 }
const record = (id: string) => ({
  info: { sessionID, id, role: "user" as const, time: { created: 100 }, agent: "build", model: { providerID: "test", modelID: "test" } },
  parts: [],
})
const records = Array.from({ length: 25 }, (_, index) => record(`msg_${String(index + 1).padStart(2, "0")}`))
const cursor = (id: string) => Buffer.from(JSON.stringify({ id, time: 100 })).toString("base64url")
const next = cursor("msg_01")

function session(reply: (request: Request) => Response | Promise<Response>) {
  return createOpencodeClient({
    baseUrl: "http://history.invalid",
    fetch: Object.assign(async (request: Parameters<typeof fetch>[0]) => {
      if (!(request instanceof Request)) return new Response(null, { status: 400 })
      const url = new URL(request.url)
      if (request.method !== "GET" || url.pathname !== "/session/ses_find/message" ||
        ![before.id, cursor(before.id)].includes(url.searchParams.get("before") ?? "") ||
        url.searchParams.get("limit") !== "25") return new Response(null, { status: 400 })
      return reply(request)
    }, { preconnect: () => {} }),
  }).session
}

test("reads an indexed before page and keeps the cursor for the oldest row, even at equal timestamps", async () => {
  const client = session(() => Response.json(records, { headers: { "X-Next-Cursor": next, "X-Total-Count": "30" } }))
  expect(await readFindHistoryPage({ session: client, sessionID, before: cursor(before.id), signal: new AbortController().signal }))
    .toEqual({ type: "page", records, next, total: 30 })
})

test("decodes the final history page's optional wire nulls without dropping its committed text", async () => {
  const first = record("msg_01")
  const part = { id: "prt_01", sessionID, messageID: first.info.id, type: "text" as const, text: "committed" }
  const client = session(() => Response.json([{
    info: { ...first.info, promptOrigin: null, system: null }, parts: [{ ...part, time: null, synthetic: null }],
  }], { headers: { "X-Total-Count": "2" } }))
  expect(await readFindHistoryPage({ session: client, sessionID, before, signal: new AbortController().signal }))
    .toEqual({ type: "page", records: [{ info: first.info, parts: [part] }], next: null, total: 2 })
})

test.each([
  { name: "empty final page", body: [], headers: { "X-Total-Count": "26" }, expected: { type: "page", records: [], next: null, total: 26 } },
  { name: "full final page", body: records, headers: { "X-Total-Count": "26" }, expected: { type: "page", records, next: null, total: 26 } },
  { name: "missing paging metadata", body: [], headers: {}, expected: { type: "failed", reason: "incomplete" } },
  { name: "next link without cursor", body: records, headers: { "X-Total-Count": "30", Link: "</next>; rel=next" }, expected: { type: "failed", reason: "incomplete" } },
  { name: "cursor repeats the incoming boundary", body: records, headers: { "X-Next-Cursor": cursor(before.id) }, expected: { type: "failed", reason: "invalid-page" } },
  { name: "cursor skips the oldest row", body: records, headers: { "X-Next-Cursor": cursor("msg_02") }, expected: { type: "failed", reason: "invalid-page" } },
  { name: "body repeats the incoming boundary without a continuation", body: [record(before.id)], headers: { "X-Total-Count": "26" }, expected: { type: "failed", reason: "invalid-page" } },
])("distinguishes $name from exhaustion", async ({ body, headers, expected }) => {
  const client = session(() => Response.json(body, { headers: new Headers(Object.entries(headers).filter((item): item is [string, string] => typeof item[1] === "string")) }))
  expect(await readFindHistoryPage({ session: client, sessionID, before, signal: new AbortController().signal })).toEqual(expected)
})

test.each([
  { type: "cancelled" },
  { type: "failed", reason: "timeout" },
])("settles as $type before an abort-ignoring transport sends its stale page", async (expected) => {
  const sent = Promise.withResolvers<Request>()
  const wire = Promise.withResolvers<Response>()
  const client = session((request) => {
    sent.resolve(request)
    return wire.promise
  })
  const controller = new AbortController()
  const result = readFindHistoryPage({ session: client, sessionID, before, signal: controller.signal,
    timeoutMs: expected.type === "failed" ? 10 : undefined })
  const request = await sent.promise
  if (expected.type === "cancelled") controller.abort()
  try {
    expect(await result).toEqual(expected)
    expect(request.signal.aborted).toBe(true)
  } finally {
    wire.resolve(Response.json([], { headers: { "X-Total-Count": "26" } }))
  }
})
