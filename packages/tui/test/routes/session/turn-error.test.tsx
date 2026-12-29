import { expect, setDefaultTimeout, test } from "bun:test"
import type { TuiTurnErrorInput } from "@opencode-ai/plugin/tui"
import { sessionID, withApp, type Rig } from "../../fixture/apply-revert"
import { directory } from "../../fixture/tui-sdk"

setDefaultTimeout(60_000)

const created = 1_700_000_000_000
const wrapped = JSON.stringify({ type: "api_error", message: "The upstream broke. Nothing was saved." })

function fail(rig: Rig, id: string, parentID: string, at: number, message = wrapped) {
  rig.emit({
    id: `evt_fail_${id}_${message.length}`,
    type: "message.updated",
    properties: {
      sessionID,
      info: {
        id,
        sessionID,
        role: "assistant",
        parentID,
        mode: "build",
        agent: "build",
        providerID: "test",
        modelID: "model",
        path: { cwd: directory, root: directory },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { created: created + at, completed: created + at + 1 },
        error: { name: "UnknownError", data: { message } },
      },
    },
  })
}

const count = (frame: string, text: string) => frame.split(text).length - 1

test("a failed turn shows its first sentence, and the whole stored error once opened", async () => {
  await withApp({ width: 100, height: 60 }, async (rig) => {
    await rig.ready("second answer")
    fail(rig, "msg_0004", "msg_0003", 5)
    await rig.until("the card", () => rig.frame().includes("· Model · details"))
    expect(rig.frame()).toContain("The upstream broke")
    expect(rig.frame()).not.toContain("Nothing was saved")
    expect(rig.frame()).not.toContain("api_error")

    await rig.click("details")
    await rig.until("the stored error", () => rig.frame().includes("Nothing was saved"))
    expect(rig.frame()).toContain('{"type":"api_error"')
    await rig.click("copy", "hide details")
    await rig.until("the copy", () => rig.copied.length > 0)
    expect(rig.copied[0]).toStartWith(wrapped)
    fail(rig, "msg_0004", "msg_0003", 5, "The upstream came back. All was saved.")
    await rig.until("the changed error", () => rig.frame().includes("All was saved"))
    expect(rig.frame()).not.toContain("The upstream broke")
    await rig.click("hide details")
    await rig.until("the closed card", () => !rig.frame().includes("All was saved"))
  })
})

test("an expanded copy of a folded failed turn has the words its box shows, not the stored error", async () => {
  const config = { copy_mode: "expanded", transcript: { show: { errors: false } } } as const
  await withApp({ width: 100, height: 60, config }, async (rig) => {
    await rig.ready("second answer")
    fail(rig, "msg_0004", "msg_0003", 5)
    await rig.until("the folded error", () => rig.frame().includes("▸ Turn error"))
    const rows = rig.frame().split("\n")
    const y = rows.findIndex((row) => row.includes("▸ Turn error"))
    const x = rows[y].indexOf("▸")
    const painted = () => new Promise<void>((resolve) => {
      rig.api.renderer.once("frame", () => resolve())
      rig.api.renderer.requestRender()
    })
    await rig.mouse.pressDown(x, y)
    await painted()
    await rig.mouse.moveTo(x + "▸ Turn error".length, y)
    await painted()
    await rig.mouse.release(x + "▸ Turn error".length, y)
    await rig.until("the copy", () => rig.copied.length > 0)
    expect(rig.copied[0]).toStartWith("▾ Turn error\nThe upstream broke")
    expect(rig.copied[0]).not.toContain("api_error")
  })
})

test("a plugin words the card, tells the next step only for the newest turn, and answers its actions", async () => {
  const asked: TuiTurnErrorInput[] = []
  const acted: unknown[] = []
  const plugin = {
    id: "internal:turn-error-words",
    tui: async (api: Rig["api"]) => {
      api.turnErrors.register({
        describe(input) {
          asked.push(input)
          return {
            title: "The server had a fault",
            details: () => "all of it",
            requestID: "req_011CabcDEF",
            ...(input.newest ? { next: "The turn stopped here.", actions: [{ id: "retry", label: "try now" }] } : {}),
          }
        },
        act: (input) => void acted.push(input),
      })
    },
  }
  await withApp({ width: 60, height: 60, plugins: [plugin] }, async (rig) => {
    await rig.ready("second answer")
    fail(rig, "msg_0002", "msg_0001", 2)
    fail(rig, "msg_0004", "msg_0003", 5)
    await rig.until("both cards", () => count(rig.frame(), "The server had a fault") === 2)
    await rig.until("the next step", () => rig.frame().includes("The turn stopped here."))
    expect(count(rig.frame(), "The turn stopped here.")).toBe(1)
    expect(asked.at(-1)).toMatchObject({ sessionID, messageID: "msg_0004", providerID: "test", modelID: "model" })

    const before = asked.length
    await rig.click("try now")
    expect(acted).toEqual([{ sessionID, messageID: "msg_0004", actionID: "retry" }])
    await rig.click("details", "try now")
    await rig.until("the request ID", () => rig.frame().includes("req_011CabcDEF"))
    await rig.click("req_011CabcDEF")
    await rig.until("the copied ID", () => rig.copied.length > 0)
    expect(rig.copied).toEqual(["req_011CabcDEF"])
    // Clicks and repaints ask the plugin nothing.
    expect(asked).toHaveLength(before)
  })
})
