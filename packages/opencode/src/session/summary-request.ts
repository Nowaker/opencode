import { SessionV1 } from "@opencode-ai/core/v1/session"
import { Effect } from "effect"
import { MessageV2 } from "./message-v2"
import type { MessageID } from "./schema"
import type { Provider } from "@/provider/provider"
import { senderOf } from "./sender"

/*
 * What a compaction asks the model to summarize, sized to what that model can read. An ordinary compaction and one that
 * runs beside a turn both send their request through `summarize`.
 */

const TOOL_OUTPUT_MAX_CHARS = 2_000
// What is kept of a text that has to be shortened, and how much that must save to be worth it.
const SHORT_CHARS = 200
const SHORT_PROMPT_CHARS = 500
const WORTH_SHORTENING_CHARS = 100
/** A conversation that needs more requests than this is not summarized. */
export const MAX_PARTS = 20
/** How many smaller requests follow one the model refused for its size. */
const MAX_SMALLER = 3
// A conversation this small was not refused for its length, so a smaller one would not help.
const MIN_CONVERSATION_BYTES = 4_000
// How many bytes of the text to be summarized make one token, at least. Of 135 summaries by Claude Opus 5.5 and 5.6, 95%
// took 2 bytes or more for a token (2026-12-23); 1.7 would have shortened 27 of them for nothing, 2 only 5. A refused
// request is followed by a smaller one. GPT took 3.3 or more.
const BYTES_PER_TOKEN = { claude: 2, gpt: 3 }
const MORE_FOLLOWS =
  "The conversation below is only a part: the rest follows in another request. Where it ends, the work was not over and nothing was cut off.\n\n"
/** How much has to be new, as a share of the largest request, before a conversation is compacted for its size again. */
export const GROWTH = 0.25

// In the order they are shortened. What the assistant said is never shortened, nor is any text of a user message unless
// a known machine wrote it.
const SHORTENED = ["output", "input", "reasoning", "message"] as const
const NAMES = {
  output: ["tool result", "tool results"],
  input: ["tool input", "tool inputs"],
  reasoning: ["reasoning text", "reasoning texts"],
  message: ["message from an agent or a tool", "messages from agents and tools"],
}
type Kind = (typeof SHORTENED)[number] | "kept"

export type Segment = {
  readonly messageID: MessageID
  readonly kind: Kind
  readonly text: string
  readonly bytes: number
  /** What stays when it is shortened: undefined when nothing would be gained, or it is short already. */
  readonly short?: string
  readonly shortened?: boolean
}

export type Outcome =
  | { readonly kind: "written"; readonly text: string }
  /** `message` is what the model said. */
  | { readonly kind: "too-large"; readonly message?: string }
  /** Nobody waits for the summary any more. */
  | { readonly kind: "put-off" }
  | { readonly kind: "failed" }

/** Goes by the model too: a gateway serves Claude through another provider's package. */
export const density = (model: { readonly api: Pick<Provider.Model["api"], "npm" | "id"> }) =>
  model.api.npm === "@ai-sdk/anthropic" || model.api.id.includes("claude") ? BYTES_PER_TOKEN.claude : BYTES_PER_TOKEN.gpt

const cut = (value: string, chars: number, mark: string) =>
  value.length <= chars ? value : `${value.slice(0, chars)}\n[${mark}]`

/** The conversation as the summarizer reads it, in pieces that can be shortened or sent apart. */
export function segments(messages: readonly SessionV1.WithParts[]): Segment[] {
  return messages.flatMap((message) => {
    const segment = (kind: Kind, text: string, short?: string): Segment[] =>
      text
        ? [{
            messageID: message.info.id,
            kind,
            text,
            bytes: Buffer.byteLength(text),
            ...(short !== undefined && text.length - short.length > WORTH_SHORTENING_CHARS && { short }),
          }]
        : []
    if (message.info.role === "user") {
      const texts = message.parts.filter(
        (part): part is SessionV1.TextPart => part.type === "text" && !part.ignored && !!part.text,
      )
      const files = message.parts
        .flatMap((part) => (part.type === "file" ? [`[Attached ${part.mime}: ${part.filename ?? "file"}]`] : []))
        .join("\n")
      return [
        // One message can hold several deliveries, so each text goes by its own sender.
        ...texts.flatMap((part, index) => {
          const label = index === 0 ? "[User]: " : ""
          const sender = senderOf(part)
          if (sender.kind !== "machine") return segment("kept", label + part.text)
          const from = sender.name ? `[${sender.name}] ` : ""
          return segment(
            "message",
            label + part.text,
            `${label}${from}${sender.body.slice(0, SHORT_PROMPT_CHARS)}\n[shortened; the whole text is stored as message ${message.info.id}]`,
          )
        }),
        ...segment("kept", files),
      ]
    }
    return message.parts.flatMap((part) => {
      if (part.type === "text") return part.text ? segment("kept", `[Assistant]: ${part.text}`) : []
      if (part.type === "reasoning")
        return part.text
          ? segment(
              "reasoning",
              `[Assistant reasoning]: ${part.text}`,
              `[Assistant reasoning]: ${cut(part.text, SHORT_CHARS, "shortened")}`,
            )
          : []
      if (part.type !== "tool") return []
      const args = JSON.stringify(part.state.input)
      const call = segment(
        "input",
        `[Assistant tool call]: ${part.tool}(${args})`,
        `[Assistant tool call]: ${part.tool}(${cut(args, SHORT_CHARS, "shortened")})`,
      )
      const result = resultOf(part)
      if (!result) return call
      return [
        ...call,
        ...segment("output", `${result.label}${result.text}`, `${result.label}${cut(result.text, SHORT_CHARS, "shortened")}`),
      ]
    })
  })
}

