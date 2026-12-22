import { afterEach, expect, jest, test } from "bun:test"
import { createOpencodeClient } from "@opencode-ai/sdk/v2"
import { requireMessageCut } from "../../../src/routes/session/compact-cut"

afterEach(() => {
  jest.useRealTimers()
})

test("a server that never answers is given up on, even over a transport that ignores the abort", async () => {
  jest.useFakeTimers()
  const asked = Promise.withResolvers<Request>()
  const client = createOpencodeClient({
    baseUrl: "http://test",
    fetch: ((request: Request) => {
      asked.resolve(request)
      return new Promise<Response>(() => {})
    }) as typeof fetch,
  })
  const outcome = requireMessageCut(client).then(
    () => "accepted",
    (error: Error) => error.message,
  )
  const request = await asked.promise
  jest.advanceTimersByTime(9_999)
  expect(request.signal.aborted).toBe(false)
  jest.advanceTimersByTime(1)
  expect(request.signal.aborted).toBe(true)
  expect(await outcome).toContain("did not say in time")
  expect(jest.getTimerCount()).toBe(0)
})
