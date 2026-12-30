/** @jsxImportSource @opentui/solid */
import { expect, setDefaultTimeout, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { createSignal, Show } from "solid-js"
import { wait, withPrompt } from "../fixture/prompt-app"
import { json } from "../fixture/tui-sdk"

setDefaultTimeout(30_000)

// A <Show> that shows nothing leaves an element without a zIndex between its siblings. The logo is in one too, as on the
// home screen: what a <Show> shows is added behind that element.
test("what has the highest zIndex is drawn last and gets the click, also beside a <Show> that shows nothing", async () => {
  const [shown, setShown] = createSignal(false)
  const clicks: string[] = []
  const app = await testRender(
    () => (
      <box width={10} height={1}>
        <box position="absolute" zIndex={1000} width={10} height={1} onMouseDown={() => clicks.push("menu")}>
          <text>menu</text>
        </box>
        <Show when={shown()}>
          <text>note</text>
        </Show>
        <Show when={true}>
          <box position="absolute" width={10} height={1} onMouseDown={() => clicks.push("logo")}>
            <text>logo</text>
          </box>
        </Show>
      </box>
    ),
    { width: 10, height: 1 },
  )
  try {
    for (const state of [false, true, false]) {
      setShown(state)
      await app.renderOnce()
      expect(app.captureCharFrame().trim()).toBe("menu")
      await app.mockMouse.click(1, 0)
    }
    expect(clicks).toEqual(["menu", "menu", "menu"])
  } finally {
    app.renderer.destroy()
  }
})

test("the logo of the home screen does not cover the / and @ menus", async () => {
  const logo = "█▀▀█"
  await withPrompt(
    async (rig) => {
      const shows = async (text: string) => {
        const timer = setInterval(() => rig.renderer.requestRender(), 20)
        await wait(() => rig.frame().includes(text)).finally(() => clearInterval(timer))
      }
      for (const [trigger, item] of [
        ["/", "┃ /agents"],
        ["@", "┃ @helper-0"],
      ]) {
        await shows(logo)
        await rig.press(trigger)
        // Its ten rows lie over the whole logo.
        await shows(item)
        expect(rig.frame()).not.toContain(logo)
        await rig.press("\x03")
      }
    },
    {
      home: true,
      width: 140,
      height: 45,
      fetch: (url) => {
        if (url.pathname !== "/agent") return
        const agent = (name: string, mode: string) => ({ name, mode, permission: [], options: {}, hidden: false })
        return json([agent("build", "primary"), ...Array.from({ length: 10 }, (_, i) => agent(`helper-${i}`, "subagent"))])
      },
    },
  )
})

test("a message on the home screen is not covered by the prompt and its menu", async () => {
  await withPrompt(
    async (rig) => {
      await rig.press("/")
      rig.api.ui.toast({ variant: "error", message: "FIRST wordy text that goes on ".repeat(5) + "LAST", duration: 60_000 })
      const timer = setInterval(() => rig.renderer.requestRender(), 20)
      await wait(() => rig.frame().includes("FIRST")).finally(() => clearInterval(timer))
      const frame = await rig.settle()
      // The menu is open, and the message reaches down over it.
      expect(frame).toContain("┃ /")
      expect(frame.split("FIRST").length - 1).toBe(5)
      expect(frame).toContain("LAST")
    },
    { home: true, width: 80, height: 24 },
  )
})
