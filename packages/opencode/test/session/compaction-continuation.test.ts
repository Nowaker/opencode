import { describe, expect, test } from "bun:test"
import type { SessionV1 } from "@opencode-ai/core/v1/session"
import {
  continuationPart, isAutomaticFollowup, isPersonsInput, isRequeueable, owedContinuation, waitsForPrompt,
} from "../../src/session/compaction-continuation"

const message = (...parts: Record<string, unknown>[]) => ({
  info: { id: "msg_1", sessionID: "ses_1", role: "user", time: { created: 1 }, agent: "build", model: { providerID: "test", modelID: "test" } },
  parts: parts.map((part, index) => ({ id: `prt_${index}`, sessionID: "ses_1", messageID: "msg_1", type: "text", ...part })),
}) as unknown as SessionV1.WithParts

const waiting = { compaction_continue: true, compaction_wait_for_prompt: true }
const native = { text: "Continue if you have next steps", synthetic: true, metadata: waiting }
const untagged = {
  text: "[SYSTEM DIRECTIVE: OH-MY-OPENCODE - TODO CONTINUATION]\n\nKeep going\n<!-- OMO_INTERNAL_INITIATOR -->",
  synthetic: true, metadata: waiting,
}
const tagged = { text: "Keep going", synthetic: true, metadata: { ...waiting, omoDirective: { kind: "todo-continuation" } } }

describe("whose continuation a message is", () => {
  test("a compaction's own continuation is owed while it waits", () => {
    const msg = message(native)
    expect(continuationPart(msg)?.text).toBe(native.text)
    expect(waitsForPrompt(msg)).toBe(true)
    expect(owedContinuation([msg])?.resume).toBe(true)
    expect(isAutomaticFollowup(msg)).toBe(true)
    expect(isRequeueable(msg)).toBe(false)
  })

  test.each([["untagged", untagged], ["tagged", tagged]])("an %s OMO directive is scheduled like one but owes nothing", (_, part) => {
    const msg = message(part)
    expect(continuationPart(msg)).toBeUndefined()
    expect(waitsForPrompt(msg)).toBe(false)
    expect(owedContinuation([msg])).toBeUndefined()
    expect(isAutomaticFollowup(msg)).toBe(true)
    expect(isRequeueable(msg)).toBe(false)
    expect(isPersonsInput(msg)).toBe(false)
    // It does not hide a continuation stored beside it.
    expect(continuationPart(message(part, native))?.text).toBe(native.text)
  })

  test.each([
    ["a typed text", { text: "a question" }],
    ["a file", { type: "file", mime: "text/plain", url: "file:///a" }],
  ])("%s beside an OMO part known only by its kind is still a person's", (_, typed) => {
    const msg = message(typed, { ...tagged, metadata: { omoDirective: { kind: "continuation" } } })
    expect(isRequeueable(msg)).toBe(true)
    expect(isPersonsInput(msg)).toBe(true)
  })
})
