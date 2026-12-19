import { expect, setDefaultTimeout, test } from "bun:test"
import type { Part } from "@opencode-ai/sdk/v2"
import { json } from "../../fixture/tui-sdk"
import { ENTER, revertPath, session, sessionID, withApp, type Rig } from "../../fixture/apply-revert"

setDefaultTimeout(60_000)

const created = 1_700_000_000_000
// The opencode theme in dark mode: diffContext draws automatic input, secondary is the first agent's color (build).
const AUTOMATIC = [0x82, 0x8b, 0xb8]
const BUILD = [0x5c, 0x9c, 0xf5]

const report = [
  "<task_result>",
  "Background task completed: audit the transcript filter",
  ...Array.from({ length: 30 }, (_, line) => `line ${line + 1}: checked module ${line + 1}`),
  "TAIL-MARKER the last line of the background result",
  "</task_result>",
].join("\n")
const file = [
  "<file>",
  ...Array.from({ length: 24 }, (_, line) => `${String(line + 1).padStart(5, "0")}| v${line}`),
  "</file>",
]

function user(rig: Rig, id: string, parts: Record<string, unknown>[]) {
  rig.emit({
    id: `evt_${id}`,
    type: "message.updated",
    properties: {
      sessionID,
      info: {
        id,
        sessionID,
        role: "user",
        agent: "build",
        model: { providerID: "test", modelID: "model" },
        time: { created },
      },
    },
  })
  parts.forEach((part, index) => {
    const value = { id: `prt_${id}_${index}`, sessionID, messageID: id, ...part } as Part
    rig.emit({
      id: `evt_${value.id}`,
      type: "message.part.updated",
      properties: { sessionID, part: value, time: created },
    })
  })
}

function seed(rig: Rig) {
  user(rig, "msg_0101", [
    { type: "text", text: "Check this file for unused exports" },
    { type: "text", synthetic: true, text: 'Called the Read tool with the following input: {"filePath":"src/a.ts"}' },
    { type: "text", synthetic: true, text: file.join("\n") },
    { type: "file", mime: "text/plain", filename: "src/a.ts", url: "file:///src/a.ts" },
  ])
  user(rig, "msg_0102", [
    {
      type: "text",
      synthetic: true,
      text: report,
      metadata: { backgroundTaskResult: { sessionID: "ses_child", messageID: "msg_child" } },
    },
  ])
  user(rig, "msg_0103", [
    { type: "text", synthetic: true, text: "IGNORED-SYNTHETIC never reaches the model", ignored: true },
  ])
  user(rig, "msg_0104", [{ type: "text", synthetic: true, text: "The following tool was executed by the user" }])
}

const row = (rig: Rig, needle: string) =>
  rig
    .frame()
    .split("\n")
    .findIndex((line) => line.includes(needle))
const bar = (rig: Rig, y: number) => rig.cellColor(rig.frame().split("\n")[y].indexOf("┃"), y)

test("automatic input shows under its own color and label, long text collapsed, the footer in the agent's color", async () => {
  await withApp({ width: 120, height: 90, mode: "dark", config: { footer: { message_id: ["user"] } } }, async (rig) => {
    await rig.ready("second answer")
    seed(rig)
    await rig.until("the automatic messages", () => rig.frame().includes("The following tool was executed by the user"))
    const frame = rig.frame()

    // Short automatic input shows whole, labelled, in the automatic color; its footer row uses the agent's.
    const short = row(rig, "The following tool was executed by the user")
    expect(frame.split("\n")[short - 1]).toContain("automatic")
    expect(bar(rig, short)).toEqual(AUTOMATIC)
    expect(bar(rig, row(rig, "msg_0104"))).toEqual(BUILD)
    expect(bar(rig, row(rig, "msg_0104") - 1)).toEqual(BUILD)
    expect(bar(rig, row(rig, "msg_0104") + 1)).toEqual(BUILD)
    expect(bar(rig, row(rig, "msg_0104") - 2)).toEqual(AUTOMATIC)

    // A long background result starts with its own lines, names its source, and says what expanding adds.
    expect(frame).toContain("automatic · background task result")
    expect(frame).toContain("Background task completed: audit the transcript filter")
    expect(frame).toContain("▸ 31 more lines · Click to expand")
    expect(frame).not.toContain("TAIL-MARKER")

    // A typed prompt keeps the agent's color; the file it read follows in the automatic color, collapsed.
    expect(bar(rig, row(rig, "Check this file for unused exports"))).toEqual(BUILD)
    expect(bar(rig, row(rig, "Called the Read tool"))).toEqual(AUTOMATIC)
    expect(frame).not.toContain("00024|")
    expect(frame).toContain(" File  src/a.ts")

    // Ignored text never reached the model, so it is not shown; nothing claims a delivery.
    expect(frame).not.toContain("IGNORED-SYNTHETIC")
    expect(frame).not.toContain("QUEUED")

    // A click on the expander opens that text alone and never the message's actions.
    await rig.click("▸ 31 more lines")
    await rig.until("the full background result", () => rig.frame().includes("TAIL-MARKER"))
    expect(rig.frame()).not.toContain("Message Actions")
    expect(rig.frame()).not.toContain("00024|")
    await rig.click("▾ Click to collapse")
    await rig.until("the result to collapse", () => !rig.frame().includes("TAIL-MARKER"))

    // The keyboard palette opens every automatic text.
    await rig.palette("Expand automatic input", true)
    await rig.press(ENTER)
    await rig.until(
      "every automatic text open",
      () => rig.frame().includes("TAIL-MARKER") && rig.frame().includes("00024|"),
    )
    await rig.palette("Collapse automatic input", true)
    await rig.press(ENTER)
    await rig.until("every automatic text closed", () => !rig.frame().includes("TAIL-MARKER"))
  })
})

test("an automatic message copies and reverts with its exact text, and offers to expand from its actions", async () => {
  await withApp({ width: 120, height: 90, mode: "dark" }, async (rig) => {
    await rig.ready("second answer")
    seed(rig)
    await rig.until("the background result", () => rig.frame().includes("Background task completed"))

    await rig.actions("Background task completed")
    expect(rig.frame()).not.toContain("Unqueue")
    await rig.click("Expand automatic input")
    await rig.until("the full background result", () => rig.frame().includes("TAIL-MARKER"))
    await rig.until("the menu to close", () => !rig.frame().includes("Message Actions"))

    await rig.actions("Background task completed")
    await rig.click("message text to clipboard")
    await rig.until("the copy", () => rig.copied.length === 1)
    expect(rig.copied).toEqual([report])
    await rig.until("the menu to close", () => !rig.frame().includes("Message Actions"))

    await rig.actions("Background task completed")
    const reverted = rig.gate(revertPath)
    await rig.click("Revert messages")
    await rig.until("the reverted text in the composer", () => rig.draft().input === report)
    expect(rig.bodies(revertPath)).toEqual([{ messageID: "msg_0102", files: false }])
    reverted.resolve(json({ ...session, revert: { messageID: "msg_0102" } }))
  })
})
