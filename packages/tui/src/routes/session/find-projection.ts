import { splitVibetermHead } from "@opencode-ai/core/util/vibeterm-head"
import type { TuiTurnErrorCard } from "@opencode-ai/plugin/tui"
import type { AssistantMessage, Part, TextPart, UserMessage } from "@opencode-ai/sdk/v2"
import { reasoningSummary } from "../../context/thinking"
import { plainTurnError } from "../../plugin/turn-errors"
import { errorSize } from "../../util/error"
import { splitOpenQuestions } from "../../util/open-questions"
import { splitSavedContext } from "../../util/saved-context"
import { TRANSCRIPT_MARKDOWN_LIMIT } from "../../util/user-markdown"
import { AutomaticInput } from "./automatic-input"
import { queuedPromptBody } from "./prompt-delivery"
import { userKind } from "./transcript-filter"

type BodySource =
  | { readonly kind: "prompt" | "notice"; readonly mode: "literal"; readonly createdAt?: number }
  | { readonly kind: "speech"; readonly mode: "markdown" | "literal"; readonly written: string; readonly createdAt: number; readonly leaf?: number }
  | { readonly kind: "reasoning-title" | "error"; readonly mode: "literal" }
  | { readonly kind: "reasoning-body"; readonly mode: "markdown-code"; readonly written?: string; readonly createdAt: number }
  | { readonly kind: "tool-input" | "tool-output" | "tool-error"; readonly mode: "literal"; readonly written?: string; readonly leaf?: number }

// Source text is not searchable until the mode's renderer has projected it to displayed text.
export type FindBodySource = BodySource & {
  readonly key: string
  readonly ordinal: readonly [part: number, leaf: number]
  readonly text: string
  /** Roughly how long `text` is, where building it is worth avoiding: a search asks this first. */
  readonly size?: number
}

export function userBodyKey(messageID: string, index: number) {
  return index === 0 ? `${messageID}:body` : `${messageID}:body.${index}`
}

const SAVED_CONTEXT_ROW = ":context"

/** The row of a summary's saved context, which a find opens on its own. */
export function savedContextRowID(partID: string) {
  return `${partID}${SAVED_CONTEXT_ROW}`
}

/** The part whose saved context has this row. */
export function savedContextPartID(rowID: string) {
  return rowID.endsWith(SAVED_CONTEXT_ROW) ? rowID.slice(0, -SAVED_CONTEXT_ROW.length) : undefined
}

/** What the user typed, one source per section the transcript draws; automatic input splits the typed text around it. */
export function userBodySources(
  message: Pick<UserMessage, "id" | "time">,
  parts: readonly Part[],
  localize: boolean,
): FindBodySource[] {
  const first = parts.find((part): part is TextPart => part.type === "text" && !part.synthetic)
  if (!first) return []
  const head = splitVibetermHead(first.text)
  const body = head ? (queuedPromptBody(first.text, head) ?? head.body) : first.text
  // An incomplete delivery envelope has no reliably separable body.
  if (body.startsWith("[vibeterm_metadata]")) return []
  return AutomaticInput.segments(parts, body)
    .filter((segment) => !segment.automatic)
    .map((segment, index) => ({
      kind: userKind(parts) === "notices" ? "notice" : "prompt",
      key: userBodyKey(message.id, index),
      ordinal: [index, 0],
      mode: "literal",
      text: segment.text,
      ...(localize ? { createdAt: message.time.created } : {}),
    }))
}

export function assistantBodySources(
  message: Pick<AssistantMessage, "id" | "time" | "error" | "summary">,
  parts: readonly Part[],
  card: Pick<TuiTurnErrorCard, "title" | "details"> | undefined = message.error && plainTurnError(message.error),
): FindBodySource[] {
  const createdAt = message.time.created
  const leaves = parts.flatMap((part, index): FindBodySource[] => {
    if (part.type === "text") {
      const saved = message.summary ? splitSavedContext(part.text) : { body: part.text }
      const { body, questions } = splitOpenQuestions(saved.body)
      const text = body.trim()
      const speech = { kind: "speech", createdAt } as const
      return [
        ...(text
          ? [{
              ...speech,
              key: `${part.id}:body`,
              ordinal: [index, 0],
              mode: text.length <= TRANSCRIPT_MARKDOWN_LIMIT ? "markdown" : "literal",
              text,
              written: body,
            } as const]
          : []),
        ...(questions ?? []).map((line, leaf) => ({
          ...speech,
          key: `${part.id}:questions.${leaf}`,
          ordinal: [index, 1],
          leaf,
          mode: "literal",
          text: line.text,
          written: line.text,
        }) as const),
        ...(saved.context
          ? [{
              ...speech,
              key: savedContextRowID(part.id),
              ordinal: [index, 2],
              mode: saved.context.length <= TRANSCRIPT_MARKDOWN_LIMIT ? "markdown" : "literal",
              text: saved.context,
              written: saved.context,
            } as const]
          : []),
      ]
    }
    if (part.type !== "reasoning") return []
    // The route deletes the first marker and joins its neighbors. Do not index a synthetic
    // match across that gap, or treat metadata as reasoning when no readable text remains.
    if (part.text.includes("[REDACTED]")) return []
    const summary = reasoningSummary(part.text)
    const result: FindBodySource[] = []
    if (summary.title) {
      result.push({
        kind: "reasoning-title",
        key: `${part.id}:title`,
        ordinal: [index, 0],
        mode: "literal",
        text: summary.title,
      })
    }
    if (summary.body) {
      result.push({
        kind: "reasoning-body",
        key: `${part.id}:body`,
        ordinal: [index, 1],
        mode: "markdown-code",
        text: summary.body,
        createdAt,
        ...(summary.title === null ? { written: part.text } : {}),
      })
    }
    return result
  })
  if (card && message.error && message.error.name !== "MessageAbortedError") {
    const error = { kind: "error", mode: "literal" } as const
    leaves.push(
      { ...error, key: `${message.id}:error`, ordinal: [parts.length, 0], text: card.title },
      {
        ...error,
        key: `${message.id}:error.details`,
        ordinal: [parts.length, 1],
        size: errorSize(message.error),
        // Read only within the search's budget: it can hold a whole response.
        get text() {
          return card.details()
        },
      },
    )
  }
  return leaves
}
