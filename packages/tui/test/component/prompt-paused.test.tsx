import type { SessionPause } from "@opencode-ai/sdk/v2"
import { expect, setDefaultTimeout, test } from "bun:test"
import { directory, json } from "../fixture/tui-sdk"
import { wait, withPrompt, type PromptRig } from "../fixture/prompt-app"
import { localizeText } from "../../src/ui/in-text-time"
import { setViewerTimeZone } from "../../src/util/viewer-time-zone"

setDefaultTimeout(30_000)

const sessionID = "ses_prompt_app"
const model = { providerID: "test", modelID: "model" }
const reason = "Vibeterm paused this session to restart its tab; it is unpaused once the new opencode process is up."
const button = " /unpause "

const created = 1_700_000_000_000
const asked = {
  info: {
    id: "msg_0000",
    sessionID,
    role: "user",
    agent: "build",
    model,
    time: { created },
  },
  parts: [{ id: "prt_0000", sessionID, messageID: "msg_0000", type: "text", text: "list the files" }],
}
const deferredCall = {
  info: {
    id: "msg_0001",
    sessionID,
    role: "assistant",
    agent: "build",
    mode: "build",
    ...model,
    parentID: "msg_0000",
    path: { cwd: "/", root: "/" },
    cost: 314.04,
    tokens: { input: 327_100, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created, completed: created + 1 },
    finish: "tool-calls",
  },
  parts: [
    {
      id: "prt_0001",
      sessionID,
      messageID: "msg_0001",
      type: "tool",
      tool: "bash",
      callID: "call_deferred",
      state: { status: "pending", input: { command: "ls" }, raw: "", metadata: { deferred: true } },
    },
  ],
}

function whilePaused(
  body: (rig: PromptRig) => Promise<void>,
  options: { width: number; height?: number; reason?: string; deferred?: boolean; copied?: string[]; client?: string },
) {
  const source = { kind: "api", ...(options.client && { client: options.client }) }
  const paused = { at: 1, mode: "soft", state: "paused", source, reason: options.reason ?? reason }
  return withPrompt(body, {
    width: options.width,
    height: options.height,
    clipboard: { write: async (text) => void options.copied?.push(text) },
    fetch: async (url) => {
      if (url.pathname === "/session/status") return json({ [sessionID]: { type: "idle", paused } })
      if (url.pathname === `/session/${sessionID}/abort`) return json(true)
      if (url.pathname === `/session/${sessionID}/unpause`) return json({ sessionID, changed: true, deferred: 0 })
      if (options.deferred && url.pathname === `/session/${sessionID}/message` && url.searchParams.has("limit"))
        return json([asked, deferredCall])
      // The usage beside the message needs the model's context limit.
      if (url.pathname === "/config/providers") {
        const known = { id: model.modelID, name: "Model", providerID: model.providerID, limit: { context: 1_000_000 } }
        const provider = { id: model.providerID, name: "Test", source: "config", env: [], options: {} }
        return json({
          providers: [{ ...provider, models: { [model.modelID]: known } }],
          default: { [model.providerID]: model.modelID },
        })
      }
    },
  })
}

const rowOf = (frame: string) => frame.split("\n").findIndex((line) => line.includes("paused") && line.includes(button))
const footer = (frame: string) => frame.split("\n")[rowOf(frame)] ?? ""
const clickOn = (rig: PromptRig, text: string) => {
  const x = footer(rig.frame()).indexOf(text)
  if (x < 0) throw new Error(`"${text}" is not in the status row: ${footer(rig.frame())}`)
  return rig.click(x + 1, rowOf(rig.frame()))
}
const unpauses = (rig: PromptRig) => rig.paths.filter((path) => path.endsWith("/unpause")).length

