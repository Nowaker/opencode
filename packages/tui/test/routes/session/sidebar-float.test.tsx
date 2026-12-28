import { expect, setDefaultTimeout, test } from "bun:test"
import SidebarTodo from "../../../src/feature-plugins/sidebar/todo"
import { withPrompt, type PromptRig } from "../../fixture/prompt-app"
import { json } from "../../fixture/tui-sdk"

// The first test in the file also pays for starting the whole app.
setDefaultTimeout(60_000)

const width = 160
const column = width - 42

async function withTodos(count: number, float: boolean, body: (rig: PromptRig, frame: string) => Promise<void> | void) {
  await withPrompt(async (rig) => body(rig, await rig.settle()), {
    width,
    height: 30,
    plugins: [SidebarTodo],
    config: { sidebar: { float }, prompt: { max_height: "80%" } },
    fetch: (url) => {
      if (!url.pathname.endsWith("/todo")) return
      return json(
        Array.from({ length: count }, (_, index) => ({ content: `Task ${index + 1}`, status: "pending", priority: "low" })),
      )
    },
  })
}

// Where the row under the prompt ends, and with it the prompt and the transcript.
const chatEnd = (frame: string) => {
  const row = frame.split("\n").find((line) => line.includes("commands")) ?? ""
  return row.indexOf("commands") + "commands".length
}
const rowOf = (frame: string, text: string) => frame.split("\n").findIndex((line) => line.includes(text))

test("sidebar.float lays a short sidebar over the corner and gives the chat the whole width", async () => {
  await withTodos(4, true, async (rig, frame) => {
    expect(rowOf(frame, "Todo")).toBeGreaterThan(0)
    expect(frame.split("\n")[rowOf(frame, "Task 1")].indexOf("[ ] Task 1")).toBe(column + 2)
    expect(rowOf(frame, "OpenCode")).toBeLessThan(rowOf(frame, "commands") - 5)
    expect(chatEnd(frame)).toBe(width - 2)

    // A prompt that grows takes its rows from the sidebar and leaves the width alone.
    for (let line = 0; line < 17; line++) await rig.press("x\x1b\r")
    const grown = await rig.settle()
    expect(rowOf(grown, "x")).toBeLessThan(rowOf(frame, "OpenCode"))
    expect(chatEnd(grown)).toBe(width - 2)
  })
})

test("sidebar.float leaves a sidebar that would reach the prompt its column", async () => {
  await withTodos(25, true, (_, frame) => {
    expect(rowOf(frame, "Task 1")).toBeGreaterThan(0)
    expect(chatEnd(frame)).toBe(column - 2)
  })
})

test("without sidebar.float a short sidebar keeps its column", async () => {
  await withTodos(4, false, (_, frame) => expect(chatEnd(frame)).toBe(column - 2))
})

test("sidebar.float floats a sidebar that has nothing between its title and its footer", async () => {
  await withPrompt(async (rig) => expect(chatEnd(await rig.settle())).toBe(width - 2), {
    width,
    height: 30,
    config: { sidebar: { float: true, pin_title: true } },
  })
})
