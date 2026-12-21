// First: selects the SQLite library before any database opens (macOS).
import "@opencode-ai/core/database/sqlite-library"
import { SessionTransferFenceVersion } from "./owner/transfer-fence-version"

if (process.argv.length === 3 && process.argv[2] === "--session-transfer-fence") {
  process.stdout.write(`${SessionTransferFenceVersion}\n`)
} else {
  // Paint the instant startup prompt and start capturing keys before the rest of
  // the CLI is loaded; the dynamic import keeps that load out of this module.
  // It only shortens startup, so if it fails opencode starts without it.
  const { InstantConfig, InstantPrompt } = await import("@opencode-ai/tui/instant")
  const kind =
    process.stdin.isTTY && process.stdout.isTTY && process.env.TERM !== "dumb"
      ? InstantPrompt.classify(process.argv.slice(2))
      : undefined
  if (kind) {
    try {
      const config = InstantConfig.read()
      // The CLI may have no instant screen; its server worker still needs the effective setting.
      if (kind.mode !== "mini") process.env.OPENCODE_STARTUP_PROGRESS = config.startupProgress ? "1" : "0"
      InstantPrompt.start(kind, config)
      InstantPrompt.setStartupProgress("Starting command line…")
    } catch {
      InstantPrompt.dismiss()
    }
  }
  await import("./index")
}
