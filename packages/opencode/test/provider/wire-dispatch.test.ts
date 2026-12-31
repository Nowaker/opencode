import { expect, test } from "bun:test"
import { CODEX_API_ENDPOINT, codexFetch, observeFetch, ownedFetch } from "../../src/provider/wire-dispatch"

const event = "data: first\n\n"

for (const path of ["ordinary", "codex"] as const) {
  for (const status of [307, 308]) {
    test(`${path} HTTP revokes its safe verdict before handing off a ${status} response`, async () => {
      const verdicts: boolean[] = []
      using server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: (request) => {
          if (new URL(request.url).pathname === "/responses") return Response.redirect(new URL("/stream", request.url), status)
          return new Response(event, { headers: { "content-type": "text/event-stream" } })
        },
      })
      const endpoint = new URL("/responses", server.url)
      const observer = (possible: boolean) => verdicts.push(possible)
      const send = path === "ordinary"
        ? observeFetch(fetch, { observer, transport: { type: "chatgpt", endpoint, wireModel: "test" } })
        : observeFetch(ownedFetch(codexFetch(Object.assign(
          (_input: RequestInfo | URL, init?: RequestInit) => fetch(endpoint, init),
          fetch,
        ))), { observer, custom: true })

      const pending = send(path === "ordinary" ? endpoint : CODEX_API_ENDPOINT, {
        method: "POST",
        body: JSON.stringify({ model: "test", input: "hi", stream: true }),
      })
      expect(verdicts).toEqual([false])
      const response = await pending
      expect(response.redirected).toBe(true)
      expect(response.url).toBe(new URL("/stream", server.url).href)
      const atHandoff = verdicts.slice()
      expect(await response.text()).toBe(event)
      expect(atHandoff).toEqual([false, true])
    })
  }
}
