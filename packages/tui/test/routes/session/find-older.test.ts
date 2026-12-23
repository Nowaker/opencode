import { expect, test } from "bun:test"
import { createOpencodeClient } from "@opencode-ai/sdk/v2"
import { createRoot, createSignal } from "solid-js"
import { readFindMessage } from "../../../src/routes/session/find-history"
import { createFindOlder } from "../../../src/routes/session/find-older"

const sessionID = "ses_find"
const before = { id: "msg_02", time: 2 }
const page = () => Response.json([{
  info: { id: "msg_01", sessionID, role: "user", time: { created: 1 }, agent: "build",
    model: { providerID: "test", modelID: "test" } },
  parts: [],
}], { headers: { "X-Total-Count": "2" } })

function fixture(reply: (request: Request) => Response | Promise<Response>, enabled = () => true) {
  const session = createOpencodeClient({ baseUrl: "http://history.invalid", fetch: Object.assign(
    async (request: Parameters<typeof fetch>[0]) => {
      if (!(request instanceof Request)) return new Response(null, { status: 400 })
      const url = new URL(request.url)
      if (request.method !== "GET" || url.pathname !== "/session/ses_find/message" ||
        url.searchParams.get("limit") !== "25" || url.searchParams.get("before") !== before.id)
        return new Response(null, { status: 400 })
      return reply(request)
    }, { preconnect: () => {} }), }).session
  return createRoot((dispose) => {
    const [routeID, setRoute] = createSignal(sessionID)
    const older = createFindOlder({ session, routeID, enabled, gap: () => ({ before, hidden: 1 }),
      query: () => ({ text: "hit", regex: false, caseSensitive: false, wholeWord: false }),
      project: () => ({ complete: true, leaves: [{ id: "leading", text: "no match" }, { id: "exact", text: "x hit y" }] }),
    })
    return { older, dispose, setRoute }
  })
}

test("retains the exact matching leaf text and previews only its message", async () => {
  const { older, dispose } = fixture(page)
  try {
    await older.scan()
    const [snapshot] = older.matches()
    expect(older.matches()).toEqual([{
      match: { id: "exact", messageID: "msg_01", messageTime: 1, leafOrdinal: 1, start: 2, end: 5, before }, text: "x hit y",
    }])
    if (!snapshot) return
    expect(await older.show(snapshot.match)).toEqual({ kind: "shown" })
    expect(older.window()?.records.map((record) => record.info.id)).toEqual(["msg_01"])
    older.hide()
    expect(older.window()).toBeUndefined()
    expect(older.matches()).toEqual([snapshot])
  } finally {
    dispose()
  }
})

test("switching sessions clears old coverage and aborts a selected-page read", async () => {
  const started = Promise.withResolvers<Request>()
  const response = Promise.withResolvers<Response>()
  let selecting = false
  const { older, dispose, setRoute } = fixture((request) => {
    if (!selecting) return page()
    started.resolve(request)
    return response.promise
  })
  try {
    await older.scan()
    const [snapshot] = older.matches()
    expect(snapshot?.match.id).toBe("exact")
    if (!snapshot) return
    selecting = true
    const pending = older.show(snapshot.match)
    const request = await started.promise
    setRoute("ses_other")
    expect(older.matches()).toEqual([])
    expect(older.coverage()).toBeUndefined()
    expect(await pending).toEqual({ kind: "cancelled" })
    expect(request.signal.aborted).toBe(true)
    response.resolve(page())
    expect(older.window()).toBeUndefined()
  } finally {
    response.resolve(page())
    dispose()
  }
})

test("reading a message by its ID ends at the deadline though the transport never answers or cancels", async () => {
  // The TUI's worker transport drops the abort signal, so ending the read cannot be left to it.
  const session = createOpencodeClient({ baseUrl: "http://history.invalid", fetch: Object.assign(
    () => new Promise<Response>(() => {}), { preconnect: () => {} }) }).session
  const read = { session, sessionID, messageID: "msg_01", timeoutMs: 10 }
  expect(await readFindMessage({ ...read, signal: new AbortController().signal })).toBe("timeout")
  const cancelled = new AbortController()
  const pending = readFindMessage({ ...read, timeoutMs: 60_000, signal: cancelled.signal })
  cancelled.abort()
  expect(await pending).toBeUndefined()
})
