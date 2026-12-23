import { expect, setDefaultTimeout, test } from "bun:test"
import { ENTER, sessionID, withApp, type Rig } from "../../fixture/apply-revert"
import { directory, json } from "../../fixture/tui-sdk"

setDefaultTimeout(60_000)

const scope = "Find in chat"

async function openFind(rig: Rig) {
  await rig.press("\x06")
  await rig.until("Find to take focus from the composer", () =>
    rig.filterFocused() && !rig.api.prompt.snapshot().focused && rig.frame().includes(scope),
  )
}

function findStatus(rig: Rig) {
  return rig.frame().split("\n").find((line) => line.includes(scope)) ?? ""
}

test("Ctrl+F searches the session, and Escape restores the exact editable draft without sending", async () => {
  await withApp({ width: 120 }, async (rig) => {
    await rig.ready("second answer")
    await rig.until("the composer to have focus", () => rig.api.prompt.snapshot().focused)
    await rig.press("draft:  keep  this")
    await rig.until("the typed draft", () => rig.draft().input === "draft:  keep  this")
    const draft = rig.draft()

    await openFind(rig)
    await rig.press("answer")
    await rig.until("two transcript matches before navigation", () => findStatus(rig).includes("2 matches"))
    await rig.press(ENTER)
    await rig.until("Enter to select a match", () => /\b[12] of 2\b/.test(findStatus(rig)))
    const start = findStatus(rig).includes("1 of 2") ? "1 of 2" : "2 of 2"
    const next = start === "1 of 2" ? "2 of 2" : "1 of 2"
    await rig.press(ENTER)
    await rig.until("Enter to advance the match", () => findStatus(rig).includes(next))
    await rig.click("Prev")
    await rig.until("Prev to return to the original match", () => findStatus(rig).includes(start))
    expect(rig.filterFocused()).toBe(true)

    await rig.press("\x1b")
    await rig.until("Find to close and the composer to regain focus", () =>
      rig.api.prompt.snapshot().focused && !rig.frame().includes(scope),
    )
    expect(rig.draft()).toEqual(draft)
    await rig.press("!")
    await rig.until("typing to extend the original draft", () => rig.draft().input === "draft:  keep  this!")
  })
})

test("clicking Regex reinterprets the current query without leaving Find", async () => {
  await withApp({ width: 120 }, async (rig) => {
    await rig.ready("second answer")
    await openFind(rig)
    await rig.press("first|second")
    await rig.click("Regex: off", "Prev")
    await rig.until("Regex on to match all four transcript messages", () =>
      rig.frame().includes("Regex: on") && findStatus(rig).includes("4 matches"),
    )
    await rig.click("Regex: on", "Prev")
    await rig.until("Regex off to stop matching the alternation", () =>
      rig.frame().includes("Regex: off") && findStatus(rig).includes("No matches"),
    )
    expect(rig.filterFocused()).toBe(true)
  })
})

test("Find reads the gap without loading it into the transcript, then previews the selected older answer", async () => {
  await withApp({
    width: 120,
    config: { transcript: { max_messages: 2 } },
    history: (url, messages) => json(
      url.searchParams.has("before") ? messages.slice(0, 2)
        : url.searchParams.get("order") === "asc" ? messages.slice(0, 1) : messages.slice(-2),
      { headers: { "x-total-count": String(messages.length) } },
    ),
  }, async (rig) => {
    await rig.until("the recent answer and composer", () => rig.api.prompt.snapshot().focused && rig.frame().includes("second answer"))
    const recent = rig.messageIDs()
    await openFind(rig)
    await rig.press("first answer")
    await rig.until("Find to report partial coverage", () => findStatus(rig).includes("partial chat"))

    await rig.click("Older", scope)
    await rig.until("the older match to count without opening", () => findStatus(rig).includes("1 match"))
    expect(rig.messageIDs()).toEqual(recent)
    expect(rig.frame()).not.toContain("Older chat · Esc")
    await rig.press(ENTER)
    await rig.until("the older answer to render in the preview", () =>
      rig.frame().split("\n").some((line) => line.trim() === "first answer") && rig.frame().includes("Older chat · Esc"),
    )

    await rig.press("\x1b")
    await rig.until("Find to return to the recent chat", () => rig.frame().includes("second answer") && !rig.frame().includes(scope))
    expect(rig.messageIDs()).toEqual(recent)
  })
})

