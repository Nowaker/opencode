import { expect, setDefaultTimeout, test } from "bun:test"
import { Locale } from "../../../src/util/locale"
import { sessionID, withApp, type Rig } from "../../fixture/apply-revert"
import { directory } from "../../fixture/tui-sdk"

setDefaultTimeout(60_000)

// A plugin or MCP tool's output shows the times in its prose on the viewer's clock and keeps the
// times in its data (JSON, a log, search matches) as written, whether or not `syntax` colors it. A
// tool records when the call finished, not when its text was written, so a bare time stays as written.

const created = 1_700_000_000_000
const messageID = "msg_0005"

function answer(rig: Rig) {
  rig.emit({
    id: `evt_${messageID}`,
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
        time: { created: created + 10 },
      },
    },
  })
}

function tool(rig: Rig, index: number, name: string, output: string) {
  rig.emit({
    id: `evt_tool_${index}`,
    type: "message.part.updated",
    properties: {
      sessionID,
      part: {
        id: `prt_${messageID}_${index}`,
        sessionID,
        messageID,
        type: "tool",
        callID: `call_${index}`,
        tool: name,
        state: {
          status: "completed",
          input: {},
          output,
          title: name,
          metadata: {},
          time: { start: created + 10, end: created + 11 },
        },
      },
      time: created,
    },
  })
}

const shown = (written: string) => Locale.inTextTime(Date.parse(written))
const json = "2026-11-28T09:00Z"
const logged = ["2026-11-28T09:15Z", "2026-11-28T09:16Z"]
const matched = ["2026-11-28T09:20Z", "2026-11-28T09:21Z"]
const noted = "2026-11-28T09:30Z"

const settings: [string, { syntax?: { tool_output: Record<string, string>; file_output?: boolean } }][] = [
  ["syntax unset", {}],
  ["syntax.tool_output none", { syntax: { tool_output: { "*": "none" } } }],
  ["syntax.tool_output auto and file_output", { syntax: { tool_output: { "*": "auto" }, file_output: true } }],
]

for (const [name, syntax] of settings)
  test(`with ${name}, tool data keeps its times and tool prose shows them on the viewer's clock`, async () => {
    const config = { tool_output: { collapse: { generic: "never" as const } }, ...syntax }
    await withApp({ width: 160, config }, async (rig) => {
      await rig.ready("second answer")
      answer(rig)
      tool(rig, 0, "probe_json", `{"deployed": "${json}"}`)
      tool(rig, 1, "probe_log", `${logged[0]} started\n${logged[1]} finished`)
      tool(rig, 2, "probe_search", `src/a.ts:12: at ${matched[0]}\nsrc/b.ts:3: at ${matched[1]}`)
      tool(rig, 3, "probe_note", `Deployed at ${noted}, retried 05:57Z.`)
      await rig.until("the note on the viewer's clock", () =>
        rig.frame().includes(`Deployed at ${shown(noted)}, retried 05:57Z.`),
      )
      await rig.until("every tool's output", () => rig.frame().includes("src/b.ts:3:"))
      const frame = rig.frame()
      expect(frame).toContain(`{"deployed": "${json}"}`)
      expect(frame).toContain(`${logged[0]} started`)
      expect(frame).toContain(`${logged[1]} finished`)
      expect(frame).toContain(`src/a.ts:12: at ${matched[0]}`)
      expect(frame).toContain(`src/b.ts:3: at ${matched[1]}`)
      expect(frame).not.toContain(noted)
    })
  })
