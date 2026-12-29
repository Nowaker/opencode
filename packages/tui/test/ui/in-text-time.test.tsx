/** @jsxImportSource @opentui/solid */
import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test"
import { CodeRenderable, SyntaxStyle, type MouseEvent, type Renderable } from "@opentui/core"
import { testRender } from "@opentui/solid"
import { createSignal } from "solid-js"
import { describe, locate, localizeText, localizeTitle, timeUnder, type InTextTime } from "../../src/ui/in-text-time"
import { localizeMarkdown } from "../../src/ui/in-text-time-markdown"
import { LocalizedText } from "../../src/ui/localized-text"
import { collapseHeadTail } from "../../src/util/collapse-tool-output"
import * as Selection from "../../src/util/selection"
import { setViewerTimeZone } from "../../src/util/viewer-time-zone"

// The viewer sits in Chicago; it is 06:00 CST on 2026-11-29 (12:00 UTC) and the message was written
// at 05:58 UTC, so a bare `05:57Z` is 23:57 on the viewer's clock, with no date of its own.
const now = Date.parse("2026-11-29T12:00:00Z")
const createdAt = Date.parse("2026-11-29T05:58:00Z")
const format = { date: "YYYY-MM-DD", time: "HH:mm" }
const fixture = Date.parse("2026-11-29T05:57:00Z")

beforeEach(() => {
  setSystemTime(new Date(now))
  setViewerTimeZone("America/Chicago")
})

afterEach(() => {
  setSystemTime()
  setViewerTimeZone(undefined)
})

const markdown = [
  "Deploy at 2026-11-29T05:57Z, done 05:57Z. Later 2026-11-29T13:00Z.",
  "",
  "Keep `05:57Z` and [log](https://e.com/05:57Z) then 05:57Z.",
  "",
  "```",
  "run 05:57Z",
  "```",
].join("\n")

async function mountMarkdown(content = markdown) {
  const clicked: InTextTime[] = []
  function View() {
    const times = localizeMarkdown({ createdAt: () => createdAt, format: () => format })
    return (
      <box
        width={80}
        onMouseUp={(event: MouseEvent) => {
          const time = timeUnder(event)
          if (time) clicked.push(time)
        }}
      >
        <markdown
          ref={times.ref}
          syntaxStyle={SyntaxStyle.create()}
          streaming={true}
          internalBlockMode="top-level"
          conceal={true}
          content={content}
        />
      </box>
    )
  }
  const app = await testRender(() => <View />, { width: 80, height: 14 })
  const frame = await frameWhen(app, (frame) => frame.includes("07:00 CST") && frame.includes("run 05:57Z"))
  return { app, frame, clicked }
}

type App = Awaited<ReturnType<typeof testRender>>

// Markdown blocks highlight asynchronously (tree-sitter), and a converted time shows only once the
// highlight's chunks are drawn. Each round renders a frame and awaits every block's own highlight.
async function frameWhen(app: App, predicate: (frame: string) => boolean) {
  const codes = (node: Renderable): CodeRenderable[] =>
    node.getChildren().flatMap((child) => (child instanceof CodeRenderable ? [child] : codes(child)))
  let frame = ""
  for (let round = 0; round < 50; round++) {
    await app.renderOnce()
    frame = app.captureCharFrame()
    if (predicate(frame)) return frame
    await Promise.all(codes(app.renderer.root).map((code) => code.highlightingDone))
  }
  throw new Error(`no matching frame; last:\n${frame}`)
}

function rowOf(frame: string, needle: string) {
  const rows = frame.split("\n")
  const y = rows.findIndex((row) => row.includes(needle))
  expect(y, `row with ${needle}`).toBeGreaterThanOrEqual(0)
  return { y, x: rows[y].indexOf(needle), row: rows[y].trimEnd() }
}

