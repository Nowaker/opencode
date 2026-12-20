import { afterEach, expect, test } from "bun:test"
import { ErrorRecord } from "../../src/observability/error-record"
import { StrayOutput } from "../../src/observability/stray-output"

type Recorded = { readonly origin: ErrorRecord.Origin; readonly message: string; readonly stack?: string }

let uninstall: (() => void) | undefined
afterEach(() => {
  uninstall?.()
  uninstall = undefined
})

function capture(keepConsole = false) {
  const recorded: Recorded[] = []
  const record = {
    record(thrown: unknown, origin: ErrorRecord.Origin) {
      const error = thrown instanceof Error ? thrown : new Error(String(thrown))
      recorded.push({ origin, message: error.message, stack: error.stack })
    },
  }
  uninstall = StrayOutput.install({ record, keepConsole })
  return recorded
}

test("text written to stdout or stderr is recorded with where it was written, not printed", () => {
  const recorded = capture()

  const accepted = process.stderr.write("stray stderr\n") && process.stdout.write(Buffer.from("stray stdout"))

  expect(accepted).toBe(true)
  expect(recorded.map(({ origin, message }) => [origin, message])).toEqual([["stderr", "stray stderr"], ["stdout", "stray stdout"]])
  expect(recorded[0]?.stack).toContain("stray-output.test.ts")
})

test("a write of control sequences alone still reaches the terminal", () => {
  const real = process.stdout.write
  const passed: unknown[] = []
  process.stdout.write = ((chunk: unknown) => passed.push(chunk) > 0) as typeof process.stdout.write
  try {
    const recorded = capture()
    // OSC 52 bare, then as the TUI sends it inside tmux: both forms, the second in a DCS passthrough.
    const copy = "\x1b]52;c;aGk=\x07"
    const tmuxCopy = `${copy}\x1bPtmux;\x1b${copy}\x1b\\`
    process.stdout.write(copy)
    process.stdout.write(tmuxCopy)
    process.stdout.write("\x1b[?25l\x1b]0;title\x1b\\\r\n")
    expect(passed).toEqual([copy, tmuxCopy, "\x1b[?25l\x1b]0;title\x1b\\\r\n"])
    expect(recorded).toEqual([])
  } finally {
    uninstall?.()
    uninstall = undefined
    process.stdout.write = real
  }
})

test("console lines are recorded, and still reach the console before it when asked", () => {
  const real = console.error
  const kept: unknown[][] = []
  console.error = (...args: unknown[]) => void kept.push(args)
  try {
    const recorded = capture(true)
    console.error("from a plugin", { code: 7 })
    expect(recorded.map(({ origin, message }) => [origin, message])).toEqual([["console", 'from a plugin {"code":7}']])
    expect(kept).toEqual([["from a plugin", { code: 7 }]])
  } finally {
    uninstall?.()
    uninstall = undefined
    console.error = real
  }
})

test("a process warning is recorded instead of printed, and uninstalling restores every default", async () => {
  const listeners = process.listeners("warning")
  const write = process.stderr.write
  const recorded = capture()
  const delivered = new Promise<void>((resolve) => process.once("warning", () => resolve()))

  process.emitWarning("stray warning")
  await delivered

  expect(recorded.map(({ origin, message }) => [origin, message])).toEqual([["warning", "stray warning"]])
  uninstall?.()
  uninstall = undefined
  expect(process.listeners("warning")).toEqual(listeners)
  expect(process.stderr.write).toBe(write)
})
