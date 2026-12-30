import { expect, setDefaultTimeout, test } from "bun:test"
import type { Part } from "@opencode-ai/sdk/v2"
import { sessionID, withApp } from "../../fixture/apply-revert"
import { directory } from "../../fixture/tui-sdk"

setDefaultTimeout(60_000)

const created = 1_700_000_000_000
const messageID = "msg_0005"

// An engine older than the TUI can send an absent field as null, which the types rule out.
for (const [name, time] of [
  ["whose time is null", null],
  ["whose end is null", { start: created + 12, end: null }],
] as const)
  test(`a thought ${name} is shown without a time or a duration`, async () => {
    await withApp({ width: 80, height: 60, config: { footer: { time: "all", duration: "all" } } }, async (rig) => {
      await rig.ready("second answer")
      rig.emit({
        id: "evt_turn",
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
            time: { created: created + 10, completed: created + 20 },
            finish: "stop",
          },
        },
      })
      const send = (id: string, part: object) =>
        rig.emit({
          id: `evt_${id}`,
          type: "message.part.updated",
          properties: { sessionID, part: { id, sessionID, messageID, ...part } as Part, time: created },
        })
      send("prt_a", { type: "reasoning", text: "**Planning**\n\nFirst the tests.", time })
      send("prt_b", { type: "text", text: "All done.", time: { start: created + 16, end: created + 18 } })
      await rig.until("the answer", () => rig.frame().includes("All done."))
      const row = rig.frame().split("\n").find((line) => line.includes("Planning"))
      expect(row?.trim()).toBe("+ Thought: Planning")
    })
  })
