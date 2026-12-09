// First: selects the SQLite library before any database opens (macOS).
import "@opencode-ai/core/database/sqlite-library"
import { SessionTransferFenceVersion } from "./owner/transfer-fence-version"

if (process.argv.length === 3 && process.argv[2] === "--session-transfer-fence") {
  process.stdout.write(`${SessionTransferFenceVersion}\n`)
} else {
  // Paint the instant startup prompt and start capturing keys before the rest of
  // the CLI is loaded; the dynamic import keeps that load out of this module.
  // It only shortens startup, so if it fails opencode starts without it.
  const { InstantPrompt } = await import("@opencode-ai/tui/instant")
  try {
    InstantPrompt.start()
  } catch {
    InstantPrompt.dismiss()
  }
  await import("./index")
}