for (const [keys, presses, name, client, stops] of [
  ["Esc twice", ["\x1b", "\x1b"], "stops a session that waits to try a failed step again", "step_failed", 1],
  ["Esc twice", ["\x1b", "\x1b"], "does nothing in a session paused for another reason", "vibeterm", 0],
  ["alt+Esc once", ["\x1b\x1b"], "stops a session that waits to try a failed step again", "step_failed", 1],
  ["alt+Esc once", ["\x1b\x1b"], "does nothing in a session paused for another reason", "vibeterm", 0],
] as const) {
  test(`${keys} ${name}`, async () => {
    await whilePaused(
      async (rig) => {
        await rig.settle()
        for (const key of presses) await rig.press(key)
        // Sent after them, so a stop of theirs has arrived before it.
        await clickOn(rig, button)
        await wait(() => unpauses(rig) > 0)
        expect(rig.paths.filter((path) => path.endsWith("/abort"))).toHaveLength(stops)
      },
      { width: 240, client },
    )
  })
}

/*
 * 2026-12-23: Damian clicked the reason of a paused session to read it, and the click unpaused the session: the whole
 * line was the control, and nothing about it said so.
 */
test("only the /unpause button unpauses, once", async () => {
  await whilePaused(
    async (rig) => {
      expect(footer(await rig.settle())).toContain(reason)
      await clickOn(rig, "paused")
      await clickOn(rig, "1 deferred, /discard")
      await clickOn(rig, reason)
      await rig.click(footer(rig.frame()).indexOf(reason) + reason.length, rowOf(rig.frame()))
      // Shown whole, the reason opens nothing either.
      expect(rig.frame()).not.toContain("Session paused")
      await clickOn(rig, button)
      await wait(() => unpauses(rig) > 0)
      // The clicks before it would have sent theirs first.
      expect(unpauses(rig)).toBe(1)
      expect(rig.paths.some((path) => path.endsWith("/discard"))).toBe(false)
    },
    { width: 240, deferred: true },
  )
})

/*
 * 2026-12-28, NAS: 145 sessions copied from a machine that spells the repository's remote in another case carried another
 * project ID than their folder. The status lists the pauses of the folder's project, so their tabs opened without a footer.
 */
test("the open session's own pause shows when the status list does not name it, until it is unpaused", async () => {
  const pause: SessionPause = { at: 1, mode: "soft", state: "paused", source: { kind: "api" }, reason }
  await withPrompt(
    async (rig) => {
      expect(footer(await rig.settle())).toContain(reason)
      expect(rig.api.state.session.status(sessionID)).toEqual({ type: "idle", paused: pause })
      rig.emit({
        directory,
        payload: { id: "evt_idle", type: "session.status", properties: { sessionID, status: { type: "idle" } } },
      })
      await wait(() => {
        void rig.settle()
        return !rig.frame().includes(button)
      })
    },
    {
      width: 240,
      session: { metadata: { pause } },
      fetch: async (url) => (url.pathname === "/session/status" ? json({}) : undefined),
    },
  )
})

test("a stored pause that is cleared or malformed shows nothing", async () => {
  for (const pause of [null, { at: "yesterday", state: "paused" }])
    await withPrompt(
      async (rig) => {
        expect(await rig.settle()).not.toContain(button)
      },
      {
        width: 240,
        session: { metadata: { pause } },
        fetch: async (url) => (url.pathname === "/session/status" ? json({}) : undefined),
      },
    )
})

test("a cut-off reason opens whole in a dialog that copies it", async () => {
  const copied: string[] = []
  await whilePaused(
    async (rig) => {
      expect(footer(await rig.settle())).not.toContain(reason)
      await clickOn(rig, "Vibeterm")
      const open = await rig.settle()
      expect(open).toContain("Session paused")
      expect(open.replace(/\s+/g, " ")).toContain(reason)

      const row = open.split("\n").findIndex((line) => line.includes(" Copy "))
      await rig.click(open.split("\n")[row].indexOf(" Copy ") + 1, row)
      await wait(() => copied.length > 0)
      expect(copied).toEqual([reason])
      expect(await rig.settle()).not.toContain("Session paused")
      expect(unpauses(rig)).toBe(0)

      await clickOn(rig, "Vibeterm")
      await rig.press("\r")
      expect(copied).toEqual([reason, reason])
    },
    { width: 100, copied },
  )
})

