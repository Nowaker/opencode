import { expect, setDefaultTimeout, test } from "bun:test"
import type { Part } from "@opencode-ai/sdk/v2"
import { Renderable, TextBufferRenderable } from "@opentui/core"
import { MouseButtons } from "@opentui/core/testing"
import SidebarTodo from "../../../src/feature-plugins/sidebar/todo"
import { sessionID, withApp, type Rig } from "../../fixture/apply-revert"
import { directory } from "../../fixture/tui-sdk"

setDefaultTimeout(60_000)

const created = 1_700_000_000_000
const messageID = "msg_0005"

function answer(rig: Rig, completed: boolean) {
  rig.emit({
    id: `evt_${messageID}_${completed}`,
    type: "message.updated",
    properties: {
      sessionID,
      info: {
        id: messageID,
        sessionID,
        role: "assistant",
        parentID: "msg_0003",
        mode: "build",
        agent: "build",
        providerID: "test",
        modelID: "model",
        path: { cwd: directory, root: directory },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        time: completed ? { created: created + 10, completed: created + 20 } : { created: created + 10 },
        ...(completed ? { finish: "stop" } : {}),
      },
    },
  })
}

const ids = (index: number) => ({ id: `prt_${messageID}_${index}`, sessionID, messageID })

function part(rig: Rig, part: Part) {
  rig.emit({ id: `evt_${part.id}`, type: "message.part.updated", properties: { sessionID, part, time: created } })
}

// An answer the way Damian copied one: a thought, prose that wraps, a bash call and its output, the footer.
async function transcript(rig: Rig) {
  await rig.ready("second answer")
  answer(rig, false)
  part(rig, {
    ...ids(0),
    type: "reasoning",
    text: "Checking the inbox.",
    time: { start: created + 10, end: created + 11 },
  })
  part(rig, {
    ...ids(1),
    type: "text",
    text: "I'm checking the inbox, which has about 394 open deliveries. I'll convert that timestamp to a readable date using GNU date.",
    time: { start: created + 11, end: created + 12 },
  })
  part(rig, {
    ...ids(2),
    type: "tool",
    callID: "call_2",
    tool: "bash",
    state: {
      status: "completed",
      input: { command: "date -u -d @1797523702 +%FT%TZ", description: "Convert timestamp" },
      output: "2026-12-17T16:08:22Z\n2026-12-18T01:11:09Z\n",
      title: "Convert timestamp",
      metadata: { output: "2026-12-17T16:08:22Z\n2026-12-18T01:11:09Z\n", exit: 0 },
      time: { start: created + 12, end: created + 15 },
    },
  })
  answer(rig, true)
  await rig.until("the whole answer", () => {
    const frame = rig.frame()
    return frame.includes("Model · 16ms") && frame.includes("GNU date.")
  })
  const lines = rig.frame().split("\n")
  const row = (needle: string) => {
    const index = lines.findIndex((line) => line.includes(needle))
    if (index === -1) throw new Error(`"${needle}" is not on screen`)
    return { y: index, x: lines[index].indexOf(needle), end: lines[index].trimEnd().length }
  }
  return { lines, row }
}

// A drag the way a terminal reports one: the press, the pointer row by row with a frame drawn in between (each drag
// event widens the selection one container out, and a press that redraws what it landed on is laid out before the
// drag goes on), optionally a wheel turn with the button still held, and the release. Returns what the release copied.
async function drag(rig: Rig, from: { x: number; y: number }, to: { x: number; y: number }, wheel?: "up" | "down") {
  const copies = rig.copied.length
  await rig.mouse.pressDown(from.x, from.y)
  await frame(rig)
  for (let y = from.y + 1; y < to.y; y++) {
    await rig.mouse.moveTo(from.x, y)
    await frame(rig)
  }
  await rig.mouse.moveTo(to.x, to.y)
  await frame(rig)
  if (wheel) {
    await rig.mouse.scroll(to.x, to.y, wheel)
    await frame(rig)
  }
  await rig.mouse.release(to.x, to.y)
  await frame(rig)
  return rig.copied.length > copies ? rig.copied.at(-1) : undefined
}

