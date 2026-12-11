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

// Returns the first line of a title model's answer that still names something
// after its reasoning, labels and wrappers are removed, or undefined when none
// does, so a label-only or empty answer never becomes a session title.
export function clean(text: string) {
  const title = text
    .replace(/<think>[\s\S]*?<\/think>\s*/g, "")
    .split("\n")
    .map(strip)
    .find((line) => /[\p{L}\p{N}]/u.test(line))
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

export * as SessionTitle from "./title"
