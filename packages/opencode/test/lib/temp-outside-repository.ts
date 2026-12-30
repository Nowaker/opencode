import { existsSync, mkdirSync } from "fs"
import os from "os"
import path from "path"

// Import this before anything that reads the temp directory. A TMPDIR inside a repository (Vibeterm gives agent shells
// <project>/.vibeterm/tmp) puts every test instance in that project, whose config and instructions then load into the
// tests, and leaves no directory outside a repository.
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