const frame = (rig: Rig) =>
  new Promise<void>((resolve) => {
    rig.api.renderer.once("frame", () => resolve())
    rig.api.renderer.requestRender()
  })

test("a copied answer keeps the blank lines between its blocks and adds none for wrapping", async () => {
  await withApp({ width: 100 }, async (rig) => {
    const screen = await transcript(rig)
    const thought = screen.row("+ Thought:")
    const footer = screen.row("Model · 16ms")
    expect(await drag(rig, thought, { x: footer.end, y: footer.y })).toBe(
      [
        "+ Thought: 1ms",
        "",
        "I'm checking the inbox, which has about 394 open deliveries. I'll convert that timestamp to a readable date using GNU date.",
        "",
        "$ date -u -d @1797523702 +%FT%TZ",
        "",
        "2026-12-17T16:08:22Z",
        "2026-12-18T01:11:09Z",
        "",
        "▣  Build · Model · 16ms",
      ].join("\n"),
    )
  })
})

test("a drag that starts on a blank row selects the text it crosses", async () => {
  await withApp({ width: 100 }, async (rig) => {
    const screen = await transcript(rig)
    const thought = screen.row("Thought:")
    const prose = screen.row("I'm checking")
    // The row between the thought and the prose is blank, as is the margin left of them.
    expect(screen.lines[thought.y + 1].trim()).toBe("")
    expect(await drag(rig, { x: 1, y: thought.y + 1 }, { x: prose.x + "I'm checking".length, y: prose.y })).toBe(
      "I'm checking",
    )
  })
})

test("a click on a blank row stays a click and selects nothing", async () => {
  await withApp({ width: 100 }, async (rig) => {
    const screen = await transcript(rig)
    const thought = screen.row("Thought:")
    await rig.mouse.click(thought.x + 3, thought.y + 1)
    expect(rig.api.renderer.getSelection()).toBeNull()
    expect(rig.copied).toEqual([])
  })
})

test("in a dialog, a drag from its blank padding copies text and keeps it open, and a click outside closes it", async () => {
  await withApp({ width: 100 }, async (rig) => {
    await rig.ready("second answer")
    const message = "The inbox has 394 open deliveries."
    rig.api.ui.dialog.replace(() => rig.api.ui.DialogAlert({ title: "Inbox", message }))
    await rig.until("the dialog", () => rig.frame().includes(message))
    const lines = rig.frame().split("\n")
    const y = lines.findIndex((line) => line.includes(message))
    const x = lines[y].indexOf(message)
    // A drag across the blank backdrop selects nothing and is no click outside the dialog.
    expect(lines[0].slice(0, 5).trim()).toBe("")
    expect(await drag(rig, { x: 0, y: 0 }, { x: 4, y: 1 })).toBeUndefined()
    expect(rig.api.ui.dialog.open).toBe(true)
    // The dialog's left padding, beside the message, is blank.
    expect(lines[y][x - 1]).toBe(" ")
    expect(await drag(rig, { x: x - 1, y }, { x: x + message.length, y })).toBe(message)
    expect(rig.api.ui.dialog.open).toBe(true)
    await rig.mouse.click(0, 0)
    await rig.until("the dialog to close", () => !rig.api.ui.dialog.open)
  })
})

test("in the command palette, a drag across rows copies them and runs nothing, and a click still runs a row", async () => {
  await withApp({ width: 100 }, async (rig) => {
    await rig.ready("second answer")
    await rig.press("\x10")
    await rig.until("the command palette", () => rig.frame().includes("New session"))
    const lines = rig.frame().split("\n")
    const first = lines.findIndex((line) => line.includes("Switch session"))
    const x = lines[first].indexOf("Switch session")
    expect(lines[first + 1].indexOf("New session")).toBe(x)
    expect(await drag(rig, { x: x - 2, y: first }, { x: x + "New session".length, y: first + 1 })).toBe(
      "Switch session\nNew session",
    )
    expect(rig.api.ui.dialog.open).toBe(true)
    expect(rig.api.route.current.name).toBe("session")
    // A drag within the row's padding, left of its title, does not run it either.
    expect(lines[first + 1].slice(x - 3, x).trim()).toBe("")
    await drag(rig, { x: x - 3, y: first + 1 }, { x: x - 1, y: first + 1 })
    expect(rig.api.ui.dialog.open).toBe(true)
    expect(rig.api.route.current.name).toBe("session")
    // A press that slips one column over the title before the release is still a click, and runs the row.
    expect(await drag(rig, { x: x + 2, y: first + 1 }, { x: x + 3, y: first + 1 })).toBeUndefined()
    await rig.until("a new session", () => rig.api.route.current.name === "home")
  })
})

