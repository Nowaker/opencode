import { expect, setDefaultTimeout, test } from "bun:test"
import { Renderable, TextBufferRenderable } from "@opentui/core"
import { MouseButtons } from "@opentui/core/testing"
import SidebarFiles from "../../../src/feature-plugins/sidebar/files"
import SidebarTodo from "../../../src/feature-plugins/sidebar/todo"
import type { BuiltinTuiPlugin } from "../../../src/feature-plugins/builtins"
import { session, sessionID, withApp, type Rig } from "../../fixture/apply-revert"

setDefaultTimeout(60_000)

const titleStart = "Ship the sidebar regression"
const titleEnd = "clipboard"
const title = `${titleStart} on every release without touching the ${titleEnd}`
const firstItem = "Write the regression"

function cell(lines: readonly string[], text: string) {
  const y = lines.findIndex((line) => line.includes(text))
  if (y === -1) throw new Error(`"${text}" is not on screen:\n${lines.join("\n")}`)
  return { x: lines[y].indexOf(text), y }
}

// Something in the sidebar that acts on a press, as the ✕ of the Getting started card does.
let presses = 0
const Pressable: BuiltinTuiPlugin = {
  id: "test:pressable",
  tui: async (api) => {
    api.slots.register({ slots: { sidebar_footer: () => <text onMouseDown={() => presses++}>Press me</text> } })
  },
}

async function withSidebar(body: (rig: Rig, lines: string[]) => Promise<void>) {
  const options = {
    width: 170,
    config: { sidebar: { session_id: true } },
    plugins: [SidebarTodo, SidebarFiles, Pressable],
  }
  await withApp(options, async (rig) => {
    await rig.ready("second answer")
    rig.emit({
      id: "evt_title",
      type: "session.updated",
      properties: { sessionID, info: { ...session, title } },
    })
    rig.emit({
      id: "evt_todos",
      type: "todo.updated",
      properties: {
        sessionID,
        todos: [firstItem, "Apply the fix", "Verify all four copies"].map((content) => ({
          content,
          status: "pending",
          priority: "medium",
        })),
      },
    })
    rig.emit({
      id: "evt_files",
      type: "session.diff",
      properties: { sessionID, diff: [{ file: "sidebar.tsx", additions: 1, deletions: 0, status: "modified" }] },
    })
    await rig.until("the updated title and both sidebar sections", () => {
      const frame = rig.frame()
      return [titleStart, titleEnd, sessionID, firstItem, "Modified Files"].every((text) => frame.includes(text))
    })
    await body(rig, rig.frame().split("\n"))
  })
}

function sidebarGap(lines: readonly string[]) {
  const id = cell(lines, sessionID)
  const todo = cell(lines, "▼ Todo")
  const gap = { x: todo.x, y: todo.y - 1 }
  expect(cell(lines, titleEnd).y).toBeGreaterThan(cell(lines, titleStart).y)
  expect(cell(lines, titleEnd).y).toBeLessThan(id.y)
  expect(id.y).toBeLessThan(gap.y)
  expect(lines[gap.y].slice(gap.x).trim()).toBe("")
  expect(lines[gap.y].slice(gap.x, gap.x + 2)).toBe("  ")
  return gap
}

const draw = (rig: Rig) =>
  new Promise<void>((resolve) => {
    rig.api.renderer.once("frame", () => resolve())
    rig.api.renderer.requestRender()
  })

test("four drags from the gap above Todo each copy the heading and first item", async () => {
  await withSidebar(async (rig, lines) => {
    const start = sidebarGap(lines)
    const heading = cell(lines, "▼ Todo")
    const item = cell(lines, firstItem)
    const end = item.x + firstItem.length
    const releases: string[][] = []

    for (let drag = 0; drag < 4; drag++) {
      const before = rig.copied.length
      await rig.mouse.pressDown(start.x, start.y)
      await draw(rig)
      // The first motion stays on the blank row, before the pointer crosses into Todo.
      await rig.mouse.moveTo(start.x + 1, start.y)
      await draw(rig)
      await rig.mouse.moveTo(start.x + 1, heading.y)
      await draw(rig)
      await rig.mouse.moveTo(end, item.y)
      await draw(rig)
      await rig.mouse.release(end, item.y)
      await draw(rig)
      releases.push(rig.copied.slice(before))
    }

    const copy = `▼ Todo\n[ ] ${firstItem}`
    expect(JSON.stringify(releases)).toBe(JSON.stringify([[copy], [copy], [copy], [copy]]))
  })
})

test.each(["▼ Todo", "Todo"])("a plain drag starting on %s copies the heading text without reordering", async (start) => {
  await withSidebar(async (rig, lines) => {
    const heading = cell(lines, "▼ Todo")
    const from = cell(lines, start)
    const item = cell(lines, firstItem)
    await rig.mouse.pressDown(from.x, from.y)
    await draw(rig)
    await rig.mouse.moveTo(item.x + firstItem.length, item.y)
    await draw(rig)
    await rig.mouse.release(item.x + firstItem.length, item.y)
    await draw(rig)

    expect(rig.copied).toEqual([`${start}\n[ ] ${firstItem}`])
    expect(cell(rig.frame().split("\n"), "▼ Todo").y).toBe(heading.y)
  })
})

