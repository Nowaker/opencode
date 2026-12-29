import { isDeepStrictEqual } from "node:util"
import type { TuiTurnErrorCard, TuiTurnErrorInput, TuiTurnErrorSource } from "@opencode-ai/plugin/tui"
import type { AssistantMessage } from "@opencode-ai/sdk/v2"
import { createMemo, createSignal, onCleanup, untrack } from "solid-js"
import { errorDetails, errorTitle } from "../util/error"
import { isRecord } from "../util/record"

// For a card nobody keeps on screen: a toast, or the text a find searches. It takes no later answer.
const ENDED = AbortSignal.abort()

/** What opencode says of a failed turn on its own. */
export function plainTurnError(error: unknown): TuiTurnErrorCard {
  return { title: errorTitle(error), details: once(() => errorDetails(error)) }
}

export function describeTurnError(
  source: TuiTurnErrorSource | undefined,
  input: Omit<TuiTurnErrorInput, "signal"> & { signal?: AbortSignal },
  change: (card: TuiTurnErrorCard) => void = () => {},
): TuiTurnErrorCard {
  if (!source) return plainTurnError(input.error)
  try {
    return accept(
      source.describe({ ...input, signal: input.signal ?? ENDED }, (card) => change(accept(card, input.error))),
      input.error,
    )
  } catch (error) {
    console.error("TUI turn error description failed", error)
    return plainTurnError(input.error)
  }
}

/*
 * `details` runs long after the plugin answered, when somebody opens the card or searches the chat. So it is caught
 * here, for the first answer and every later one, and a plugin that gives a string instead of a function is read too.
 */
function accept(card: TuiTurnErrorCard, error: unknown): TuiTurnErrorCard {
  const given: unknown = card.details
  return {
    ...card,
    details: once(() => {
      try {
        const text: unknown = typeof given === "function" ? given.call(card) : given
        if (typeof text === "string") return text
      } catch (failure) {
        console.error("TUI turn error details failed", failure)
      }
      return errorDetails(error)
    }),
  }
}

/**
 * The stored error as it is now. The store changes a message in place, so its error keeps its identity while its text
 * changes: reading every field here is what makes the caller follow it.
 */
function snapshot<T>(value: T): T {
  if (Array.isArray(value)) return value.map(snapshot) as T
  if (!isRecord(value)) return value
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, snapshot(item)])) as T
}

/** The card of one failed turn: described once, and again only when `input`, its error or the source changes. */
export function createTurnErrorCard(
  source: () => TuiTurnErrorSource | undefined,
  input: () => Omit<TuiTurnErrorInput, "signal">,
) {
  const asked = createMemo(() => snapshot(input()), undefined, { equals: isDeepStrictEqual })
  const described = createMemo(() => {
    const from = source()
    const now = asked()
    const abort = new AbortController()
    onCleanup(() => abort.abort())
    const [card, setCard] = createSignal<TuiTurnErrorCard>({ title: "", details: () => "" })
    const change = (next: TuiTurnErrorCard) => {
      if (!abort.signal.aborted) setCard(next)
    }
    setCard(untrack(() => describeTurnError(from, { ...now, signal: abort.signal }, change)))
    return card
  })
  return () => described()()
}

/** What a find searches of a failed turn, described again only when its stored error or the source changed. */
export function createTurnErrorTexts(source: () => TuiTurnErrorSource | undefined) {
  const kept = new WeakMap<
    object,
    { source: TuiTurnErrorSource | undefined; error: TuiTurnErrorInput["error"]; card: TuiTurnErrorCard }
  >()
  return (message: AssistantMessage) => {
    if (!message.error) return
    const from = source()
    const error = snapshot(message.error)
    const found = kept.get(message.error)
    if (found && found.source === from && isDeepStrictEqual(found.error, error)) return found.card
    const card = describeTurnError(from, {
      sessionID: message.sessionID,
      messageID: message.id,
      providerID: message.providerID,
      modelID: message.modelID,
      error,
      newest: false,
    })
    kept.set(message.error, { source: from, error, card })
    return card
  }
}

// The complete error can hold a whole response, so it is put together for the first reader and kept.
function once(read: () => string) {
  let text: string | undefined
  return () => (text ??= read())
}
