import { InstantPrompt } from "../../src/instant"

// Runs in a terminal of its own: the instant screen takes text and an Enter, no prompt claims them in time, and then
// an occupied prompt and two empty ones mount. Argument: the file the claims are written to.
const kind = InstantPrompt.classify([])
if (!kind) throw new Error("not a TUI startup")
InstantPrompt.start(kind, { instantPrompt: true, earlyInput: true, keybinds: {}, mouse: true })
if (!InstantPrompt.active()) throw new Error("the instant screen did not start")
await InstantPrompt.handover()
InstantPrompt.feed("typed too early")
InstantPrompt.feed("\r")
InstantPrompt.expireUnclaimed()
const active = InstantPrompt.active()
const occupied = InstantPrompt.claim({ sessionID: "ses_other", occupied: true })
const first = InstantPrompt.claim({ sessionID: "ses_other" })
const second = InstantPrompt.claim({ sessionID: "ses_other" })
await Bun.write(process.argv[2]!, JSON.stringify({ active, occupied, first, second }))
process.exit(0)
