import { expect, setDefaultTimeout, test } from "bun:test"
import { SyntaxStyle } from "@opentui/core"
import { createTestRenderer } from "@opentui/core/testing"
import { prepareFindBody } from "../../../src/routes/session/find-prepare"
import { sessionID, withApp, type Rig } from "../../fixture/apply-revert"

// The first test in the file also pays for starting the whole app.
setDefaultTimeout(60_000)

const created = 1_700_000_000_000
const answer = [
  "The suite is [green](color:green), two tests [**failed** badly](color:red), one [x](color:#ff8800) and [odd](color:nice).",
  "",
  "## Heading with [blue](color:blue)",
  "",
  "- item [purple](color:purple)",
  "",
  "| Test [head](color:yellow) | State |",
  "|---|---|",
  "| one | [passed](color:green) |",
  "",
  "An ordinary [page](https://example.com/) and `[code](color:red)`.",
].join("\n")

async function show(colors: boolean, body: (rig: Rig) => Promise<void>) {
  await withApp({ width: 140, config: { syntax: { answer_colors: colors } } }, async (rig) => {
    await rig.ready("second answer")
    const info = {
      id: "msg_0101",
      sessionID,
      role: "assistant" as const,
      parentID: "msg_0003",
      agent: "build",
      mode: "build",
      providerID: "test",
      modelID: "model",
      path: { cwd: "/", root: "/" },
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: created + 10, completed: created + 11 },
      finish: "stop",
    }
    rig.emit({ id: "evt_1", type: "message.updated", properties: { sessionID, info } })
    const part = { id: "prt_0101", sessionID, messageID: info.id, type: "text" as const, text: answer }
    rig.emit({ id: "evt_2", type: "message.part.updated", properties: { sessionID, part, time: created } })
    // The code span loses its backticks once the text is highlighted.
    await rig.until("the highlighted answer", () => rig.frame().includes("page (https://example.com/) and [code](color:red)."))
    await body(rig)
  })
}

const drawn = [
  "The suite is green, two tests failed badly, one x and odd (color:nice).",
  "Heading with blue",
  "item purple",
  "Test head",
  "passed",
]

const link = "An ordinary page (https://example.com/)"

function color(rig: Rig, line: string, word: string) {
  const lines = rig.frame().split("\n")
  const y = lines.findIndex((text) => text.includes(line))
  if (y === -1) throw new Error(`"${line}" is not on screen:\n${rig.frame()}`)
  return rig.cellColor(lines[y].indexOf(line) + line.indexOf(word), y).join(",")
}

test("syntax.answer_colors draws colored words in text, headings, lists and tables, and leaves other links alone", async () => {
  await show(true, async (rig) => {
    const theme = rig.api.theme.current
    const shade = (value: { r: number; g: number; b: number }) =>
      [value.r, value.g, value.b].map((channel) => Math.round(channel * 255)).join(",")
    for (const line of drawn) expect(rig.frame()).toContain(line)
    expect(color(rig, drawn[0], "green")).toBe(shade(theme.success))
    expect(color(rig, drawn[0], "failed")).toBe(shade(theme.error))
    expect(color(rig, drawn[0], "badly")).toBe(shade(theme.error))
    expect(color(rig, drawn[0], "x and")).toBe("255,136,0")
    expect(color(rig, drawn[0], "odd")).toBe(color(rig, link, "page"))
    expect(color(rig, drawn[1], "blue")).not.toBe(color(rig, drawn[1], "Heading"))
    expect(color(rig, drawn[2], "purple")).toBe(shade(theme.accent))
    expect(color(rig, drawn[3], "head")).toBe(shade(theme.syntaxType))
    expect(color(rig, drawn[4], "passed")).toBe(shade(theme.success))

    const lines = rig.frame().split("\n")
    const y = lines.findIndex((text) => text.includes(drawn[0]))
    const x = lines[y].indexOf(drawn[0])
    await rig.mouse.drag(x, y, x + drawn[0].length, y)
    await rig.until("the copy", () => rig.copied.length > 0)
    expect(rig.copied).toEqual([drawn[0]])
  })
})

test("without syntax.answer_colors the words are plain and the address stays hidden", async () => {
  await show(false, async (rig) => {
    for (const line of drawn) expect(rig.frame()).toContain(line)
    expect(color(rig, drawn[0], "green")).toBe(color(rig, drawn[0], "The"))
    expect(color(rig, drawn[4], "passed")).toBe(color(rig, drawn[0], "The"))
    expect(color(rig, drawn[0], "odd")).toBe(color(rig, link, "page"))
  })
})

test("Find searches the words as they are drawn", async () => {
  const app = await createTestRenderer({ width: 80, height: 10, useThread: false })
  const syntax = SyntaxStyle.fromStyles({})
  try {
    const text = "It [failed](color:red).\n\n| a |\n|---|\n| [ok](color:green) |"
    const found = await prepareFindBody(
      { kind: "speech", mode: "markdown", key: "part:body", ordinal: [0, 0], text, written: text, createdAt: created },
      { renderer: app.renderer, syntax, subtleSyntax: syntax, conceal: true, budget: 1024, linkColor: () => null },
    )
    expect(found.leaves.map((leaf) => leaf.text.trim())).toEqual(["It failed.", "a", "ok"])
  } finally {
    app.renderer.destroy()
    syntax.destroy()
  }
})
