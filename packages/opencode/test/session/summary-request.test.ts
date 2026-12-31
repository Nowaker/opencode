import { expect, test } from "bun:test"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { parseProvenanceBlock } from "@opencode-ai/tui/util/vibeterm-provenance"
import { Effect } from "effect"
import { isPersonsInput } from "../../src/session/compaction-continuation"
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
/** A text as Vibeterm delivers it, with the record that says who sent it. */
const delivery = (fields: string, body: string): Part => {
  const block = `[vibeterm_metadata]\n${fields}\n[/vibeterm_metadata]`
  const text = `${block}\n\n---\n\n${body}`
  return { type: "text", text, metadata: { vibeterm: { schema: 1, provenance: { block, entries: parseProvenanceBlock(block), modelText: text } } } }
}
const longBlock = (call: string) => `call: ${call}\nfrom_session: ses_sender\n${Array.from({ length: 30 }, (_, i) => `field_${i}: ${"v".repeat(40)}`).join("\n")}`
const agent = (text: string) => message("user", [delivery(longBlock("vibeterm_prompt_session"), text)])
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
  const [part, ...others] = SummaryRequest.fit(SummaryRequest.segments([mine, theirs, step]), 7_500)
  const text = SummaryRequest.render(part)

  expect(text).toContain("m".repeat(3_000))
  expect(text).toContain("a".repeat(3_000))
  expect(others).toEqual([])
  // What is kept shows what it says, not the block in front of it.
  expect(text).toContain(`[User]: [vibeterm_prompt_session from ses_sender] theirs ${"t".repeat(400)}`)
  expect(text).not.toContain("t".repeat(501))
  expect(text).not.toContain("[vibeterm_metadata]")
  expect(text).toContain(`the whole text is stored as message ${theirs.info.id}`)
  expect(SummaryRequest.shortenedNote(part)).toContain("Shortened: 1 reasoning text, 1 message from an agent or a tool.")
})

const comment = `Comment: don't deploy it. ${"c".repeat(700)}`
const notice = `<system-reminder>\n${comment}\n</system-reminder>\n<!-- OMO_INTERNAL_INITIATOR -->`
const ownHead = "[vibeterm_metadata]\ncall: background_task\nstatus: completed\nid: bg_1\nrun: 1\n[/vibeterm_metadata]"
const ownNotice = `${ownHead.replace("\nrun: 1", "")}\n\n---\n\n${comment}`
const stale = (part: Part): Part => ({ ...part, text: `${part.text} edited` })
test.each<[string, Part, boolean]>([
  ["an answer", delivery(longBlock("vibeterm_async_question"), comment), false],
  ["a prompt from Portal", delivery("call: vibeterm_api_prompt", comment), false],
  ["a voice prompt", delivery("call: voice", comment), false],
  ["a forwarded question", delivery("call: vibeterm_question_help", comment), false],
  ["a sender nobody listed", delivery("call: something_new", comment), false],
  ["a prompt sent from a shell", delivery("call: vibeterm_prompt_session\nfrom_session: unavailable (empty)", comment), false],
  ["what a session was started for", delivery("call: vibeterm_spawn_session", comment), false],
  ["the note a person left with a secret", delivery("call: vibeterm secret response", comment), false],
  ["an answer a machine relayed", delivery("call: vibeterm_restricted_relay", delivery("call: vibeterm_async_question", comment).text as string), false],
  ["a text its record no longer fits", stale(delivery("call: vibeterm_bash_exit", comment)), false],
  ["a quoted delivery", { type: "text", text: delivery("call: vibeterm_bash_exit", comment).text }, false],
  ["a bash notice", delivery("call: vibeterm_bash_exit", comment), true],
  ["a note sent from a shell", delivery("call: vibeterm_notify_session\nfrom_session: unavailable (empty)", comment), false],
  ["a prompt that Meridian lost", delivery("call: vibeterm_meridian_redelivery", comment), false],
  ["a watched session's notice", delivery("call: vibeterm_prompt_session\nreason: finished", comment), true],
  ["a schedule the session set", delivery("call: vibeterm_schedule_prompt\nset_by: you, in this session", comment), true],
  ["another session's note", delivery("call: vibeterm_notify_session\nfrom_session: ses_sender", comment), true],
  ["a monitor's event", delivery("call: vibeterm_monitor_event", comment), true],
  ["an OMO notice", { type: "text", text: notice }, true],
  ["an OMO notice that asks for no reply", { type: "text", text: `${notice}\n<!-- OMO_INTERNAL_NOREPLY -->` }, true],
  ["an OMO notice marked in its metadata", { type: "text", text: ownNotice, metadata: { backgroundNotice: { head: ownHead } } }, true],
  ["an OMO notice that was changed", stale({ type: "text", text: ownNotice.replace("bg_1", "bg_2"), metadata: { backgroundNotice: { head: ownHead } } }), false],
  ["a text whose mark holds no head", { type: "text", text: ownNotice, metadata: { backgroundNotice: { head: "h" } } }, false],
  ["a pasted OMO notice that lacks the mark", { type: "text", text: ownNotice }, false],
  ["what OMO tells a background task to go on with", { type: "text", text: comment, metadata: { omoInternal: true } }, false],
  ["a question about a pasted OMO notice", { type: "text", text: `why this? ${notice}` }, false],
  ["a pasted OMO notice with a question behind it", { type: "text", text: `${notice}\nwhy this?` }, false],
])("decides by its sender whether to shorten %s", (_, part, shortened) => {
  const [piece] = SummaryRequest.segments([message("user", [part])])
  expect(piece.kind).toBe(shortened ? "message" : "kept")
  if (shortened) expect(piece.short).toContain("Comment: don't deploy it.")
  if (!shortened) expect(piece.short).toBeUndefined()
})