test("assistant markdown shows written times on the viewer's clock and leaves code as written", async () => {
  const { app, frame } = await mountMarkdown()
  try {
    expect(rowOf(frame, "Deploy").row).toBe("Deploy at 2026-11-28 23:57, done 23:57 CST. Later 07:00 CST.")
    expect(rowOf(frame, "Keep").row).toBe("Keep 05:57Z and log (https://e.com/05:57Z) then 23:57 CST.")
    expect(frame).toContain("run 05:57Z")
  } finally {
    app.renderer.destroy()
  }
})

test("a copy made in the TUI gives back the times as written, whole, across blocks", async () => {
  const { app, frame } = await mountMarkdown()
  const copied: string[] = []
  const clipboard = { write: async (text: string) => void copied.push(text) }
  const toast = { show: () => {}, error: () => {} }
  try {
    const first = rowOf(frame, "Deploy")
    await app.mockMouse.drag(first.x, first.y, first.x + first.row.length, first.y, undefined, { delayMs: 0 })
    expect(app.renderer.getSelection()?.getSelectedText()).toBe(
      "Deploy at 2026-11-29T05:57Z, done 05:57Z. Later 2026-11-29T13:00Z.",
    )
    expect(Selection.copy(app.renderer, toast, clipboard, "shown")).toBe(true)
    expect(copied).toEqual(["Deploy at 2026-11-29T05:57Z, done 05:57Z. Later 2026-11-29T13:00Z."])

    // Ends inside the first converted time: the time is copied whole, never a piece of its label.
    await app.mockMouse.drag(first.x, first.y, first.x + "Deploy at 2026-11-2".length, first.y, undefined, {
      delayMs: 0,
    })
    expect(app.renderer.getSelection()?.getSelectedText()).toBe("Deploy at 2026-11-29T05:57Z")

    const second = rowOf(frame, "Keep")
    await app.mockMouse.drag(first.x + "Deploy at 2026-11-28 23:57, ".length, first.y, second.x + second.row.length, second.y, undefined, {
      delayMs: 0,
    })
    expect(app.renderer.getSelection()?.getSelectedText().split("\n").filter(Boolean)).toEqual([
      "done 05:57Z. Later 2026-11-29T13:00Z.",
      "Keep 05:57Z and log (https://e.com/05:57Z) then 05:57Z.",
    ])
  } finally {
    app.renderer.destroy()
  }
})

test("a click on a converted time says what was written", async () => {
  const { app, frame, clicked } = await mountMarkdown()
  try {
    const later = rowOf(frame, "07:00 CST")
    await app.mockMouse.click(later.x + 2, later.y, undefined, { delayMs: 0 })
    const done = rowOf(frame, "done 23:57")
    await app.mockMouse.click(done.x + "done ".length, done.y, undefined, { delayMs: 0 })
    const code = rowOf(frame, "run 05:57Z")
    await app.mockMouse.click(code.x + 5, code.y, undefined, { delayMs: 0 })
    expect(clicked.map((time) => [time.original, time.instant, time.inferredDate])).toEqual([
      ["2026-11-29T13:00Z", Date.parse("2026-11-29T13:00:00Z"), false],
      ["05:57Z", fixture, true],
    ])
    expect(describe(clicked[0], now, format).split("\n")).toEqual([
      "Written: 2026-11-29T13:00Z",
      "UTC: 2026-11-29T13:00:00.000Z",
      "Your time: 2026-11-29 07:00 CST (America/Chicago)",
      "Relative: in 1 hour",
    ])
    expect(describe(clicked[1], now, format).split("\n")).toEqual([
      "Written: 05:57Z",
      "Your time: 23:57 CST (America/Chicago)",
      "Date: not written",
    ])
  } finally {
    app.renderer.destroy()
  }
})

