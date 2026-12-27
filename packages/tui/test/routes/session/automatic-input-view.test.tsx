import { expect, setDefaultTimeout, test } from "bun:test"
import type { Part, SessionPause } from "@opencode-ai/sdk/v2"
import { tmpdir } from "../../fixture/fixture"
import { directory, json } from "../../fixture/tui-sdk"
import { ENTER, forkID, forkPath, revertPath, session, sessionID, withApp, type Rig } from "../../fixture/apply-revert"

setDefaultTimeout(60_000)

const created = 1_700_000_000_000
// The opencode theme in dark mode: diffContext draws automatic input, secondary is the first agent's color (build).
const AUTOMATIC = [0x82, 0x8b, 0xb8]
const BUILD = [0x5c, 0x9c, 0xf5]
const LIGHT = { automatic: [0x70, 0x86, 0xb5], build: [0x7b, 0x5b, 0xb6] }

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
        time: { created: created + Number(id.slice(4)) },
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

test("an automatic message copies its exact text, reverts to an empty prompt, and offers to expand from its actions", async () => {
  await withApp({ width: 120, height: 90, mode: "dark" }, async (rig) => {
    await rig.ready("second answer")
    seed(rig)
    await rig.until("the background result", () => rig.frame().includes("Background task completed"))

    await rig.actions("Background task completed")
    expect(rig.frame()).not.toContain("Send now")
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
    await rig.until("the revert request", () => rig.bodies(revertPath).length === 1)
    expect(rig.bodies(revertPath)).toEqual([{ messageID: "msg_0102", files: false }])
    expect(rig.draft().input).toBe("")
    reverted.resolve(json({ ...session, revert: { messageID: "msg_0102" } }))
  })
})

// A turn still running, so whatever is stored after it waits behind it.
function running(rig: Rig) {
  rig.emit({ id: "evt_busy", type: "session.status", properties: { sessionID, status: { type: "busy" } } })
  rig.emit({
    id: "evt_msg_0099",
    type: "message.updated",
    properties: {
      sessionID,
      info: {
        id: "msg_0099",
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
        time: { created: created + 99 },
      },
    },
  })
}

test("behind a running turn, a prompt of only a file is queued and an automatic message is not", async () => {
  await withApp({ width: 120, height: 90, mode: "dark" }, async (rig) => {
    await rig.ready("second answer")
    running(rig)
    user(rig, "msg_0101", [{ type: "file", mime: "text/plain", filename: "only-a-file.ts", url: "file:///only-a-file.ts" }])
    user(rig, "msg_0102", [{ type: "text", synthetic: true, text: "The following tool was executed by the user" }])
    await rig.until("both messages", () => rig.frame().includes("The following tool was executed") && rig.frame().includes("only-a-file.ts"))
    await rig.until("the file prompt to wait", () => rig.frame().includes("QUEUED"))
    expect(rig.frame().split("QUEUED")).toHaveLength(2)
    expect(row(rig, "QUEUED")).toBeLessThan(row(rig, "The following tool was executed"))

    await rig.actions("The following tool was executed")
    expect(rig.frame()).not.toContain("Unqueue")
    expect(rig.frame()).not.toContain("Send now")
    await rig.press("\x1b")
    await rig.until("the menu to close", () => !rig.frame().includes("Message Actions"))
    await rig.actions("only-a-file.ts")
    expect(rig.frame()).toContain("Unqueue")

    const unqueued = rig.gate(`/session/${sessionID}/message/msg_0101/unqueue`)
    await rig.click("Unqueue")
    unqueued.resolve(json({ parts: [] }))
    await rig.until("the file back in the prompt box", () => rig.draft().input === "[File 1] " && rig.api.prompt.snapshot().focused)
    // The composer drops an attachment without a placeholder on the next key.
    await rig.press("look")
    await rig.until("the typed text after it", () => rig.draft().input === "[File 1] look")
    expect(rig.api.prompt.read().parts.map((part) => part.type === "file" && part.url)).toEqual(["file:///only-a-file.ts"])
  })
})

test("in a paused session at rest, a prompt the pause holds can be unqueued and another one cannot", async () => {
  await withApp({ width: 120, height: 60, mode: "dark" }, async (rig) => {
    await rig.ready("second answer")
    user(rig, "msg_0101", [{ type: "text", text: "came before the pause" }])
    user(rig, "msg_0102", [{ type: "text", text: "waits in the pause" }])
    const pause: SessionPause = { at: 1, mode: "soft", state: "paused", source: { kind: "tui" }, held: [{ messageID: "msg_0102", at: 1 }] }
    rig.emit({ id: "evt_paused", type: "session.status", properties: { sessionID, status: { type: "idle", paused: pause } } })
    await rig.until("the prompts to wait", () => rig.frame().split("PAUSED").length === 3)

    await rig.actions("came before the pause")
    expect(rig.frame()).not.toContain("Unqueue")
    await rig.press("\x1b")
    await rig.until("the menu to close", () => !rig.frame().includes("Message Actions"))
    await rig.actions("waits in the pause")
    const unqueued = rig.gate(`/session/${sessionID}/message/msg_0102/unqueue`)
    await rig.click("Unqueue")
    unqueued.resolve(json({ parts: [] }))
    await rig.until("the prompt back in the prompt box", () => rig.draft().input === "waits in the pause")
  })
})

