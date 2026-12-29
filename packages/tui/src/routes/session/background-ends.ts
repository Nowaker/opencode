import { splitVibetermHead } from "@opencode-ai/core/util/vibeterm-head"
import type { Part, TextPart } from "@opencode-ai/sdk/v2"
import { createMemo, createSignal, onCleanup, untrack } from "solid-js"
import { readPartProvenance } from "../../util/vibeterm-provenance"

type Messages = readonly { readonly id: string; readonly role: string }[]
type PartsOf = (messageID: string) => readonly Part[]

// Vibeterm's older exit notice up to the command. From there on it holds the command's own text and output, which can say
// anything, another notice included. Its notices of matching lines have no status.
const EXIT = /<task-notification>\n<task-id>(bash_\w+)<\/task-id>\n<status>(\w+)<\/status>\n(?:<exit-code>(-?\d+)<\/exit-code>\n)?<command>/
// The two answers of the agent's `background_cancel` to a stopped command, each from its start: what follows quotes
// commands and descriptions.
const STOPPED_ONE = /^Background command stopped\n\nCommand ID: (bash_\w+)(?:\n|$)/
const STOPPED_ALL = /^(?:Stopped \d+ monitor\(s\): [^\n]*\n\n)?Stopped \d+ background command\(s\): ([^\n]*)/

/**
 * How each background command of a session ended, by its ID, as far as the session was told: by an exit notice Vibeterm
 * delivered, or by the agent's own `background_cancel`, after which no notice comes.
 */
export function backgroundEnds(messages: Messages, partsOf: PartsOf): ReadonlyMap<string, string> {
  const ends = new Map<string, string>()
  for (const message of messages)
    for (const part of partsOf(message.id)) {
      if (message.role === "user" && part.type === "text") {
        const exit = exitOf(part)
        if (exit) ends.set(exit.id, exit.ended)
      }
      if (part.type === "tool" && part.tool === "background_cancel" && part.state.status === "completed")
        for (const id of stoppedBy(part.state.output)) if (!ends.has(id)) ends.set(id, "stopped by the agent")
    }
  return ends
}

// Only a delivery still bound to its record counts. The record proves that the text is unchanged since it arrived, not
// who sent it: a notice pasted with its `[vibeterm_metadata]` head counts too, one quoted inside other text doesn't.
function exitOf(part: TextPart) {
  const entries = readPartProvenance(part)?.entries
  const field = (key: string) => {
    const value = entries?.find((entry) => entry.key === key)?.value
    return value?.kind === "scalar" ? value.value : undefined
  }
  if (field("call") !== "vibeterm_bash_exit") return
  const short = field("status")
  if (short !== undefined) return shortExit(field("id"), short)
  const [, id, status, code] = EXIT.exec(splitVibetermHead(part.text)?.body ?? "") ?? []
  if (!id) return
  if (status === "cancelled") return { id, ended: "stopped" }
  if (status === "timeout") return { id, ended: "stopped at its time limit" }
  return { id, ended: code === undefined ? status : `${status} with exit code ${code}` }
}

// The newer notice says it in its head: `completed`, `failed, exit code 5`. The older one has no status there.
function shortExit(id: string | undefined, status: string) {
  if (!id || !/^bash_\w+$/.test(id)) return
  if (status === "cancelled") return { id, ended: "stopped" }
  if (status === "timed out and was stopped") return { id, ended: "stopped at its time limit" }
  return { id, ended: status.replace(/, exit code (-?\d+)$/, " with exit code $1") }
}

function stoppedBy(output: string) {
  const one = STOPPED_ONE.exec(output)?.[1]
  return one ? [one] : (STOPPED_ALL.exec(output)?.[1].match(/\bbash_\w+/g) ?? [])
}

/**
 * The end of one command, for the row of its call. The session is read only while such a row is on screen, once for all
 * of them, and a row hears of it only when its own command ends.
 */
export function createBackgroundEnds(messages: () => Messages, partsOf: PartsOf) {
  const [rows, setRows] = createSignal(0)
  const asked = createMemo(() => rows() > 0)
  const ends = createMemo(() => (asked() ? backgroundEnds(messages(), partsOf) : undefined))
  return (id: string) => {
    untrack(() => setRows((count) => count + 1))
    onCleanup(() => setRows((count) => count - 1))
    return createMemo(() => ends()?.get(id))
  }
}