test("takes OMO's continuation of a background task for nobody's words", () => {
  expect(isPersonsInput(user(comment))).toBe(true)
  expect(isPersonsInput(message("user", [{ type: "text", text: comment, metadata: { omoInternal: true } }]))).toBe(false)
})

test("decides for each text of a message on its own", () => {
  const notice = delivery("call: vibeterm_bash_exit", `done ${"n".repeat(3_000)}`)
  const answer = delivery(longBlock("vibeterm_async_question"), comment)
  const pieces = SummaryRequest.segments([message("user", [notice, answer])])
  const text = SummaryRequest.render(SummaryRequest.fit(pieces, 3_500)[0])
  expect(SummaryRequest.render(pieces)).toBe(`[User]: ${notice.text}\n${answer.text}`)
  expect(text).toStartWith("[User]: [vibeterm_bash_exit] done nnn")
  expect(text).toEndWith(answer.text as string)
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

  expect(result).toEqual({ kind: "written", note: undefined, limit: 9_000 })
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

test("says how large a request may be now, however it ends after a refusal", async () => {
  const sent: number[] = []
  const result = await Effect.runPromise(SummaryRequest.summarize({
    messages: Array.from({ length: 40 }, (_, i) => message("assistant", [tool(`${i} ${"i".repeat(1_500)}`, `${i} ${"o".repeat(1_500)}`)])),
    limit: 10_000_000, previousSummary: undefined, ask,
    send: (request) => Effect.sync(() => {
      sent.push(bytes(request.text))
      return request.refused ? { kind: "failed" } as const : { kind: "too-large" } as const
    }),
  }))
  expect(result).toEqual({ kind: "failed", limit: Math.floor(sent[0]! / 2) })
})

test("gives up on a conversation that needs more than twenty requests, before it sends any more", async () => {
  const sent: string[] = []
  const summarize = (limit: number, refuse: boolean) => Effect.runPromise(SummaryRequest.summarize({
    messages: [user("a".repeat(400_000))], limit, previousSummary: undefined, ask,
    send: (request) => Effect.sync(() => {
      sent.push(request.text)
      return refuse ? { kind: "too-large", message: "prompt is too long: 100 tokens > 1 maximum" } as const : { kind: "written", text: "s" } as const
    }),
  }))
  expect((await summarize(10_000, false)).kind).toBe("too-many")
  expect(sent).toHaveLength(0)
  expect((await summarize(1_000_000, true)).kind).toBe("too-large")
  expect(sent).toHaveLength(1)
  expect((await summarize(25_000, false)).kind).toBe("written")
  expect(sent.length).toBeLessThanOrEqual(21)
})

test.each([
  ["@ai-sdk/anthropic", "claude-opus-5-6", 2],
  ["@ai-sdk/openai-compatible", "anthropic/claude-opus-5-6", 2],
  ["@ai-sdk/openai", "gpt-6.2-sol", 3],
])("counts bytes for a token of %s %s", (npm, id, expected) => {
  expect(SummaryRequest.density({ api: { npm, id } })).toBe(expected)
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

test("counts what came since the newest summary, also when an older one is read behind it", () => {
  const request = (created: number) => message("user", [{ type: "compaction" }], { time: { created } })
  const summary = (created: number) => message("assistant", [{ type: "text", text: "s".repeat(500) }], { summary: true, finish: "stop", time: { created } })
  const grown = message("user", [{ type: "text", text: "since then" }], { time: { created: 9 } })
  const between = message("user", [{ type: "text", text: "covered by the newest" }], { time: { created: 7 } })
  const read = [request(6), summary(8), request(4), summary(5), between, grown]
  expect(SummaryRequest.measure(read, new Map()).grown).toBe(SummaryRequest.segments([grown]).reduce((sum, piece) => sum + piece.bytes + 2, 0))
})

const answer = (parent: SessionV1.WithParts, size: number) =>
  message("assistant", [{ type: "text", text: "a".repeat(size) }], { parentID: parent.info.id })

test("cuts back at the last place with at most that share of the conversation before it", () => {
  const prompt = user("p".repeat(1_000))
  const messages = [prompt, ...Array.from({ length: 9 }, () => answer(prompt, 1_000))]
  expect(SummaryRequest.cutBack(messages, 1 / 2)).toBe(5)
  expect(SummaryRequest.cutBack(messages, 1 / 4)).toBe(2)
})

test("never cuts between an input and the first step that answers it", () => {
  const first = user("p".repeat(1_000))
  const command = user("c".repeat(1_000))
  // The command waited through a step of the turn before it ran, so its result is further behind.
  const messages = [first, answer(first, 1_000), command, answer(first, 1_000), answer(command, 1_000), answer(command, 1_000), answer(command, 4_000)]
  const cuts = Array.from({ length: 100 }, (_, share) => SummaryRequest.cutBack(messages, share / 100))
  expect([...new Set(cuts)]).toEqual([2, 5, 6])
})

test("never cuts behind a command whose result is not among the messages, but does behind a prompt nobody answered", () => {
  const first = user("p".repeat(1_000))
  const command = message("user", [{ type: "text", text: "c".repeat(1_000) }, { type: "subtask", prompt: "look into it", description: "inspect", agent: "general" }])
  const messages = (input: SessionV1.WithParts) => [first, answer(first, 1_000), input, answer(first, 1_000), answer(first, 1_000)]
  expect(SummaryRequest.cutBack(messages(command), 0.9)).toBe(2)
  expect(SummaryRequest.cutBack(messages(user("c".repeat(1_000))), 0.9)).toBe(4)
})

test("cuts at the first place there is when none leaves so little, and nowhere in a single turn's start", () => {
  const prompt = user("p".repeat(9_000))
  const messages = [prompt, answer(prompt, 100), answer(prompt, 100)]
  expect(SummaryRequest.cutBack(messages, 1 / 4)).toBe(2)
  expect(SummaryRequest.cutBack(messages.slice(0, 2), 1 / 2)).toBeUndefined()
  expect(SummaryRequest.cutBack([], 1 / 2)).toBeUndefined()
  // By size, not by the number of messages.
  const uneven = [prompt, answer(prompt, 20_000), ...Array.from({ length: 8 }, () => answer(prompt, 100))]
  expect(SummaryRequest.cutBack(uneven, 1 / 2)).toBe(2)
})
