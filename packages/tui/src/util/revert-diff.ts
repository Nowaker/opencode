import { parsePatch } from "diff"

export function getRevertDiffFiles(diffText: string) {
  if (!diffText) return []

  try {
    return parsePatch(diffText).map((patch) => {
      const filename = [patch.newFileName, patch.oldFileName].find((item) => item && item !== "/dev/null") ?? "unknown"
      return {
        filename: filename.replace(/^[ab]\//, ""),
        additions: patch.hunks.reduce((sum, hunk) => sum + hunk.lines.filter((line) => line.startsWith("+")).length, 0),
        deletions: patch.hunks.reduce((sum, hunk) => sum + hunk.lines.filter((line) => line.startsWith("-")).length, 0),
      }
    })
  } catch {
    return []
  }
}

/**
 * A diff's lines the way a copy of the drawn diff has them: only its first file is drawn, and the line numbers and signs
 * are not text. A diff that does not parse is drawn, and copied, as it is.
 */
export function diffText(diff: string) {
  try {
    return parsePatch(diff)
      .slice(0, 1)
      .flatMap((file) => file.hunks)
      .flatMap((hunk) => hunk.lines)
      .flatMap((line) => (line.startsWith("\\") ? [] : [line.slice(1)]))
      .join("\n")
  } catch {
    return diff
  }
}