test.each(["grip", "ctrl"])("dragging Todo by its %s reorders without copying an existing selection", async (gesture) => {
  await withSidebar(async (rig, lines) => {
    const todo = cell(lines, "▼ Todo")
    const files = cell(lines, "Modified Files")
    expect(todo.y).toBeLessThan(files.y)

    const renderer = rig.api.renderer
    const text = Renderable.renderablesByNumber.get(renderer.hitTest(todo.x + 2, todo.y))
    if (!(text instanceof TextBufferRenderable)) throw new Error("no text under the Todo heading")
    renderer.startSelection(text, todo.x + 2, todo.y)
    renderer.updateSelection(text, todo.x + 6, todo.y, { finishDragging: true })
    expect(renderer.getSelection()?.getSelectedText()).toBe("Todo")

    const start = gesture === "grip" ? lines[todo.y].indexOf("⠿") : todo.x + 2
    expect(start).toBeGreaterThanOrEqual(todo.x)
    const options = { modifiers: { ctrl: gesture === "ctrl" } }
    await rig.mouse.pressDown(start, todo.y, MouseButtons.LEFT, options)
    await draw(rig)
    if (gesture === "grip") {
      const gap = files.y - 1
      expect(lines[gap].slice(todo.x).trim()).toBe("")
      await rig.mouse.moveTo(start, gap, options)
      await draw(rig)
    }
    await rig.mouse.release(files.x, files.y, MouseButtons.LEFT, options)
    await draw(rig)

    const reordered = rig.frame().split("\n")
    expect(cell(reordered, "Modified Files").y).toBeLessThan(cell(reordered, "▼ Todo").y)
    expect(rig.copied).toEqual([])
    expect(renderer.getSelection()).toBeNull()
  })
})

test("clicking the Todo heading folds the items without copying", async () => {
  await withSidebar(async (rig, lines) => {
    const todo = cell(lines, "▼ Todo")
    await rig.mouse.click(todo.x, todo.y)
    await rig.until("Todo to fold", () => rig.frame().includes("▶ Todo"))
    expect(rig.frame()).not.toContain(firstItem)
    expect(rig.copied).toEqual([])
  })
})

test("tapping the grip or ctrl-clicking the heading does not fold the items", async () => {
  await withSidebar(async (rig, lines) => {
    const todo = cell(lines, "▼ Todo")
    const grip = lines[todo.y].indexOf("⠿")
    expect(grip).toBeGreaterThan(todo.x)
    await rig.mouse.click(grip, todo.y)
    await draw(rig)
    expect(rig.frame()).toContain(firstItem)
    await rig.mouse.click(todo.x, todo.y, MouseButtons.LEFT, { modifiers: { ctrl: true } })
    await draw(rig)
    expect(rig.frame()).toContain(firstItem)
    expect(rig.copied).toEqual([])
  })
})

test("releasing a grip outside the sidebar does not leave a reorder armed for the next drag", async () => {
  await withSidebar(async (rig, lines) => {
    const todo = cell(lines, "▼ Todo")
    const files = cell(lines, "Modified Files")
    const grip = lines[todo.y].indexOf("⠿")
    await rig.mouse.pressDown(grip, todo.y)
    await rig.mouse.moveTo(0, files.y)
    await rig.mouse.release(0, files.y)
    await draw(rig)

    const ctrl = { modifiers: { ctrl: true } }
    await rig.mouse.pressDown(0, files.y, MouseButtons.LEFT, ctrl)
    await rig.mouse.moveTo(files.x, files.y, ctrl)
    await rig.mouse.release(files.x, files.y, MouseButtons.LEFT, ctrl)
    await draw(rig)
    const after = rig.frame().split("\n")
    expect(cell(after, "▼ Todo").y).toBeLessThan(cell(after, "Modified Files").y)
    expect(rig.copied).toEqual([])
  })
})

test("clicking the gap above Todo copies nothing", async () => {
  await withSidebar(async (rig, lines) => {
    const gap = sidebarGap(lines)
    await rig.mouse.click(gap.x, gap.y)
    await draw(rig)
    expect(rig.copied).toEqual([])
  })
})

// Selects the text cells from column x on, as a finished drag leaves them.
function select(rig: Rig, at: { x: number; y: number }, length: number) {
  const renderer = rig.api.renderer
  const text = Renderable.renderablesByNumber.get(renderer.hitTest(at.x, at.y))
  if (!(text instanceof TextBufferRenderable)) throw new Error("no text there")
  renderer.startSelection(text, at.x, at.y)
  renderer.updateSelection(text, at.x + length, at.y, { finishDragging: true })
}

test("ctrl+press with a selection extends it and presses nothing else", async () => {
  await withSidebar(async (rig, lines) => {
    const target = cell(lines, "Press me")
    const before = presses
    const item = cell(lines, firstItem)
    select(rig, item, 5)
    const ctrl = { modifiers: { ctrl: true } }
    await rig.mouse.pressDown(target.x + 5, target.y, MouseButtons.LEFT, ctrl)
    await rig.mouse.release(target.x + 5, target.y, MouseButtons.LEFT, ctrl)
    await draw(rig)
    expect(presses).toBe(before)
    expect(rig.copied.at(-1)).toStartWith(`${firstItem}\n`)
  })
})
