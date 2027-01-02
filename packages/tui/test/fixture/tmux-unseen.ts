import { appendFileSync, writeFileSync } from "node:fs"
import { createCliRenderer } from "@opentui/core"
import { reportUnseenTab } from "../../src/util/tmux-unseen"

// Appends to RESULT each state the renderer takes, each key, and "asked" once tmux's answer was used, for
// tmux-unseen-runtime.test.ts.
const log = (line: string) => appendFileSync(process.env.RESULT!, `${line}\n`)
const renderer = await createCliRenderer({ exitOnCtrlC: false, useMouse: true, unfocusedFps: 1 })
renderer.on("focus", () => log("focus"))
renderer.on("blur", () => log("blur"))
renderer.keyInput.on("keypress", (key) => log(`key ${key.name}`))
// RESULT.activity holds the renderer's count, RESULT.answers the state after each answer that nobody sees the tab.
let counted = -1
setInterval(() => {
  if (renderer.activity !== counted) writeFileSync(`${process.env.RESULT}.activity`, String((counted = renderer.activity)))
}, 10)
const assume = renderer.assumeUnfocused.bind(renderer)
renderer.assumeUnfocused = (activity, ended) => {
  assume(activity, ended)
  appendFileSync(`${process.env.RESULT}.answers`, `${renderer.terminalFocused}\n`)
}
// The TUI asks once tmux answered the renderer's first questions, which it reads before the request for focus reports.
await renderer.waitForThemeMode(1000)
await reportUnseenTab(renderer)
log(`asked ${renderer.terminalFocused}`)
