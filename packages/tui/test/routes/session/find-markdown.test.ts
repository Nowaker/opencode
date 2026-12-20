import { expect, test } from "bun:test"
import { CodeRenderable, MarkdownRenderable, SyntaxStyle } from "@opentui/core"
import { createTestRenderer } from "@opentui/core/testing"
import { nativeFindLeaves, prepareNativeFindLeaves } from "../../../src/routes/session/find-markdown"
import { textDecoration } from "../../../src/ui/text-decoration"

test("maps detached Markdown display offsets to the same ordered rich leaves after reflow", async () => {
  const app = await createTestRenderer({ width: 48, height: 14, useThread: false })
  const syntaxStyle = SyntaxStyle.fromStyles({ "markup.strong": { bold: true } })
  const url = "https://example.test/shown"
  const content = [
    "# **é🧩**",
    "- repeated\n- repeated\n  - nested",
    "```\nbody\n```",
    `[link](${url}) ![illustration](https://example.test/hidden)`,
    "| **résumé** | ![icon](https://example.test/hidden-cell-image) |\n| --- | --- |\n| [cell](https://example.test/cell-target) | 🧩 |",
    "after table",
  ].join("\n\n")
  const detached = new MarkdownRenderable(app.renderer, { id: "detached", content, syntaxStyle, internalBlockMode: "top-level" })
  const mounted = new MarkdownRenderable(app.renderer, { id: "mounted", content, syntaxStyle, internalBlockMode: "top-level" })
  try {
    const projected = await prepareNativeFindLeaves(detached)
    app.renderer.root.add(mounted)
    await prepareNativeFindLeaves(mounted)
    await app.renderOnce()
    mounted.width = 12
    await app.renderOnce()

    expect(projected?.unsupportedTable).toBe(false)
    expect(projected?.leaves.map((leaf) => leaf.text.trim())).toEqual([
      "é🧩", "repeated", "repeated", "nested", "body", `link (${url}) illustration`,
      "résumé", "icon", "cell (https://example.test/cell-target)", "🧩", "after table",
    ])
    expect(new Set(projected?.leaves.map((leaf) => leaf.key)).size).toBe(11)
    expect(nativeFindLeaves(mounted)?.leaves.map((leaf) => ({
      key: leaf.key,
      text: leaf.kind === "table-cell" ? leaf.text : textDecoration(leaf.target)?.plainText,
    }))).toEqual(projected && [...projected.leaves])
  } finally {
    detached.destroyRecursively()
    app.renderer.destroy()
    syntaxStyle.destroy()
  }
})

test("discards an in-flight Code projection when the caller cancels or streaming replaces its input", async () => {
  const app = await createTestRenderer({ width: 30, height: 5, useThread: false })
  const syntaxStyle = SyntaxStyle.fromStyles({})
  const code = new CodeRenderable(app.renderer, { content: "**old**", filetype: "markdown", syntaxStyle, conceal: true })
  try {
    const obsolete = prepareNativeFindLeaves(code)
    code.content = "**new**"
    expect(await obsolete).toBeUndefined()

    const controller = new AbortController()
    const cancelled = prepareNativeFindLeaves(code, controller.signal)
    controller.abort()
    expect(await cancelled).toBeUndefined()
    expect((await prepareNativeFindLeaves(code))?.leaves).toEqual([{ key: "root", text: "new" }])
  } finally {
    code.destroyRecursively()
    app.renderer.destroy()
    syntaxStyle.destroy()
  }
  expect(nativeFindLeaves(code)).toBeUndefined()
})
