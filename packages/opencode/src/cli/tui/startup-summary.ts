import { renameSync, unlinkSync, writeFileSync } from "node:fs"
import { isAbsolute, join, dirname } from "node:path"

let stagedFile: string | undefined

export function consumeStartupSummaryFile() {
  const file = process.env.VIBETERM_STARTUP_PROGRESS_FILE
  if (file !== undefined) delete process.env.VIBETERM_STARTUP_PROGRESS_FILE
  if (file && isAbsolute(file)) stagedFile = file
  return stagedFile
}

export function startupSummaryPublisher(file: string) {
  const temporary = join(dirname(file), `.startup-progress-${process.pid}-${crypto.randomUUID()}.tmp`)
  const remove = (path: string) => {
    try {
      unlinkSync(path)
    } catch {
      return
    }
  }
  return (text: string | undefined) => {
    if (!text) return remove(file)
    const clean = text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp} ]+/gu, " ").trim()
    if (!clean) return remove(file)
    let line = ""
    let bytes = 1
    for (const char of clean) {
      bytes += Buffer.byteLength(char)
      if (bytes > 512) break
      line += char
    }
    try {
      writeFileSync(temporary, line + "\n", { mode: 0o600, flag: "wx" })
      renameSync(temporary, file)
    } catch {
      remove(temporary)
    }
  }
}
