import { appendFileSync } from "node:fs"
import { createCliRenderer } from "@opentui/core"
import { reportUnseenTab } from "../../src/util/tmux-unseen"

// Appends to RESULT each state the renderer takes, and "asked" once tmux's answer was used, for
// tmux-unseen-runtime.test.ts.
const log = (line: string) => appendFileSync(process.env.RESULT!, `${line}\n`)
const renderer = await createCliRenderer({ exitOnCtrlC: false, useMouse: false, unfocusedFps: 1 })
renderer.on("focus", () => log("focus"))
renderer.on("blur", () => log("blur"))
// The TUI asks once tmux answered the renderer's first questions, which it reads before the request for focus reports.
await renderer.waitForThemeMode(1000)
await reportUnseenTab(renderer)
log(`asked ${renderer.terminalFocused}`)
