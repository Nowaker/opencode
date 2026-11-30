import { genericOutputModel, sniffLanguage } from "./file-output"
import { findInTextTimes } from "./in-text-time/index.ts"
import { OUTPUT_LANGUAGE_LIMIT } from "./tool-output"

// Whether a plugin or MCP tool's output is data rather than prose, whatever `syntax` colors it as: a
// JSON document or a diff, a shape `genericOutputModel` reads (code search results, `path:line:`
// matches, docs with fenced code), or a log. A time in data is a value a program wrote, so it stays
// as written. Output past the size limit is never read, so it counts as data.
export function genericOutputIsData(output: string) {
  if (output.length > OUTPUT_LANGUAGE_LIMIT) return true
  return sniffLanguage(output) !== undefined || genericOutputModel(output) !== undefined || isLog(output)
}

// Only where a time sits on a line matters here, not its day, so a bare time is read on any one.
const ANY_DAY = 0
const LOG_LEAD = /^\s*[[(]?$/

// Two lines or more, most of them opening with a written time, bracketed or not.
function isLog(output: string) {
  const filled = output.split("\n").filter((line) => line.trim())
  if (filled.length < 2) return false
  const stamped = filled.filter((line) => {
    const first = findInTextTimes(line, ANY_DAY)[0]
    return first !== undefined && LOG_LEAD.test(line.slice(0, first.start))
  })
  return stamped.length / filled.length >= 0.6
}
