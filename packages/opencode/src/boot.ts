// First: selects the SQLite library before any database opens (macOS).
import "@opencode-ai/core/database/sqlite-library"
import { LinkedResubmissionRecovery, SessionTransferFenceVersion } from "./owner/transfer-fence-version"

if (process.env.VIBETERM_STARTUP_PROGRESS_FILE !== undefined) {
  const { consumeStartupSummaryFile } = await import("./cli/tui/startup-summary")
  consumeStartupSummaryFile()
}

if (process.argv.length === 3 && process.argv[2] === "--session-transfer-fence") {
  process.stdout.write(`${SessionTransferFenceVersion}\n`)
} else if (process.argv.length === 3 && process.argv[2] === "--linked-resubmission-recovery") {
  process.stdout.write(`${LinkedResubmissionRecovery}\n`)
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
      InstantPrompt.start(kind, InstantConfig.read())
      InstantPrompt.setStartupProgress("Starting command line…")
    } catch {
      InstantPrompt.dismiss()
    }
  }
  await import("./index")
}
