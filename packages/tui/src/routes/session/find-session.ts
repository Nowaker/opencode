import { CliRenderEvents, type ScrollBoxRenderable, type TextBufferRenderable } from "@opentui/core"
import { useRenderer } from "@opentui/solid"
import { createEffect, createMemo, createSignal, on, onCleanup } from "solid-js"
import type { PromptRef } from "../../component/prompt"
import { selectedForeground, useTheme } from "../../context/theme"
import { createFindCorpus, messageIDLeaf, type FindLeaf } from "./find-corpus"
import { findContrast } from "./find-contrast"
import { findBodyAnchor } from "./find-body-index"
import { useFindFocus } from "./find-focus"
import { findMatchScrollTop, findViewportMatch, type FindRenderable } from "./find-jump"
import { namedMessageID, type FindMatch } from "./find-matcher"
import { createFindOlder } from "./find-older"
import { bindFindPreview, displayOffset, type FindDisplay } from "./find-preview-render"
import { bindFindLeaf } from "./find-render"
import { bindFindRich } from "./find-rich-render"
import { createFindState } from "./find-state"

type Position = Pick<FindLeaf, "messageID" | "anchorID" | "ordinal"> & { readonly messageTime?: number }
type Leaf = Omit<FindLeaf, "target" | "text">
type Older = Omit<Parameters<typeof createFindOlder>[0], "routeID" | "enabled" | "query">