test("Find never searches tool output that the transcript settings make unavailable", async () => {
  await withApp({ width: 120, config: { syntax: { tool_input: false } } }, async (rig) => {
    await rig.ready("second answer")
    rig.emit({
      id: "evt_find_hidden_result", type: "message.part.updated",
      properties: { sessionID, time: 1_700_000_000_005, part: {
        id: "prt_unavailable_tool", sessionID, messageID: "msg_0004", type: "tool", callID: "call_unavailable_tool",
        tool: "fixture_lookup", state: { status: "completed", title: "Fixture lookup", input: { key: "displayed-argument" },
          output: "unavailable-result-only", metadata: {}, time: { start: 1_700_000_000_005, end: 1_700_000_000_006 } },
      } },
    })
    await rig.until("the generic call without its output", () => rig.frame().includes("displayed-argument"))
    await openFind(rig)
    await rig.press("unavailable-result-only")
    await rig.until("the withheld output not to match", () => findStatus(rig).includes("No matches"))
    expect(rig.frame().split("\n").filter((line) => line.includes("unavailable-result-only"))).toHaveLength(1)
  })
})

test("an older page never searches the raw text of a receipt that renders as a next-turn notice", async () => {
  await withApp({
    width: 120,
    config: { transcript: { max_messages: 1 } },
    history: (url, messages) => json(
      url.searchParams.has("before") ? messages.slice(0, -1)
        : url.searchParams.get("order") === "asc" ? messages.slice(0, 1) : messages.slice(-1),
      { headers: { "x-total-count": String(messages.length) } },
    ),
    nextTurn: {
      read: async () => undefined,
      write: async () => ({ sessionID, ownerEpoch: "fixture", revision: "1" }),
      subscribe: () => () => {},
      applied: (message) => message.messageID === "msg_0003" ? { profile: { agent: "build" } } : undefined,
    },
  }, async (rig) => {
    await rig.until("the recent answer and composer", () => rig.api.prompt.snapshot().focused && rig.frame().includes("second answer"))
    await openFind(rig)
    await rig.press("second question")
    await rig.until("the receipt's page not yet searched", () => findStatus(rig).includes("partial chat"))

    await rig.click("Older", scope)

    await rig.until("the older page to finish without exposing receipt text", () => findStatus(rig).includes("No matches"))
  })
})

function completedTool(messageID: string, tool: string, input: Record<string, string>, metadata: Record<string, unknown> = {}) {
  return {
    id: `prt_${messageID}_${tool}`, sessionID, messageID, type: "tool" as const, callID: `call_${tool}`, tool,
    state: {
      status: "completed" as const, title: tool, input, output: "raw-withheld-payload", metadata,
      time: { start: 1_700_000_000_005, end: 1_700_000_000_006 },
    },
  }
}

test("Find highlights loaded tool summaries and exact result counters", async () => {
  const url = "https://fixture.invalid/loaded-token"
  const query = "orbital ceramics"
  const file = "notes/fixture-ledger.txt"
  await withApp({ width: 120 }, async (rig) => {
    await rig.ready("second answer")
    for (const part of [
      completedTool("msg_0004", "webfetch", { url }),
      completedTool("msg_0004", "websearch", { query }, { numResults: 3 }),
      completedTool("msg_0004", "glob", { pattern: "*.ts" }, { count: 1 }),
      completedTool("msg_0004", "grep", { pattern: "needle" }, { matches: 14 }),
      completedTool("msg_0004", "read", { filePath: `${directory}/${file}` }),
    ]) {
      rig.emit({ id: `evt_${part.id}`, type: "message.part.updated", properties: { sessionID, time: part.state.time.end, part } })
    }
    await rig.until("all three completed calls to render", () => [url, query, file].every((text) => rig.frame().includes(text)))

    await openFind(rig)
    for (const { text, row } of [
      { text: url, row: `WebFetch ${url}` },
      { text: query, row: `"${query}"` },
      { text: file, row: `Read ${file}` },
      { text: "(3 results)", row: "(3 results)" },
      { text: "(1 match)", row: "(1 match)" },
      { text: "(14 matches)", row: "(14 matches)" },
    ]) {
      await rig.press(text)
      await rig.until(`the passive highlight for ${text}`, () =>
        findStatus(rig).includes("1 match") && rig.hasBackground(text, row, rig.theme().secondary),
      )
      await rig.press(ENTER)
      await rig.until(`the active highlight for ${text}`, () =>
        findStatus(rig).includes("1 of 1") && rig.hasBackground(text, row, rig.theme().primary),
      )
      await rig.press("\x7f".repeat(text.length))
    }

    await rig.press("raw-withheld-payload")
    await rig.until("raw tool output not to match", () => findStatus(rig).includes("No matches"))
  })
})

