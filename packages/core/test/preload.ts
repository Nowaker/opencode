import { existsSync, mkdirSync } from "fs"
import os from "os"
import path from "path"

// A TMPDIR inside a repository (Vibeterm gives agent shells <project>/.vibeterm/tmp) puts every scratch directory
// in that project, so npm resolves the repository as the project and reads its .npmrc instead of the test's.
const insideRepository = (start: string) => {
  for (let at = path.resolve(start); ; at = path.dirname(at)) {
    if (existsSync(path.join(at, ".git"))) return true
    if (path.dirname(at) === at) return false
  }
}
if (process.platform !== "win32" && insideRepository(os.tmpdir())) {
  // Never /var/tmp on Linux: on some machines it is on a disk that isn't encrypted.
  const outside = process.platform === "linux" ? path.join(os.homedir(), ".cache", "vibeterm-tmp") : "/var/tmp"
  if (process.platform === "linux") mkdirSync(outside, { recursive: true, mode: 0o700 })
  process.env["TMPDIR"] = existsSync(outside) && !insideRepository(outside) ? outside : "/tmp"
}

process.env.OPENCODE_DB = ":memory:"
process.env.NPM_CONFIG_AUDIT = "false"
process.env.OPENCODE_MODELS_PATH = path.join(import.meta.dir, "plugin", "fixtures", "models-dev.json")
process.env.OPENCODE_DISABLE_MODELS_FETCH = "true"