export function useSessionFind(input: {
  readonly sessionID: () => string
  readonly available: () => boolean
  readonly prompt: () => PromptRef | undefined
  readonly scroll: () => ScrollBoxRenderable | undefined
  readonly order: () => (left: Position, right: Position) => number
  readonly partial: () => boolean
  readonly older?: Older
  /** Where a loaded message starts in the transcript, by its ID. */
  readonly messageAnchor?: (messageID: string) => string | undefined
  readonly locate?: (id: string) => Position | undefined
  readonly onJump?: () => void
}) {
  const renderer = useRenderer()
  const { theme } = useTheme()
  const loaded = createFindCorpus<FindRenderable>({ order: input.order })
  const previewTargets = createFindCorpus<FindRenderable>({ order: input.order })
  const mappedTargets = createFindCorpus<FindRenderable>({ order: input.order })
  let pending: (() => void) | undefined
  let pendingRestore: (() => void) | undefined
  let older: ReturnType<typeof createFindOlder> | undefined
  let lastPosition: { anchor: string; offset: number } | undefined
  const [revealError, setRevealError] = createSignal(false)
  const viewport = () => {
    const scroll = input.scroll()
    return scroll && { scroll, lookup }
  }
  const find = createFindState({
    corpus: loaded.snapshot,
    routeID: input.sessionID,
    older: () => older?.matches() ?? [],
    order: (first, second) => {
      if (first.id === second.id) return first.start - second.start
      const left = position(first.id)
      const right = position(second.id)
      if (left && right && left.messageID === right.messageID) return left.ordinal - right.ordinal
      return left && right ? input.order()(left, right) : 0
    },
    pick: (request) => {
      const view = viewport()
      const match = findViewportMatch({ ...request, limited: request.limited || partial() }, view)
      const pinned = input.older?.gap()?.pinned
      if (!match || !pinned || older?.coverage()?.exhausted) return match
      // What the gap may hide does not matter to a query that names this very message.
      const named = namedMessageID(find.query())
      if (named && match.id === messageIDLeaf(named).id) return match
      const at = position(match.id)
      if (!at) return
      const anchor = { messageID: pinned.id, anchorID: pinned.id, ordinal: Number.MAX_SAFE_INTEGER, messageTime: pinned.time }
      const beforeGap = (value: Position) => input.order()(value, anchor) <= 0
      const active = request.hits[request.activeIndex]
      const selected = active && position(active.id)
      if (selected) return beforeGap(selected) === beforeGap(at) ? match : undefined
      const divider = view?.scroll.getChildren().find((child) => child.id === "hidden-messages")
      if (!view || !divider) return match
      return (view.scroll.viewport.y < divider.y) === beforeGap(at) ? match : undefined
    },
    jump,
  })
  if (input.older) {
    older = createFindOlder({
      ...input.older,
      routeID: input.sessionID,
      enabled: find.isOpen,
      query: find.query,
    })
  }
  createEffect(() => {
    const messageID = find.isOpen() ? namedMessageID(find.query()) : undefined
    const anchorID = messageID && input.messageAnchor?.(messageID)
    if (messageID && anchorID) onCleanup(loaded.registerProjected({ ...messageIDLeaf(messageID), anchorID }))
  })
  const olderView = older?.window ?? (() => undefined)
  const olderByID = createMemo(() => new Map(older?.matches().map(({ match }) => [match.id, match])))
  const partial = () => input.partial() || older?.coverage()?.partial === true || !!input.older?.gap() && !older?.coverage()?.exhausted
  const revealed = createMemo(() => {
    const hit = find.active()
    if (hit) return position(hit.id)?.anchorID
  })
  /** What find is on, while that is in one of these rows. */
  const revealing = (...anchorIDs: string[]) => {
    const at = revealed()
    return at !== undefined && anchorIDs.includes(at) ? find.chosen() : undefined
  }
  const focus = useFindFocus({
    opened: find.isOpen,
    open: find.open,
    close: find.close,
    available: input.available,
    prompt: input.prompt,
    transcript: input.scroll,
  })

  function position(id: string) {
    const known = loaded.lookup(id) ?? input.locate?.(id)
    const history = olderByID().get(id)
    if (!history) return known
    return {
      anchorID: known?.anchorID ?? findBodyAnchor(id) ?? history.messageID,
      messageID: history.messageID,
      ordinal: history.leafOrdinal,
      messageTime: history.messageTime,
    }
  }

  function lookup(id: string) {
    const text = find.searchedText(id)
    if (text !== undefined) return mappedTargets.lookup(id, text) ?? previewTargets.lookup(id, text) ?? loaded.lookup(id, text)
  }

  function activeIs(hit: FindMatch) {
    const active = find.active()
    return active?.id === hit.id && active.start === hit.start && active.end === hit.end
  }

  async function jump(hit: FindMatch) {
    pending?.()
    pendingRestore?.()
    setRevealError(false)
    const sessionID = input.sessionID()
    const history = older?.matches().find((entry) => entry.match === hit)?.match
    if (history && older) {
      const scroll = input.scroll()
      if (!olderView() && scroll && !lastPosition) {
        const node = scroll.getChildren().find((child) => child.visible && child.y + child.height > scroll.viewport.y)
        if (node) lastPosition = { anchor: node.id, offset: node.y - scroll.viewport.y }
      }
      if (olderView()?.hit.messageID !== history.messageID) {
        const result = await older.show(history)
        if (sessionID !== input.sessionID() || !activeIs(hit) || result.kind === "cancelled") return
        if (result.kind === "failed") {
          setRevealError(true)
          find.setActive(undefined)
          restorePosition()
          return
        }
      }
    } else {
      lastPosition = undefined
      older?.hide()
    }
    input.onJump?.()
    // Scroll after a match has opened its fold and the scrollbox's own anchor has settled.
    const move = () => {
      if (sessionID !== input.sessionID() || !activeIs(hit)) return cancel()
      const view = viewport()
      if (!view) return cancel()
      const top = findMatchScrollTop(view, hit)
      if (top !== undefined) view.scroll.scrollTo(top)
      if (lookup(hit.id)?.target && top !== undefined) cancel()
    }
    const cancel = () => {
      renderer.off(CliRenderEvents.FRAME, move)
      clearTimeout(timer)
      if (pending === cancel) pending = undefined
    }
    const timer = setTimeout(cancel, 750)
    pending = cancel
    renderer.on(CliRenderEvents.FRAME, move)
    renderer.requestRender()
  }

  function restorePosition() {
    pendingRestore?.()
    const mark = lastPosition
    lastPosition = undefined
    older?.hide()
    if (!mark) return
    const sessionID = input.sessionID()
    const restore = () => {
      cancel()
      if (input.sessionID() !== sessionID) return
      const scroll = input.scroll()
      const node = scroll?.getChildren().find((child) => child.id === mark.anchor)
      if (node && scroll) scroll.scrollBy(node.y - scroll.viewport.y - mark.offset)
    }
    const cancel = () => {
      renderer.off(CliRenderEvents.FRAME, restore)
      if (pendingRestore === cancel) pendingRestore = undefined
    }
    pendingRestore = cancel
    renderer.once(CliRenderEvents.FRAME, restore)
    renderer.requestRender()
  }

  createEffect(on(input.sessionID, () => {
    lastPosition = undefined
    pending?.()
    pendingRestore?.()
  }, { defer: true }))
  createEffect(on([find.isOpen, find.query], () => {
    pending?.()
    setRevealError(false)
    restorePosition()
  }, { defer: true }))
  onCleanup(() => {
    pending?.()
    pendingRestore?.()
  })

  const palette = createMemo(() => ({
    passive: { fg: findContrast(selectedForeground(theme, theme.secondary), theme.secondary), bg: theme.secondary },
    active: { fg: findContrast(selectedForeground(theme, theme.primary), theme.primary), bg: theme.primary },
  }))
  const paint = {
    isOpen: find.isOpen,
    matchesFor: find.matchesFor,
    active: find.active,
    palette,
    register: (leaf: FindLeaf<FindRenderable>) => {
      if (olderView()?.hit.messageID === leaf.messageID) return previewTargets.register(leaf)
      return loaded.register(leaf)
    },
  }

  return {
    find,
    focus,
    revealed,
    revealing,
    olderView,
    older,
    partial,
    revealError,
    registerProjected: loaded.registerProjected,
    bindText: (target: TextBufferRenderable, leaf: Leaf, eligible?: () => boolean) => bindFindLeaf(target, leaf, { ...paint, eligible }),
    bindPreview(target: TextBufferRenderable, leaf: Leaf, display: () => FindDisplay | undefined) {
      bindFindPreview(target, leaf.id, display, paint, (shown) => mappedTargets.register({ ...leaf, text: shown.source, target: {
          display: target,
          offset: (source) => target.plainText === shown.text ? displayOffset(shown.preview, { start: source, end: source + 1 }) : undefined,
      } }))
    },
    bindRich(root: Parameters<typeof bindFindRich>[0], leaf: Parameters<typeof bindFindRich>[1], eligible?: () => boolean) {
      bindFindRich(root, leaf, paint, eligible)
    },
  }
}
