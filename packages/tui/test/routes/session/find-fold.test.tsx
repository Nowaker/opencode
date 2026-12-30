import { expect, setDefaultTimeout, test } from "bun:test"
import type { AssistantMessage, Part } from "@opencode-ai/sdk/v2"
import { sessionID, withApp, type Rig } from "../../fixture/apply-revert"
import { directory } from "../../fixture/tui-sdk"

setDefaultTimeout(60_000)

const created = 1_700_000_000_000
const messageID = "msg_0005"
const ids = { id: `prt_${messageID}_0`, sessionID, messageID }
const time = { start: created + 12, end: created + 15 }
const long = [...Array.from({ length: 7 }, (_, index) => `row ${index + 1}`), "needle one", "needle two"].join("\n")

type Config = NonNullable<Parameters<typeof withApp>[0]["config"]>

const tool = (name: string, input: Record<string, unknown>, output: string, metadata: Record<string, unknown> = {}): Part => ({
  ...ids,
  type: "tool",
  callID: "call_0",
  tool: name,
  state: { status: "completed", input, output, title: name, metadata, time },
})

async function turn(rig: Rig, part: Part, error?: AssistantMessage["error"]) {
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
        ...(error ? { error } : {}),
      },
    },
  })
  rig.emit({ id: "evt_part", type: "message.part.updated", properties: { sessionID, part, time: created } })
}

const cases: { name: string; part: Part; config: Config; error?: AssistantMessage["error"]; folded: string; click: string }[] = [
  {
    name: "a command's output",
    part: tool("bash", { command: "make" }, long, { output: long }),
    config: { tool_output: { collapse: { bash: 2 } } },
    folded: "row 1",
    click: "row 1",
  },
  {
    name: "a command",
    part: tool("bash", { command: long }, "done", { output: "done" }),
    config: { tool_input: { collapse: { bash: 2 } } },
    folded: "Click to expand",
    click: "row 1",
  },
  {
    name: "a tool's input",
    part: tool("probe", Object.fromEntries(long.split("\n").map((line, index) => [`key${index + 1}`, line])), ""),
    config: { tool_input: { collapse: { generic: 2 } } },
    folded: "Click to expand",
    click: "# probe",
  },
  {
    name: "a tool's output",
    part: tool("probe", { name: "x" }, long),
    config: { tool_output: { collapse: { generic: 2 } } },
    folded: "row 1",
    click: "row 1",
  },
  {
    name: "what a read found",
    part: tool("read", { filePath: `${directory}/a.txt` }, `<path>a.txt</path>\n<type>file</type>\n<content>\n${long.split("\n").map((line, index) => `${index + 1}: ${line}`).join("\n")}\n</content>`),
    config: { syntax: { file_output: true } },
    folded: "Read a.txt",
    click: "Read a.txt",
  },
  {
    name: "a written file",
    part: tool("write", { filePath: `${directory}/a.txt`, content: long }, "", { diagnostics: {} }),
    config: { tool_output: { collapse: { write: 2 } } },
    folded: "Click to expand",
    click: "row 1",
  },
  {
    name: "a thought",
    part: { ...ids, type: "reasoning", text: `**Planning**\n\n${long}`, time },
    config: {},
    folded: "Planning",
    click: "Planning",
  },
  {
    name: "the details of an error",
    part: { ...ids, type: "text", text: "Working.", time },
    config: {},
    error: { name: "APIError", data: { message: "It broke.", isRetryable: false, responseBody: long } },
    folded: "It broke",
    click: "hide details",
  },
]

const whole = (rig: Rig) => rig.frame().includes("needle one") && rig.frame().includes("needle two")

for (const { name, part, config, error, folded, click } of cases)
  test(`a click folds ${name} again that find opened, until find goes to another match`, async () => {
    await withApp({ width: 100, height: 60, config }, async (rig) => {
      await turn(rig, part, error)
      await rig.until("the folded part", () => rig.frame().includes(folded) && !rig.frame().includes("needle"))
      await rig.press("\x06")
      await rig.until("find", () => rig.filterFocused() && rig.frame().includes("Find in chat"))
      await rig.press("needle")
      await rig.until("the matches", () => rig.frame().includes("2 matches"))
      await rig.press("\r")
      await rig.until("the first match", () => whole(rig) && rig.frame().includes("1 of 2"))
      await rig.click(click)
      await rig.until("the fold", () => !rig.frame().includes("needle one"))
      // Not Prev: find goes round to the last match only once it has read the whole chat again.
      await rig.press("\r")
      await rig.until("the other match", () => whole(rig))
      expect(rig.frame()).not.toContain("Click to expand")
    })
  })
