import { expect, setDefaultTimeout, test } from "bun:test"
import { CodeRenderable, TextBufferRenderable, type Renderable } from "@opentui/core"
import { Locale } from "../../../src/util/locale"
import { sessionID, withApp, type Rig } from "../../fixture/apply-revert"
import { directory } from "../../fixture/tui-sdk"

setDefaultTimeout(60_000)

// A plugin or MCP tool's output shows the times in its prose on the viewer's clock and keeps the
// times in its data (JSON, a log, search matches) as written, whether or not `syntax` colors it. A
// tool records when the call finished, not when its text was written, so a bare time stays as written.
// Assistant text and tool output are drawn trimmed but read as written: a first line indented four
// spaces is code, and its times stay as written while the prose beside it converts.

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

function say(rig: Rig, index: number, text: string) {
  rig.emit({
    id: `evt_text_${index}`,
    type: "message.part.updated",
    properties: {
      sessionID,
      part: {
        id: `prt_${messageID}_${index}`,
        sessionID,
        messageID,
        type: "text",
        text,
        time: { start: created + 10, end: created + 11 },
      },
      time: created,
    },
  })
}

// The text renderables a part draws, plain and markdown blocks alike, whether or not scrolled into view.
function texts(rig: Rig, id: string) {
  const all = (node: Renderable): TextBufferRenderable[] =>
    node.getChildren().flatMap((child) => (child instanceof TextBufferRenderable ? [child] : all(child)))
  const part = rig.api.renderer.root.findDescendantById(id)
  return part ? all(part) : []
}

const drawn = (rig: Rig, id: string) => texts(rig, id).map((text) => text.plainText).join("\n")

const shown = (written: string) => Locale.inTextTime(Date.parse(written))
const coded = "2026-11-28T09:35Z"
const indented = `    console.log("${coded}")`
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
    await withApp({ width: 160, height: 60, config }, async (rig) => {
      await rig.ready("second answer")
      answer(rig)
      tool(rig, 0, "probe_json", `{"deployed": "${json}"}`)
      tool(rig, 1, "probe_log", `${logged[0]} started\n${logged[1]} finished`)
      tool(rig, 2, "probe_search", `src/a.ts:12: at ${matched[0]}\nsrc/b.ts:3: at ${matched[1]}`)
      tool(rig, 3, "probe_note", `${indented}\nDeployed at ${noted}, retried 05:57Z.`)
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
      expect(frame).toContain(`console.log("${coded}")`)
    })
  })

test("assistant markdown reads its first block as written, so an indented first line stays code", async () => {
  const later = "2026-11-28T10:15Z"
  await withApp({ width: 160 }, async (rig) => {
    await rig.ready("second answer")
    answer(rig)
    say(rig, 0, `${indented}\nDeployed at ${noted}.\n\nChecked again at ${later}.`)
    // The indented line and the note are one drawn block, converted together.
    await rig.until("the prose on the viewer's clock", () => {
      const frame = rig.frame()
      return frame.includes(`Deployed at ${shown(noted)}.`) && frame.includes(`Checked again at ${shown(later)}.`)
    })
    expect(rig.frame()).toContain(`console.log("${coded}")`)
  })
})

test("an assistant part that is one JSON document keeps its times, even split into blocks", async () => {
  const payload = `{\n"at":"${coded}",\n\n"ok":true\n}`
  await withApp({ width: 160 }, async (rig) => {
    await rig.ready("second answer")
    answer(rig)
    say(rig, 0, payload)
    say(rig, 1, `Deployed at ${noted}.`)
    await rig.until("the prose on the viewer's clock", () => rig.frame().includes(`Deployed at ${shown(noted)}.`))
    await rig.until("the payload", () => rig.frame().includes('"ok":true'))
    // A markdown block converts its times once its highlight lands.
    const blocks = texts(rig, `prt_${messageID}_0`).filter((text) => text instanceof CodeRenderable)
    expect(blocks.length).toBeGreaterThan(1)
    await Promise.all(blocks.map((block) => block.highlightingDone))
    expect(drawn(rig, `prt_${messageID}_0`)).toContain(`"at":"${coded}",`)
  })
})

test("assistant text too long for markdown reads as written, so an indented first line stays code", async () => {
  const text = `${indented}\nDeployed at ${noted}.\n\n${"filler ".repeat(15_000)}`
  await withApp({ width: 160 }, async (rig) => {
    await rig.ready("second answer")
    answer(rig)
    say(rig, 0, text)
    await rig.until("the prose on the viewer's clock", () =>
      drawn(rig, `prt_${messageID}_0`).includes(`Deployed at ${shown(noted)}.`),
    )
    expect(drawn(rig, `prt_${messageID}_0`)).toContain(`console.log("${coded}")`)
  })
})
