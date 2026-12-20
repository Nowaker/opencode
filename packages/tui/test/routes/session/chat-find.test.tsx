import { expect, setDefaultTimeout, test } from "bun:test"
import { ENTER, sessionID, withApp, type Rig } from "../../fixture/apply-revert"
import { json } from "../../fixture/tui-sdk"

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
      applied: (message) => message.messageID === "msg_0003" ? { agent: "build" } : undefined,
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
