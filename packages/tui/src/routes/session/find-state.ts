import { batch, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js"
import type { FindMatch, FindQuery } from "./find-matcher"
import { runFindSearch } from "./find-search"

type Corpus = {
  readonly records: readonly { readonly id: string; readonly text: string }[]
  readonly limited: boolean
}
type Direction = "next" | "prev"
type Request = { readonly query: FindQuery }
type Status =
  | { readonly kind: "idle" | "empty" | "working" | "ready" }
  | { readonly kind: "error"; readonly error: "timeout" | "failed" | "query-too-long" }
  | { readonly kind: "error"; readonly error: "invalid-pattern"; readonly reason: string }

const MAX_QUERY_LENGTH = 4096
const SEARCH_DELAY_MS = 100
const NO_MATCHES: readonly FindMatch[] = []

function sameMatch(first: FindMatch, second: FindMatch | undefined) {
  return first.id === second?.id && first.start === second.start && first.end === second.end
}

export function createFindState(options: {
  readonly corpus: () => Corpus
  readonly routeID: () => string | undefined
  readonly jump: (match: FindMatch) => void
  readonly older?: () => readonly { readonly match: FindMatch; readonly text: string }[]
  readonly order?: (first: FindMatch, second: FindMatch) => number
  readonly pick?: (input: {
    readonly hits: readonly FindMatch[]
    readonly activeIndex: number
    readonly direction: Direction
    readonly limited: boolean
  }) => FindMatch | undefined
}) {
  const [opened, setOpened] = createSignal<{ readonly routeID: string | undefined }>()
  const [query, updateQuery] = createSignal<FindQuery>({ text: "", regex: false, caseSensitive: false, wholeWord: false })
  const [status, setStatus] = createSignal<{ readonly request: Request; readonly value: Status }>()
  const [results, setResults] = createSignal<{
    readonly request: Request
    readonly matches: readonly FindMatch[]
    readonly limited: boolean
    readonly leaves: ReturnType<typeof indexHitLeaves>
    readonly loadedIDs: ReadonlySet<string>
  }>()
  const [selection, setSelection] = createSignal<{ readonly request: Request; readonly match: FindMatch }>()
  let pending: { readonly request: Request; readonly direction: Direction } | undefined
  let retrySearch: (() => void) | undefined

  const isOpen = createMemo(() => {
    const current = opened()
    return current !== undefined && current.routeID === options.routeID()
  })
  const request = createMemo<Request | undefined>(() => (isOpen() ? { query: query() } : undefined))
  const state = (): Status => {
    const current = request()
    if (!current) return { kind: "idle" }
    if (!current.query.text) return { kind: "empty" }
    if (current.query.text.length > MAX_QUERY_LENGTH) return { kind: "error", error: "query-too-long" }
    const latest = status()
    return latest?.request === current ? latest.value : { kind: "working" }
  }
  const currentResults = createMemo(() => {
    const latest = results()
    return latest?.request === request() ? latest : undefined
  })
  const merged = createMemo(() => {
    const loaded = currentResults()
    const text = request()?.query.text
    const older = text && text.length <= MAX_QUERY_LENGTH ? options.older?.() : undefined
    if (!older?.length) return loaded

    const leaves = new Map(loaded?.leaves)
    const olderLeaves = new Map<string, { readonly text: string; readonly matches: FindMatch[] }>()
    const seen = new Set<string>()
    const hits = [...(loaded?.matches ?? NO_MATCHES)]
    for (const { match, text } of older) {
      if (loaded?.loadedIDs.has(match.id)) continue
      const leaf = olderLeaves.get(match.id)
      if (leaf && leaf.text !== text) continue
      const key = JSON.stringify([match.id, match.start, match.end])
      if (seen.has(key)) continue
      seen.add(key)
      if (leaf) leaf.matches.push(match)
      else olderLeaves.set(match.id, { text, matches: [match] })
      hits.push(match)
    }
    for (const [id, leaf] of olderLeaves) leaves.set(id, leaf)
    return { matches: options.order ? hits.sort(options.order) : hits, leaves }
  })
  const matches = () => merged()?.matches ?? NO_MATCHES
  const limited = () => currentResults()?.limited ?? false
  const activeIndex = createMemo(() => {
    const selected = selection()
    return selected && selected.request === request()
      ? matches().findIndex((match) => sameMatch(match, selected.match))
      : -1
  })
  const active = () => matches()[activeIndex()]
  /** The choice of the active match: a new object each time find goes to one. */
  const chosen = () => (activeIndex() === -1 ? undefined : selection())

  function setActive(match: FindMatch | undefined) {
    const current = request()
    if (!current) return
    if (!match) {
      pending = undefined
      setSelection(undefined)
      return
    }
    const hit = matches().find((candidate) => sameMatch(candidate, match))
    if (!hit) return
    pending = undefined
    setSelection({ request: current, match: hit })
    return hit
  }

  function select(match: FindMatch) {
    const hit = setActive(match)
    if (hit) options.jump(hit)
  }

  function step(direction: Direction) {
    const current = request()
    if (!current) return
    if (state().kind === "working") {
      pending = { request: current, direction }
      return
    }
    if (state().kind !== "ready") return
    const hits = matches()
    const index = activeIndex()
    if (options.pick) {
      const hit = options.pick({ hits, activeIndex: index, direction, limited: limited() })
      if (hit) select(hit)
      return
    }
    if (hits.length === 0) return
    const offset = direction === "next" ? 1 : -1
    const start = index < 0 ? (direction === "next" ? -1 : hits.length) : index
    const target = start + offset
    const hit = hits[limited() ? target : (target + hits.length) % hits.length]
    if (hit) select(hit)
  }

  createEffect(on(options.routeID, (routeID) => {
    if (opened()?.routeID !== routeID) setOpened(undefined)
  }, { defer: true }))

  createEffect(on(request, (currentRequest) => {
    if (pending?.request !== currentRequest) pending = undefined
    setResults(undefined)
    if (!currentRequest?.query.text || currentRequest.query.text.length > MAX_QUERY_LENGTH) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    let running = false
    let latest: Corpus | undefined

    const schedule = () => {
      if (running || timer !== undefined) return
      setStatus({ request: currentRequest, value: { kind: "working" } })
      timer = setTimeout(() => {
        timer = undefined
        const snapshot = latest
        if (!snapshot) return
        running = true
        void runFindSearch(currentRequest.query, snapshot.records, controller.signal).then((outcome) => {
          if (controller.signal.aborted || request() !== currentRequest) return
          running = false
          batch(() => {
            switch (outcome.kind) {
              case "ok": {
                setResults({
                  request: currentRequest,
                  matches: outcome.matches,
                  limited: snapshot.limited || outcome.limited,
                  leaves: indexHitLeaves(snapshot.records, outcome.matches),
                  loadedIDs: new Set(snapshot.records.map((record) => record.id)),
                })
                setStatus({ request: currentRequest, value: { kind: "ready" } })
                return
              }
              case "invalid-pattern":
                setStatus({ request: currentRequest, value: { kind: "error", error: outcome.kind, reason: outcome.reason } })
                return
              case "cancelled":
                return
              case "failed":
              case "timeout":
                setStatus({ request: currentRequest, value: { kind: "error", error: outcome.kind } })
                return
              default:
                outcome satisfies never
            }
          })
          const move = pending
          if (move?.request === currentRequest) {
            pending = undefined
            if (outcome.kind === "ok") step(move.direction)
          }
          // Publish this result even if the transcript changed while the worker ran.
          if (!controller.signal.aborted && request() === currentRequest && latest !== snapshot) schedule()
        })
      }, SEARCH_DELAY_MS)
    }

    onCleanup(() => {
      retrySearch = undefined
      clearTimeout(timer)
      controller.abort()
    })
    retrySearch = schedule
    createEffect(() => {
      latest = options.corpus()
      schedule()
    })
  }))

  return {
    isOpen,
    open: () => {
      if (!isOpen()) setOpened({ routeID: options.routeID() })
    },
    close: () => setOpened(undefined),
    query,
    setQuery: (text: string) => updateQuery((previous) => previous.text === text ? previous : { ...previous, text }),
    toggleMode: (mode: Exclude<keyof FindQuery, "text">) => updateQuery((previous) => ({ ...previous, [mode]: !previous[mode] })),
    state,
    matches,
    searchedText: (id: string) => merged()?.leaves.get(id)?.text,
    matchesFor: (id: string, text: string) => {
      const leaf = merged()?.leaves.get(id)
      return leaf?.text === text ? leaf.matches : NO_MATCHES
    },
    active,
    activeIndex,
    chosen,
    select,
    setActive,
    step,
    retry: () => {
      const current = state()
      if (current.kind === "error" && (current.error === "failed" || current.error === "timeout")) retrySearch?.()
    },
    count: () => matches().length,
    limited,
  }
}

function indexHitLeaves(records: Corpus["records"], matches: readonly FindMatch[]) {
  const byID = new Map<string, FindMatch[]>()
  for (const match of matches) {
    const hits = byID.get(match.id)
    if (hits) hits.push(match)
    else byID.set(match.id, [match])
  }
  const leaves = new Map<string, { readonly text: string; readonly matches: readonly FindMatch[] }>()
  if (byID.size === 0) return leaves
  for (const record of records) {
    const hits = byID.get(record.id)
    if (hits) leaves.set(record.id, { text: record.text, matches: hits })
  }
  return leaves
}