test("a streamed block converts as it grows and a new viewer zone redraws it", async () => {
  let setContent: (value: string) => void = () => {}
  function View() {
    const times = localizeMarkdown({ createdAt: () => createdAt, format: () => format })
    const [content, set] = createSignal("Started 05:57Z")
    setContent = set
    return (
      <markdown
        ref={times.ref}
        syntaxStyle={SyntaxStyle.create()}
        streaming={true}
        internalBlockMode="top-level"
        conceal={true}
        content={content()}
      />
    )
  }
  const app = await testRender(() => <View />, { width: 60, height: 8 })
  try {
    await frameWhen(app, (frame) => frame.includes("Started 23:57 CST"))
    setContent("Started 05:57Z\n\n- item one\n- ends 2026-11-29T13:00Z")
    await frameWhen(app, (frame) => frame.includes("ends 07:00 CST"))
    setViewerTimeZone("Asia/Tokyo")
    const frame = await frameWhen(app, (frame) => frame.includes("ends 22:00 GMT+9"))
    expect(frame).toContain("Started 14:57 GMT+9")
  } finally {
    app.renderer.destroy()
  }
})

test("plain text keeps each written time behind identical labels", async () => {
  const text = "A 05:57Z B 2026-11-28T23:57-06:00 C"
  expect(localizeText(text, createdAt, format).text).toBe("A 23:57 CST B 2026-11-28 23:57 C")
  const app = await testRender(() => <LocalizedText text={text} createdAt={createdAt} format={format} />, {
    width: 60,
    height: 3,
  })
  try {
    await app.renderOnce()
    const { y } = rowOf(app.captureCharFrame(), "A 23:57")
    await app.mockMouse.drag(2, y, 11, y, undefined, { delayMs: 0 })
    expect(app.renderer.getSelection()?.getSelectedText()).toBe("05:57Z")
    await app.mockMouse.drag(14, y, 30, y, undefined, { delayMs: 0 })
    expect(app.renderer.getSelection()?.getSelectedText()).toBe("2026-11-28T23:57-06:00")
  } finally {
    app.renderer.destroy()
  }
})

test("a written time maps to the screen only where its copies can be counted", () => {
  const at = (source: string, display: string) => locate(source, display, createdAt).map((item) => item.start)
  // Inline code holds the first copy; the prose one is the second on screen too.
  expect(at("`05:57Z` then 05:57Z", "05:57Z then 05:57Z")).toEqual([12])
  // A link address keeps its copy on screen.
  expect(at("[a](https://e.com/05:57Z) at 05:57Z", "a (https://e.com/05:57Z) at 05:57Z")).toEqual([28])
  // A hidden image address drops a copy: which one is shown cannot be told, so none converts.
  expect(at("![x](a/05:57Z) at 05:57Z", "x at 05:57Z")).toEqual([])
  // Hidden emphasis markers join a new copy on screen: none converts.
  expect(at("05:5**7Z** and 05:57Z", "05:57Z and 05:57Z")).toEqual([])
})


test("written seconds and fractions show as written unless datetime_format.time is set", () => {
  const text = "a 12:30:12Z b 12:30:12.5Z c 12:30:12.123456Z d 12:30Z"
  // 12:30 UTC is 06:30 CST, on the viewer's day: time and zone, in the runtime locale.
  const local = localizeText(text, createdAt).text
  const minute = new Intl.DateTimeFormat(undefined, { timeZone: "America/Chicago", timeStyle: "short" })
  const seconds = (written: string, digits?: 1 | 2 | 3) =>
    new Intl.DateTimeFormat(undefined, {
      timeZone: "America/Chicago",
      hour: "numeric",
      minute: "2-digit",
      second: "2-digit",
      ...(digits ? { fractionalSecondDigits: digits } : {}),
    }).format(Date.parse(`2026-11-29T${written}`))
  expect(local).toBe(
    `a ${seconds("12:30:12Z")} CST b ${seconds("12:30:12.5Z", 1)} CST c ${seconds("12:30:12.123Z", 3)} CST d ${minute.format(Date.parse("2026-11-29T12:30Z"))} CST`,
  )
  expect(local).toContain(":12.123")
  // An explicit pattern says what a time shows, seconds or not.
  expect(localizeText(text, createdAt, { time: "HH:mm" }).text).toBe("a 06:30 CST b 06:30 CST c 06:30 CST d 06:30 CST")
  expect(localizeText(text, createdAt, { time: "HH:mm:ss" }).text).toBe(
    "a 06:30:12 CST b 06:30:12 CST c 06:30:12 CST d 06:30:00 CST",
  )
  const [fraction] = locate(text, text, createdAt).slice(2)
  expect(describe(fraction.time, now).split("\n")[1]).toBe(
    `Your time: ${seconds("12:30:12.123Z", 3)} CST (America/Chicago)`,
  )
})

