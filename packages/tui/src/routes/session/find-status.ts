import type { useSessionFind } from "./find-session"

type FindSession = ReturnType<typeof useSessionFind>

export function findBarStatus(session: FindSession, coverage: "empty" | "working" | "complete" | "partial") {
  const find = session.find
  const state = find.state()
  const older = session.older?.status()
  const scanned = session.older?.coverage()?.scanned ?? 0
  const partial = session.partial() || find.limited() || coverage !== "complete"
  const count = find.count()
  const active = find.activeIndex()
  const results = active >= 0 ? `${active + 1} of ${count}` : `${count} ${count === 1 ? "match" : "matches"}`
  const status = (text: string, error = false) => ({ text, error })

  if (session.revealError()) return status("Could not open older match. Try again.", true)
  if (state.kind === "empty" || state.kind === "idle") return status("Type text to search")
  if (state.kind === "error") {
    switch (state.error) {
      case "invalid-pattern": return status(`Invalid pattern: ${state.reason}`, true)
      case "timeout": return status("Search timed out. Shorten the pattern or retry.", true)
      case "failed": return status("Search failed. Press Find to retry.", true)
      case "query-too-long": return status("Query is too long. Use up to 4,096 characters.", true)
      default: state satisfies never
    }
  }
  if (state.kind === "working" || coverage === "working" || older?.kind === "scanning")
    return status(count ? `${results} · searching…` : "Searching…")
  if (older?.kind === "limit" || find.limited()) return status(`${results} so far · search limit reached`)
  if (older?.kind === "incomplete") {
    const reason = {
      request: "could not read the older page",
      timeout: "older search timed out",
      "invalid-page": "the older page did not match the transcript",
      incomplete: "the server did not confirm older coverage",
      coverage: "older history changed or coverage was incomplete",
      projection: "could not prepare all text on the older page",
      "match-limit": "too many matches on the older page",
      failed: "older search failed",
    }[older.reason]
    return status(`${results} so far · ${reason}`, true)
  }
  if (older?.kind === "invalid-pattern") return status(`Invalid pattern: ${older.reason}`, true)
  if (session.older?.coverage()?.partial) return status(`${results} so far · some older text not searchable`)
  if (partial) return status(scanned ? `${results} so far · ${scanned} older checked` : `${results} so far · partial chat`)
  return status(count ? results : "No matches")
}
