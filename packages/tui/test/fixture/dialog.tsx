/** @jsxImportSource @opentui/solid */
import { InputRenderable, type Renderable } from "@opentui/core"
import { createDefaultOpenTuiKeymap } from "@opentui/keymap/opentui"
import { testRender, useRenderer } from "@opentui/solid"
import { mkdir } from "node:fs/promises"
import path from "node:path"
import { onCleanup, onMount, type JSX } from "solid-js"
import type { DialogContext } from "../../src/ui/dialog"
import { tmpdir } from "./fixture"
import { TestTuiContexts } from "./tui-environment"
import { createTuiResolvedConfig } from "./tui-runtime"

/**
 * Opens one dialog over an empty prompt. `setup` runs once, under the providers every dialog has, and returns what
 * the dialog draws. `back` is where Escape goes from it; without one Escape closes it.
 */
export async function mountDialog(
  setup: (dialog: DialogContext) => () => JSX.Element,
  size: { width: number; height: number; maxFps?: number } = { width: 100, height: 40 },
  back?: (dialog: DialogContext) => void,
) {
  const tmp = await tmpdir()
  const state = path.join(tmp.path, "state")
  await mkdir(state, { recursive: true })
  await Bun.write(path.join(state, "kv.json"), "{}")
  const [
    { DialogProvider, useDialog },
    { KVProvider },
    { ThemeProvider },
    { TuiConfigProvider },
    { Toast, ToastProvider },
    { OpencodeKeymapProvider, registerOpencodeKeymap },
    { RouteProvider },
  ] = await Promise.all([
    import("../../src/ui/dialog"),
    import("../../src/context/kv"),
    import("../../src/context/theme"),
    import("../../src/config"),
    import("../../src/ui/toast"),
    import("../../src/keymap"),
    import("../../src/context/route"),
  ])
  let dialogs: DialogContext | undefined

  function Open() {
    const dialog = useDialog()
    dialogs = dialog
    const draw = setup(dialog)
    onMount(() => dialog.replace(draw, undefined, back && (() => back(dialog))))
    return (
      <>
        <text>prompt</text>
        <Toast />
      </>
    )
  }

  function Harness() {
    const renderer = useRenderer()
    const keymap = createDefaultOpenTuiKeymap(renderer)
    const config = createTuiResolvedConfig({ leader_timeout: 1000 })
    onCleanup(registerOpencodeKeymap(keymap, renderer, config))
    return (
      <TestTuiContexts directory={tmp.path} paths={{ home: tmp.path, state, worktree: tmp.path }}>
        <OpencodeKeymapProvider keymap={keymap}>
          <TuiConfigProvider config={config}>
            <KVProvider>
              <ThemeProvider mode="dark">
                <ToastProvider>
                  <RouteProvider>
                    <DialogProvider>
                      <Open />
                    </DialogProvider>
                  </RouteProvider>
                </ToastProvider>
              </ThemeProvider>
            </KVProvider>
          </TuiConfigProvider>
        </OpencodeKeymapProvider>
      </TestTuiContexts>
    )
  }

  const app = await testRender(() => <Harness />, { ...size, kittyKeyboard: true })
  const frame = () => app.captureCharFrame()
  const until = async (what: string, ready: () => boolean) => {
    const start = Date.now()
    while (true) {
      await app.renderOnce()
      if (ready()) return
      if (Date.now() - start > 15_000) throw new Error(`timed out waiting for ${what}:\n${frame()}`)
      await Bun.sleep(10)
    }
  }
  const attached = (node: Renderable | null): boolean =>
    node === app.renderer.root || (node !== null && attached(node.parent))
  const line = (label: string) =>
    frame()
      .split("\n")
      .find((item) => item.includes(label)) ?? ""
  const rig = {
    frame,
    until,
    line,
    /** Closes the dialog from outside, as Ctrl+C and a click beside it do, and opens an unrelated dialog. */
    openOther(text: string) {
      dialogs!.clear()
      dialogs!.replace(() => <text>{text}</text>)
    },
    async press(key: "enter" | "escape" | "up" | "down") {
      if (key === "enter") app.mockInput.pressEnter()
      if (key === "escape") app.mockInput.pressEscape()
      if (key === "up" || key === "down") app.mockInput.pressArrow(key)
      await app.renderOnce()
    },
    /** Types into the focused filter and presses Enter in the same breath, as a paste or a slow terminal delivers it. */
    async typeEnter(text: string) {
      await until("a focused filter", () => app.renderer.currentFocusedRenderable instanceof InputRenderable)
      for (const key of text) app.mockInput.pressKey(key)
      app.mockInput.pressEnter()
      await app.renderOnce()
    },
    // Types into a picker's filter, which takes focus a tick after the picker mounts, and takes the first match.
    // `gone` is a choice the filter must have hidden before Enter, so Enter takes the match. A replaced screen's
    // filter keeps the focus, neither destroyed nor blurred, until the new screen's filter takes it a tick after
    // mounting, so only a focused filter still attached to the rendered tree counts.
    // `next` tells the screen that follows apart when it repeats the title.
    async pick(title: string, text: string, gone: string, next?: string) {
      await until(title, () => {
        const focused = app.renderer.currentFocusedRenderable
        return frame().includes(title) && focused instanceof InputRenderable && focused.focused && attached(focused)
      })
      await app.mockInput.typeText(text)
      await until(`"${text}" filtered`, () => !frame().includes(gone))
      app.mockInput.pressEnter()
      await until(`on from ${title}`, () =>
        next === undefined ? !frame().includes(title) : frame().includes(title + next),
      )
    },
  }
  return {
    rig,
    async [Symbol.asyncDispose]() {
      app.renderer.destroy()
      await tmp[Symbol.asyncDispose]()
    },
  }
}
