import { expect, setDefaultTimeout, test } from "bun:test"
import { sessionID, session, whileRunning, type Rig } from "../../fixture/prompt-submission"

setDefaultTimeout(60_000)

const draft = Array.from({ length: 200 }, (_, index) => `draft line ${String(index + 1).padStart(3, "0")}`).join("\n")
const inboxBlock = ["[vibeterm_metadata]", "call: vibeterm_api_queue_prompt", "delivery_id: dlv_fixture0short", "[/vibeterm_metadata]"].join("\n")

// A note queued through vibeterm-api that no turn has read yet, which the transcript badges INBOX.
async function inboxNote(rig: Rig) {
  const id = "msg_inbox_note"
  await rig.emit({
    id: "evt_inbox_info",
    type: "message.updated",
    properties: {
      sessionID,
      info: {
        id,
        sessionID,
        role: "user",
        agent: "build",
        model: { providerID: "test", modelID: "model" },
        time: { created: session.time.created + 10 },
      },
    },
  })
  await rig.emit({
    id: "evt_inbox_part",
    type: "message.part.updated",
    properties: {
      sessionID,
      time: session.time.created + 10,
      part: { id: "prt_inbox_note", sessionID, messageID: id, type: "text", text: `${inboxBlock}\n\n---\n\ninbox note body` },
    },
  })
}

// The draft replaced by 200 lines, then the screen once it settles, cut to the terminal's rows.
async function withDraft(rig: Rig, height: number) {
  const snapshot = rig.api.prompt.snapshot()
  expect(rig.api.prompt.replace({ ...snapshot, correlationId: "draft", text: draft }).status).toBe("accepted")
  return (await rig.show()).split("\n").slice(0, height)
}

// A retry whose status line wraps the prompt's footer to several rows on a narrow screen.
async function retrying(rig: Rig) {
  const message = "Cannot connect to API: ECONNREFUSED: Unable to connect. Is the computer able to access the url?"
  await rig.emit({
    id: "evt_retry",
    type: "session.status",
    properties: { sessionID, status: { type: "retry", attempt: 5, message, next: session.time.created + 60_000 } },
  })
}

// The transcript keeps `label` and the text above it in view, above the composer and its caret line,
// and the composer keeps its bottom edge on screen.
function keeps(rows: string[], label: string, body: string) {
  const shown = rows.join("\n")
  const badge = rows.findIndex((row) => row.includes(label))
  const text = rows.findIndex((row) => row.includes(body))
  const caret = rows.findIndex((row) => row.includes("draft line 200"))
  const edge = rows.findIndex((row) => row.includes("╹▀"))
  expect({ badge: badge >= 0, text: text >= 0, caret: caret >= 0, edge: edge >= 0 }, shown).toEqual({
    badge: true,
    text: true,
    caret: true,
    edge: true,
  })
  expect(text, shown).toBeLessThan(badge)
  expect(badge, shown).toBeLessThan(caret)
  expect(caret, shown).toBeLessThan(edge)
}

const sizes = { prompt: { max_height: 999 } }
// A narrow screen drops "esc interrupt" from the footer but keeps the shortcuts.
const running = (frame: string) => frame.includes("ctrl+p commands")

for (const [width, height] of [
  [100, 9],
  [100, 14],
  [42, 9],
]) {
  for (const retry of [false, true]) {
    const at = `at ${width}x${height}${retry ? " with a wrapping retry footer" : ""}`

    test(`${at} a 200-line draft leaves an INBOX note in view`, async () => {
      await whileRunning({ width, height, config: sizes, running }, async (rig) => {
        if (retry) await retrying(rig)
        await inboxNote(rig)
        keeps(await withDraft(rig, height), "INBOX", "inbox note body")
      })
    })

    test(`${at} a 200-line draft leaves a submitting prompt in view`, async () => {
      await whileRunning({ width, height, config: sizes, running }, async (rig) => {
        if (retry) await retrying(rig)
        rig.submit("submitting fixture prompt")
        await rig.post()
        keeps(await withDraft(rig, height), "SUBMITTING", "submitting fixture prompt")
      })
    })
  }
}

test("shrinking the terminal across the compact threshold keeps a submitting prompt in view on every frame", async () => {
  await whileRunning({ width: 100, height: 30, config: sizes, running }, async (rig) => {
    rig.submit("submitting fixture prompt")
    await rig.post()
    await withDraft(rig, 30)
    const frames = await rig.resize(100, 9)
    expect(frames.length).toBeGreaterThan(0)
    for (const frame of frames) keeps(frame.split("\n").slice(0, 9), "SUBMITTING", "submitting fixture prompt")
  })
})

// Rows of the draft the composer shows.
const draftRows = (frame: string) => frame.split("\n").filter((row) => row.includes("draft line")).length

for (const short of [8, 7]) {
  test(`100x24 to 100x${short} and back lays the prompt out as it was at 24 rows`, async () => {
    await whileRunning({ width: 100, height: 24, config: sizes, running }, async (rig) => {
      const fresh = (await withDraft(rig, 24)).join("\n")
      expect(draftRows(fresh), fresh).toBe(7)
      expect(fresh).toContain("ctrl+p commands")

      const shrunk = (await rig.resize(100, short)).at(-1) ?? ""
      expect(shrunk, shrunk).toContain("draft line 200")
      const back = ((await rig.resize(100, 24)).at(-1) ?? "").split("\n").slice(0, 24).join("\n")
      expect(back, back).toBe(fresh)

      const typed = await rig.press("Z")
      expect(typed, typed).toContain("draft line 200Z")
      expect(typed).toContain("ctrl+p commands")
      expect(draftRows(typed), typed).toBe(7)
    })
  })
}

test("at 100x7 the prompt's chrome never covers its one row of text", async () => {
  await whileRunning({ width: 100, height: 7, config: sizes, running }, async (rig) => {
    const rows = await withDraft(rig, 7)
    const shown = rows.join("\n")
    const text = rows.findIndex((row) => row.includes("draft line 200"))
    expect(text, shown).toBeGreaterThan(-1)
    expect(rows[text], shown).not.toContain("\u2580")
    const typed = (await rig.press("Z")).split("\n").slice(0, 7)
    expect(typed.some((row) => row.includes("draft line 200Z")), typed.join("\n")).toBe(true)
  })
})

for (const message of [
  // Cut short at 80 characters.
  "Upstream returned 529 overloaded for this request; retry later or switch model now",
  // Short enough to show whole, but wrapped past the one row a compact prompt keeps.
  "Upstream overloaded; switch to the fallback model",
]) {
  test(`at 42x9 a clipped retry footer opens the full error: ${message.length} characters`, async () => {
    await whileRunning({ width: 42, height: 9, config: sizes, running }, async (rig) => {
      await rig.emit({
        id: "evt_retry_clip",
        type: "session.status",
        properties: { sessionID, status: { type: "retry", attempt: 2, message, next: session.time.created + 60_000 } },
      })
      const rows = await withDraft(rig, 9)
      const shown = rows.join("\n")
      expect(shown).not.toContain(message)
      const y = rows.findIndex((row) => row.includes("Upstream"))
      expect(y, shown).toBeGreaterThan(-1)
      const opened = await rig.click(rows[y].indexOf("Upstream") + 2, y)
      expect(opened, opened).toContain("Retry Error")
      expect(opened.replace(/\s+/g, " "), opened).toContain(message.split(" ").slice(-3).join(" "))
    })
  })
}
