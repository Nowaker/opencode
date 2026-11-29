/** @jsxImportSource @opentui/solid */
import { afterEach, expect, setDefaultTimeout, setSystemTime, test } from "bun:test"
import { mkdir } from "node:fs/promises"
import path from "node:path"
import { createMockMouse } from "@opentui/core/testing"
import { testRender } from "@opentui/solid"
import { onMount } from "solid-js"
import { TuiConfigProvider } from "../../../src/config"
import { KVProvider } from "../../../src/context/kv"
import { ThemeProvider } from "../../../src/context/theme"
import { Toast, ToastProvider, useToast } from "../../../src/ui/toast"
import { Locale } from "../../../src/util/locale"
import { setViewerTimeZone } from "../../../src/util/viewer-time-zone"
import { ENTER, sessionID, session, withApp, type Rig } from "../../fixture/apply-revert"
import { tmpdir } from "../../fixture/fixture"
import { TestTuiContexts } from "../../fixture/tui-environment"
import { json } from "../../fixture/tui-sdk"
import { createTuiResolvedConfig } from "../../fixture/tui-runtime"

// The first full-app test in the file also pays for starting the whole app.
setDefaultTimeout(60_000)

// Plain surfaces draw times written in their text on the viewer's clock, through the shared
// LocalizedText / localizeText helpers: toasts, the sidebar title, the session list and the question
// prompt. What is acted on (the submitted answer, the filter, the rename) stays as written.

afterEach(() => {
  setSystemTime()
  setViewerTimeZone(undefined)
})

const format = { date: "YYYY-MM-DD", time: "HH:mm" }

async function mountToast(root: string, show: Parameters<ReturnType<typeof useToast>["show"]>[0]) {
  const state = path.join(root, "state")
  await mkdir(state, { recursive: true })
  await Bun.write(path.join(state, "kv.json"), "{}")
  function Shown() {
    const toast = useToast()
    onMount(() => toast.show({ ...show, duration: 60_000 }))
    return <Toast />
  }
  const app = await testRender(
    () => (
      <TestTuiContexts paths={{ state }}>
        <TuiConfigProvider config={createTuiResolvedConfig({ datetime_format: format })}>
          <KVProvider>
            <ThemeProvider mode="dark">
              <ToastProvider>
                <Shown />
              </ToastProvider>
            </ThemeProvider>
          </KVProvider>
        </TuiConfigProvider>
      </TestTuiContexts>
    ),
    { width: 100, height: 12 },
  )
  // KV and the theme load from disk before anything draws, so frames are drawn until `needle` shows;
  // the deadline only breaks a hung run and reports the last frame.
  const shows = async (needle: string) => {
    const deadline = Date.now() + 5_000
    for (;;) {
      await app.renderOnce()
      const frame = app.captureCharFrame()
      if (frame.includes(needle)) return frame
      if (Date.now() > deadline) throw new Error(`"${needle}" never drawn:\n${frame}`)
      await new Promise((resolve) => setImmediate(resolve))
    }
  }
  return { app, shows }
}

test("a toast dates a bare time by when it was shown and draws written times on the viewer's clock", async () => {
  // 00:30 UTC on 2026-11-29 is 18:30 CST the evening before for the viewer.
  setSystemTime(new Date("2026-11-29T00:30:00Z"))
  setViewerTimeZone("America/Chicago")
  await using tmp = await tmpdir()
  const { app, shows } = await mountToast(tmp.path, {
    variant: "info",
    title: "Retry 2026-11-29T13:00Z",
    message: "Next try 23:50Z.",
  })
  try {
    // 23:50Z dated by the toast's own UTC date (2026-11-29), not the nearest one: 17:50 CST on the 29th.
    const frame = await shows("Next try")
    expect(frame).toContain("Retry 2026-11-29 07:00")
    expect(frame).toContain("Next try 2026-11-29 17:50.")
    expect(frame).not.toContain("23:50Z")
  } finally {
    app.renderer.destroy()
  }
})

test("a toast relaying text written earlier dates its bare times by when that text was written", async () => {
  setSystemTime(new Date("2026-11-29T12:00:00Z"))
  setViewerTimeZone("America/Chicago")
  await using tmp = await tmpdir()
  const { app, shows } = await mountToast(tmp.path, {
    variant: "warning",
    message: "Failed at 05:57Z",
    createdAt: Date.parse("2026-11-27T06:00:00Z"),
  })
  try {
    const frame = await shows("Failed at")
    expect(frame).toContain("Failed at 2026-11-26 23:57")
  } finally {
    app.renderer.destroy()
  }
})

