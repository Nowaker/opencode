import { expect, spyOn, test } from "bun:test"
import {
  CodeRenderable,
  MarkdownRenderable,
  RGBA,
  StyledText,
  SyntaxStyle,
  TextAttributes,
  TextRenderable,
  TextTableRenderable,
} from "@opentui/core"
import { createTestRenderer } from "@opentui/core/testing"
import { highlightFindChunks } from "../../src/routes/session/find-chunks"
import {
  prepareTextDecoration,
  setTableDecoration,
  setTextDecoration,
  tableDecoration,
  tableDecorationRow,
  textDecoration,
} from "../../src/ui/text-decoration"

const passive = { fg: RGBA.fromHex("#ffffff"), bg: RGBA.fromHex("#314e96") }
const active = { fg: RGBA.fromHex("#000000"), bg: RGBA.fromHex("#ffd83d") }

test("a detached Code projection failure neither logs nor exposes the raw fallback", async () => {
  const app = await createTestRenderer({ width: 30, height: 5, useThread: false })
  const syntaxStyle = SyntaxStyle.create()
  const code = new CodeRenderable(app.renderer, {
    syntaxStyle,
    conceal: false,
    filetype: "markdown",
    content: "raw fallback",
    onChunks: () => {
      throw new TypeError("fixture projection failure")
    },
  })
  const warn = spyOn(console, "warn")
  try {
    expect(await prepareTextDecoration(code)).toBeUndefined()
    expect(textDecoration(code)).toBeUndefined()
    expect(warn).not.toHaveBeenCalled()
    code.onChunks = () => [{ __isChunk: true, text: "settled" }]
    expect((await prepareTextDecoration(code))?.plainText).toBe("settled")
  } finally {
    warn.mockRestore()
    code.destroy()
    app.renderer.destroy()
    syntaxStyle.destroy()
  }
})

test("Markdown table matches follow wrapped cell rows and restore the original glyph styles", async () => {
  const app = await createTestRenderer({ width: 30, height: 24, useThread: false })
  const syntaxStyle = SyntaxStyle.fromStyles({ "markup.link.label": { italic: true } })
  const markdown = new MarkdownRenderable(app.renderer, {
    syntaxStyle,
    content: "| Key | Value |\n|---|---|\n| first | alpha |\n| later | words before [needle](https://example.com) ![photo](https://hidden.test) finish |",
    tableOptions: { style: "grid", cellPadding: 1 },
  })
  try {
    const table = markdown.getChildren().find((child) => child instanceof TextTableRenderable)
    if (!table) throw new TypeError("Expected native Markdown table")
    const cell = tableDecoration(table).find((cell) => cell.row === 2 && cell.column === 1)
    if (!cell) throw new TypeError("Expected cell in third row")
    expect(cell.text).toBe("words before needle (https://example.com) photo finish")
    expect(tableDecorationRow(table, cell, 13)).toBeUndefined()
    app.renderer.root.add(markdown)
    await app.renderOnce()
    const before = app.captureCharFrame()
    await app.mockMouse.drag(10, 6, 15, 6, undefined, { delayMs: 0 })
    expect(table.getSelectedText()).toBe("alpha")
    const current = { start: 13, end: 19 }
    const url = { start: 21, end: 26 }
    setTableDecoration(table, (base) => {
      if (base.row !== 2 || base.column !== 1) return
      return highlightFindChunks([...base.chunks], [current, url], current, { active, passive })
    })
    expect(table.getSelectedText()).toBe("alpha")
    await app.renderOnce()
    expect(app.captureCharFrame()).toBe(before)

    for (const [width, expectedRow] of [[30, 11], [48, 10]]) {
      if (width !== 30) {
        app.resize(width, 24)
        await app.renderOnce()
      }
      expect(tableDecorationRow(table, cell, current.start, cell.text)).toBe(expectedRow)
      expect(tableDecorationRow(table, cell, current.start, "stale cell content")).toBeUndefined()
      const screenRow = table.y + expectedRow
      const spans = app.captureSpans().lines[screenRow].spans
      const match = spans.find((span) => span.bg.equals(active.bg))
      expect(match?.text).toBe("needle")
      expect(match?.attributes).toBe(TextAttributes.BOLD | TextAttributes.ITALIC)
      expect(spans.find((span) => span.bg.equals(passive.bg))?.text).toBe("https")
      const x = app.captureCharFrame().split("\n")[screenRow].indexOf("needle")
      expect(app.renderer.currentRenderBuffer.buffers.attributes[screenRow * width + x] >>> 8).toBeGreaterThan(0)
    }

    setTableDecoration(table)
    await app.renderOnce()
    const restored = app.captureSpans().lines[table.y + 10].spans
    expect(restored.find((span) => span.text === "needle")?.attributes).toBe(TextAttributes.ITALIC)
    expect(restored.some((span) => span.bg.equals(passive.bg) || span.bg.equals(active.bg))).toBe(false)
    expect(tableDecoration(table).find((next) => next.row === 2 && next.column === 1)).toEqual(cell)
  } finally {
    app.renderer.destroy()
    syntaxStyle.destroy()
  }
})

