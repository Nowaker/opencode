import { expect, setDefaultTimeout, test } from "bun:test"
import type { TuiClickEvent, TuiQuestionStates, TuiQuestionsSource } from "@opencode-ai/plugin/tui"
import { rgb, sessionID, withApp, type Rig } from "../../fixture/apply-revert"

setDefaultTimeout(60_000)

test("the questions that end an answer show as a list, with their IDs, and Find reaches them", async () => {
  await withApp({ width: 120 }, async (rig) => {
    await rig.ready("second answer")
    const text = "second answer\n\n<!-- vibeterm-questions:begin -->\n- qst_port Which port\n- qst_two\n  - Q2 Scope (subagent: ses_child)\n<!-- vibeterm-questions:end -->"
    rig.emit({
      id: "evt_questions",
      type: "message.part.updated",
      properties: {
        sessionID,
        time: 1,
        part: { id: "prt_msg_0004", sessionID, messageID: "msg_0004", type: "text", text, time: { start: 1, end: 2 } },
      },
    })
    await rig.until("the question list", () => rig.frame().includes("1. qst_port Which port"))
    const frame = rig.frame()
    expect(frame).toContain("Questions:")
    expect(frame).toMatch(/2\. qst_two\s*\n\s+Q2 Scope \(subagent: ses_child\)/)
    expect(frame).not.toContain("vibeterm-questions")

    await rig.press("\x06")
    await rig.until("Find to take focus", () => rig.filterFocused() && rig.frame().includes("Find in chat"))
    await rig.press("qst_port")
    await rig.until("the list to match", () => /1 match/.test(rig.frame()))
  })
})

test("an ID in the list is clicked whole, and a time in a title shows and is found in local time", async () => {
  const question = "qst_29d4b3b2b001G4UCytwGnb5bMQ"
  const session = "ses_d63b75b4fffe55RYk6tGVpL6ds"
  await withApp({ width: 120, config: { datetime_format: { date: "YYYY-MM-DD", time: "HH:mm:ss" } } }, async (rig) => {
    await rig.ready("second answer")
    const at = "2020-01-02T10:33:52Z"
    const text = `second answer\n\n<!-- vibeterm-questions:begin -->\n- ${question} Restart at ${at} (subagent: ${session})\n<!-- vibeterm-questions:end -->`
    rig.emit({
      id: "evt_questions",
      type: "message.part.updated",
      properties: {
        sessionID,
        time: 1,
        part: { id: "prt_msg_0004", sessionID, messageID: "msg_0004", type: "text", text, time: { start: 1, end: 2 } },
      },
    })
    await rig.until("the question list", () => rig.frame().includes(`1. ${question} Restart at`))
    for (const id of [question, session]) {
      await rig.click(id)
      await rig.until(`${id} to be copied`, () => rig.copied.includes(id))
    }
    const shown = /Restart at (\S+ \S+)/.exec(rig.frame())?.[1]
    expect(shown).toMatch(/^\d{4}-\d\d-\d\d \d\d:33:52$/)

    await rig.press("\x06")
    await rig.until("Find to take focus", () => rig.filterFocused() && rig.frame().includes("Find in chat"))
    await rig.press(shown!)
    await rig.until("the shown time to match", () => /1 match/.test(rig.frame()))
  })
})

test("copying an answer from its actions copies the list as shown, not its markers", async () => {
  await withApp({ width: 120 }, async (rig) => {
    await rig.ready("second answer")
    const text = "second answer\n\n<!-- vibeterm-questions:begin -->\n- qst_port Which port\n<!-- vibeterm-questions:end -->"
    rig.emit({
      id: "evt_questions",
      type: "message.part.updated",
      properties: {
        sessionID,
        time: 1,
        part: { id: "prt_msg_0004", sessionID, messageID: "msg_0004", type: "text", text, time: { start: 1, end: 2 } },
      },
    })
    await rig.until("the question list", () => rig.frame().includes("1. qst_port Which port"))
    await rig.actions("second answer")
    await rig.click("Copy")
    await rig.until("the answer to be copied", () => rig.copied.length > 0)
    expect(rig.copied).toEqual(["second answer\n\nQuestions:\n1. qst_port Which port"])
  })
})

const listed = ["- qst_port Which port", "- qst_two", "  - Q1 Name", "  - Q2 Scope", "- qst_host Which host"]