test("a click closes tool output that Find opened, until Find goes to another match", async () => {
  await withApp({ width: 120, height: 60 }, async (rig) => {
    await rig.ready("second answer")
    const part = completedTool("msg_0004", "bash", { command: "bun test" }, { output: "3 passed\n4 passed" })
    rig.emit({ id: "evt_output", type: "message.part.updated", properties: { sessionID, time: part.state.time.end, part } })
    await rig.until("the output", () => rig.frame().includes("3 passed"))
    rig.api.keymap.dispatchCommand("session.transcript_filter")
    await rig.until("the filter", () => rig.frame().includes("[x] Tool outputs"))
    await rig.click("Tool outputs")
    await rig.until("the outputs unticked", () => rig.frame().includes("[ ] Tool outputs"))
    rig.api.ui.dialog.clear()
    const closed = () => rig.frame().includes("▸ Tool output") && !rig.frame().includes("3 passed")
    const open = () => rig.frame().includes("▾ Tool output") && rig.frame().includes("3 passed")
    await rig.until("the closed output", () => closed() && !rig.frame().includes("[ ]"))
    await openFind(rig)
    await rig.press("passed")
    await rig.until("both matches", () => findStatus(rig).includes("2 matches"))
    await rig.press(ENTER)
    await rig.until("the output opened by Find", open)
    await rig.click("▾ Tool output")
    await rig.until("the output closed by the click", closed)
    await rig.click("Prev")
    await rig.until("the output opened for the other match", open)
  })
})

function unindexedPatch(messageID: string) {
  return completedTool(messageID, "apply_patch", {}, {
    files: [{ type: "delete", filePath: `${directory}/unsupported-patch-detail`, relativePath: "unsupported-patch-detail", patch: "", deletions: 1 }],
  })
}

test("Find qualifies a loaded miss when visible patch labels are not searchable", async () => {
  await withApp({ width: 120 }, async (rig) => {
    await rig.ready("second answer")
    const part = unindexedPatch("msg_0004")
    rig.emit({ id: `evt_${part.id}`, type: "message.part.updated", properties: { sessionID, time: part.state.time.end, part } })
    await rig.until("the unsupported patch label to render", () => rig.frame().includes("unsupported-patch-detail"))
    await openFind(rig)
    await rig.press("unsupported-patch-detail")
    await rig.until("the loaded miss to remain qualified", () => findStatus(rig).includes("0 matches so far · partial chat"))
  })
})

const olderURL = "https://fixture.invalid/older-token"
test.each([
  { query: "unsupported-patch-detail", row: undefined },
  { query: olderURL, row: `WebFetch ${olderURL}` },
  { query: "(3 results)", row: "(3 results)" },
])("Find reports partial older coverage for $query without losing known hits", async ({ query, row }) => {
  await withApp({
    width: 120,
    config: { transcript: { max_messages: 2 } },
    history: (request, messages) => json(
      request.searchParams.has("before")
        ? messages.slice(0, 2).map((message) => message.info.id === "msg_0002"
          ? { ...message, parts: [...message.parts, completedTool(message.info.id, "webfetch", { url: olderURL }),
            completedTool(message.info.id, "websearch", { query: "older search" }, { numResults: 3 }), unindexedPatch(message.info.id)] }
          : message)
        : request.searchParams.get("order") === "asc" ? messages.slice(0, 1) : messages.slice(-2),
      { headers: { "x-total-count": String(messages.length) } },
    ),
  }, async (rig) => {
    await rig.until("recent chat to render", () => rig.api.prompt.snapshot().focused && rig.frame().includes("second answer"))
    await openFind(rig)
    await rig.press(query)
    await rig.until("the older page to be outside initial coverage", () => findStatus(rig).includes("partial chat"))
    await rig.click("Older", scope)
    await rig.until("Find to qualify the older result count without opening the preview", () =>
      findStatus(rig).includes(`${row ? "1 match" : "0 matches"} so far · some older text not searchable`),
    )
    if (!row) return
    expect(rig.frame()).not.toContain("Older chat · Esc")
    await rig.press(ENTER)
    await rig.until("the older preview to paint the active match", () =>
      rig.frame().includes("Older chat · Esc") && rig.hasBackground(query, row, rig.theme().primary),
    )
  })
})

