import { expect, test } from "bun:test"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { Effect } from "effect"
import { SummaryRequest } from "../../src/session/summary-request"

let next = 0
type Part = Record<string, unknown> & { type: string }
const message = (role: "user" | "assistant", parts: Part[], info: Record<string, unknown> = {}) => {
  const id = `msg_${String(++next).padStart(4, "0")}`
  return {
    info: { id, role, time: { created: next }, ...info },
    parts: parts.map((part, index) => ({ id: `prt_${id}_${index}`, messageID: id, ...part })),
  } as unknown as SessionV1.WithParts
}
const user = (text: string) => message("user", [{ type: "text", text }])
const agent = (text: string) =>
  message("user", [{ type: "text", text, metadata: { vibeterm: { provenance: { call: "prompt" } } } }])
const tool = (input: string, output: string): Part => ({
  type: "tool",
  tool: "bash",
  state: { status: "completed", input: { command: input }, output, time: {} },
})
const bytes = (value: string) => Buffer.byteLength(value)

test("renders a conversation that fits exactly as it always was", () => {
  const messages = [
    message("user", [
      { type: "text", text: "one" },
      { type: "text", text: "hidden", ignored: true },
      { type: "file", mime: "image/png", filename: "a.png" },
      { type: "file", mime: "text/plain" },
    ]),
    message("user", [{ type: "text", text: "" }]),
    message("assistant", [
      { type: "step-start" },
      { type: "reasoning", text: "hm" },
      { type: "text", text: "two" },
      tool("ls", "x".repeat(2_500)),
      { type: "tool", tool: "read", state: { status: "error", input: {}, error: "no" } },
      { type: "tool", tool: "read", state: { status: "running", input: {} } },
      { type: "tool", tool: "old", state: { status: "completed", input: {}, output: "gone", time: { compacted: 1 } } },
    ]),
  ]
  const pieces = SummaryRequest.segments(messages)
  const parts = SummaryRequest.fit(pieces, 10_000)

  expect(parts).toHaveLength(1)
  expect(SummaryRequest.shortenedNote(parts[0])).toBeUndefined()
  expect(SummaryRequest.render(parts[0])).toBe(
    [
      "[User]: one\n[Attached image/png: a.png]\n[Attached text/plain: file]",
      [
        "[Assistant reasoning]: hm",
        "[Assistant]: two",
        `[Assistant tool call]: bash({"command":"ls"})`,
        `[Tool result]: ${"x".repeat(2_000)}\n[truncated]`,
        "[Assistant tool call]: read({})",
        "[Tool error]: no",
        "[Assistant tool call]: read({})",
        "[Assistant tool call]: old({})",
        "[Tool result]: [Old tool result content cleared]",
      ].join("\n"),
    ].join("\n\n"),
  )
})

test("shortens tool results first, the oldest first, and only as many as needed", () => {
  const steps = Array.from({ length: 4 }, (_, i) => message("assistant", [tool(`input ${i} ${"i".repeat(1_000)}`, `output ${i} ${"o".repeat(1_000)}`)]))
  const messages = [user("p".repeat(1_000)), ...steps]
  const whole = bytes(SummaryRequest.render(SummaryRequest.segments(messages)))
  const [part, ...others] = SummaryRequest.fit(SummaryRequest.segments(messages), whole - 1_000)
  const text = SummaryRequest.render(part)

  expect(others).toEqual([])
  expect(bytes(text)).toBeLessThanOrEqual(whole - 1_000)
  expect(part.filter((piece) => piece.shortened).map((piece) => [piece.messageID, piece.kind])).toEqual([
    [steps[0].info.id, "output"],
    [steps[1].info.id, "output"],
  ])
  expect(SummaryRequest.shortenedNote(part)).toContain(
    `Shortened: 2 tool results. Oldest message affected: ${steps[0].info.id}, newest: ${steps[1].info.id}.`,
  )
})

test("shortens an agent's message last, names it, and never a person's", () => {
  const mine = user(`mine ${"m".repeat(3_000)}`)
  const theirs = agent(`theirs ${"t".repeat(3_000)}`)
  const step = message("assistant", [{ type: "reasoning", text: "r".repeat(3_000) }, { type: "text", text: "a".repeat(3_000) }])
  const [part] = SummaryRequest.fit(SummaryRequest.segments([mine, theirs, step]), 7_500)
  const text = SummaryRequest.render(part)

  expect(text).toContain("m".repeat(3_000))
  expect(text).toContain("a".repeat(3_000))
  expect(text).not.toContain("t".repeat(501))
  expect(text).toContain(`the whole text is stored as message ${theirs.info.id}`)
  expect(SummaryRequest.shortenedNote(part)).toContain("Shortened: 1 reasoning text, 1 message from an agent or a tool.")
})

