export * as SqliteLibrary from "./sqlite-library"

import { Database } from "bun:sqlite"
import { existsSync } from "node:fs"
import path from "node:path"

// Apple's /usr/lib/libsqlite3.dylib is 3.51.0 on macOS 26 and has the WAL-reset
// corruption bug fixed in 3.51.3 (https://sqlite.org/wal.html#the_wal_reset_bug),
// so on macOS every opencode process loads Homebrew's SQLite instead. Bun loads
// the library inside setCustomSQLite and refuses a different one once any
// database has opened, so this module is imported before anything else. Bun also
// keeps a path it failed to load and fails every later open, so a failure
// selects Apple's library again. Elsewhere Bun links its own SQLite.
// Vibeterm's `_lib/sqlite-library/select.ts` picks the same path, so a plugin
// that selects again inside this process is accepted.

export const SYSTEM_PATH = "/usr/lib/libsqlite3.dylib"

export type Selection =
  | { kind: "homebrew"; path: string }
  | { kind: "system"; reason: string }
  | { kind: "bundled" }

export function choose(input: {
  platform: string
  env: Record<string, string | undefined>
  exists: (file: string) => boolean
  load: (file: string) => unknown
}): Selection {
  if (input.platform !== "darwin") return { kind: "bundled" }
  const file = [...new Set([input.env.HOMEBREW_PREFIX, "/opt/homebrew", "/usr/local"].filter((prefix): prefix is string => !!prefix))]
    .map((prefix) => path.join(prefix, "opt", "sqlite", "lib", "libsqlite3.dylib"))
    .find(input.exists)
  if (!file) return { kind: "system", reason: "Homebrew's sqlite is not installed" }
  try {
    input.load(file)
    return { kind: "homebrew", path: file }
  } catch (error) {
    try {
      input.load(SYSTEM_PATH)
    } catch {
      // Already loaded: whatever opened first stays.
    }
    return { kind: "system", reason: (error instanceof Error ? error.message : String(error)).split("\n")[0] ?? "" }
  }
}

export const selection = choose({
  platform: process.platform,
  env: process.env,
  exists: existsSync,
  load: (file) => Database.setCustomSQLite(file),
})
