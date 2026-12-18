import { expect, setDefaultTimeout, test } from "bun:test"
import type { Part } from "@opencode-ai/sdk/v2"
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
