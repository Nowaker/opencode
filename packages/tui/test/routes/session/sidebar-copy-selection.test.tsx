import { expect, setDefaultTimeout, test } from "bun:test"
import SidebarFiles from "../../../src/feature-plugins/sidebar/files"
import SidebarTodo from "../../../src/feature-plugins/sidebar/todo"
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

async function withSidebar(body: (rig: Rig, lines: string[]) => Promise<void>) {
  const options = {
    width: 170,
    config: { sidebar: { session_id: true } },
    plugins: [SidebarTodo, SidebarFiles],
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

test("dragging the Todo heading below Modified Files reorders without copying", async () => {
  await withSidebar(async (rig, lines) => {
    const todo = cell(lines, "▼ Todo")
    const files = cell(lines, "Modified Files")
    expect(todo.y).toBeLessThan(files.y)

    await rig.mouse.pressDown(todo.x, todo.y)
    await draw(rig)
    await rig.mouse.moveTo(todo.x + 2, todo.y)
    await draw(rig)
    await rig.mouse.moveTo(files.x, files.y)
    await draw(rig)
    await rig.mouse.release(files.x, files.y)
    await draw(rig)

    const reordered = rig.frame().split("\n")
    expect(cell(reordered, "Modified Files").y).toBeLessThan(cell(reordered, "▼ Todo").y)
    expect(rig.copied).toEqual([])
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

test("clicking the gap above Todo copies nothing", async () => {
  await withSidebar(async (rig, lines) => {
    const gap = sidebarGap(lines)
    await rig.mouse.click(gap.x, gap.y)
    await draw(rig)
    expect(rig.copied).toEqual([])
  })
})