test("a drag across the thought header copies it and does not fold or unfold it", async () => {
  await withApp({ width: 100 }, async (rig) => {
    const screen = await transcript(rig)
    const thought = screen.row("+ Thought:")
    expect(await drag(rig, thought, { x: thought.end, y: thought.y })).toBe("+ Thought: 1ms")
    expect(rig.frame()).toContain("+ Thought: 1ms")
    expect(rig.frame()).not.toContain("Checking the inbox.")
  })
})

test("a drag that starts in the margin keeps the newline between the lines it crosses", async () => {
  await withApp({ width: 100 }, async (rig) => {
    const screen = await transcript(rig)
    const first = screen.row("2026-12-17T16:08:22Z")
    const second = screen.row("2026-12-18T01:11:09Z")
    expect(screen.lines[first.y].slice(0, 2).trim()).toBe("")
    expect(await drag(rig, { x: 0, y: first.y }, { x: second.end, y: second.y })).toBe(
      "2026-12-17T16:08:22Z\n2026-12-18T01:11:09Z",
    )
  })
})

// A visible cell of the listing: the middle one of its rows on screen.
function listingCell(rig: Rig) {
  const lines = rig.frame().split("\n")
  const rows = lines.flatMap((line, y) => (/Line \d+/.test(line) ? [y] : []))
  expect(rows.length, rig.frame()).toBeGreaterThan(0)
  const y = rows[Math.floor(rows.length / 2)]
  return { x: lines[y].indexOf("Line") + 2, y }
}

// A draft tall enough to fill the composer to its limit, so it covers rows the transcript had.
const tallDraft = Array.from({ length: 40 }, (_, index) => `draft line ${index + 1}`).join("\n")

for (const draft of [false, true])
for (const start of ["text", "margin"] as const)
  test(`a wheel turn during a drag from the ${start} copies every line, the one scrolled under the pointer too${draft ? ", under a tall draft" : ""}`, async () => {
    await withApp({ width: 100 }, async (rig) => {
      await rig.ready("second answer")
      if (draft) {
        rig.setDraft(tallDraft)
        await rig.until("the tall draft", () => rig.frame().includes("draft line 40"))
      }
      answer(rig, false)
      const listing = Array.from({ length: 60 }, (_, index) => `Line ${index + 1}`)
      part(rig, {
        ...ids(0),
        type: "text",
        text: ["```", ...listing, "```"].join("\n"),
        time: { start: created + 11, end: created + 12 },
      })
      answer(rig, true)
      await rig.until("the listing", () => rig.frame().includes("Line 60"))
      // Scroll back into the listing, so the wheel during the drag has lines below to bring up. Each turn is over
      // a listing cell on screen, whatever the composer covers.
      const firstShown = () => Number(/Line (\d+)/.exec(rig.frame())?.[1])
      const before = firstShown()
      for (let turn = 0; turn < 6; turn++) {
        const cell = listingCell(rig)
        await rig.mouse.scroll(cell.x, cell.y, "up")
        await frame(rig)
      }
      expect(firstShown(), rig.frame()).toBeLessThan(before)
      if (draft) expect(rig.api.prompt.read().input).toBe(tallDraft)
      const numberAt = (y: number) => Number(/Line (\d+)/.exec(rig.frame().split("\n")[y])?.[1])
      const lines = rig.frame().split("\n")
      const top = lines.findIndex((line, index) => index > 5 && /Line \d+/.test(line))
      const x = lines[top].indexOf("Line")
      const from = numberAt(top)
      const to = { x: x + 30, y: top + 4 }
      const copies = rig.copied.length
      await rig.mouse.pressDown(start === "text" ? x : 0, top)
      await frame(rig)
      for (let y = top + 1; y <= to.y; y++) {
        await rig.mouse.moveTo(x + 30, y)
        await frame(rig)
      }
      await rig.mouse.scroll(to.x, to.y, "down")
      await frame(rig)
      const last = numberAt(to.y)
      expect(last).toBeGreaterThan(from + 4)
      await rig.mouse.release(to.x, to.y)
      await frame(rig)
      expect(rig.copied.length).toBe(copies + 1)
      expect(rig.copied.at(-1)).toBe(listing.slice(from - 1, last).join("\n"))
      if (draft) {
        // The draft outlives this test in the process; a later test's transcript should not sit under it.
        const snapshot = rig.api.prompt.snapshot()
        expect(rig.api.prompt.replace({ ...snapshot, correlationId: "tall-draft-clear", text: "" }).status).toBe("accepted")
        await rig.until("the draft cleared", () => !rig.frame().includes("draft line 1"))
      }
    })
  })