function answer(rig: Rig, lines: readonly string[], id = "msg_0004", body = "second answer") {
  const text = `${body}\n\n<!-- vibeterm-questions:begin -->\n${lines.join("\n")}\n<!-- vibeterm-questions:end -->`
  rig.emit({
    id: `evt_${id}_${lines.length}`,
    type: "message.part.updated",
    properties: { sessionID, time: 1, part: { id: `prt_${id}`, sessionID, messageID: id, type: "text", text, time: { start: 1, end: 2 } } },
  })
}

function source() {
  const watches: { sessionID: string; ids: readonly string[]; stopped: boolean; update: (states: TuiQuestionStates) => void }[] = []
  const registered: TuiQuestionsSource = {
    watch(target, update) {
      const watch = { ...target, update, stopped: false }
      watches.push(watch)
      return () => {
        watch.stopped = true
      }
    },
  }
  return { registered, watches, update: (states: TuiQuestionStates) => watches.at(-1)!.update(states) }
}

// The frame's rows of the list, without the emoji's second cell, which a capture may leave blank.
const rows = (rig: Rig) => {
  const lines = rig.frame().split("\n").map((line) => line.trim().replace(/ +/g, " "))
  const start = lines.indexOf("Questions:") + 1
  return lines.slice(start, lines.indexOf("", start))
}

test("clicking the hash or final digit of a rendered indexed question gives plugins both forms", async () => {
  const value = "qst_29d4b3b2b001G4UCytwGnb5bMQ"
  const reference = `${value}#2`
  await withApp({ width: 120 }, async (rig) => {
    await rig.ready("second answer")
    const legacy: string[] = []
    const targets: TuiClickEvent["target"][] = []
    const stopLegacy = rig.api.click.on(({ target }) => {
      legacy.push(target.value)
      return true
    })
    const stopIndexed = rig.api.click.on(({ target }) => void targets.push(target))

    const questions = source()
    rig.api.questions.register(questions.registered)
    answer(rig, [`- ${reference} Which port`])
    await rig.until("the indexed question to be watched", () => questions.watches.length === 1)
    expect(questions.watches[0].ids).toEqual([value])
    questions.update({ [value]: { 1: { state: "denied" }, 2: { state: "answered" } } })
    const shown = `${reference} Which port · answered`
    await rig.until("the indexed question's status", () => rig.frame().includes(shown))
    const lines = rig.frame().split("\n")
    const y = lines.findIndex((line) => line.includes(shown))
    const hash = lines[y].indexOf(reference) + value.length
    await rig.mouse.click(hash, y, undefined, { delayMs: 0 })
    await rig.mouse.click(hash + 1, y, undefined, { delayMs: 0 })
    expect(targets).toMatchObject([
      { kind: "id", value, reference },
      { kind: "id", value, reference },
    ])
    expect(legacy).toEqual([value, value])
    stopLegacy()
    stopIndexed()
    await rig.mouse.click(hash + 1, y, undefined, { delayMs: 0 })
    await rig.until("the unclaimed reference to be copied", () => rig.copied.length === 1)
    expect(rig.copied).toEqual([reference])
  })
})

test("a settled question is marked by itself, live, and an unknown one stays as written", async () => {
  await withApp({ width: 120 }, async (rig) => {
    await rig.ready("second answer")
    const questions = source()
    const unregister = rig.api.questions.register(questions.registered)
    answer(rig, listed)
    await rig.until("the list to be watched", () => questions.watches.length === 1)
    await rig.until("the list", () => rig.frame().includes("qst_host"))
    const written = ["1. qst_port Which port", "2. qst_two", "Q1 Name", "Q2 Scope", "3. qst_host Which host"]
    expect(rows(rig)).toEqual(written)
    expect(questions.watches[0]).toMatchObject({ sessionID, ids: ["qst_host", "qst_port", "qst_two"], stopped: false })

    questions.update({ qst_port: { 1: { state: "answered", mark: "✅" } }, qst_two: { 1: { state: "withdrawn", mark: "↩️" }, 2: { state: "open", mark: "❓" } } })
    await rig.until("the marks", () => rig.frame().includes("· withdrawn"))
    expect(rows(rig)).toEqual(["1. ✅ qst_port Which port · answered", "2. qst_two", "↩️ Q1 Name · withdrawn", "❓ Q2 Scope", "3. qst_host Which host"])
    const muted = rgb(rig.theme().textMuted)
    expect(rig.fg("qst_port")).toEqual(muted)
    expect(rig.fg("Q1 Name")).toEqual(muted)
    expect(rig.fg("Q2 Scope")).not.toEqual(muted)

    // What an update leaves out keeps its look; "open" takes a mark back.
    questions.update({ qst_port: { 1: { state: "open" } }, qst_two: { 2: { state: "denied" } } })
    await rig.until("the second marks", () => rig.frame().includes("· denied"))
    expect(rows(rig)).toEqual([written[0], written[1], "↩️ Q1 Name · withdrawn", "Q2 Scope · denied", written[4]])
    questions.update({ qst_host: { 1: { state: "dismissed", mark: "✅".repeat(40) + "\nmore" } } })
    await rig.until("the dismissed one", () => rig.frame().includes("· dismissed"))
    expect(rows(rig).at(-1)).toBe("3. ✅✅✅ qst_host Which host · dismissed")
    expect(questions.watches).toHaveLength(1)

    unregister()
    await rig.until("the marks to go with their source", () => !rig.frame().includes("· d"))
    expect(rows(rig)).toEqual(written)
    expect(questions.watches[0].stopped).toBe(true)
  })
})

