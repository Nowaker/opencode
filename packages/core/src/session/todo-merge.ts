export * as TodoMerge from "./todo-merge"

import type { SessionTodo } from "@opencode-ai/schema/session-todo"

/*
 * A to-do list whose items keep their number for good. A call names only what changes: a known number changes the
 * fields that are sent, an item without a number is added, and everything else stays as it is.
 *
 * The number is the row's `position`, so it needs no column of its own, and every reader of the table still gets the
 * list in its order. Older versions write positions from 0 at every call; this one starts at 1, so a row at 0 tells
 * that the list was last written by one of them. What the model knows as 12 may be another item then, so such a list gets
 * numbers above all it has seen, and a change to an old number is refused instead of made to the wrong item.
 */
export type Item = Required<SessionTodo.Info>
export type Change = SessionTodo.Change

export interface Result {
  readonly list: readonly Item[]
  readonly changed: readonly { readonly before: Item; readonly after: Item }[]
  readonly added: readonly Item[]
  /** Items sent without a number that are on the list already, just as they were sent. */
  readonly known: readonly Item[]
  readonly refused: readonly string[]
  /** An older version wrote the list, and its items got new numbers just now. */
  readonly renumbered?: boolean
}

export const open = (item: { readonly status: string }) => item.status !== "completed" && item.status !== "cancelled"

/** How far above the last number one that the model chose may be: enough for any list, and nothing a slip of a digit makes. */
const AHEAD = 1_000

export const rewritten = (rows: readonly { readonly position: number }[]) => rows.some((row) => row.position === 0)

/**
 * Rows in the table's order, with the number each one goes by. `used` is the highest number the session has seen. A
 * reader that doesn't know it shows an older version's list from 1, so the new numbers start above those too.
 */
export function numbered(rows: readonly (Omit<Item, "id"> & { readonly position: number })[], used = 0): Item[] {
  const first = !rewritten(rows) ? 0 : used > 0 ? Math.max(used, rows.length) + 1 : 1
  return rows
    .toSorted((a, b) => a.position - b.position)
    .map((row) => ({ id: row.position + first, content: row.content, status: row.status, priority: row.priority }))
}

export function merge(before: readonly Item[], changes: readonly Change[], used = 0): Result {
  const list = new Map(before.map((item) => [item.id, item]))
  const added = new Set<number>()
  const known = new Set<number>()
  const refused: string[] = []
  const last = () => Math.max(used, ...list.keys())

  // An item without a number goes by its text: that is how a call with the whole list still finds its items, each once.
  const byNumber = changes.some((change) => change.id !== undefined)
  const found = new Set(changes.flatMap((change) => change.id ?? []))
  const byText = (change: Change, content: string) => {
    const same = [...list.values()].filter((item) => item.content.trim() === content && !found.has(item.id))
    const item = same.find(open) ?? (change.status && !byNumber ? same[0] : undefined)
    if (item) found.add(item.id)
    return item
  }

  for (const change of changes) {
    const content = change.content?.trim()
    const old = change.id !== undefined ? list.get(change.id) : content ? byText(change, content) : undefined
    if (old) {
      const next = {
        id: old.id,
        content: content || old.content,
        status: change.status || old.status,
        priority: change.priority || old.priority,
      }
      if (same(old, next)) {
        if (change.id === undefined) known.add(old.id)
        continue
      }
      list.set(old.id, next)
      continue
    }
    if (change.id !== undefined && (!content || change.id <= last() || change.id > last() + AHEAD)) {
      refused.push(
        `${change.id} is not on the list, whose last number is ${last()}${content ? "; to add an item, leave its number out" : ""}`,
      )
      continue
    }
    if (!content) {
      refused.push("an item needs its number, or a text to be added")
      continue
    }
    const id = change.id ?? last() + 1
    list.set(id, { id, content, status: change.status || "pending", priority: change.priority || "medium" })
    added.add(id)
  }

  return {
    list: [...list.values()].toSorted((a, b) => a.id - b.id),
    changed: before.flatMap((item) => {
      const after = list.get(item.id)!
      return same(item, after) ? [] : [{ before: item, after }]
    }),
    added: [...added].map((id) => list.get(id)!),
    known: [...known].map((id) => list.get(id)!),
    refused,
  }
}

