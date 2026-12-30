import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { splitVibetermHead } from "@opencode-ai/core/util/vibeterm-head"
import { Option, Schema } from "effect"

export const ModelChoice = Schema.Struct({ providerID: ProviderV2.ID, modelID: ModelV2.ID })
export type ModelChoice = Schema.Schema.Type<typeof ModelChoice>

const decodeChoice = Schema.decodeUnknownOption(ModelChoice)

// The model picked for the one title a session without a name gets after its first prompt. It is kept with the
// session because another process may run that prompt.
export function withChosenModel(metadata: Record<string, any> | undefined, titleModel: ModelChoice) {
  return { ...metadata, titleModel }
}

export function chosenModel(metadata: Record<string, any> | undefined) {
  return Option.getOrUndefined(decodeChoice(metadata?.titleModel))
}

// Title models sometimes answer with a label or wrapper around the real title:
// "Title: X", "**Title:** X", "**Title: X**", "Conversation title: **X**",
// "Generate Thread Title: X", '**Title:** "X"'. A label is a line-leading run of
// at most three words ending in the word "title", followed by a colon, with
// optional bold around it. "title" inside a real name ("Title bar layout fix",
// "Fix page title rendering") is not followed by a colon there and survives.
const LABEL = /^(\*\*)?\s*(?:[\p{L}\p{N}'-]+\s+){0,3}title\s*(?:\1)?\s*:\s*(?:\1)?\s*/iu
const WRAPPERS = [
  ["**", "**"],
  ['"', '"'],
  ["'", "'"],
  ["\u201c", "\u201d"],
  ["\u2018", "\u2019"],
] as const
// The title agent has no tools, so a model may write a tool call or a setting as text:
// `<invoke_tool name="read">`, `</function_calls>`, `<reasoning_effort>5</reasoning_effort>`.
// A line is markup only when nothing that names something is left after removing every
// element with plain text inside (`<a ...>text</a>`) and then every remaining tag. A title
// that mentions a tag among other words ("HTML <title> tag audit") keeps those words.
const ELEMENT = /<([A-Za-z][\w:.-]*)(?:\s[^<>]*)?>[^<]*<\/\1\s*>/g
const TAG = /<\/?[A-Za-z][\w:.-]*(?:\s[^<>]*)?\/?>/g

// The session title: the first line of the title model's answer that still names
// something once its reasoning, labels, wrappers and markup are set aside. When the
// answer has no such line (empty, label-only, only markup), the first such line of the
// user's prompt, after the Vibeterm delivery head it may start with. Undefined when
// neither has one, so the session keeps its default title.
export function clean(answer: string, prompt = "") {
  return (
    firstLine(answer.replace(/<think>[\s\S]*?<\/think>\s*/g, "")) ??
    firstLine(splitVibetermHead(prompt)?.body ?? prompt)
  )
}

function firstLine(text: string) {
  const title = text
    .split("\n")
    .map((line) => strip(line).replace(/\s+/g, " "))
    .find((line) => /[\p{L}\p{N}]/u.test(line) && !markupOnly(line))
  if (!title) return
  return title.length > 100 ? title.substring(0, 97) + "..." : title
}

function strip(line: string): string {
  const trimmed = line.trim()
  const wrapper = WRAPPERS.find(
    ([open, close]) =>
      trimmed.length >= open.length + close.length &&
      trimmed.startsWith(open) &&
      trimmed.endsWith(close) &&
      !trimmed.slice(open.length, -close.length).includes(open) &&
      !trimmed.slice(open.length, -close.length).includes(close),
  )
  if (wrapper) return strip(trimmed.slice(wrapper[0].length, -wrapper[1].length))
  const unlabeled = trimmed.replace(LABEL, "")
  if (unlabeled !== trimmed) return strip(unlabeled)
  return trimmed
}

function markupOnly(line: string): boolean {
  const unwrapped = line.replace(ELEMENT, "")
  if (unwrapped !== line) return markupOnly(unwrapped)
  return !/[\p{L}\p{N}]/u.test(line.replace(TAG, ""))
}

export * as SessionTitle from "./title"