test("a line after a soft-wrapped one is copied beside the sidebar label drawn on its row", async () => {
  await withApp({ width: 170, plugins: [SidebarTodo] }, async (rig) => {
    await rig.ready("second answer")
    rig.emit({
      id: "evt_todos",
      type: "todo.updated",
      properties: {
        sessionID,
        todos: Array.from({ length: 30 }, (_, index) => ({
          content: `Task ${index + 1}`,
          status: "pending",
          priority: "medium",
        })),
      },
    })
    answer(rig, false)
    const prose = "The inbox head has been dispatching since yesterday. ".repeat(4).trim()
    part(rig, {
      ...ids(0),
      type: "text",
      text: `${prose}\n\nNext line after the wrap.`,
      time: { start: created + 11, end: created + 12 },
    })
    answer(rig, true)
    await rig.until("the prose beside the todos", () => {
      const frame = rig.frame()
      return frame.includes("Next line after the wrap.") && frame.includes("Task 30")
    })
    const lines = rig.frame().split("\n")
    const y = lines.findIndex((line) => line.includes("The inbox head"))
    const x = lines[y].indexOf("The inbox head")
    const column = Math.min(...lines.flatMap((line) => (line.includes("Task ") ? [line.indexOf("[ ] Task")] : [])))
    const label = (row: number) => lines[row].slice(column).trim()
    const next = lines.findIndex((line) => line.includes("Next line after the wrap."))
    // The prose wraps over two rows and a blank row separates it from the next line, all beside todo items.
    expect(next).toBe(y + 3)
    expect([0, 1, 2, 3].map((row) => label(y + row)).every((text) => text.startsWith("[ ] Task"))).toBe(true)
    const copied = await drag(rig, { x, y }, { x: column + label(next).length, y: next })
    expect(copied?.split("\n")).toEqual([
      expect.stringMatching(new RegExp(`^${prose}\\s+\\[ \\] ${label(y).slice(4)}$`)),
      label(y + 1),
      expect.stringMatching(new RegExp(`^\\s*\\[ \\] ${label(y + 2).slice(4)}$`)),
      expect.stringMatching(new RegExp(`^Next line after the wrap\\.\\s+\\[ \\] ${label(next).slice(4)}$`)),
    ])
  })
})

test("in the command palette, a release elsewhere with no motion and a right or middle click after a drag run nothing", async () => {
  await withApp({ width: 100 }, async (rig) => {
    await rig.ready("second answer")
    await rig.press("\x10")
    await rig.until("the command palette", () => rig.frame().includes("New session"))
    const lines = rig.frame().split("\n")
    const first = lines.findIndex((line) => line.includes("Switch session"))
    const x = lines[first].indexOf("Switch session")
    // A terminal may report the release in another cell with no motion event before it: still a drag.
    const copies = rig.copied.length
    await rig.mouse.pressDown(x - 2, first)
    await frame(rig)
    await rig.mouse.release(x + "New session".length, first + 1)
    await frame(rig)
    expect(rig.copied.slice(copies)).toEqual(["Switch session\nNew session"])
    expect(rig.api.ui.dialog.open).toBe(true)
    expect(rig.api.route.current.name).toBe("session")
    // Right and middle clicks on a row right after that drag run nothing.
    for (const button of [MouseButtons.RIGHT, MouseButtons.MIDDLE]) {
      await rig.mouse.click(x + 2, first + 1, button)
      await frame(rig)
      expect(rig.api.ui.dialog.open).toBe(true)
      expect(rig.api.route.current.name).toBe("session")
    }
    await rig.mouse.click(x + 2, first + 1)
    await rig.until("a new session", () => rig.api.route.current.name === "home")
  })
})

