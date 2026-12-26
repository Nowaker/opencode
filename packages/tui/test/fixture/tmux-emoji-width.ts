import { BoxRenderable, createCliRenderer, MarkdownRenderable, SyntaxStyle, TextRenderable } from "@opentui/core"
import { writeFileSync } from "node:fs"
import { createTuiRenderer, tmuxWidthKeys } from "../../src/util/tmux-emoji-width"

// Draws the emoji of tmux-emoji-width.test.ts in the pane it runs in, over text that was there before, once tmux has
// named itself. PLAIN=1 starts OpenTUI without the workaround.
const symbols = ["⚠️", "☑️", "↩️", "✅", "❓", "🗑️"]
const config = { exitOnCtrlC: false, useMouse: false }
const renderer = await (process.env.PLAIN ? createCliRenderer(config) : createTuiRenderer(await tmuxWidthKeys(), config))
const child = Bun.spawnSync([process.execPath, "-e", "console.log(process.env.OPENTUI_FORCE_UNICODE ?? 'unset')"])

const lines = symbols.map(() => new TextRenderable(renderer, { content: "xxxxxxxxxx", height: 1 }))
const row = new BoxRenderable(renderer, { flexDirection: "row", gap: 2 })
const wraps = symbols.map(() => new TextRenderable(renderer, { content: "", width: 8, height: 2, wrapMode: "char" }))
const table = new MarkdownRenderable(renderer, { content: "", syntaxStyle: SyntaxStyle.create(), tableOptions: { style: "grid" } })
const done = new TextRenderable(renderer, { content: "" })
for (const line of lines) renderer.root.add(line)
for (const wrap of wraps) row.add(wrap)
for (const item of [row, table, done]) renderer.root.add(item)

let drawn = false
function draw() {
  if (drawn || !renderer.capabilities?.terminal?.from_xtversion) return
  drawn = true
  symbols.forEach((symbol, index) => {
    lines[index].content = `A${symbol}BC|`
    wraps[index].content = `1234567${symbol}ab`
  })
  table.content = `| S | Text |\n|---|---|\n${symbols.map((symbol) => `| a${symbol}b | c${symbol} d |`).join("\n")}\n`
  done.content = "drawn"
  writeFileSync(process.env.RESULT!, JSON.stringify({ capabilities: renderer.capabilities, child: child.stdout.toString().trim() }))
}
renderer.on("capabilities", draw)
draw()
