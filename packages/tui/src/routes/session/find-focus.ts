import { CliRenderEvents, type InputRenderable, type Renderable } from "@opentui/core"
import { useRenderer } from "@opentui/solid"
import { createEffect, createSignal, onCleanup, type Accessor } from "solid-js"
import type { PromptRef } from "../../component/prompt"
import type { TuiComposerCaret } from "@opencode-ai/plugin/tui"
import { useTuiConfig } from "../../config"
import { OPENCODE_BASE_MODE, useBindings, useKeymapSelector, useOpencodeModeStack } from "../../keymap"
import { useDialog } from "../../ui/dialog"

export function useFindFocus(options: {
  readonly opened: Accessor<boolean>
  readonly open: () => void
  readonly close: () => void
  readonly available: Accessor<boolean>
  readonly prompt: Accessor<PromptRef | undefined>
  readonly transcript?: Accessor<Renderable | undefined>
}) {
  const config = useTuiConfig()
  const dialog = useDialog()
  const renderer = useRenderer()
  const modes = useOpencodeModeStack()
  const mode = useKeymapSelector(() => modes.current())
  const [input, setInput] = createSignal<InputRenderable>()
  const [pendingOpen, setPendingOpen] = createSignal(false)
  let composerCaret: { prompt: PromptRef; revision: number; caret: TuiComposerCaret } | undefined
  const unblocked = () => options.available() && dialog.stack.length === 0
  const available = () => unblocked() && modes.current() === OPENCODE_BASE_MODE
  const active = () => options.opened() && mode() === OPENCODE_BASE_MODE && available()
  const canOpen = () => {
    const focused = renderer.currentFocusedRenderable
    return (
      available() &&
      (!focused ||
        focused.isDestroyed ||
        focused === input() ||
        options.prompt()?.focused ||
        within(focused, options.transcript?.()))
    )
  }

  function focusInput() {
    const field = input()
    if (!active() || !field || field.isDestroyed || field.focused || !canOpen()) return
    if (within(field, renderer.root)) field.focus()
  }

  function open() {
    // The palette clears the stack before dispatch; the dialog effect may still hold modal mode.
    if (unblocked() && modes.current() === "modal") {
      setPendingOpen(true)
      return true
    }
    if (!canOpen()) return false
    if (!options.opened()) {
      const prompt = options.prompt()
      const handoff = prompt?.handoff
      const caret = handoff?.caret?.()
      composerCaret = prompt && handoff && caret ? { prompt, revision: handoff.revision, caret } : undefined
      options.open()
    }
    focusInput()
    return true
  }

  function close() {
    setPendingOpen(false)
    const field = input()
    const previous = renderer.currentFocusedRenderable
    const restore = active() && (!previous || previous === field)
    const saved = composerCaret
    composerCaret = undefined
    options.close()
    setInput(undefined)
    const focused = renderer.currentFocusedRenderable
    const prompt = options.prompt()
    if (restore && available() && !options.opened() && (!focused || focused === field || focused.isDestroyed || prompt?.focused)) {
      prompt?.focus()
      const handoff = prompt?.handoff
      if (saved && prompt === saved.prompt && handoff?.revision === saved.revision) handoff.place?.(saved.caret)
    }
  }

  createEffect(() => {
    const currentMode = mode()
    if (!unblocked()) {
      if (options.opened()) close()
      else setPendingOpen(false)
      return
    }
    if (!pendingOpen() || currentMode === "modal") return
    setPendingOpen(false)
    if (currentMode === OPENCODE_BASE_MODE) open()
  })
  createEffect(focusInput)

  // The palette clears before dispatching, but dialog.clear() can restore the old composer later.
  function onFocus(focused: Renderable | null) {
    if (!focused || focused === input() || !active()) return
    queueMicrotask(() => {
      if (renderer.currentFocusedRenderable === focused) focusInput()
    })
  }
  renderer.on(CliRenderEvents.FOCUSED_RENDERABLE, onFocus)
  onCleanup(() => {
    renderer.off(CliRenderEvents.FOCUSED_RENDERABLE, onFocus)
    setInput(undefined)
  })

  // Keep the command reachable while the palette is open; only its binding belongs to base mode.
  useBindings(() => ({
    enabled: options.available(),
    commands: [{ name: "session.find", namespace: "palette", title: "Find in chat", category: "Session", run: open }],
  }))
  useBindings(() => ({
    mode: OPENCODE_BASE_MODE,
    enabled: canOpen,
    priority: 2,
    bindings: config.keybinds.get("session.find"),
  }))

  return { active, setInput, open, close }
}

function within(target: Renderable, ancestor: Renderable | undefined) {
  if (!ancestor || ancestor.isDestroyed) return false
  for (let node: Renderable | null = target; node; node = node.parent) {
    if (node === ancestor) return true
  }
  return false
}