test("a time in the reason is on the viewer's clock, in the row and the dialog, and copies as written", async () => {
  const copied: string[] = []
  const timed = "Meant to stay closed until 2999-01-02T03:04Z, but nothing starts it then: someone has to unpause it."
  setViewerTimeZone("Asia/Kathmandu")
  try {
    const local = localizeText(timed).text
    expect(local).not.toContain("03:04Z")
    await whilePaused(
      async (rig) => {
        const line = footer(await rig.settle())
        expect(line).toContain(local.slice(0, 50))
        expect(line).toContain("…")
        await clickOn(rig, "Meant")
        expect((await rig.settle()).replace(/\s+/g, " ")).toContain(local)
        await rig.press("\r")
        expect(copied).toEqual([timed])
        rig.renderer.resize(240, 24)
        expect(footer(await rig.settle())).toContain(local)
      },
      { width: 120, reason: timed, copied },
    )
  } finally {
    setViewerTimeZone(undefined)
  }
})

test("an open reason stays whole when the session is unpaused elsewhere", async () => {
  const copied: string[] = []
  await whilePaused(
    async (rig) => {
      await rig.settle()
      await clickOn(rig, "Vibeterm")
      expect((await rig.settle()).replace(/\s+/g, " ")).toContain(reason)
      rig.emit({
        directory,
        payload: { id: "evt_idle", type: "session.status", properties: { sessionID, status: { type: "idle" } } },
      })
      await wait(() => {
        void rig.settle()
        return !rig.frame().includes(button)
      })
      expect((await rig.settle()).replace(/\s+/g, " ")).toContain(reason)
      await rig.press("\r")
      expect(copied).toEqual([reason])
    },
    { width: 100, copied },
  )
})

test("a reason longer than the screen scrolls in its dialog and copies whole", async () => {
  const copied: string[] = []
  const long = Array.from({ length: 60 }, (_, index) => `line ${index + 1} of the reason`).join("\n")
  await whilePaused(
    async (rig) => {
      await rig.settle()
      await clickOn(rig, "line 1")
      const top = await rig.settle()
      expect(top).toContain("line 2 of the reason")
      expect(top).not.toContain("line 60 of the reason")
      expect(top).toContain(" Copy ")
      await rig.press("\x1b[F")
      expect(await rig.settle()).toContain("line 60 of the reason")
      await rig.press("\r")
      expect(copied).toEqual([long])
    },
    { width: 100, height: 24, reason: long, copied },
  )
})

/*
 * 2026-11-25: the paused footer was three boxes in a row, each wrapping on its own, so at a narrow width its parts
 * spilled into misaligned columns. 2026-12-23: at a width a cell or two short of the reason it ran into the usage.
 */
test("the reason gives way first, ends in an ellipsis and keeps its gap at every width", async () => {
  await whilePaused(
    async (rig) => {
      expect(footer(await rig.settle())).toContain(reason)
      const seen = { whole: 0, cut: 0 }
      // Every width around the one the reason stops fitting at, then down to 50 columns and back up.
      const around = Array.from({ length: 14 }, (_, index) => 229 - index)
      for (const width of [...around, 200, 160, 121, 120, 100, 90, 80, 70, 60, 50, 240]) {
        rig.renderer.resize(width, 24)
        const frame = await rig.settle()
        const line = footer(frame)
        expect(`${width}: ${line}`).toContain(`   paused  ${button}`)
        const message = line.slice(line.indexOf(button) + button.length)
        const whole = message.includes(reason)
        if (around.includes(width)) seen[whole ? "whole" : "cut"]++
        expect(`${width}: ${message}`).toMatch(whole ? /is up\. {2,}327\.1K/ : /… {2,}327\.1K/)
        // Nothing wrapped onto the next row.
        expect(frame.split("\n")[rowOf(frame) + 1]?.trim() ?? "").toBe("")
      }
      expect(footer(rig.frame())).toContain(reason)
      expect(Math.min(seen.whole, seen.cut)).toBeGreaterThan(2)
    },
    { width: 240, deferred: true },
  )
})