test("splits what still does not fit without losing a character", () => {
  const text = "zażółć 🎉 ".repeat(2_000)
  const parts = SummaryRequest.fit(SummaryRequest.segments([user("first"), user(text), user("last")]), 9_001)

  expect(parts).toHaveLength(Math.ceil(bytes(text) / 8_900))
  expect(parts[0]).toHaveLength(2)
  for (const part of parts) expect(bytes(SummaryRequest.render(part))).toBeLessThanOrEqual(9_001)
  expect(parts.flat().map((piece) => piece.text.replace("[continued]: ", "")).join("")).toBe(`[User]: first[User]: ${text}[User]: last`)
})

test.each([
  ["prompt is too long: 2,000,000 tokens > 1,000,000 maximum", 450_000],
  ["This model's maximum context length is 100000 tokens. However, your messages resulted in 400000 tokens.", 225_000],
  ["Prompt is too long", 500_000],
  ["prompt is too long: 5 tokens > 10 maximum", 500_000],
])("sizes the next request after %p", (message, expected) => {
  expect(SummaryRequest.smaller(1_000_000, message)).toBe(expected)
})

const ask = (conversation: string, previous: string | undefined) => `<${previous ?? ""}>${conversation}`

test("each part updates the summary of the ones before it", async () => {
  const sent: { text: string; part: number; parts: number }[] = []
  const result = await Effect.runPromise(SummaryRequest.summarize({
    messages: [user("a".repeat(8_000)), user("b".repeat(8_000)), user("c".repeat(8_000))],
    limit: 9_000,
    previousSummary: "earlier",
    ask,
    send: (request) => Effect.sync(() => {
      sent.push(request)
      return { kind: "written", text: `summary ${request.part}` } as const
    }),
  }))

  expect(result).toEqual({ kind: "written", note: undefined })
  expect(sent.map((item) => [item.part, item.parts, item.text.match(/<.*?>/)?.[0]])).toEqual([
    [1, 3, "<earlier>"], [2, 3, "<summary 1>"], [3, 3, "<summary 2>"],
  ])
  // Without this a model takes the end of a part for the end of the work.
  expect(sent.map((item) => item.text.includes("the rest follows in another request"))).toEqual([true, true, false])
  for (const item of sent) expect(bytes(item.text)).toBeLessThanOrEqual(9_000)
})

test("sends at most three smaller requests, and never the same one again", async () => {
  const sent: string[] = []
  const result = await Effect.runPromise(SummaryRequest.summarize({
    messages: Array.from({ length: 200 }, (_, i) => message("assistant", [tool(`${i} ${"i".repeat(1_500)}`, `${i} ${"o".repeat(1_500)}`)])),
    limit: 10_000_000,
    previousSummary: undefined,
    ask,
    send: (request) => Effect.sync(() => {
      sent.push(request.text)
      return { kind: "too-large" } as const
    }),
  }))

  expect(result.kind).toBe("too-large")
  expect(sent).toHaveLength(4)
  for (const [i, text] of sent.entries()) if (i) expect(bytes(text)).toBeLessThanOrEqual(bytes(sent[i - 1]) / 2)
})

test("does not send a small conversation again that was refused", async () => {
  let sent = 0
  await Effect.runPromise(SummaryRequest.summarize({
    messages: [user("hello")], limit: 10_000_000, previousSummary: undefined, ask,
    send: () => Effect.sync(() => { sent++; return { kind: "too-large" } as const }),
  }))
  expect(sent).toBe(1)
})

test("measures the request before anything is shortened, and what came since the last summary", () => {
  const messages = [
    message("user", [{ type: "compaction" }]),
    message("assistant", [{ type: "text", text: "s".repeat(500) }], { summary: true, finish: "stop" }),
    message("assistant", [tool("x".repeat(3_000), "y".repeat(9_000))]),
  ]
  const kept = message("user", [{ type: "text", text: "tail" }], { time: { created: 0 } })
  const all = [messages[0], messages[1], kept, messages[2]]
  const sizes = new Map()
  const whole = SummaryRequest.segments(all).reduce((sum, piece) => sum + piece.bytes + 2, 0)

  const first = SummaryRequest.measure(all, sizes)
  expect(first).toEqual({ total: whole, grown: SummaryRequest.segments([messages[2]]).reduce((sum, piece) => sum + piece.bytes + 2, 0) })
  expect(SummaryRequest.measure(all, sizes)).toEqual(first)
  const cleared = structuredClone(all)
  Object.assign((cleared[3].parts[0] as SessionV1.ToolPart).state, { time: { compacted: 5 } })
  expect(SummaryRequest.measure(cleared, sizes).total).toBeLessThan(first.total - 1_900)
})