const namedID = "msg_29d1b9880001xLN1sjyVhsLXAy"
const namedMessage = (created: number) => ({
  info: { id: namedID, sessionID, role: "user" as const, agent: "build", model: { providerID: "test", modelID: "model" }, time: { created } },
  parts: [{ id: "prt_named", sessionID, messageID: namedID, type: "text" as const, text: "the message the ID names" }],
})

test("a message ID finds the message itself and a tool call that names it in a value its one line leaves out", async () => {
  await withApp({ width: 120, config: { syntax: { tool_input: false } } }, async (rig) => {
    await rig.ready("second answer")
    const { info, parts } = namedMessage(1_700_000_000_003)
    rig.emit({ id: "evt_named", type: "message.updated", properties: { sessionID, info } })
    rig.emit({ id: "evt_named_part", type: "message.part.updated", properties: { sessionID, time: 1, part: parts[0] } })
    const call = completedTool("msg_0004", "vibeterm_async_question", {})
    const input = { reason: "one-line-value", questions: [{ header: "Answers", question: `See ${namedID} for the paste.` }] }
    rig.emit({ id: "evt_ask", type: "message.part.updated", properties: { sessionID, time: 1, part: { ...call, state: { ...call.state, input } } } })
    await rig.until("the call on one line", () => rig.frame().includes("one-line-value") && rig.frame().includes("the message the ID names"))
    expect(rig.frame()).not.toContain("for the paste")

    await openFind(rig)
    await rig.press(namedID)
    await rig.until("the message and the mention", () => findStatus(rig).includes("2 matches"))
    const mentioned = () => rig.frame().includes(`See ${namedID} for the paste.`) && rig.hasBackground(namedID, "for the paste", rig.theme().primary)
    await rig.press(ENTER)
    await rig.until("a first match", () => /\b[12] of 2\b/.test(findStatus(rig)))
    if (findStatus(rig).includes("1 of 2")) await rig.press(ENTER)
    await rig.until("the mention, opened and highlighted", () => findStatus(rig).includes("2 of 2") && mentioned())
    await rig.press(ENTER)
    await rig.until("the message, the call closed again", () =>
      findStatus(rig).includes("1 of 2") && rig.frame().includes("the message the ID names") && !rig.frame().includes("for the paste"))
  })
})

test("a message ID opens a message far above the loaded chat without paging back to it", async () => {
  const pagedBefore: string[] = []
  await withApp({
    width: 120,
    config: { transcript: { max_messages: 2 } },
    unread: [namedMessage(1_700_000_000_002)],
    history: (url, messages) => {
      const before = url.searchParams.get("before")
      if (before !== null) pagedBefore.push(before)
      return json(url.searchParams.get("order") === "asc" ? messages.slice(0, 1) : messages.slice(-2), { headers: { "x-total-count": "900" } })
    },
  }, async (rig) => {
    await rig.until("the recent chat", () => rig.api.prompt.snapshot().focused && rig.frame().includes("second answer"))
    await openFind(rig)
    await rig.press(namedID)
    await rig.until("the message to count", () => findStatus(rig).includes("1 match so far"))
    await rig.press(ENTER)
    await rig.until("the message in the older preview", () => rig.frame().includes("Older chat · Esc") && rig.frame().includes("the message the ID names"))
    expect(pagedBefore).toEqual([])
  })
})

test("a message the server could not read by its ID is reported, not taken for a miss", async () => {
  await withApp({
    width: 120,
    config: { transcript: { max_messages: 2 } },
    unreadable: namedID,
    history: (url, messages) =>
      json(url.searchParams.get("order") === "asc" ? messages.slice(0, 1) : messages.slice(-2), { headers: { "x-total-count": "900" } }),
  }, async (rig) => {
    await rig.until("the recent chat", () => rig.api.prompt.snapshot().focused && rig.frame().includes("second answer"))
    await openFind(rig)
    await rig.press(namedID)
    await rig.until("the failed read", () => findStatus(rig).includes("could not read the older page"))
  })
})