test("in the command palette, a drag from the header padding onto esc copies the header and keeps it open", async () => {
  await withApp({ width: 100 }, async (rig) => {
    await rig.ready("second answer")
    await rig.press("\x10")
    await rig.until("the command palette", () => rig.frame().includes("New session"))
    const lines = rig.frame().split("\n")
    const y = lines.findIndex((line) => line.includes("Commands"))
    const title = lines[y].indexOf("Commands")
    const esc = lines[y].indexOf("esc", title)
    expect(lines[y].slice(title - 2, title).trim()).toBe("")
    // The release lands on esc itself, on its "c"; a release cell is not part of the copy.
    expect(await drag(rig, { x: title - 2, y }, { x: esc + 2, y })).toMatch(/^Commands +es$/)
    expect(rig.api.ui.dialog.open).toBe(true)
    // A click on esc still closes it.
    await rig.mouse.click(esc + 1, y)
    await rig.until("the palette to close", () => !rig.api.ui.dialog.open)
  })
})

test("in the model dialog, a drag that ends on a footer action copies and does not run the action", async () => {
  await withApp({ width: 120 }, async (rig) => {
    await rig.ready("second answer")
    rig.api.keymap.dispatchCommand("model.list")
    await rig.until("the model dialog", () => rig.frame().includes("Connect provider"))
    const lines = rig.frame().split("\n")
    const y = lines.findIndex((line) => line.includes("Connect provider"))
    const action = lines[y].indexOf("Connect provider")
    expect(await drag(rig, { x: action - 2, y: y - 1 }, { x: action + 4, y })).toBeDefined()
    await frame(rig)
    expect(rig.frame()).toContain("Select model")
  })
})

test("a ctrl click that extends a selection over a user message copies it and opens no message actions", async () => {
  await withApp({ width: 100 }, async (rig) => {
    await rig.ready("second answer")
    const lines = rig.frame().split("\n")
    const y = lines.findIndex((line) => line.includes("first question"))
    const x = lines[y].indexOf("first question")
    const text = Renderable.renderablesByNumber.get(rig.api.renderer.hitTest(x, y))
    if (!(text instanceof TextBufferRenderable)) throw new Error("no text under the user message")
    rig.api.renderer.startSelection(text, x, y)
    rig.api.renderer.updateSelection(text, x + 4, y, { finishDragging: true })
    await rig.mouse.click(x + 11, y, MouseButtons.LEFT, { modifiers: { ctrl: true } })
    await frame(rig)
    expect(rig.copied.at(-1)).toBe("first quest")
    expect(rig.frame()).not.toContain("Message Actions")
    // A plain click on the message does open them.
    await rig.mouse.click(x + 2, y)
    await rig.until("the message actions", () => rig.frame().includes("Message Actions"))
  })
})

// A terminal focus report, done once the renderer announced the change. No frame is awaited: an unfocused, idle
// renderer may draw none.
const focus = (rig: Rig, sequence: "\x1b[O" | "\x1b[I") =>
  new Promise<void>((resolve) => {
    rig.api.renderer.once(sequence === "\x1b[O" ? "blur" : "focus", () => resolve())
    rig.api.renderer.stdin.emit("data", Buffer.from(sequence))
  })