// What a written instant reads as in the running app (process zone, default format).
const shown = (written: string) => Locale.inTextTime(Date.parse(written))

function cell(rig: Rig, needle: string, on: (row: string) => boolean = () => true) {
  const rows = rig.frame().split("\n")
  const y = rows.findIndex((row) => row.includes(needle) && on(row))
  if (y === -1) throw new Error(`"${needle}" is not on screen:\n${rig.frame()}`)
  return { x: rows[y].indexOf(needle), y }
}

// What an in-TUI drag from the start of `from` to the last cell of `to` on one row copies: read while the
// button is held, since copy on select takes and clears the selection on release. The release lands on
// `to`, a time.
async function copied(rig: Rig, from: string, to: string, on?: (row: string) => boolean) {
  const start = cell(rig, from, on)
  const end = cell(rig, to, on)
  const mouse = createMockMouse(rig.api.renderer)
  await mouse.pressDown(start.x, start.y)
  await mouse.moveTo(Math.round((start.x + end.x) / 2), start.y)
  await mouse.moveTo(end.x + to.length - 1, end.y)
  const text = rig.api.renderer.getSelection()?.getSelectedText()
  await mouse.release(end.x + to.length - 1, end.y)
  if (text === undefined) throw new Error(`no selection after dragging "${from}" to "${to}":\n${rig.frame()}`)
  return text
}

