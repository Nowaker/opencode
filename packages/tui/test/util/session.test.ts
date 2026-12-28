import { describe, expect, test } from "bun:test"
import type { Message } from "@opencode-ai/sdk/v2"
import { isDefaultTitle, mcpDenied, sessionOutcome } from "../../src/util/session"

describe("util.session", () => {
  test("recognizes generated parent and child titles", () => {
    expect(isDefaultTitle("New session - 2026-06-06T12:34:56.789Z")).toBeTrue()
    expect(isDefaultTitle("Child session - 2026-06-06T12:34:56.789Z")).toBeTrue()
    expect(isDefaultTitle("New session - custom")).toBeFalse()
  })
})

const user = (id: string, created: number) => ({ id, role: "user", time: { created } }) as Message
const assistant = (id: string, parentID: string, created: number, completed?: number, error?: boolean) =>
  ({
    id,
    role: "assistant",
    parentID,
    time: { created, completed },
    ...(error && { error: { name: "MessageAbortedError", data: { message: "aborted" } } }),
  }) as Message

describe("sessionOutcome", () => {
  test("a last turn that completed is finished", () => {
    expect(sessionOutcome([user("msg_1", 0), assistant("msg_2", "msg_1", 1, 2)])).toBe("finished")
  })

  test("an interrupted or failed last turn, or none at all, is idle", () => {
    expect(sessionOutcome([user("msg_1", 0), assistant("msg_2", "msg_1", 1, 2, true)])).toBe("idle")
    expect(sessionOutcome([user("msg_1", 0)])).toBe("idle")
    expect(sessionOutcome([])).toBe("idle")
  })
})

describe("mcpDenied", () => {
  test("a later rule that may allow one of the server's tools leaves it available", () => {
    const deny = { permission: "*", pattern: "*", action: "deny" } as const
    for (const permission of ["github_get_issue", "github_get_*", "git*", "*_get_issue"])
      expect(mcpDenied("github", [deny, { permission, pattern: "*", action: "allow" }])).toBe(false)
    for (const permission of ["read", "gitlab_get_issue", "github"])
      expect(mcpDenied("github", [deny, { permission, pattern: "*", action: "allow" }])).toBe(true)
    // Only a name for the whole server counts: `?` stands for one character of a tool's name.
    for (const permission of ["github_?", "git*", "github_get_*"])
      expect(mcpDenied("github", [{ permission, pattern: "*", action: "deny" }])).toBe(false)
    // Denied again after it, or never allowed.
    expect(mcpDenied("github", [{ permission: "github_get_issue", pattern: "*", action: "allow" }, deny])).toBe(true)
    expect(mcpDenied("github", [deny, { permission: "github_get_issue", pattern: "*", action: "deny" }])).toBe(true)
  })

  test("a server is denied when the session's rules deny every tool name it would use", () => {
    expect(mcpDenied("github", [{ permission: "*", pattern: "*", action: "deny" }])).toBe(true)
    expect(mcpDenied("github", [{ permission: "github_*", pattern: "*", action: "deny" }])).toBe(true)
    expect(mcpDenied("my.server", [{ permission: "my_server_*", pattern: "*", action: "deny" }])).toBe(true)
  })

  test("a later allow, a single denied tool, a narrower pattern or another server leaves it available", () => {
    expect(
      mcpDenied("github", [
        { permission: "*", pattern: "*", action: "deny" },
        { permission: "github_*", pattern: "*", action: "allow" },
      ]),
    ).toBe(false)
    expect(mcpDenied("github", [{ permission: "github_create_issue", pattern: "*", action: "deny" }])).toBe(false)
    expect(mcpDenied("github", [{ permission: "github_*", pattern: "repo/*", action: "deny" }])).toBe(false)
    expect(mcpDenied("github", [{ permission: "slack_*", pattern: "*", action: "deny" }])).toBe(false)
    expect(mcpDenied("github", [])).toBe(false)
  })
})
