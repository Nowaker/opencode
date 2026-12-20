import { stripVTControlCharacters } from "node:util"
import type { ErrorRecord } from "./error-record"

// While a TUI's renderer owns the terminal, anything else written to it lands
// at the cursor, over the screen: a process warning (Bun prints those itself),
// a console line, a raw stdout or stderr write from a plugin or library. This
// diverts all of it to a record instead, with its stack, until uninstalled.
//
// Writes made only of control sequences still reach the terminal: they print
// nothing, and the TUI and its plugins use them (OSC 52 copies to the
// clipboard). Anything with printable text is recorded instead.

type Record = Pick<ReturnType<typeof ErrorRecord.writer>, "record">

export interface Options {
  readonly record: Record
  /** Still pass console calls to the console installed before, as the TUI's own console overlay does. */
  readonly keepConsole?: boolean
}

/** How many diverted lines a minute a record keeps; the rest are counted (ErrorRecord's "suppressed"). */
export const PER_MINUTE = 600

const consoleMethods = ["log", "info", "warn", "error", "debug", "trace"] as const

export function install(options: Options) {
  const warningListeners = process.listeners("warning")
  process.removeAllListeners("warning")
  const onWarning = (warning: Error) => options.record.record(warning, "warning")
  process.on("warning", onWarning)

  const consoles = consoleMethods.map((method) => [method, console[method]] as const)
  for (const [method, previous] of consoles) {
    console[method] = (...args: unknown[]) => {
      options.record.record(written(args.map(text).join(" "), `console.${method}`), "console")
      if (options.keepConsole) previous.apply(console, args)
    }
  }

  const streams = ([["stdout", process.stdout], ["stderr", process.stderr]] as const).map(([name, stream]) => {
    const write = stream.write
    stream.write = ((chunk: unknown, encoding?: unknown, callback?: unknown) => {
      const done = typeof encoding === "function" ? encoding : callback
      const value = typeof chunk === "string" ? chunk : Buffer.isBuffer(chunk) || chunk instanceof Uint8Array ? Buffer.from(chunk).toString(typeof encoding === "string" ? (encoding as BufferEncoding) : "utf8") : String(chunk)
      if (!printable(value)) return write.call(stream, chunk as never, encoding as never, callback as never)
      options.record.record(written(value.replace(/\n$/, ""), `process.${name}.write`), name)
      if (typeof done === "function") process.nextTick(done)
      return true
    }) as typeof stream.write
    return [stream, write] as const
  })

  return () => {
    for (const [stream, write] of streams) stream.write = write
    for (const [method, previous] of consoles) console[method] = previous
    process.off("warning", onWarning)
    for (const listener of warningListeners) process.on("warning", listener)
  }
}

// DCS, SOS, PM and APC end at ST; OSC at ST or BEL. A DCS can carry a whole other sequence, as tmux's passthrough
// carries OSC 52 (`ESC P tmux; ESC ESC ] 52 ... BEL ESC \`), so those go first. stripVTControlCharacters alone
// leaves the `tmux;` of that passthrough behind, which would turn the TUI's clipboard copy into "text".
const stringSequence = /\x1b[PX^_][\s\S]*?\x1b\\/g
const operatingSystemCommand = /\x1b\][\s\S]*?(?:\x07|\x1b\\)/g

function printable(value: string) {
  const rest = stripVTControlCharacters(value.replace(stringSequence, "").replace(operatingSystemCommand, ""))
  return /[^\s\x00-\x1f\x7f]/.test(rest)
}

// The text, with the stack of whoever wrote it.
function written(message: string, via: string) {
  const error = new Error(message)
  error.name = via
  return error
}

function text(value: unknown) {
  if (typeof value === "string") return value
  if (value instanceof Error) return value.stack ?? `${value.name}: ${value.message}`
  try {
    return JSON.stringify(value) ?? String(value)
  } catch {
    return String(value)
  }
}

export * as StrayOutput from "./stray-output"