function resultOf(part: SessionV1.ToolPart) {
  if (part.state.status === "error") return { label: "[Tool error]: ", text: part.state.error }
  if (part.state.status !== "completed") return
  if (part.state.time.compacted) return { label: "[Tool result]: ", text: "[Old tool result content cleared]" }
  const attachments = (part.state.attachments ?? []).map((item) => `[Attached ${item.mime}: ${item.filename ?? "file"}]`)
  return {
    label: "[Tool result]: ",
    text: cut([part.state.output, ...attachments].join("\n"), TOOL_OUTPUT_MAX_CHARS, "truncated"),
  }
}

export function render(pieces: readonly Segment[]) {
  return pieces
    .map((piece, index) =>
      index === 0 ? piece.text : `${pieces[index - 1].messageID === piece.messageID ? "\n" : "\n\n"}${piece.text}`)
    .join("")
}

// Every piece counts the separator in front of it.
const sizeOf = (pieces: readonly Segment[]) => pieces.reduce((sum, piece) => sum + piece.bytes + 2, 0)

/**
 * The conversation in as few parts of at most `limit` bytes as it takes. Unless it fits as it is, the oldest texts of
 * each kind in `SHORTENED` are shortened, only as many as needed. What still does not fit is split, a single text too.
 */
export function fit(pieces: readonly Segment[], limit: number): Segment[][] {
  let size = sizeOf(pieces)
  if (size <= limit) return [[...pieces]]
  const result = [...pieces]
  for (const kind of SHORTENED) {
    for (let i = 0; i < result.length && size > limit; i++) {
      const { short, ...piece } = result[i]
      if (piece.kind !== kind || short === undefined) continue
      result[i] = { ...piece, text: short, bytes: Buffer.byteLength(short), shortened: true }
      size -= piece.bytes - result[i].bytes
    }
  }
  if (size <= limit) return [result]
  const parts: Segment[][] = [[]]
  let left = limit
  for (const whole of result) {
    // Only a text too long for a part of its own is cut, and that one first fills the part before it.
    const pieces = whole.bytes + 2 <= limit ? [whole] : split(whole, (left > limit / 4 ? left : limit) - 2, limit - 2)
    for (const piece of pieces) {
      if (piece.bytes + 2 > left) {
        parts.push([])
        left = limit
      }
      parts.at(-1)!.push(piece)
      left -= piece.bytes + 2
    }
  }
  return parts
}

function split(piece: Segment, first: number, limit: number): Segment[] {
  const mark = "[continued]: "
  const bytes = Buffer.from(piece.text)
  const result: Segment[] = []
  for (let start = 0; start < bytes.length; ) {
    const label = start ? mark : ""
    let end = Math.min(bytes.length, start + (start ? limit - label.length : first))
    // Not inside a character: the bytes after its first all begin with the bits 10.
    while (end < bytes.length && (bytes[end] & 0xc0) === 0x80) end--
    const text = label + bytes.toString("utf8", start, end)
    result.push({ messageID: piece.messageID, kind: piece.kind, shortened: piece.shortened, text, bytes: Buffer.byteLength(text) })
    start = end
  }
  return result
}

/** One line for the reader of the summary, saying what the summarizer did not get to read in full. */
export function shortenedNote(pieces: readonly Segment[]) {
  const counts = SHORTENED.flatMap((kind) => {
    const count = pieces.filter((piece) => piece.kind === kind && piece.shortened).length
    return count ? [`${count} ${NAMES[kind][count === 1 ? 0 : 1]}`] : []
  })
  if (counts.length === 0) return
  const affected = pieces.filter((piece) => piece.shortened)
  return `[This summary was written from a shortened conversation, because the whole one did not fit the model. Shortened: ${counts.join(", ")}. Oldest message affected: ${affected[0].messageID}, newest: ${affected.at(-1)!.messageID}. They are still stored in full.]`
}

/** How large the next request may be after one of `sent` bytes was refused, scaled by the token counts it was refused with. */
export function smaller(sent: number, message = "") {
  const number = (value: string | undefined) => Number(value?.replaceAll(",", ""))
  const anthropic = message.match(/([\d,]+) tokens? > ([\d,]+)/)
  const openai = message.match(/maximum context length is ([\d,]+) tokens[\s\S]*?([\d,]+) tokens/)
  const ratio = anthropic ? number(anthropic[2]) / number(anthropic[1]) : openai ? number(openai[1]) / number(openai[2]) : NaN
  return Math.floor(sent * (ratio > 0 && ratio < 1 ? ratio * 0.9 : 0.5))
}