test("the exit summary's title shows dated times on the viewer's clock and keeps what was written", () => {
  expect(localizeTitle("Deploy 2026-11-29T13:00Z, retry 05:57Z", 50, format)).toEqual({
    title: "Deploy 07:00 CST, retry 05:57Z",
    written: "Deploy 2026-11-29T13:00Z, retry 05:57Z",
  })
  expect(localizeTitle("Plain title", 50, format)).toEqual({ title: "Plain title" })
  // Cut to fit before a time, never inside one, in both lines.
  expect(localizeTitle("A long title about the deploy at 2026-11-28T10:15Z", 40, format)).toEqual({
    title: "A long title about the deploy at…",
    written: "A long title about the deploy at…",
  })
})

test("a collapsed preview converts only the times it shows whole", async () => {
  const output = "05:57Z ok\nmiddle one\nmiddle two\nFinished 2026-11-28 09:45Z"
  // The tail keeps the last nine characters, cutting the written date off its time.
  const preview = collapseHeadTail(output, 1, 3, 27)
  expect(preview).toBe("05:57Z ok\n(2 more lines)\n28 09:45Z")
  // Read alone, the cut reads as a bare 09:45Z on the message's date: another instant.
  expect(localizeText(preview, createdAt, format).text).toBe("23:57 CST ok\n(2 more lines)\n28 03:45 CST")
  const app = await testRender(
    () => <LocalizedText text={preview} source={output} createdAt={createdAt} format={format} />,
    { width: 40, height: 4 },
  )
  try {
    await app.renderOnce()
    expect(app.captureCharFrame().split("\n").map((row) => row.trimEnd()).slice(0, 3)).toEqual([
      "23:57 CST ok",
      "(2 more lines)",
      "28 09:45Z",
    ])
  } finally {
    app.renderer.destroy()
  }
})

test("reasoning reads its body as written, so a first line the trim dedented stays code", async () => {
  const body = 'console.log("2026-11-29T13:00Z")\nDeployed at 2026-11-29T14:00Z.'
  function View() {
    const times = localizeMarkdown({ createdAt: () => createdAt, format: () => format, written: () => `    ${body}` })
    return (
      <box width={80}>
        <code ref={times.ref} filetype="markdown" streaming={true} syntaxStyle={SyntaxStyle.create()} content={body} />
      </box>
    )
  }
  const app = await testRender(() => <View />, { width: 80, height: 6 })
  try {
    const frame = await frameWhen(app, (frame) => frame.includes("Deployed at 08:00 CST."))
    expect(frame).toContain('console.log("2026-11-29T13:00Z")')
  } finally {
    app.renderer.destroy()
  }
})

test("a time written without a date never gets one, since it can mean the next day", () => {
  // 21:00 CST on the 28th: the 04:00Z meant here is an hour away, not yesterday's.
  setSystemTime(new Date("2026-11-29T03:00:00Z"))
  const evening = Date.parse("2026-11-28T23:30:00Z")
  expect(localizeText("Quiet until 04:00Z.", evening, format).text).toBe("Quiet until 22:00 CST.")
  expect(localizeText("Quiet until 2026-11-30T04:00Z.", evening, format).text).toBe("Quiet until 2026-11-29 22:00.")
})
