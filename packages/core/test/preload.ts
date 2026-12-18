import { existsSync } from "fs"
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
if (process.platform !== "win32" && insideRepository(os.tmpdir()))
  process.env["TMPDIR"] = existsSync("/var/tmp") ? "/var/tmp" : "/tmp"

process.env.OPENCODE_DB = ":memory:"
process.env.NPM_CONFIG_AUDIT = "false"
process.env.OPENCODE_MODELS_PATH = path.join(import.meta.dir, "plugin", "fixtures", "models-dev.json")
process.env.OPENCODE_DISABLE_MODELS_FETCH = "true"