test("a message that draws nothing is found where it stands, after the one drawn before it", async () => {
  await withApp({ width: 120 }, async (rig) => {
    await rig.ready("second answer")
    const info = { id: namedID, sessionID, role: "assistant" as const, parentID: "msg_0003", agent: "build", mode: "build",
      providerID: "test", modelID: "model", path: { cwd: directory, root: directory }, cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }, time: { created: 1_700_000_000_005 } }
    rig.emit({ id: "evt_step", type: "message.updated", properties: { sessionID, info } })
    rig.emit({ id: "evt_step_part", type: "message.part.updated", properties: { sessionID, time: 1, part: {
      id: "prt_step", sessionID, messageID: namedID, type: "step-start" } } })
    const lines = Array.from({ length: 80 }, (_, index) => `line ${index}`).join("\n\n")
    const last = { ...namedMessage(1_700_000_000_006), info: { ...namedMessage(1_700_000_000_006).info, id: "msg_0009" } }
    rig.emit({ id: "evt_last", type: "message.updated", properties: { sessionID, info: last.info } })
    rig.emit({ id: "evt_last_part", type: "message.part.updated", properties: { sessionID, time: 1, part: {
      id: "prt_last", sessionID, messageID: "msg_0009", type: "text", text: lines } } })
    await rig.until("the chat at its end", () => rig.frame().includes("line 79") && !rig.frame().includes("second answer"))
    await openFind(rig)
    await rig.press(namedID)
    await rig.until("the message to count", () => findStatus(rig).includes("1 match"))
    await rig.press(ENTER)
    await rig.until("the answer drawn before it", () => findStatus(rig).includes("1 of 1") && rig.frame().includes("second answer"))
  })
})

test("a message that draws nothing is found after what is drawn before it, not after a queued prompt stored there", async () => {
  await withApp({ width: 120 }, async (rig) => {
    await rig.ready("second answer")
    const answer = (id: string, created: number, finish?: "tool-calls") => {
      const info = { id, sessionID, role: "assistant" as const, parentID: "msg_0003", agent: "build", mode: "build",
        providerID: "test", modelID: "model", path: { cwd: directory, root: directory }, cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { created, ...(finish ? { completed: created } : {}) }, ...(finish ? { finish } : {}) }
      rig.emit({ id: `evt_${id}`, type: "message.updated", properties: { sessionID, info } })
    }
    const write = (messageID: string, text: string) => rig.emit({ id: `evt_text_${messageID}`, type: "message.part.updated", properties: {
      sessionID, time: 1, part: { id: `prt_${messageID}`, sessionID, messageID, type: "text", text } } })
    rig.emit({ id: "evt_busy", type: "session.status", properties: { sessionID, status: { type: "busy" } } })
    answer("msg_0010", 1_700_000_000_010, "tool-calls")
    write("msg_0010", "the step before")
    const queued = namedMessage(1_700_000_000_011)
    rig.emit({ id: "evt_queued", type: "message.updated", properties: { sessionID, info: { ...queued.info, id: "msg_0011" } } })
    write("msg_0011", "the queued prompt")
    answer(namedID, 1_700_000_000_012, "tool-calls")
    answer("msg_0013", 1_700_000_000_013, "tool-calls")
    write("msg_0013", Array.from({ length: 80 }, (_, index) => `line ${index}`).join("\n\n"))
    await rig.until("the queued prompt at the end", () => rig.frame().includes("the queued prompt") && !rig.frame().includes("the step before"))
    await openFind(rig)
    await rig.press(namedID)
    await rig.until("the message to count", () => findStatus(rig).includes("1 match"))
    await rig.press(ENTER)
    await rig.until("the step drawn before it", () => findStatus(rig).includes("1 of 1") && rig.frame().includes("the step before"))
  })
})

test("Enter goes to a match above the screen while part of the chat is not loaded", async () => {
  await withApp({
    width: 120,
    config: { transcript: { max_messages: 2 } },
    history: (url, messages) =>
      json(url.searchParams.get("order") === "asc" ? messages.slice(0, 1) : messages.slice(-2), { headers: { "x-total-count": "900" } }),
  }, async (rig) => {
    await rig.until("the recent chat", () => rig.api.prompt.snapshot().focused && rig.frame().includes("second answer"))
    const text = `second answer\n\n${Array.from({ length: 80 }, (_, index) => `line ${index}`).join("\n\n")}`
    rig.emit({ id: "evt_long", type: "message.part.updated", properties: { sessionID, time: 1, part: {
      id: "prt_long", sessionID, messageID: "msg_0004", type: "text", text } } })
    await rig.until("the end of the long answer", () => rig.frame().includes("line 79") && !rig.frame().includes("second question"))
    await openFind(rig)
    await rig.press("second question")
    await rig.until("the match above the screen", () => findStatus(rig).includes("1 match so far"))
    await rig.press(ENTER)
    await rig.until("the match on screen", () =>
      findStatus(rig).includes("1 of 1") && rig.hasBackground("second question", "second question", rig.theme().primary))
  })
})
