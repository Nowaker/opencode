import { expect, test } from "bun:test"
import path from "node:path"
import { TextareaRenderable } from "@opentui/core"
import { testRender } from "@opentui/solid"
import { createSignal } from "solid-js"
import { TuiConfigProvider } from "../../../src/config"
import { KVProvider } from "../../../src/context/kv"
import { ThemeProvider } from "../../../src/context/theme"
import { ChatVisibilityStrip } from "../../../src/routes/session/chat-visibility-strip"
import { tmpdir } from "../../fixture/fixture"
import { TestTuiContexts } from "../../fixture/tui-environment"
import { createTuiResolvedConfig } from "../../fixture/tui-runtime"

async function mountStrip(state: string, width: number, mode: "dark" | "light" = "dark") {
  await Bun.write(path.join(state, "kv.json"), "{}")
  const [machineShown, setMachineShown] = createSignal(false)
  const [toolsMode, setToolsMode] = createSignal<"all" | "important" | "compact">("important")
  let opened = 0
  const ready = Promise.withResolvers<TextareaRenderable>()
  const app = await testRender(
    () => (
      <TestTuiContexts paths={{ state }}>
        <TuiConfigProvider config={createTuiResolvedConfig()}>
          <KVProvider>
            <ThemeProvider mode={mode}>
              <box flexDirection="column">
                <scrollbox height={1} verticalScrollbarOptions={{ visible: false }}>
                  <ChatVisibilityStrip
                    width={width}
                    machineShown={machineShown()}
                    toolsMode={toolsMode()}
                    onOpen={() => opened++}
                    onToggleMachine={() => setMachineShown((shown) => !shown)}
                    onCycleTools={() => setToolsMode("compact")}
                  />
                </scrollbox>
                <textarea ref={(editor) => ready.resolve(editor)} focused initialValue="draft" />
              </box>
            </ThemeProvider>
          </KVProvider>
        </TuiConfigProvider>
      </TestTuiContexts>
    ),
    { width, height: 5, autoFocus: true },
  )
  const editor = await ready.promise
  app.renderer.pause()
  editor.setCursor(0, 2)
  return {
    app,
    editor,
    opened: () => opened,
    paint: async () => {
      await app.renderOnce()
      return app.captureCharFrame().split("\n").map((line) => line.trimEnd())
    },
  }
}

test.each([
  ["Machine: hidden", "Machine: shown"],
  ["Tools: important", "Tools: compact"],
])("the first click changes %s without moving the composer caret", async (before, after) => {
  await using tmp = await tmpdir()
  const view = await mountStrip(tmp.path, 80)
  try {
    const [row] = await view.paint()
    const x = row.indexOf(before)
    expect(x).toBeGreaterThanOrEqual(0)
    const mouse = view.app.mockMouse

    await mouse.pressDown(x, 0, undefined, { delayMs: 0 })
    expect(view.app.renderer.currentFocusedRenderable).toBe(view.editor)
    await mouse.release(x, 0, undefined, { delayMs: 0 })

    expect((await view.paint())[0].indexOf(after)).toBe(x)
    expect(view.app.renderer.currentFocusedRenderable).toBe(view.editor)
    expect(view.editor.cursorOffset).toBe(2)
    expect(view.editor.plainText).toBe("draft")
    expect(view.opened()).toBe(0)
  } finally {
    view.app.renderer.destroy()
  }
})

test("dragging across a toggle selects its text rather than changing it", async () => {
  await using tmp = await tmpdir()
  const view = await mountStrip(tmp.path, 80)
  try {
    const [row] = await view.paint()
    const x = row.indexOf("Machine: hidden")
    expect(x).toBeGreaterThanOrEqual(0)

    await view.app.mockMouse.drag(x, 0, x + "Machine".length, 0, undefined, { delayMs: 0 })

    expect(view.app.renderer.getSelection()?.getSelectedText()).toBe("Machine")
    expect((await view.paint())[0]).toBe(row)
  } finally {
    view.app.renderer.destroy()
  }
})

test.each([
  [120, "dark", /^ +Controls +Machine: hidden +Tools: important$/],
  [80, "light", /^ +Controls +Machine: hidden +Tools: important$/],
  [44, "dark", /^ +Controls +VT: hidden +Tools: important$/],
  [24, "light", /^ +Controls +VT: hidden$/],
  [12, "dark", /^ +Controls$/],
  [8, "light", /^Controls$/],
  [5, "dark", /^ +…$/],
] as const)("the %i-column strip stays on one row and leaves Controls available", async (width, mode, labels) => {
  await using tmp = await tmpdir()
  const view = await mountStrip(tmp.path, width, mode)
  try {
    const [row, next] = await view.paint()
    expect(row).toMatch(labels)
    expect(next).toBe("draft")

    await view.app.mockMouse.click(row.search(/\S/), 0, undefined, { delayMs: 0 })

    expect(view.opened()).toBe(1)
  } finally {
    view.app.renderer.destroy()
  }
})
