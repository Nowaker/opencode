import { expect, test } from "bun:test"
import { Buffer } from "node:buffer"
import { createOpencodeClient } from "@opencode-ai/sdk/v2"
import { scanFindHistoryPage } from "../../src/routes/session/find-history-scan"

const sessionID = "ses_find"
const boundary = (index: number) => ({ id: `msg_${String(index).padStart(2, "0")}`, time: 100 })
const before = boundary(30)
const cursor = (index: number) => Buffer.from(JSON.stringify(boundary(index))).toString("base64url")
const record = (index: number) => ({
  info: {
    id: boundary(index).id,
    sessionID,
    role: "user" as const,
    time: { created: 100 },
    agent: "build",
    model: { providerID: "test", modelID: "test" },
  },
  parts: [],
})
const query = { text: "hit", regex: false, caseSensitive: false, wholeWord: false }
const options = (pages: ReadonlyMap<string, () => Response>) => ({
  session: createOpencodeClient({
    baseUrl: "http://history.invalid",
    fetch: Object.assign(async (request: Parameters<typeof fetch>[0]) => {
      if (!(request instanceof Request)) return new Response(null, { status: 400 })
      const url = new URL(request.url)
      if (request.method !== "GET" || url.pathname !== "/session/ses_find/message" || url.searchParams.get("limit") !== "25")
        return new Response(null, { status: 400 })
      return pages.get(url.searchParams.get("before") ?? "")?.() ?? new Response(null, { status: 400 })
    }, { preconnect: () => {} }),
  }).session,
  sessionID,
  query,
  signal: new AbortController().signal,
})
const hit = (id: string) => ({ complete: true, leaves: [{ id, text: "hit" }] })

test("searches only hidden rows on a page crossing the pinned head, even when more old rows exist", async () => {
  const input = options(new Map([[before.id, () => Response.json(Array.from({ length: 25 }, (_, i) => record(i + 5)), {
    headers: { "X-Total-Count": "30", "X-Next-Cursor": cursor(5) },
  })]]))
  const result = await scanFindHistoryPage({
    ...input,
    gap: { before, pinned: boundary(27), hidden: 2 },
    project: (row) => row.info.id === boundary(28).id ? { complete: true, leaves: [] } : hit(row.info.id),
  })
  expect(result).toEqual({
    kind: "page",
    coverage: { scanned: 2, unsearchable: 1, exhausted: true, next: null },
    hits: [{ match: { id: "msg_29", messageID: "msg_29", messageTime: 100, leafOrdinal: 0, start: 0, end: 3, before }, text: "hit" }],
  })
})

test.each([{ hidden: 2, name: "advertised gap disagrees" }, { name: "gap size is unknown" }])(
  "keeps coverage open when there is no cursor and $name",
  async ({ hidden }) => {
    const input = options(new Map([[before.id, () => Response.json([record(29)], { headers: { "X-Total-Count": "30" } })]]))
    const result = await scanFindHistoryPage({ ...input, gap: { before, hidden }, project: (row) => hit(row.info.id) })
    expect(result).toEqual({ kind: "incomplete", reason: "coverage", coverage: { scanned: 0, unsearchable: 0, exhausted: false, next: before } })
  },
)

test("discards a cancelled projection and retries the same unswept cursor", async () => {
  const input = options(new Map([
    [before.id, () => Response.json(Array.from({ length: 25 }, (_, i) => record(i + 5)), {
      headers: { "X-Total-Count": "30", "X-Next-Cursor": cursor(5) },
    })],
    [cursor(5), () => Response.json([record(4)], { headers: { "X-Total-Count": "30" } })],
  ]))
  const gap = { before, hidden: 26 }
  const first = await scanFindHistoryPage({ ...input, gap, project: () => ({ complete: true, leaves: [] }) })
  expect(first).toEqual({ kind: "page", coverage: { scanned: 25, unsearchable: 25, next: cursor(5), exhausted: false }, hits: [] })
  if (first.kind !== "page") return
  const controller = new AbortController()
  const entered = Promise.withResolvers<void>()
  const projection = Promise.withResolvers<ReturnType<typeof hit>>()
  const pending = scanFindHistoryPage({ ...input, gap, previous: first.coverage, signal: controller.signal, project: () => {
    entered.resolve()
    return projection.promise
  } })
  await entered.promise
  controller.abort()
  projection.resolve(hit("msg_04"))
  expect(await pending).toEqual({ kind: "cancelled" })
  expect(await scanFindHistoryPage({ ...input, gap, previous: first.coverage, project: (row) => hit(row.info.id) })).toEqual({
    kind: "page",
    coverage: { scanned: 26, unsearchable: 25, exhausted: true, next: null },
    hits: [{ match: { id: "msg_04", messageID: "msg_04", messageTime: 100, leafOrdinal: 0, start: 0, end: 3, before: cursor(5) }, text: "hit" }],
  })
})

test.each(["partial", "characters", "leaves"])("does not report no hits from a %s projection", async (limit) => {
  const input = options(new Map([[before.id, () => Response.json([record(29)], { headers: { "X-Total-Count": "30" } })]]))
  const result = await scanFindHistoryPage({ ...input, gap: { before, hidden: 1 }, project: (_row, budget) => ({
    complete: limit !== "partial",
    leaves: limit === "leaves"
      ? Array.from({ length: budget.maxLeaves + 1 }, (_, i) => ({ id: String(i), text: "" }))
      : [{ id: "tool-output", text: "x".repeat(limit === "characters" ? budget.maxCharacters + 1 : 1) }],
  }) })
  expect(result).toEqual({ kind: "incomplete", reason: "projection", coverage: { scanned: 0, unsearchable: 0, exhausted: false, next: before } })
})

test("keeps real matches when the final page has known unsearchable displayed text", async () => {
  const input = options(new Map([[before.id, () => Response.json([record(29)], { headers: { "X-Total-Count": "30" } })]]))
  const result = await scanFindHistoryPage({
    ...input,
    gap: { before, hidden: 1 },
    project: () => ({ ...hit("visible-tool-label"), partial: true }),
  })
  expect(result).toEqual({
    kind: "page",
    coverage: { scanned: 1, unsearchable: 0, partial: true, exhausted: true, next: null },
    hits: [{ match: { id: "visible-tool-label", messageID: "msg_29", messageTime: 100, leafOrdinal: 0, start: 0, end: 3, before }, text: "hit" }],
  })
})
