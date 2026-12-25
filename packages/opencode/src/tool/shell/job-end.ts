export * as ShellJobEnd from "./job-end"

import { ShellBackgroundEvent } from "@opencode-ai/schema/shell-background-event"
import { SessionID } from "@opencode-ai/schema/session-id"
import type { Event } from "@opencode-ai/schema/event"
import { Effect } from "effect"
import { closeSync, fstatSync, openSync, readSync } from "node:fs"
import type { EventV2Bridge } from "@/event-v2-bridge"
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

export function tail(text: string, maxLines: number, maxBytes: number) {
  const lines = text.split("\n")
  if (lines.length <= maxLines && Buffer.byteLength(text, "utf-8") <= maxBytes) {
    return {
      text,
      cut: false,
    }
  }

  const out: string[] = []
  let bytes = 0
  for (let i = lines.length - 1; i >= 0 && out.length < maxLines; i--) {
    const size = Buffer.byteLength(lines[i], "utf-8") + (out.length > 0 ? 1 : 0)
    if (bytes + size > maxBytes) {
      if (out.length === 0) {
        const buf = Buffer.from(lines[i], "utf-8")
        let start = buf.length - maxBytes
        if (start < 0) start = 0
        while (start < buf.length && (buf[start] & 0xc0) === 0x80) start++
        out.unshift(buf.subarray(start).toString("utf-8"))
      }
      break
    }
    out.unshift(lines[i])
    bytes += size
  }
  return {
    text: out.join("\n"),
    cut: true,
  }
}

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
    // Without a handle the command had no life beyond this process, and neither has the news of its end.
    if (record.told() || !record.handle()) return record.remove()
    forgetLater(record)
  }, RETAIN_MS).unref()
}