/**
 * Has the conversation summarized in requests of at most `limit` bytes. Each part updates the summary of the ones before
 * it, and only the last one writes the summary that stays. A request refused for its size is followed by a smaller one.
 * `limit` in the result is how large a request may be now.
 */
export const summarize = Effect.fnUntraced(function* <E, R>(input: {
  readonly messages: readonly SessionV1.WithParts[]
  readonly limit: number
  readonly previousSummary: string | undefined
  readonly ask: (conversation: string, previousSummary: string | undefined, part: number) => string
  readonly send: (request: {
    readonly text: string
    readonly part: number
    readonly parts: number
    /** How many requests were refused before this one. */
    readonly refused: number
  }) => Effect.Effect<Outcome, E, R>
}) {
  let rest = segments(input.messages)
  let limit = input.limit
  let summary = input.previousSummary
  let part = 1
  let refused = 0
  const read: Segment[] = []
  while (true) {
    const room = limit - Buffer.byteLength(MORE_FOLLOWS + input.ask("", summary, part))
    const parts = fit(rest, Math.max(room, MIN_CONVERSATION_BYTES))
    if (part + parts.length - 1 > MAX_PARTS) return { kind: "too-many" as const, limit }
    const text = (parts.length > 1 ? MORE_FOLLOWS : "") + input.ask(render(parts[0]), summary, part)
    const outcome = yield* input.send({ text, part, parts: part + parts.length - 1, refused })
    if (outcome.kind === "failed" || outcome.kind === "put-off") return { ...outcome, limit }
    if (outcome.kind === "too-large") {
      const sent = Buffer.byteLength(text)
      limit = smaller(sent, outcome.message)
      if (refused === MAX_SMALLER || limit - (sent - sizeOf(parts[0])) < MIN_CONVERSATION_BYTES) return { ...outcome, limit }
      refused++
      rest = parts.flat()
      continue
    }
    read.push(...parts[0])
    if (parts.length === 1) return { kind: "written" as const, note: shortenedNote(read), limit }
    summary = outcome.text
    rest = parts.slice(1).flat()
    part++
  }
})

/**
 * Where to cut a conversation that could not be summarized, so that only what is older than the message at that index is:
 * the last place with at most `share` of the bytes before it, or without one the first place there is. Never between an
 * input and the first step that answers it, which also keeps a command with its result. A step is one message, so a cut
 * does not reach into one, nor between a tool call and what it returned.
 */
export function cutBack(messages: readonly SessionV1.WithParts[], share: number) {
  const sizes = messages.map((message) => sizeOf(segments([message])))
  const total = sizes.reduce((sum, size) => sum + size, 0)
  const inputs = new Map<string, number>(messages.flatMap(({ info }, index) => (info.role === "user" ? [[info.id, index]] : [])))
  // Up to which index the inputs read so far still wait for their first step.
  const answers = new Map<number, number>()
  messages.forEach(({ info }, index) => {
    const input = info.role === "assistant" ? inputs.get(info.parentID) : undefined
    if (input !== undefined && !answers.has(input)) answers.set(input, index)
  })
  // The result of a command that ran since is stored behind these messages.
  messages.forEach(({ parts }, index) => {
    if (!answers.has(index) && parts.some((part) => part.type === "subtask")) answers.set(index, messages.length)
  })
  let before = 0
  let together = 0
  let found: number | undefined
  for (let index = 1; index < messages.length; index++) {
    before += sizes[index - 1]
    together = Math.max(together, answers.get(index - 1) ?? 0)
    if (index <= together) continue
    // Behind a cut there has to be something, or the same request would be sent again.
    if (before >= total || (found !== undefined && before > total * share)) break
    found = index
  }
  return found
}

export type Sizes = Map<string, { readonly bytes: number; readonly state: unknown }>

/**
 * How many bytes the request for a summary of these messages takes before anything is shortened, and how many of them
 * came after the last summary. Sizes of parts that no longer change are kept in `sizes`, so a step pays only for what is new.
 */
export function measure(messages: readonly SessionV1.WithParts[], sizes: Sizes) {
  const summary = MessageV2.newestSummary(messages)?.info
  let total = 0
  let grown = 0
  for (const message of messages) {
    let bytes = 0
    for (const part of message.parts) {
      if (part.type !== "text" && part.type !== "reasoning" && part.type !== "tool") continue
      const state = part.type !== "tool" ? part.text.length
        : part.state.status === "completed" ? `completed ${part.state.time.compacted ?? ""}` : part.state.status
      const known = sizes.get(part.id)
      if (known?.state === state) {
        bytes += known.bytes
        continue
      }
      const size = sizeOf(segments([{ info: message.info, parts: [part] }]))
      if (part.type !== "tool" || part.state.status === "completed" || part.state.status === "error")
        sizes.set(part.id, { bytes: size, state })
      bytes += size
    }
    total += bytes
    if (!summary || message.info.time.created > summary.time.created) grown += bytes
  }
  return { total, grown }
}

export * as SummaryRequest from "./summary-request"
