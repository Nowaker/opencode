import { expect, test } from "bun:test"
import { ScrollBoxRenderable, type Renderable } from "@opentui/core"
import type { Message, Part, ToolPart } from "@opencode-ai/sdk/v2"
import { toolOutputRowID } from "../../../src/routes/session/transcript-disclosure"
import { withPrompt } from "../../fixture/prompt-app"
import { directory, json } from "../../fixture/tui-sdk"

const sessionID = "ses_prompt_app"
const model = { providerID: "test", modelID: "model" }
const anchorID = "prt_answer_122"
const anchorText = "Answer 122 line 0"
const last = 144
const transcript = Array.from({ length: 45 }, (_, index) => {
  const turn = 100 + index
  const time = 1_700_000_000_000 + 2 * index
  const user = `msg_${turn}_a`
  const assistant = `msg_${turn}_b`
  return [
    {
      info: { id: user, sessionID, role: "user", time: { created: time }, agent: "build", model },
      parts: [{ id: `prt_prompt_${turn}`, sessionID, messageID: user, type: "text", text: `Prompt ${turn}` }],
    },
    {
      info: {
        id: assistant,
        sessionID,
        parentID: user,
        role: "assistant",
        time: { created: time + 1, completed: time + 1 },
        finish: "stop",
        agent: "build",
        mode: "build",
        ...model,
        path: { cwd: directory, root: directory },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      },
      parts: [
        {
          id: `prt_answer_${turn}`,
          sessionID,
          messageID: assistant,
          type: "text",
          text: Array.from({ length: 7 }, (_, line) => `Answer ${turn} line ${line}`).join("\n\n"),
        },
      ],
    },
  ] satisfies { info: Message; parts: Part[] }[]
}).flat()

function scrollAncestor(node: Renderable) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent instanceof ScrollBoxRenderable) return parent
  }
  throw new Error(`No transcript scroller for ${node.id}`)
}

test("Chat visibility keeps the same answer at the viewport edge through full, compact and full", async () => {
  await withPrompt(
    async (rig) => {
      const find = () => {
        const element = rig.renderer.root.findDescendantById(anchorID)
        if (!element) throw new Error(`Transcript part ${anchorID} missing`)
        return element
      }
      const lineAt = (row: number) => rig.frame().split("\n")[row]?.trim()
      expect(await rig.settle()).toContain(`Answer ${last} line 6`)
      rig.api.keymap.dispatchCommand("session.transcript_filter")
      expect(await rig.settle()).toContain("Chat visibility")
      for (let step = 0; step < 6; step++) await rig.press("\x1b[B")

      const scroll = scrollAncestor(find())
      scroll.scrollTo(find().getLayoutNode().getComputedLayout().top)
      await rig.settle()
      expect(find().y).toBe(scroll.viewport.y)

      await rig.press(" ")
      expect(rig.frame()).toContain("[ ] Final answers")
      const compactRow = find().y - scroll.viewport.y
      const compactLine = lineAt(scroll.viewport.y)
      await rig.press(" ")
      expect(rig.frame()).toContain("[x] Final answers")
      const fullRow = find().y - scroll.viewport.y
      await rig.press("\r")

      expect({ compactRow, compactLine, fullRow, firstLine: lineAt(scroll.viewport.y) }).toEqual({
        compactRow: 0,
        compactLine: "▸ Final answer",
        fullRow: 0,
        firstLine: anchorText,
      })
    },
    {
      width: 80,
      height: 40,
      fetch: (url) => {
        if (url.pathname === `/session/${sessionID}/message` && url.searchParams.has("limit")) return json(transcript)
      },
    },
  )
}, 30_000)

test("Chat visibility keeps a Bash output at the viewport edge through full, compact and full", async () => {
  const partID = "prt_bash_msg_122_b"
  const marker = "Output msg_122_b line 0"
  const messages = transcript.map((message) => {
    if (message.info.role !== "assistant") return message
    const id = `prt_bash_${message.info.id}`
    const output = Array.from({ length: 7 }, (_, line) => `Output ${message.info.id} line ${line}`).join("\n")
    const tool: ToolPart = {
      id,
      callID: `call_${id}`,
      sessionID,
      messageID: message.info.id,
      type: "tool",
      tool: "bash",
      state: {
        status: "completed",
        input: { command: "printf fixture" },
        title: "Print fixture",
        output,
        metadata: { output },
        time: { start: message.info.time.created, end: message.info.time.created + 1 },
      },
    }
    return { ...message, parts: [tool, ...message.parts] }
  })

  await withPrompt(
    async (rig) => {
      expect(await rig.settle()).toContain(`Answer ${last} line 6`)
      rig.api.keymap.dispatchCommand("session.transcript_filter")
      const modal = (await rig.settle()).split("\n")
      const option = "Tool outputs"
      const optionRow = modal.findIndex((line) => line.includes(option))
      expect(optionRow).toBeGreaterThanOrEqual(0)

      const call = rig.renderer.root.findDescendantById(partID)
      if (!call) throw new Error(`Bash call ${partID} missing`)
      const scroll = scrollAncestor(call)
      const output = () => {
        const children = scroll.getChildren()
        const row = children[children.indexOf(call) + 1]
        if (!row) throw new Error(`Output after ${partID} missing`)
        return row
      }
      const outputID = toolOutputRowID(partID)
      const identity = () => ({
        id: output().id,
        directRows: scroll.getChildren().filter((row) => row.id === outputID).length,
        nested: output().findDescendantById(outputID) !== undefined,
      })
      const state = () => ({
        outputRow: output().y - scroll.viewport.y,
        markerRow: rig.frame().split("\n").findIndex((line) => line.includes(marker)),
        edge: rig.frame().split("\n")[scroll.viewport.y]?.trim(),
      })
      scroll.scrollTo(output().getLayoutNode().getComputedLayout().top)
      await rig.settle()
      const before = state()
      const beforeID = identity()
      expect(before.outputRow).toBe(0)
      expect(before.markerRow).toBeGreaterThanOrEqual(scroll.viewport.y)
      expect(before.markerRow).toBeLessThan(scroll.viewport.y + output().height)

      await rig.click(modal[optionRow].indexOf(option), optionRow)
      expect(rig.frame()).toContain(`[ ] ${option}`)
      const compact = state()
      const compactID = identity()
      await rig.press(" ")
      expect(rig.frame()).toContain(`[x] ${option}`)
      await rig.press("\r")
      const full = state()

      expect({ compact, full }).toEqual({
        compact: { outputRow: 0, markerRow: -1, edge: "┃  ▸ Tool output" },
        full: before,
      })
      const uniqueOutput = { id: outputID, directRows: 1, nested: false }
      expect([beforeID, compactID, identity()]).toEqual([uniqueOutput, uniqueOutput, uniqueOutput])
    },
    {
      width: 80,
      height: 40,
      config: { syntax: { bash: false, file_output: false } },
      fetch: (url) => {
        if (url.pathname === `/session/${sessionID}/message` && url.searchParams.has("limit")) return json(messages)
      },
    },
  )
}, 30_000)