test("decorates exact Markdown glyphs after detached preparation without dropping native links or reparsing", async () => {
  const app = await createTestRenderer({ width: 48, height: 8, useThread: false })
  const syntaxStyle = SyntaxStyle.fromStyles({ "markup.strong": { bold: true } })
  const url = "https://example.com"
  const markdown = new MarkdownRenderable(app.renderer, { content: `**strong** [link](${url})`, syntaxStyle })
  try {
    const leaf = markdown.getChildren()[0]
    if (!(leaf instanceof CodeRenderable)) throw new TypeError("Expected a Markdown prose leaf")
    let projections = 0
    const transform = leaf.onChunks
    leaf.onChunks = (chunks, context) => {
      projections++
      return transform?.(chunks, context)
    }
    expect(textDecoration(leaf)).toBeUndefined()
    const canonical = await prepareTextDecoration(leaf)
    expect(canonical?.plainText).toBe(`strong link (${url})`)
    app.renderer.root.add(markdown)
    await app.renderOnce()
    const before = app.captureCharFrame()
    const start = leaf.plainText.indexOf(url)
    const linkCell = () => app.renderer.currentRenderBuffer.buffers.attributes[leaf.y * 48 + leaf.x + start] >>> 8
    expect(linkCell()).toBeGreaterThan(0)
    const hit = { start, end: start + 5 }
    const focus = { start: 1, end: 3 }
    setTextDecoration(leaf, (base) => highlightFindChunks([...base.chunks], [focus, hit], focus, { active, passive }))
    await app.renderOnce()

    expect(app.captureCharFrame()).toBe(before)
    const spans = app.captureSpans().lines[leaf.y].spans
    expect(spans.find((span) => span.bg.equals(active.bg))?.text).toBe("tr")
    expect(spans.find((span) => span.bg.equals(passive.bg))?.text).toBe("https")
    expect(linkCell()).toBeGreaterThan(0)
    expect(textDecoration(leaf)?.chunks).toBe(canonical?.chunks)
    expect(textDecoration(leaf)?.chunks.find((chunk) => chunk.link)?.link?.url).toBe(url)

    setTextDecoration(leaf)
    await app.renderOnce()
    expect(app.captureCharFrame()).toBe(before)
    expect(
      app.captureSpans().lines[leaf.y].spans.some((span) => span.bg.equals(active.bg) || span.bg.equals(passive.bg)),
    ).toBe(false)
    expect(projections).toBe(1)
  } finally {
    markdown.destroyRecursively()
    syntaxStyle.destroy()
    app.renderer.destroy()
  }
})

test("refreshes and clears plain and styled text decoration without resetting selection", async () => {
  const app = await createTestRenderer({ width: 30, height: 5, useThread: false })
  const plain = new TextRenderable(app.renderer, { content: "plain" })
  const styled = new TextRenderable(app.renderer, {
    content: new StyledText([{ __isChunk: true, text: "styled", attributes: TextAttributes.UNDERLINE }]),
  })
  try {
    app.renderer.root.add(plain)
    app.renderer.root.add(styled)
    await app.renderOnce()
    const frame = app.captureCharFrame()
    await app.mockMouse.drag(styled.x, styled.y, styled.x + 3, styled.y, undefined, { delayMs: 0 })
    const selection = styled.getSelection()
    expect(styled.getSelectedText()).toBe("sty")

    for (const target of [plain, styled]) {
      const range = { start: 1, end: 3 }
      setTextDecoration(target, (base) => highlightFindChunks([...base.chunks], [range], undefined, { active, passive }))
      setTextDecoration(target, (base) => highlightFindChunks([...base.chunks], [range], range, { active, passive }))
    }
    expect(styled.getSelection()).toEqual(selection)
    expect(styled.getSelectedText()).toBe("sty")
    await app.renderOnce()
    expect(app.captureCharFrame()).toBe(frame)
    expect(app.captureSpans().lines[plain.y].spans.find((span) => span.bg.equals(active.bg))?.text).toBe("la")

    setTextDecoration(plain)
    setTextDecoration(styled)
    expect(styled.getSelectedText()).toBe("sty")
    await app.renderOnce()
    expect(app.captureSpans().lines[styled.y].spans[0]?.attributes).toBe(TextAttributes.UNDERLINE)
  } finally {
    app.renderer.destroy()
  }
})