test("a message of only a Vibeterm head still shows its section", async () => {
  await withApp({ width: 120, height: 60, mode: "dark" }, async (rig) => {
    await rig.ready("second answer")
    user(rig, "msg_0101", [{ type: "text", text: "[vibeterm_metadata]\ncall: vibeterm_prompt_session\nvibeterm: head-only\n[/vibeterm_metadata]" }])
    await rig.until("the Vibeterm section", () => rig.frame().includes("head-only"))
  })
})

test("a click on the compaction's continuation opens no menu when prompts open theirs by click", async () => {
  await withApp({ width: 120, height: 60, mode: "dark", config: { message_actions: { prompt_button: false } } }, async (rig) => {
    await rig.ready("second answer")
    user(rig, "msg_0101", [{ type: "text", synthetic: true, text: "Continue if you have next steps", metadata: { compaction_continue: true } }])
    user(rig, "msg_0102", [{ type: "text", text: "a typed prompt" }])
    await rig.until("both messages", () => rig.frame().includes("Continue if you have") && rig.frame().includes("a typed prompt"))
    await rig.click("Continue if you have")
    expect(rig.api.ui.dialog.open).toBe(false)
    await rig.click("a typed prompt")
    expect(rig.api.ui.dialog.open).toBe(true)
  })
})

test("the light theme draws automatic input in its own color too", async () => {
  await withApp({ width: 120, height: 90, mode: "light", config: { footer: { message_id: ["user"] } } }, async (rig) => {
    await rig.ready("second answer")
    seed(rig)
    await rig.until("the automatic messages", () => rig.frame().includes("The following tool was executed by the user"))
    expect(bar(rig, row(rig, "The following tool was executed by the user"))).toEqual(LIGHT.automatic)
    expect(bar(rig, row(rig, "msg_0104"))).toEqual(LIGHT.build)
  })
})

test("/fork offers a prompt of only a file and leaves with the file in the prompt box", async () => {
  await withApp({ width: 120, height: 60, mode: "dark" }, async (rig) => {
    await rig.ready("second answer")
    user(rig, "msg_0101", [{ type: "file", mime: "image/png", filename: "shot.png", url: "data:image/png;base64,AA==" }])
    await rig.until("the file prompt", () => rig.frame().includes("shot.png"))
    await rig.palette("Fork session", true)
    await rig.press(ENTER)
    await rig.until("the timeline", () => rig.frame().includes("Full session"))
    const forked = rig.gate(forkPath)
    // By its name, as every prompt of one picture has the same label.
    await rig.click("shot.png", "M ")
    await rig.until("the fork request", () => rig.bodies(forkPath).length === 1)
    expect(rig.bodies(forkPath)).toEqual([{ messageID: "msg_0101" }])
    forked.resolve(json({ ...session, id: forkID }))
    await rig.until("the prompt in the new session", () => rig.draft().input === "[Image 1] " && rig.api.prompt.snapshot().focused)
    await rig.press("look")
    await rig.until("the typed text after it", () => rig.draft().input === "[Image 1] look")
    expect(rig.api.prompt.read().parts.map((part) => part.type === "file" && part.url)).toEqual(["data:image/png;base64,AA=="])
    // An unsent draft outlives its app within one process, so the next test would start with it.
    rig.setDraft("")
  })
})

test("Unqueue brings a prompt back above an image pasted since", async () => {
  await using tmp = await tmpdir()
  const shot = `${tmp.path}/shot.png`
  await Bun.write(shot, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"))
  await withApp({ width: 120, height: 60, mode: "dark" }, async (rig) => {
    await rig.ready("second answer")
    running(rig)
    const sent = [
      { type: "text", text: "compare with this" },
      { type: "file", mime: "image/png", filename: "sent.png", url: "data:image/png;base64,AA==" },
    ] as const
    user(rig, "msg_0101", [...sent])
    await rig.until("the prompt to wait", () => rig.frame().includes("QUEUED") && rig.api.prompt.snapshot().focused)
    rig.paste(shot)
    await rig.until("the pasted image", () => rig.draft().input === "[Image 1] ")
    await rig.actions("compare with this")
    const unqueued = rig.gate(`/session/${sessionID}/message/msg_0101/unqueue`)
    await rig.click("Unqueue")
    unqueued.resolve(json({ parts: [] }))
    await rig.until("both prompts", () => rig.draft().input === "compare with this [Image 1]\n\n--\n\n[Image 2] ")
    const files = rig.api.prompt.read().parts.flatMap((part) => part.type === "file" ? [[part.source?.text.value, part.filename]] : [])
    expect(files).toEqual([["[Image 1]", "sent.png"], ["[Image 2]", "shot.png"]])
  })
})