const same = (a: Item, b: Item) => a.content === b.content && a.status === b.status && a.priority === b.priority

const STATUSES = ["in_progress", "pending", "completed", "cancelled"]
/** Enough of an item closed by its number to notice a wrong number. */
const NAMED = 48
const LISTED = 200
const REPLACED = 600

function cut(text: string, length: number) {
  const line = text.replace(/\s+/gu, " ").trim()
  return line.length > length ? `${line.slice(0, length - 1).trimEnd()}…` : line
}

function ranges(ids: readonly number[]) {
  return ids
    .reduce<[number, number][]>((all, id) => {
      const end = all.at(-1)
      if (end?.[1] === id - 1) end[1] = id
      else all.push([id, id])
      return all
    }, [])
    .map(([from, to]) => (from === to ? `${from}` : `${from}-${to}`))
    .join(", ")
}

/** Whether a new text still reads like the old one. If not, the answer repeats the old text: it may have been another item. */
function alike(before: string, after: string) {
  const words = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}_]{3,}/gu))
  const old = words(before)
  return old.size === 0 || old.intersection(words(after)).size / old.size >= 0.4
}

/** What the model is told. It knows what it sent, so only what it can't know is here. */
export function answer(result: Result, show?: string) {
  const count = (status: string) => result.list.filter((item) => item.status === status).length
  const other = result.list.filter((item) => !STATUSES.includes(item.status)).length
  const head = [
    ...(result.changed.length > 0 ? [`${result.changed.length} changed`] : []),
    ...(result.added.length > 0
      ? [`${result.added.length} added as ${ranges(result.added.map((item) => item.id))}`]
      : []),
  ]
  const reworded = result.changed.filter(({ before, after }) => before.content !== after.content)
  return [
    `${head.join(", ") || "Nothing changed"}. On the list: ${[
      ...STATUSES.map((status) => `${count(status)} ${status}`),
      ...(other > 0 ? [`${other} other`] : []),
    ].join(", ")}.`,
    ...STATUSES.flatMap((status) => {
      const now = result.changed.filter(
        ({ before, after }) => before.status !== after.status && after.status === status,
      )
      return now.length === 0
        ? []
        : [
            `${status}: ${now
              .map(({ before, after }) =>
                before.content === after.content ? `${after.id} "${cut(after.content, NAMED)}"` : `${after.id}`,
              )
              .join(", ")}`,
          ]
    }),
    ...reworded
      .filter(({ before, after }) => !alike(before.content, after.content))
      .map(({ before }) => `${before.id} was: ${cut(before.content, REPLACED)}`),
    ...(result.known.length > 0 && result.known.length < result.list.length
      ? [`Already there unchanged: ${ranges(result.known.map((item) => item.id).toSorted((a, b) => a - b))}`]
      : []),
    ...result.refused.map((reason) => `Not done: ${reason}.`),
    ...(result.renumbered ? ["Another version of OpenCode rewrote this list, so its items have new numbers."] : []),
    ...(count("in_progress") === 0 && count("pending") > 0 ? ["No item is in_progress."] : []),
    ...shown(result.list, show || (result.renumbered ? "open" : undefined)),
  ].join("\n")
}

function shown(list: readonly Item[], show: string | undefined) {
  if (!show?.trim()) return []
  const ids = [...show.matchAll(/(\d+)(?:\s*-\s*(\d+))?/gu)].map(([, from, to]) => [Number(from), Number(to ?? from)])
  const items = list.filter((item) =>
    ids.length > 0 ? ids.some(([from, to]) => from <= item.id && item.id <= to) : show.trim() === "all" || open(item),
  )
  if (items.length === 0) return ["", "No such item is on the list."]
  return [
    "",
    ...items.map(
      (item) =>
        `${item.id} [${item.status}, ${item.priority}] ${ids.length > 0 ? item.content : cut(item.content, LISTED)}`,
    ),
  ]
}
