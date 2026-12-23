import { InstantPrompt } from "../../src/instant"

// Runs in a terminal of its own: the instant screen, started as `opencode` with the given arguments, takes text and an
// Enter. With `expire` no prompt claims them in time. Then prompts mount one after another for each of `targets`;
// `latest` names the session --continue opens, known from then on.
// Arguments: the file the claims are written to, and the scenario as JSON.
const scenario: {
  args: string[]
  expire: boolean
  targets: { sessionID: string | null; occupied?: boolean; latest?: string }[]
} = JSON.parse(process.argv[3]!)
const kind = InstantPrompt.classify(scenario.args)
if (!kind) throw new Error("not a TUI startup")
InstantPrompt.start(kind, { instantPrompt: true, earlyInput: true, keybinds: {}, mouse: true })
if (!InstantPrompt.active()) throw new Error("the instant screen did not start")
await InstantPrompt.handover()
InstantPrompt.feed("typed too early")
InstantPrompt.feed("\r")
const notified = { count: 0 }
InstantPrompt.onUnclaimed(() => void notified.count++)
if (scenario.expire) InstantPrompt.expireUnclaimed()
const active = InstantPrompt.active()
const claims = scenario.targets.map((target) => {
  if (target.latest) InstantPrompt.continueIn(target.latest)
  return InstantPrompt.claim(target) ?? null
})
await Bun.write(process.argv[2]!, JSON.stringify({ active, notified: notified.count, claims }))
process.exit(0)
