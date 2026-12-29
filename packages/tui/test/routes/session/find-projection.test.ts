import { expect, test } from "bun:test"
import type { ReasoningPart, TextPart } from "@opencode-ai/sdk/v2"
import { assistantBodySources, userBodySources } from "../../../src/routes/session/find-projection"
import { TRANSCRIPT_MARKDOWN_LIMIT } from "../../../src/util/user-markdown"

const message = { id: "message", time: { created: 123 } }
const identity = { sessionID: "session", messageID: message.id }

function text(id: string, text: string): TextPart {
  return { ...identity, id, type: "text", text }
}

function reason(id: string, text: string): ReasoningPart {
  return { ...identity, id, type: "reasoning", text, time: { start: 123 }, metadata: { opaque: "ciphertext" } }
}

test("joins committed prompt parts but not queue metadata, provenance or synthetic parts", () => {
  const queued = "[vibeterm_metadata]\ncall: vibeterm_api_queue_prompt\ndelivery_id: hidden\n[/vibeterm_metadata]\n\n---\n\n\n---\n original "
  expect(userBodySources(message, [
    { ...text("one", queued), metadata: { fullText: "revoked version" } },
    { ...text("empty", " "), synthetic: true },
    text("two", "**literal**"),
  ], false)).toEqual([{
    kind: "prompt", key: "message:body", ordinal: [0, 0], mode: "literal", text: "\n---\n original \n\n**literal**",
  }])
  expect(userBodySources(message, [text("one", "[vibeterm_metadata]\nunfinished")], false)).toEqual([])
  expect(userBodySources(message, [{ ...text("notice", "  notice  "), ignored: true }], true)).toMatchObject([{
    kind: "notice", text: "  notice  ", createdAt: 123,
  }])
})

test("indexes typed text on each side of automatic input as the sections it is drawn in", () => {
  expect(userBodySources(message, [
    text("one", "before"),
    { ...text("auto", "file contents"), synthetic: true },
    text("two", "after"),
  ], false).map((body) => [body.key, body.ordinal, body.text])).toEqual([
    ["message:body", [0, 0], "before"],
    ["message:body.1", [1, 0], "after"],
  ])
})

test("keeps reasoning title, body, speech and turn error in render order without exposing redactions", () => {
  const leaves = assistantBodySources({ ...message, error: { name: "UnknownError", data: { message: " exact error " } } }, [
    reason("opaque", "[REDACTED]"),
    reason("partial", "before[REDACTED]after"),
    reason("empty", " "),
    reason("visible", " **Title**\n\nBody  "),
    text("speech", "   Spoken  "),
  ])
  expect(leaves.map((leaf) => [leaf.key, leaf.ordinal, leaf.text])).toEqual([
    ["visible:title", [3, 0], "Title"],
    ["visible:body", [3, 1], "Body"],
    ["speech:body", [4, 0], "Spoken"],
    ["message:error", [5, 0], "exact error"],
    ["message:error.details", [5, 1], ` exact error \n\n${JSON.stringify({ name: "UnknownError" }, null, 2)}`],
  ])
  expect(assistantBodySources({ ...message, error: { name: "MessageAbortedError", data: { message: "hidden" } } }, [])).toEqual([])
})

test("switches speech to literal strictly above the trimmed Markdown limit", () => {
  const atLimit = "x".repeat(TRANSCRIPT_MARKDOWN_LIMIT)
  const written = `  ${atLimit}\n`
  expect(assistantBodySources(message, [text("at", written), text("over", `${atLimit}x`)])).toMatchObject([
    { mode: "markdown", text: atLimit, written },
    { mode: "literal", text: `${atLimit}x` },
  ])
})

test("the size of a turn error's details is told without building them", () => {
  const error = { name: "UnknownError" as const, data: { message: "x".repeat(1000) } }
  const [title, details] = assistantBodySources({ ...message, error }, [], {
    title: "Down",
    details: () => {
      throw new Error("built")
    },
  })
  expect([title.text, title.size]).toEqual(["Down", undefined])
  expect(details.size).toBeGreaterThan(1000)
})

test("indexes a question list line by line, without its numbering", () => {
  const list = "<!-- vibeterm-questions:begin -->\n- qst_a Port\n- qst_b\n  - Q2 Scope\n<!-- vibeterm-questions:end -->"
  expect(assistantBodySources(message, [text("answer", `Done.\n\n${list}`)]).map((body) => [
    body.key, body.ordinal, "leaf" in body ? body.leaf : undefined, body.text,
  ])).toEqual([
    ["answer:body", [0, 0], undefined, "Done."],
    ["answer:questions.0", [0, 1], 0, "qst_a Port"],
    ["answer:questions.1", [0, 1], 1, "qst_b"],
    ["answer:questions.2", [0, 1], 2, "Q2 Scope"],
  ])
})