test("lists of one session are watched together, once, and a stopped watch changes nothing", async () => {
  await withApp({ width: 120 }, async (rig) => {
    await rig.ready("second answer")
    const questions = source()
    rig.api.questions.register(questions.registered)
    answer(rig, ["- qst_b Later"])
    await rig.until("the first watch", () => questions.watches.length === 1)
    questions.update({ qst_b: { 1: { state: "answered" } } })
    await rig.until("the first mark", () => rig.frame().includes("Later · answered"))
    answer(rig, ["- qst_a Earlier", "- qst_b Later"], "msg_0002", "first answer")
    await rig.until("a watch for both", () => questions.watches.length === 2)
    expect(questions.watches.map((watch) => [watch.ids, watch.stopped])).toEqual([[["qst_b"], true], [["qst_a", "qst_b"], false]])
    // The mark known before stays through the change, in both lists.
    await rig.until("both marks", () => rig.frame().split("Later · answered").length === 3)

    questions.watches[0].update({ qst_a: { 1: { state: "denied" } } })
    rig.emit({
      id: "evt_stream",
      type: "message.part.updated",
      properties: { sessionID, time: 1, part: { id: "prt_msg_0003", sessionID, messageID: "msg_0003", type: "text", text: "second question, longer", time: { start: 1, end: 2 } } },
    })
    await rig.until("the other part", () => rig.frame().includes("second question, longer"))
    expect(rig.frame()).not.toContain("denied")
    expect(questions.watches).toHaveLength(2)
  })
})

test.each(["↩️", "🗑️", "☑️"])("behind %s an ID is clicked whole, Find lights its own words, and a copy has no mark", async (mark) => {
  const id = "qst_29d4b3b2b001G4UCytwGnb5bMQ"
  await withApp({ width: 120 }, async (rig) => {
    await rig.ready("second answer")
    const questions = source()
    rig.api.questions.register(questions.registered)
    answer(rig, [`- ${id} Which port`, "- qst_host Which host"])
    await rig.until("the watch", () => questions.watches.length === 1)
    questions.update({ [id]: { 1: { state: "dismissed", mark } }, qst_host: { 1: { state: "answered", mark } } })
    await rig.until("the marks", () => rig.frame().includes("Which host · answered"))
    await rig.click(id)
    await rig.until("the ID to be copied", () => rig.copied.includes(id))

    await rig.actions("second answer")
    await rig.click("Copy")
    await rig.until("the answer to be copied", () => rig.copied.length === 2)
    expect(rig.copied[1]).toBe(`second answer\n\nQuestions:\n1. ${id} Which port\n2. qst_host Which host`)

    await rig.press("\x06")
    await rig.until("Find to take focus", () => rig.filterFocused() && rig.frame().includes("Find in chat"))
    await rig.press("Which host")
    // Cells, not span texts: the capture cuts a row's text one short behind an emoji with a variation selector.
    const before = Bun.stringWidth(`     2. ${mark} qst_host `)
    await rig.until("the match to be lit", () => /1 match/.test(rig.frame()) && rig.backgroundCells("qst_host", rig.theme().secondary).length > 0)
    expect(rig.backgroundCells("qst_host", rig.theme().secondary)).toEqual([[before, "Which host".length]])
  })
})
