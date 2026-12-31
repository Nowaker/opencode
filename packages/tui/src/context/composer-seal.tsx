import { KeyEvent, PasteEvent, type CliRenderer } from "@opentui/core"
import { useRenderer } from "@opentui/solid"
import { onCleanup, useContext } from "solid-js"
import { createSimpleContext } from "./helper"

/**
 * Holds everything a person can do in this TUI while a plugin decides whether it may go away. Keys and pastes are kept
 * and handed on in order when the hold ends; mouse input is ignored.
 */
function createComposerSeal(renderer: CliRenderer) {
  const keys = renderer.keyInput
  let held:
    | {
        readonly input: (KeyEvent | PasteEvent)[]
        readonly waiting: (() => void)[]
        readonly mouse: boolean
        readonly onInput?: () => void
      }
    | undefined
  let inFlight = 0

  const keep = (event: KeyEvent | PasteEvent) => {
    if (held?.input.push(event) === 1) held.onInput?.()
  }
  const key = (event: KeyEvent) => {
    if (!held) return
    event.preventDefault()
    event.stopPropagation()
    keep(new KeyEvent(event))
  }
  const paste = (event: PasteEvent) => {
    if (!held) return
    event.preventDefault()
    event.stopPropagation()
    keep(new PasteEvent(event.bytes.slice(), event.metadata))
  }
  const unlisten = () => {
    keys.off("keypress", key)
    keys.off("keyrelease", key)
    keys.off("paste", paste)
  }

  function release() {
    if (!held) return
    const ended = held
    held = undefined
    unlisten()
    if (renderer.isDestroyed) return
    ended.waiting.forEach((work) => work())
    ended.input.forEach((event) =>
      event instanceof KeyEvent ? keys.processParsedKey(event) : keys.processPaste(event.bytes, event.metadata),
    )
    if (ended.mouse) renderer.useMouse = true
  }
  onCleanup(release)

  return {
    sealed: () => held !== undefined,
    /** Work already started can still change what the composer holds, or lose what it just gave away. */
    busy: () => inFlight > 0,
    track<T>(work: Promise<T>): Promise<T> {
      inFlight++
      return work.finally(() => inFlight--)
    },
    /** Runs `work` now, or once the seal ends. */
    whenOpen(work: () => void) {
      if (held) held.waiting.push(work)
      else work()
    },
    /** The caller has checked that nothing is sealed or in flight. Returns the release of this seal alone. */
    acquire(onInput?: () => void) {
      const own = { input: [], waiting: [], mouse: renderer.useMouse, onInput }
      // First, since the renderer refuses it while it is suspended.
      if (own.mouse) renderer.useMouse = false
      held = own
      // Listeners added since would see input first, so these go in front only now.
      keys.prependListener("keypress", key)
      keys.prependListener("keyrelease", key)
      keys.prependListener("paste", paste)
      return () => {
        if (held !== own) return false
        release()
        return true
      }
    },
  }
}

export const {
  context: ComposerSealContext,
  use: useComposerSeal,
  provider: ComposerSealProvider,
} = createSimpleContext({ name: "ComposerSeal", init: () => createComposerSeal(useRenderer()) })

/** For a component that stories and tests also show without the app around it. */
export function useOptionalComposerSeal() {
  return useContext(ComposerSealContext)
}