test("in the command palette, losing focus mid-drag cancels it: the release runs no row and copies nothing", async () => {
  await withApp({ width: 100 }, async (rig) => {
    await rig.ready("second answer")
    await rig.press("\x10")
    await rig.until("the command palette", () => rig.frame().includes("New session"))
    const lines = rig.frame().split("\n")
    const first = lines.findIndex((line) => line.includes("Switch session"))
    const x = lines[first].indexOf("Switch session")
    const copies = rig.copied.length
    await rig.mouse.pressDown(x - 2, first)
    await frame(rig)
    await rig.mouse.moveTo(x + 2, first + 1)
    await frame(rig)
    await focus(rig, "\x1b[O")
    await focus(rig, "\x1b[I")
    // The release lands on "New session" with the button held throughout.
    await rig.mouse.release(x + 2, first + 1)
    await frame(rig)
    expect(rig.copied.length).toBe(copies)
    expect(rig.api.ui.dialog.open).toBe(true)
    expect(rig.api.route.current.name).toBe("session")
    // A release with no press before it runs nothing either.
    await rig.mouse.release(x + 2, first + 1)
    await frame(rig)
    expect(rig.api.ui.dialog.open).toBe(true)
    expect(rig.api.route.current.name).toBe("session")
    await rig.mouse.click(x + 2, first + 1)
    await rig.until("a new session", () => rig.api.route.current.name === "home")
  })
})

test("right clicks on an alert's esc and ok and a confirmation's buttons run nothing; a left click still does", async () => {
  await withApp({ width: 100 }, async (rig) => {
    await rig.ready("second answer")
    const at = (needle: string, after?: string) => {
      const lines = rig.frame().split("\n")
      const y = lines.findIndex((line) => line.includes(needle) && (!after || line.includes(after)))
      return { x: lines[y].indexOf(needle, after ? lines[y].indexOf(after) : 0) + 1, y }
    }
    const confirmed: string[] = []
    rig.api.ui.dialog.replace(() =>
      rig.api.ui.DialogAlert({ title: "Inbox", message: "Alert body", onConfirm: () => confirmed.push("alert") }),
    )
    await rig.until("the alert", () => rig.frame().includes("Alert body"))
    for (const target of [at("esc", "Inbox"), at("ok")]) {
      await rig.mouse.click(target.x, target.y, MouseButtons.RIGHT)
      await frame(rig)
      expect(rig.api.ui.dialog.open).toBe(true)
    }
    expect(confirmed).toEqual([])
    rig.api.ui.dialog.replace(() =>
      rig.api.ui.DialogConfirm({
        title: "Delete",
        message: "Confirm body",
        onConfirm: () => confirmed.push("confirm"),
        onCancel: () => confirmed.push("cancel"),
      }),
    )
    await rig.until("the confirmation", () => rig.frame().includes("Confirm body"))
    for (const target of [at("esc", "Delete"), at("Cancel"), at("Confirm", "Cancel")]) {
      await rig.mouse.click(target.x, target.y, MouseButtons.RIGHT)
      await frame(rig)
      expect(rig.api.ui.dialog.open).toBe(true)
    }
    expect(confirmed).toEqual([])
    const yes = at("Confirm", "Cancel")
    await rig.mouse.click(yes.x, yes.y)
    await rig.until("the confirmation to close", () => !rig.api.ui.dialog.open)
    expect(confirmed).toEqual(["confirm"])
  })
})

test("a drag across the reverted banner that focus loss cancels opens no Redo; a click still asks", async () => {
  await withApp({ width: 100, reverted: true }, async (rig) => {
    await rig.ready("1 message reverted")
    const lines = rig.frame().split("\n")
    const y = lines.findIndex((line) => line.includes("1 message reverted"))
    const x = lines[y].indexOf("1 message reverted")
    const copies = rig.copied.length
    await rig.mouse.pressDown(x, y)
    await frame(rig)
    await rig.mouse.moveTo(x + 12, y)
    await frame(rig)
    await focus(rig, "\x1b[O")
    await focus(rig, "\x1b[I")
    await rig.mouse.release(x + 12, y)
    await frame(rig)
    expect(rig.copied.length).toBe(copies)
    expect(rig.frame()).not.toContain("Confirm Redo")
    await rig.mouse.click(x + 2, y)
    await rig.until("the Redo confirmation", () => rig.frame().includes("Confirm Redo"))
    rig.api.ui.dialog.clear()
  })
})
