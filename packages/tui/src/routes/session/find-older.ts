import { createComputed, createMemo, createSignal, onCleanup } from "solid-js"
import { readFindHistoryPage } from "./find-history"
import type { FindHistoryPage } from "./find-history"
import { scanFindHistoryPage } from "./find-history-scan"
import type { FindHistoryCoverage, FindHistoryHit, FindHistorySnapshot } from "./find-history-scan"
import { searchRecords } from "./find-matcher"

type Scan = Parameters<typeof scanFindHistoryPage>[0]
type ScanResult = Awaited<ReturnType<typeof scanFindHistoryPage>>
type Page = Extract<FindHistoryPage, { type: "page" }>
type ReadFailure = Extract<FindHistoryPage, { type: "failed" }>["reason"]
type Window = { readonly hit: FindHistoryHit; readonly records: Page["records"] }
type ShowResult =
  | { readonly kind: "shown" | "cancelled" }
  | { readonly kind: "failed"; readonly reason: ReadFailure | "missing-message" | "unknown-hit" }
type Status =
  | { readonly kind: "idle" | "scanning" | "ready" | "exhausted" | "limit" }
  | Pick<Extract<ScanResult, { kind: "incomplete" }>, "kind" | "reason">
  | Extract<ScanResult, { kind: "invalid-pattern" }>

type Options = Pick<Scan, "session" | "project"> & {
  readonly routeID: () => string
  readonly enabled: () => boolean
  readonly query: () => Scan["query"] | undefined
  readonly gap: () => Scan["gap"] | undefined
}

const maxHits = 1_000
const maxCharacters = 500_000
const empty: readonly FindHistorySnapshot[] = []

export function createFindOlder(options: Options) {
  const context = createMemo(() => {
    if (!options.enabled()) return
    const sessionID = options.routeID()
    const query = options.query()
    const gap = options.gap()
    if (!query?.text || !gap || gap.hidden === 0) return
    const key = JSON.stringify([sessionID, query.text, query.regex, query.caseSensitive, query.wholeWord,
      gap.before.id, gap.before.time, gap.pinned?.id, gap.pinned?.time, gap.hidden])
    return { key, sessionID, query, gap }
  }, undefined, { equals: (left, right) => left?.key === right?.key })
  type Context = NonNullable<ReturnType<typeof context>>
  type State = {
    readonly owner: Context
    readonly coverage?: FindHistoryCoverage
    readonly matches: readonly FindHistorySnapshot[]
    readonly characters: number
    readonly status: Status
  }
  const [saved, save] = createSignal<State>()
  const state = () => {
    const current = saved()
    return current?.owner === context() ? current : undefined
  }
  const [selection, select] = createSignal<{ readonly owner: Context; readonly page: Window }>()
  let scanning: { readonly owner: Context; readonly abort: AbortController } | undefined
  let showing: { readonly owner: Context; readonly abort: AbortController } | undefined

  createComputed(() => {
    const owner = context()
    onCleanup(() => {
      if (scanning?.owner === owner) scanning?.abort.abort()
      if (showing?.owner === owner) showing?.abort.abort()
      save((value) => value?.owner === owner ? undefined : value)
      select((value) => value?.owner === owner ? undefined : value)
    })
  })
  onCleanup(() => {
    scanning?.abort.abort()
    showing?.abort.abort()
  })

  async function scan() {
    const owner = context()
    if (!owner || (scanning?.owner === owner && !scanning.abort.signal.aborted)) return
    const previous: State = state() ?? { owner, matches: empty, characters: 0, status: { kind: "idle" } }
    if (previous.coverage?.exhausted || previous.status.kind === "limit" || previous.status.kind === "invalid-pattern") return
    const validation = searchRecords(owner.query, [], 0)
    if (validation.kind === "invalid-pattern") {
      save({ ...previous, status: validation })
      return
    }
    scanning?.abort.abort()
    const request = { owner, abort: new AbortController() }
    scanning = request
    save({ ...previous, status: { kind: "scanning" } })
    try {
      const result = await scanFindHistoryPage({ ...owner, session: options.session, project: options.project,
        previous: previous.coverage, signal: request.abort.signal })
      if (scanning !== request || request.abort.signal.aborted || context() !== owner) return
      switch (result.kind) {
        case "cancelled": save(previous); return
        case "invalid-pattern": save({ ...previous, status: result }); return
        case "incomplete": save({ ...previous, coverage: result.coverage, status: { kind: "incomplete", reason: result.reason } }); return
        case "page": {
          const characters = previous.characters + result.hits.reduce((sum, hit) => sum + hit.text.length, 0)
          if (previous.matches.length + result.hits.length > maxHits || characters > maxCharacters) {
            save({ ...previous, status: { kind: "limit" } })
            return
          }
          save({ owner, coverage: result.coverage, matches: [...result.hits, ...previous.matches], characters,
            status: { kind: result.coverage.exhausted ? "exhausted" : "ready" } })
          return
        }
      }
      result satisfies never
    } finally {
      if (scanning === request) {
        scanning = undefined
        save((value) => value?.owner === owner && value.status.kind === "scanning" ? previous : value)
      }
    }
  }

  function hide() {
    showing?.abort.abort()
    showing = undefined
    select(undefined)
  }

  async function show(hit: FindHistoryHit): Promise<ShowResult> {
    const owner = context()
    if (!owner) return { kind: "cancelled" }
    const match = state()?.matches.find((item) => item.match === hit)?.match
    if (!match) return { kind: "failed", reason: "unknown-hit" }
    hide()
    const request = { owner, abort: new AbortController() }
    showing = request
    const page = await readFindHistoryPage({ session: options.session, sessionID: owner.sessionID,
      before: match.before, signal: request.abort.signal })
    if (showing !== request || request.abort.signal.aborted || context() !== owner) return { kind: "cancelled" }
    showing = undefined
    if (page.type === "cancelled") return { kind: "cancelled" }
    if (page.type === "failed") return { kind: "failed", reason: page.reason }
    const record = page.records.find((item) => item.info.id === match.messageID)
    if (!record) return { kind: "failed", reason: "missing-message" }
    select({ owner, page: { hit: match, records: [record] } })
    return { kind: "shown" }
  }

  return {
    matches: () => state()?.matches ?? empty,
    coverage: () => state()?.coverage,
    status: (): Status => state()?.status ?? { kind: "idle" },
    window: () => {
      const selected = selection()
      if (selected?.owner === context()) return selected?.page
    },
    scan,
    show,
    hide,
  }
}
