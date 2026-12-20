import { readFindHistoryPage } from "./find-history"
import type { FindHistoryBoundary, FindHistoryPage } from "./find-history"
import type { FindMatch, FindQuery } from "./find-matcher"
import { runFindSearch } from "./find-search"

type PageRequest = Parameters<typeof readFindHistoryPage>[0]
type HistoryRecord = Extract<FindHistoryPage, { type: "page" }>["records"][number]
type Before = PageRequest["before"]
type Leaf = { readonly id: string; readonly text: string }
type Budget = { readonly signal: AbortSignal; readonly maxLeaves: number; readonly maxCharacters: number }
type Projection = { readonly leaves: readonly Leaf[]; readonly complete: boolean; readonly partial?: boolean }

export type FindHistoryCoverage = {
  readonly scanned: number
  readonly unsearchable: number
  readonly partial?: boolean
} & (
  | { readonly exhausted: false; readonly next: Before }
  | { readonly exhausted: true; readonly next: null }
)

type LeafPosition = { readonly messageID: string; readonly messageTime: number; readonly leafOrdinal: number }
export type FindHistoryHit = FindMatch & LeafPosition & { readonly before: Before }
export type FindHistorySnapshot = { readonly match: FindHistoryHit; readonly text: string }

type Options = Omit<PageRequest, "before"> & {
  readonly gap: {
    readonly before: FindHistoryBoundary
    readonly pinned?: FindHistoryBoundary
    readonly hidden?: number
  }
  readonly previous?: FindHistoryCoverage
  readonly query: FindQuery
  readonly project: (record: HistoryRecord, budget: Budget) => Projection | Promise<Projection>
}

type Result =
  | { readonly kind: "cancelled" }
  | { readonly kind: "invalid-pattern"; readonly reason: string }
  | { readonly kind: "page"; readonly coverage: FindHistoryCoverage; readonly hits: readonly FindHistorySnapshot[] }
  | {
      readonly kind: "incomplete"
      readonly coverage: FindHistoryCoverage
      readonly reason: Extract<FindHistoryPage, { type: "failed" }>["reason"] | "coverage" | "projection" | "match-limit" | "failed"
    }

const maxLeaves = 2_000
const maxCharacters = 250_000

// Use a fresh signal and no previous coverage when the query or gap boundaries change.
// A page is atomic: a retry starts at the same locator until the entire page is searchable.
export async function scanFindHistoryPage(options: Options): Promise<Result> {
  const coverage: FindHistoryCoverage = options.previous ?? {
    scanned: 0,
    unsearchable: 0,
    exhausted: false,
    next: options.gap.before,
  }
  const incomplete = (reason: Extract<Result, { kind: "incomplete" }>["reason"]): Result =>
    ({ kind: "incomplete", coverage, reason })
  if (options.signal.aborted) return { kind: "cancelled" }
  if (coverage.exhausted) return { kind: "page", coverage, hits: [] }

  const before = coverage.next
  const page = await readFindHistoryPage({ ...options, before })
  if (options.signal.aborted || page.type === "cancelled") return { kind: "cancelled" }
  if (page.type === "failed") return incomplete(page.reason)

  const pinned = options.gap.pinned
  const records = pinned ? page.records.filter(({ info }) =>
    info.id !== pinned.id && (info.time.created > pinned.time || (info.time.created === pinned.time && info.id > pinned.id)),
  ) : page.records
  const crossedPinned = records.length < page.records.length
  const scanned = coverage.scanned + records.length
  const hidden = options.gap.hidden
  const exhausted = crossedPinned || (page.next === null && !pinned && scanned === hidden)
  if ((page.total !== undefined && page.total <= scanned) ||
    (hidden !== undefined && (exhausted ? scanned !== hidden : pinned ? scanned > hidden : scanned >= hidden)) ||
    (!exhausted && page.next === null)) return incomplete("coverage")

  const leaves: Leaf[] = []
  const owners = new Map<string, { readonly position: LeafPosition; readonly text: string }>()
  let characters = 0
  let unsearchable = coverage.unsearchable
  let partial = coverage.partial
  for (const record of records) {
    const projection = await options.project(record, {
      signal: options.signal,
      maxLeaves: maxLeaves - leaves.length,
      maxCharacters: maxCharacters - characters,
    })
    if (options.signal.aborted) return { kind: "cancelled" }
    if (!projection.complete || projection.leaves.length > maxLeaves - leaves.length) return incomplete("projection")
    partial ||= projection.partial
    if (projection.leaves.length === 0) unsearchable++
    for (const [leafOrdinal, leaf] of projection.leaves.entries()) {
      characters += leaf.text.length
      if (characters > maxCharacters || owners.has(leaf.id)) return incomplete("projection")
      leaves.push(leaf)
      owners.set(leaf.id, {
        position: { messageID: record.info.id, messageTime: record.info.time.created, leafOrdinal },
        text: leaf.text,
      })
    }
  }

  const result = await runFindSearch(options.query, leaves, options.signal)
  if (options.signal.aborted || result.kind === "cancelled") return { kind: "cancelled" }
  if (result.kind === "invalid-pattern") return result
  if (result.kind === "failed" || result.kind === "timeout") return incomplete(result.kind)
  if (result.limited) return incomplete("match-limit")

  const hits = result.matches.flatMap((match) => {
    const owner = owners.get(match.id)
    return owner === undefined ? [] : [{ match: { ...match, ...owner.position, before }, text: owner.text }]
  })
  return {
    kind: "page",
    coverage: {
      scanned, unsearchable, ...(partial ? { partial } : {}),
      ...(exhausted || page.next === null ? { exhausted: true, next: null } : { exhausted: false, next: page.next }),
    },
    hits,
  }
}
