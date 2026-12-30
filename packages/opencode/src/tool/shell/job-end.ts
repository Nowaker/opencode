export * as ShellJobEnd from "./job-end"

import { ShellBackgroundEvent } from "@opencode-ai/schema/shell-background-event"
import { SessionID } from "@opencode-ai/schema/session-id"
import type { Event } from "@opencode-ai/schema/event"
import { Effect } from "effect"
import { closeSync, fstatSync, openSync, readSync } from "node:fs"
import type { EventV2Bridge } from "@/event-v2-bridge"
import { tail } from "../tail"
import type { ShellJobRecord } from "./job-record"

/** How much of a background command's output its exit notice carries; the rest is in its output file. */
const NOTICE_LINES = 40
const NOTICE_BYTES = 4000
/**
 * How long an announced end stays on disk at least, and how often it is asked then whether the session has the news. An
 * end that never got there is announced again by the next opencode. Vibeterm's cleanup takes what is left after two weeks.
 */
const RETAIN_MS = 60_000

type Exited = Event.Data<typeof ShellBackgroundEvent.Exited>

export const noticeTail = (text: string) => tail(text, NOTICE_LINES, NOTICE_BYTES).text

function fileTail(file: string) {
  try {
    const fd = openSync(file, "r")
    try {
      const size = fstatSync(fd).size
      const buffer = Buffer.alloc(Math.min(size, NOTICE_BYTES * 2))
      return noticeTail(buffer.subarray(0, readSync(fd, buffer, 0, buffer.length, size - buffer.length)).toString("utf8"))
    } finally {
      closeSync(fd)
    }
  } catch (error) {
    if (error instanceof Error && "code" in error) return ""
    throw error
  }
}

/** Announces a command's end from what is stored about it, which stays a while: an end announced twice counts once. */
export const announce = Effect.fnUntraced(function* (
  events: EventV2Bridge.Service["Service"],
  record: ShellJobRecord.Record,
  finalLines?: Exited["finalLines"],
) {
  const info = record.read()
  if (!info?.ended) return
  yield* events.publish(ShellBackgroundEvent.Exited, {
    sessionID: SessionID.make(info.sessionID),
    id: info.id,
    command: info.command,
    ...info.ended,
    durationMs: Math.max(0, Math.round(info.ended.durationMs)),
    endedAt: Math.round(info.ended.endedAt),
    ...(info.wake ? { wake: info.wake } : {}),
    outputPath: info.outputPath,
    output: fileTail(info.outputPath),
    ...(finalLines ? { finalLines } : {}),
  })
  forgetLater(record)
})

function forgetLater(record: ShellJobRecord.Record) {
  setTimeout(() => {
    if (record.told()) return record.remove()
    forgetLater(record)
  }, RETAIN_MS).unref()
}