test("sidebar, session list and question show written times on the viewer's clock and act on what was written", async () => {
  const titleTime = "2026-11-27T08:00Z"
  const title = `Deploy ${titleTime}`
  const questionTime = "2026-11-28T09:00Z"
  const labelTime = "2026-11-28T10:15Z"
  const descriptionTime = "2026-11-28T11:30Z"
  const label = `Ship ${labelTime}`
  const request = {
    id: "que_plain",
    sessionID,
    questions: [
      {
        header: "Window",
        question: `Deploy at ${questionTime}?`,
        options: [
          { label, description: `opens ${descriptionTime}, not before 05:57Z` },
          { label: "Hold", description: "wait" },
        ],
      },
    ],
  }
  const replyPath = `/question/${request.id}/reply`

  await withApp({ width: 160 }, async (rig) => {
    await rig.ready("second answer")

    // Sidebar title: a dated time converts; a click on it says what it was instead of renaming.
    rig.emit({ id: "evt_title", type: "session.updated", properties: { sessionID, info: { ...session, title } } })
    await rig.until("the sidebar title on the viewer's clock", () => rig.frame().includes(`Deploy ${shown(titleTime)}`))
    expect(rig.frame()).not.toContain(titleTime)
    await rig.click(shown(titleTime))
    await rig.until("the time detail", () => rig.frame().includes(`Written: ${titleTime}`))
    expect(rig.frame()).not.toContain("Rename Session")
    rig.api.ui.dialog.clear()
    await rig.until("the time detail to close", () => !rig.frame().includes(`Written: ${titleTime}`))
    await rig.click("Deploy")
    await rig.until("the rename dialog", () => rig.frame().includes("Rename Session"))
    rig.api.ui.dialog.clear()
    await rig.until("the rename dialog to close", () => !rig.frame().includes("Rename Session"))

    // Session list: the row shows the converted title; the filter still matches what was written.
    expect(rig.api.keymap.dispatchCommand("session.list").ok).toBe(true)
    await rig.until("the session list", () => rig.frame().includes("Sessions"))
    await rig.until("the listed title on the viewer's clock", () => {
      const rows = rig.frame().split("\n").filter((row) => row.includes(`Deploy ${shown(titleTime)}`))
      return rows.length >= 2
    })
    // The row of this session in the list, marked current, not the sidebar title.
    const listed = (row: string) => row.includes("●")
    expect(await copied(rig, "Deploy", shown(titleTime), listed)).toBe(title)
    // Releasing the drag on the time neither chose the row nor opened its detail.
    expect(rig.frame()).toContain("Sessions")
    expect(rig.frame()).not.toContain(`Written: ${titleTime}`)
    const time = cell(rig, shown(titleTime), listed)
    await createMockMouse(rig.api.renderer).click(time.x + 1, time.y, undefined, { delayMs: 0 })
    await rig.until("the listed time detail", () => rig.frame().includes(`Written: ${titleTime}`))
    rig.api.ui.dialog.clear()
    await rig.until("the listed time detail to close", () => !rig.frame().includes(`Written: ${titleTime}`))
    expect(rig.api.keymap.dispatchCommand("session.list").ok).toBe(true)
    await rig.until("the session list again", () => rig.frame().includes("Sessions"))
    await rig.until("the list filter", () => rig.filterFocused())
    await rig.press("08:00z")
    await rig.until("the filtered row", () => rig.frame().includes("08:00z") && !rig.frame().includes("No results found"))
    expect(rig.frame().split("\n").filter((row) => row.includes(`Deploy ${shown(titleTime)}`)).length).toBeGreaterThanOrEqual(2)
    rig.api.ui.dialog.clear()
    await rig.until("the session list to close", () => !rig.frame().includes("Sessions"))

    // Question: prompt, option and description convert; a bare time with no recorded ask stays as written.
    rig.emit({ id: "evt_asked", type: "question.asked", properties: request })
    await rig.until("the question on the viewer's clock", () => rig.frame().includes(`Deploy at ${shown(questionTime)}?`))
    const frame = rig.frame()
    expect(frame).toContain(`Ship ${shown(labelTime)}`)
    expect(frame).toContain(`opens ${shown(descriptionTime)}, not before 05:57Z`)
    expect(frame).not.toContain(labelTime)

    // A click on the time in an option says what it was and does not answer.
    await rig.click(shown(labelTime))
    await rig.until("the option time detail", () => rig.frame().includes(`Written: ${labelTime}`))
    expect(rig.posts(replyPath)).toBe(0)
    rig.api.ui.dialog.clear()
    await rig.until("the option time detail to close", () => !rig.frame().includes(`Written: ${labelTime}`))

    // Choosing the option submits its label as written.
    const reply = rig.gate(replyPath)
    await rig.press("1")
    await rig.until("the answer to reach the server", () => rig.posts(replyPath) === 1)
    expect(rig.bodies(replyPath)).toEqual([expect.objectContaining({ answers: [[label]] })])
    reply.resolve(json(true))
    rig.emit({
      id: "evt_replied",
      type: "question.replied",
      properties: { sessionID, requestID: request.id, answers: [[label]] },
    })
    await rig.until("the question to close", () => !rig.frame().includes(`Ship ${shown(labelTime)}`))

    // Review: the header and the chosen answer show on the viewer's clock and copy as written.
    const reviewTime = "2026-11-28T12:45Z"
    const review = {
      id: "que_review",
      sessionID,
      questions: [
        { header: `Slot ${reviewTime}`, question: "Which slot?", options: [{ label, description: "first" }] },
        { header: "Notify", question: "Notify?", options: [{ label: "Yes", description: "tell them" }] },
      ],
    }
    const reviewPath = `/question/${review.id}/reply`
    rig.emit({ id: "evt_review", type: "question.asked", properties: review })
    await rig.until("the first review question", () => rig.frame().includes("Which slot?"))
    await rig.press("1")
    await rig.until("the second review question", () => rig.frame().includes("Notify?"))
    await rig.press("1")
    await rig.until("the review", () => rig.frame().includes("Review"))
    const reviewRow = `Slot ${shown(reviewTime)}: Ship ${shown(labelTime)}`
    await rig.until("the review row on the viewer's clock", () => rig.frame().includes(reviewRow))
    expect(await copied(rig, "Slot", shown(labelTime), (row) => row.includes(reviewRow))).toBe(
      `Slot ${reviewTime}: ${label}`,
    )
    const answered = rig.gate(reviewPath)
    await rig.press(ENTER)
    await rig.until("the review answer to reach the server", () => rig.posts(reviewPath) === 1)
    expect(rig.bodies(reviewPath)).toEqual([expect.objectContaining({ answers: [[label], ["Yes"]] })])
    answered.resolve(json(true))
    rig.emit({
      id: "evt_review_replied",
      type: "question.replied",
      properties: { sessionID, requestID: review.id, answers: [[label], ["Yes"]] },
    })
    await rig.until("the review to close", () => !rig.frame().includes(reviewRow))
  })
})
