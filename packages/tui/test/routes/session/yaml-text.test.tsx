import { expect, setDefaultTimeout, test } from "bun:test"
import { sessionID, withApp, type Rig } from "../../fixture/apply-revert"

// The first test in the file also pays for starting the whole app.
setDefaultTimeout(60_000)

const created = 1_700_000_000_000
const model = { providerID: "test", modelID: "model" }

function arrive(rig: Rig, id: string, role: "user" | "assistant", text: string) {
  const info = { id, sessionID, agent: "build", time: { created: created + 10, completed: created + 11 } }
  rig.emit({
    id: `evt_${id}`,
    type: "message.updated",
    properties: {
      sessionID,
      info:
        role === "user"
          ? { ...info, role, model }
          : {
              ...info,
              ...model,
              role,
              parentID: "msg_0101",
              mode: "build",
              path: { cwd: "/", root: "/" },
              cost: 0,
              tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
              finish: "stop",
            },
    },
  })
  rig.emit({
    id: `evt_part_${id}`,
    type: "message.part.updated",
    properties: {
      sessionID,
      part: { id: `prt_${id}`, sessionID, messageID: id, type: "text", text, time: { start: created, end: created } },
      time: created,
    },
  })
}

const prompt = ["Look at this:", "", "bleh: blah", "count: 12"].join("\n")
const answer = ["The result:", "", "state: done with `code` inside", "ready: true"].join("\n")

function cell(rig: Rig, text: string, offset = 0) {
  const lines = rig.frame().split("\n")
  const y = lines.findIndex((line) => line.includes(text))
  if (y === -1) throw new Error(`"${text}" is not on screen:\n${rig.frame()}`)
  return { x: lines[y].indexOf(text) + offset, y }
}
const color = (rig: Rig, text: string, offset = 0) => {
  const at = cell(rig, text, offset)
  return rig.cellColor(at.x, at.y).join(",")
}

async function show(yaml: boolean, body: (rig: Rig) => Promise<void>) {
  await withApp({ width: 120, config: { syntax: { yaml_text: yaml } } }, async (rig) => {
    await rig.ready("second answer")
    arrive(rig, "msg_0101", "user", prompt)
    arrive(rig, "msg_0102", "assistant", answer)
    await rig.until("both messages", () => rig.frame().includes("count: 12") && rig.frame().includes("ready: true"))
    await rig.until("the inline code of the answer", () => color(rig, "code inside") !== color(rig, "inside"))
    await body(rig)
  })
}

test("syntax.yaml_text colors key: value lines in prompts and answers, and copies them as written", async () => {
  await show(true, async (rig) => {
    const colored = (text: string) => color(rig, text) !== color(rig, "Look at")
    await rig.until("the colors", () => colored("bleh: blah") && colored("state: done"))
    const key = color(rig, "bleh: blah")
    expect(color(rig, "count: 12")).toBe(key)
    expect(color(rig, "state: done")).toBe(key)
    expect(color(rig, "ready: true")).toBe(key)
    expect(new Set([key, color(rig, "blah"), color(rig, "12"), color(rig, "true")]).size).toBe(4)
    expect(color(rig, "done with")).toBe(color(rig, "blah"))
    expect(color(rig, "The result:")).not.toBe(key)

    const from = cell(rig, "state: done")
    const to = cell(rig, "ready: true", "ready: true".length)
    await rig.mouse.drag(from.x, from.y, to.x, to.y)
    await rig.until("the copy", () => rig.copied.length > 0)
    expect(rig.copied).toEqual(["state: done with code inside\nready: true"])
  })
})

test("without syntax.yaml_text they stay plain", async () => {
  await show(false, async (rig) => {
    expect(color(rig, "bleh: blah")).toBe(color(rig, "Look at"))
    expect(color(rig, "state: done")).toBe(color(rig, "The result:"))
  })
})

test("a prompt's inline code and bold text keep their colors inside key: value lines", async () => {
  await withApp({ width: 120, config: { syntax: { yaml_text: true, user_messages: true } } }, async (rig) => {
    await rig.ready("second answer")
    arrive(rig, "msg_0101", "user", "A `sample` and **strong** words\n\nstate: done `code` and **bold** too\ncount: 12")
    await rig.until("the prompt", () => rig.frame().includes("count: 12"))
    await rig.until("the colors", () => color(rig, "state: done") !== color(rig, "A `sample`"))
    await rig.until("the markdown", () => color(rig, "sample") !== color(rig, "A `sample`"))
    expect(color(rig, "code` and")).toBe(color(rig, "sample"))
    expect(color(rig, "bold** too")).toBe(color(rig, "strong"))
    expect(color(rig, "too")).toBe(color(rig, "done `code`"))
    expect(color(rig, "too")).not.toBe(color(rig, "words"))
  })
})

test("an answer with more than 200 lines of YAML stays plain, whichever block they are in", async () => {
  const block = (name: string, lines: number) => Array.from({ length: lines }, (_, index) => `${name}${index}: x`).join("\n")
  await withApp({ width: 120, height: 60, config: { syntax: { yaml_text: true } } }, async (rig) => {
    await rig.ready("second answer")
    arrive(rig, "msg_0101", "user", prompt)
    arrive(rig, "msg_0102", "assistant", `${block("a", 190)}\n\n${block("b", 10)}\n\nThe end`)
    await rig.until("the colors", () => rig.frame().includes("The end") && color(rig, "b9: x") !== color(rig, "The end"))
    arrive(rig, "msg_0102", "assistant", `${block("a", 190)}\n\n${block("b", 10)}\n\nThe end\n\n${block("c", 2)}`)
    await rig.until("the plain text", () => rig.frame().includes("c1: x") && color(rig, "b9: x") === color(rig, "The end"))
    expect(color(rig, "a189: x")).toBe(color(rig, "The end"))
    expect(color(rig, "c1: x")).toBe(color(rig, "The end"))
  })
})

test("a word the answer colors keeps its color inside a key: value line", async () => {
  await withApp({ width: 120, config: { syntax: { yaml_text: true, answer_colors: true } } }, async (rig) => {
    await rig.ready("second answer")
    arrive(rig, "msg_0101", "user", prompt)
    arrive(rig, "msg_0102", "assistant", ["Suites:", "", "tui: it [failed](color:red) twice", "server: passed"].join("\n"))
    await rig.until("the answer", () => rig.frame().includes("tui: it failed twice"))
    await rig.until("the colors", () => color(rig, "tui: it") === color(rig, "bleh: blah"))
    const value = color(rig, "passed")
    expect(color(rig, "it failed")).toBe(value)
    expect(color(rig, "twice")).toBe(value)
    expect(color(rig, "failed twice")).not.toBe(value)
    expect(color(rig, "failed twice")).not.toBe(color(rig, "Suites:"))
  })
})
