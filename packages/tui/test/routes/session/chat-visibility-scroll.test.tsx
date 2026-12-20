import { expect, test } from "bun:test"
import { ScrollBoxRenderable, type Renderable } from "@opentui/core"
import type { Message, Part } from "@opencode-ai/sdk/v2"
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
