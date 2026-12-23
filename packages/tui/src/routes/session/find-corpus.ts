import { batch, createSignal } from "solid-js"
import type { TextBufferRenderable } from "@opentui/core"

type FindRecord = {
  readonly id: string
  readonly text: string
}

type LeafPosition = {
  readonly messageID: string
  readonly anchorID: string
  readonly ordinal: number
}

export type FindLeaf<Target = TextBufferRenderable> = FindRecord & LeafPosition & {
  /** Searched however much newer text there is; at most one leaf at a time. */
  readonly uncapped?: boolean
  readonly target?: Target
}

export type FindCorpusSnapshot = {
  readonly records: readonly FindRecord[]
  readonly limited: boolean
}

type CompareLeaves = (first: LeafPosition, second: LeafPosition) => number

const MAX_LEAVES = 2_048
const MAX_TEXT_UNITS = 512 * 1024

/** Use logical keys only: no text, screen rows, or wrap indices. */
export function findLeafID(key: {
  readonly messageID: string
  readonly partID?: string
  readonly kind: string
  readonly blockKey: string | number
}) {
  return JSON.stringify([key.messageID, key.partID ?? null, key.kind, key.blockKey])
}

/** A message found by its own ID, whether or not its footer shows it. */
export function messageIDLeaf(messageID: string) {
  return { id: findLeafID({ messageID, kind: "message-id", blockKey: 0 }), messageID, ordinal: -1, text: messageID, uncapped: true }
}

export function createFindCorpus<Target = TextBufferRenderable>(options: {
  /** Return a new total comparator when transcript order changes. */
  readonly order: () => CompareLeaves
}) {
  type Slot = "mounted" | "projected"
  const leaves = new Map<string, Partial<Record<Slot, { readonly leaf: FindLeaf<Target> }>>>()
  const [revision, setRevision] = createSignal(0)
  const [lookupRevision, setLookupRevision] = createSignal(0)
  let cached: { readonly revision: number; readonly order: CompareLeaves; readonly value: FindCorpusSnapshot } | undefined

  function update(slot: Slot, leaf: FindLeaf<Target>) {
    const id = leaf.id
    const entry = leaves.get(id) ?? {}
    const before = entry.mounted?.leaf ?? entry.projected?.leaf
    const registration = { leaf }
    entry[slot] = registration
    leaves.set(id, entry)
    invalidate(before, entry.mounted?.leaf ?? entry.projected?.leaf)
    return () => {
      if (entry[slot] !== registration) return
      const before = entry.mounted?.leaf ?? entry.projected?.leaf
      delete entry[slot]
      const after = entry.mounted?.leaf ?? entry.projected?.leaf
      if (!after) leaves.delete(id)
      invalidate(before, after)
    }
  }

  function invalidate(before: FindLeaf<Target> | undefined, after: FindLeaf<Target> | undefined) {
    batch(() => {
      setLookupRevision((value) => value + 1)
      if (
        before?.text !== after?.text ||
        before?.messageID !== after?.messageID ||
        before?.anchorID !== after?.anchorID ||
        before?.ordinal !== after?.ordinal
      ) setRevision((value) => value + 1)
    })
  }

  function snapshot(): FindCorpusSnapshot {
    const current = revision()
    const order = options.order()
    if (cached?.revision === current && cached.order === order) return cached.value

    const ordered = Array.from(leaves.values(), (entry) => entry.mounted?.leaf ?? entry.projected?.leaf)
      .filter((leaf) => leaf !== undefined)
      .sort((a, b) => order(b, a))
    const records: FindRecord[] = []
    let units = MAX_TEXT_UNITS
    let slots = MAX_LEAVES
    // Keep the newest searchable suffix: skip leaves that can never fit, but stop at the first that could fit in a fresh budget.
    for (const leaf of ordered) {
      if (leaf.uncapped) {
        records.push({ id: leaf.id, text: leaf.text })
        continue
      }
      if (leaf.text.length > MAX_TEXT_UNITS) continue
      if (slots === 0 || leaf.text.length > units) slots = 0
      else {
        records.push({ id: leaf.id, text: leaf.text })
        slots--
        units -= leaf.text.length
      }
    }
    const value = { records: records.reverse(), limited: records.length < ordered.length }
    cached = { revision: current, order, value }
    return value
  }

  function lookup(id: string, expectedText?: string): FindLeaf<Target> | undefined {
    lookupRevision()
    const entry = leaves.get(id)
    const mounted = entry?.mounted?.leaf
    const projected = entry?.projected?.leaf
    if (expectedText === undefined) return mounted ?? projected
    if (mounted?.text === expectedText) return mounted
    if (projected?.text === expectedText) return projected
  }

  return {
    /** Register only exact, eligible render text. The caller owns async generation checks. */
    register: (leaf: FindLeaf<Target>) => update("mounted", leaf),
    registerProjected: (leaf: FindLeaf<never>) => update("projected", leaf),
    snapshot,
    lookup,
  }
}
