import { describe, expect, test } from "bun:test"
import { requestDetail } from "../../src/server/routes/instance/httpapi/middleware/busy"

describe("the busy log's name for an HTTP request", () => {
  const messages = "/session/ses_abc123/message"

  test("carries the caller's user agent", () => {
    expect(requestDetail("GET", messages, { "user-agent": "oh-my-openagent" })).toBe("GET /session/:ses/message · oh-my-openagent")
  })

  test("names the client a request without a user agent says it is, as the TUI does in its own process", () => {
    expect(requestDetail("GET", messages, { "x-opencode-client": "tui" })).toBe("GET /session/:ses/message · tui")
  })

  test("keeps the user agent beside that", () => {
    expect(requestDetail("GET", messages, { "user-agent": "Bun/1.4.5", "x-opencode-client": "tui" })).toBe("GET /session/:ses/message · tui Bun/1.4.5")
  })

  test("leaves a request that names nobody without a name, and a long name cut", () => {
    expect(requestDetail("GET", messages, {})).toBe("GET /session/:ses/message")
    expect(requestDetail("GET", messages, { "x-opencode-client": "x".repeat(500) })).toBe(`GET /session/:ses/message · ${"x".repeat(40)}`)
  })
})
