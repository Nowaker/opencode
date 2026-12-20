/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import path from "node:path"
import { ScrollBoxRenderable } from "@opentui/core"
import { testRender } from "@opentui/solid"
import { createSignal, onCleanup } from "solid-js"
import { TuiConfigProvider } from "../../../src/config"
import { KVProvider } from "../../../src/context/kv"
import { ThemeProvider } from "../../../src/context/theme"
import { TranscriptDisclosure } from "../../../src/routes/session/transcript-disclosure"
import { onClick } from "../../../src/ui/click"
import { tmpdir } from "../../fixture/fixture"
import { TestTuiContexts } from "../../fixture/tui-environment"
import { createTuiResolvedConfig } from "../../fixture/tui-runtime"

async function transcript(state: string, width = 80, mode: "dark" | "light" = "dark") {
  await Bun.write(path.join(state, "kv.json"), "{}")
  const [compact, setCompact] = createSignal(true)
  const [expandable, setExpandable] = createSignal(true)
  const [label, setLabel] = createSignal("Shell result")
  const [detail, setDetail] = createSignal("Output")
  let mounted = 0
  let ancestorClicks = 0
  let childClicks = 0
  const ready = Promise.withResolvers<void>()
  function Output() {
    mounted++
    onCleanup(() => mounted--)
    return (
      <text id={compact() ? undefined : "part"} {...onClick(() => childClicks++)}>
        {detail()}
      </text>
    )
  }

  const app = await testRender(
    () => (
      <TestTuiContexts paths={{ state }}>
        <TuiConfigProvider config={createTuiResolvedConfig()}>
          <KVProvider>
            <ThemeProvider mode={mode}>
              <box ref={() => ready.resolve()} flexDirection="column">
                <scrollbox
                  id="transcript"
                  height={5}
                  verticalScrollbarOptions={{ visible: false }}
                  {...onClick(() => ancestorClicks++)}
                >
                  <TranscriptDisclosure compact={compact()} expandable={expandable()} id="part" label={label()}>
                    <Output />
                  </TranscriptDisclosure>
                  <text>Next row</text>
                </scrollbox>
                <textarea id="composer" focused />
              </box>
            </ThemeProvider>
          </KVProvider>
        </TuiConfigProvider>
      </TestTuiContexts>
    ),
    { width, height: 8, autoFocus: true },
  )
  await ready.promise
  app.renderer.pause()
  const paint = async () => {
    await app.renderOnce()
    return app.captureCharFrame().split("\n").map((line) => line.trimEnd())
  }
  const click = (x = 2, y = 0) => app.mockMouse.click(x, y, undefined, { delayMs: 0 })
  const anchor = () => {
    const scroll = app.renderer.root.findDescendantById("transcript")
    if (!(scroll instanceof ScrollBoxRenderable)) throw new Error("Transcript fixture did not mount")
    return scroll.getRenderable("part")
  }
  return {
    app,
    paint,
    click,
    anchor,
    setCompact,
    setExpandable,
    setLabel,
    setDetail,
    counts: () => ({ mounted, ancestorClicks, childClicks }),
  }
}

test("a compact header alone toggles the content without taking composer focus or changing its scroll anchor", async () => {
  await using tmp = await tmpdir()
  const view = await transcript(tmp.path)
  try {
    expect((await view.paint()).slice(0, 2)).toEqual(["▸ Shell result", "Next row"])
    expect(view.counts().mounted).toBe(0)
    const anchor = view.anchor()
    expect(anchor?.id).toBe("part")
    expect(view.app.renderer.currentFocusedRenderable?.id).toBe("composer")

    await view.click()
    expect((await view.paint()).slice(0, 3)).toEqual(["▾ Shell result", "Output", "Next row"])
    expect(view.counts()).toEqual({ mounted: 1, ancestorClicks: 0, childClicks: 0 })
    expect(view.anchor()).toBe(anchor)
    expect(view.app.renderer.currentFocusedRenderable?.id).toBe("composer")

    await view.click(2, 1)
    expect(view.counts().childClicks).toBe(1)
    expect((await view.paint())[0]).toBe("▾ Shell result")

    await view.click()
    expect((await view.paint()).slice(0, 2)).toEqual(["▸ Shell result", "Next row"])
    expect(view.counts().mounted).toBe(0)
  } finally {
    view.app.renderer.destroy()
  }
})

test("a release without a press, a modified click, and a selection drag do not expand the row", async () => {
  await using tmp = await tmpdir()
  const view = await transcript(tmp.path)
  try {
    await view.paint()
    const mouse = view.app.mockMouse
    await mouse.release(2, 0, undefined, { delayMs: 0 })
    expect(view.counts().mounted).toBe(0)
    await mouse.drag(2, 0, 7, 0, undefined, { delayMs: 0 })
    expect(view.app.renderer.getSelection()?.getSelectedText()).toBe("Shell")
    expect(view.counts().mounted).toBe(0)
    await mouse.pressDown(2, 0, undefined, { modifiers: { shift: true }, delayMs: 0 })
    await mouse.release(2, 0, undefined, { delayMs: 0 })
    expect((await view.paint())[0]).toBe("▸ Shell result")
    expect(view.counts().mounted).toBe(0)
  } finally {
    view.app.renderer.destroy()
  }
})

test("the compact label occupies one narrow row and opaque content shows no reveal", async () => {
  await using tmp = await tmpdir()
  const view = await transcript(tmp.path, 20, "light")
  try {
    view.setLabel("Shell\n長い結果 after a deliberately long label")
    const [header, next] = await view.paint()
    expect(header).toStartWith("▸ Shell ")
    expect(header).toContain("...")
    expect(Bun.stringWidth(header)).toBeLessThanOrEqual(20)
    expect(next).toBe("Next row")

    view.setExpandable(false)
    expect((await view.paint())[0]).toStartWith("Shell")
    await view.click()
    expect((await view.paint())[1]).toBe("Next row")
    expect(view.counts().mounted).toBe(0)
  } finally {
    view.app.renderer.destroy()
  }
})

test("expanded details follow updates, Full has no wrapper, and re-compaction starts closed", async () => {
  await using tmp = await tmpdir()
  const view = await transcript(tmp.path)
  try {
    await view.paint()
    const parent = view.anchor()?.parent
    await view.click()
    view.setLabel("New result")
    view.setDetail("New output")
    expect((await view.paint()).slice(0, 3)).toEqual(["▾ New result", "New output", "Next row"])

    view.setCompact(false)
    expect((await view.paint()).slice(0, 2)).toEqual(["New output", "Next row"])
    expect(view.anchor()?.parent).toBe(parent ?? null)

    view.setCompact(true)
    expect((await view.paint()).slice(0, 2)).toEqual(["▸ New result", "Next row"])
    expect(view.counts().mounted).toBe(0)
  } finally {
    view.app.renderer.destroy()
  }
})
