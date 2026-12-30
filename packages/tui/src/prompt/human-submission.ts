import { execFile } from "node:child_process"
import { fstatSync, readlinkSync, statSync } from "node:fs"
import { promisify } from "node:util"
import type { CliRenderer, KeyEvent } from "@opentui/core"
import { tmuxScope } from "../util/viewer-time-zone-receiver"

/*
 * Proves that the key which submitted a prompt came from a terminal attached to tmux, not from `send-keys`,
 * `paste-buffer` or anything else tmux writes to its pane. tmux keeps the provenance of every byte it wrote to the pane
 * (Nowaker/tmux docs/input-provenance.md); this side counts the bytes it reads and lines the two counts up with two
 * fences, one written when a session shows as paused and one after the key. Both sides must have counted the same number
 * of bytes in between: a byte put into the terminal behind tmux's back, or taken from it, would shift every offset.
 *
 * Anything unknown is no proof: a tmux without the feature, a gap in its records, input read outside raw mode, a slow
 * answer. A missing proof never stops the prompt it was asked for.
 */

const exec = promisify(execFile)
const timeoutMs = 500
// Nothing waits for the opening fence, so a loaded machine gets longer to write it.
const openTimeoutMs = 10_000

/** The bytes a submitting key lies in, as offsets into what this process has read from its terminal. */
export type SubmitKey = { readonly start: number; readonly end: number; readonly reading: number }

/**
 * What tmux recorded about the bytes of a key: all from an attached terminal, or none of them, as with `send-keys` and
 * with typing through another tmux. Undefined wherever this process cannot tell, also when the bytes are of both kinds.
 */
export type InputOrigin = "human" | "untrusted"

type InputRecord = { readonly start: number; readonly end: number; readonly trusted: boolean }
/** A fence, by its place in tmux's stream and in what this process has read. */
type Fence = { readonly epoch: string; readonly start: number; readonly local: number; readonly length: number; readonly reading: number }
type Read = { readonly start: number; bytes: Buffer; notify: () => void }

type Terminal = {
  readonly stdin: CliRenderer["stdin"]
  readonly keyInput: Pick<CliRenderer["keyInput"], "prependListener" | "off">
}

/** `query` is `paneCoverage`'s; without one, nothing here is ever proven. */
export function createHumanSubmission(terminal: Terminal, query: ((signal: AbortSignal) => Promise<string>) | undefined) {
  const stdin = terminal.stdin
  const reads = new Set<Read>()
  let received = 0
  // Changes whenever reading stops, as for $EDITOR or ctrl+z: whoever has the terminal then reads bytes not counted here.
  let reading = 0
  let chunk: { readonly start: number; readonly bytes: Buffer; key?: string } | undefined
  let last: Promise<unknown> = Promise.resolve()
  let opening: Fence | undefined
  let watching = false
  // Ends whatever still waits for a fence, which would otherwise go to the program that has the terminal next.
  let leave = new AbortController()

  const onData = (data: Buffer | string) => {
    const bytes = Buffer.from(data)
    chunk = { start: received, bytes }
    received += bytes.length
    // The renderer handles the chunk's keys in its own listener, before any microtask runs.
    queueMicrotask(() => (chunk = undefined))
    for (const read of reads) {
      read.bytes = Buffer.concat([read.bytes, bytes])
      read.notify()
    }
  }
  const onKey = (event: KeyEvent) => {
    if (chunk) chunk.key = event.raw
  }
  const onPause = () => {
    reading++
    leave.abort()
    leave = new AbortController()
  }
  const onResume = () => {
    if (watching) void open()
  }
  if (query) {
    // Ahead of the renderer's own listener, which it adds again at the end whenever it resumes.
    stdin.prependListener("data", onData)
    stdin.on("pause", onPause)
    stdin.on("resume", onResume)
    terminal.keyInput.prependListener("keypress", onKey)
  }

  /**
   * Asks tmux once for a fence and the pane's records, and finds the fence in what this process reads.
   */
  async function align(signal: AbortSignal) {
    if (!query || !stdin.isRaw || signal.aborted) return
    const read: Read = { start: received, bytes: Buffer.alloc(0), notify: () => {} }
    reads.add(read)
    try {
      const coverage = parseCoverage(await query(signal))
      if (!coverage) return
      const position = await new Promise<number>((resolve) => {
        read.notify = () => {
          const index = read.bytes.indexOf(coverage.fence.bytes)
          if (index !== -1 || signal.aborted) resolve(index)
        }
        signal.addEventListener("abort", read.notify, { once: true })
        read.notify()
      })
      if (position === -1 || !stdin.isRaw) return
      const fence: Fence = {
        epoch: coverage.epoch,
        start: coverage.fence.start,
        local: read.start + position,
        length: coverage.fence.bytes.length,
        reading,
      }
      return { records: coverage.records, fence }
    } finally {
      reads.delete(read)
    }
  }

  function open() {
    const left = leave.signal
    const opened = last
      .then(() => align(AbortSignal.any([AbortSignal.timeout(openTimeoutMs), left])))
      .then(
        (aligned) => {
          if (aligned) opening = aligned.fence
        },
        () => {},
      )
    last = opened
    return opened
  }

  /** Where the bytes of `key` came from, now that a fence written after it confirms the count since the opening one. */
  function confirmed(key: SubmitKey, aligned: Awaited<ReturnType<typeof align>>): InputOrigin | undefined {
    if (!aligned) return
    const { fence, records } = aligned
    const shift = fence.start - fence.local
    if (
      !opening ||
      opening.reading !== fence.reading ||
      opening.epoch !== fence.epoch ||
      opening.start - opening.local !== shift
    ) {
      // Nothing before this fence can be trusted, but counting can start over from it.
      opening = fence
      return
    }
    if (key.reading !== fence.reading || key.start < opening.local + opening.length) return
    return coveredBy(records, key.start + shift, key.end + shift)
  }

  return {
    /** Set while a paused session is open: a key can be proven only once the opening fence written now has been read. */
    watch(active: boolean) {
      watching = active
      return active ? open() : Promise.resolve()
    },
    /** The key being handled right now, if this process read it from its terminal. Call it before any await. */
    key(): SubmitKey | undefined {
      if (!chunk || !stdin.isRaw) return
      const start = keyStart(chunk.start, chunk.key)
      if (start === undefined) return
      return { start, end: received, reading }
    },
    /** The mouse button being released right now at `at`, a cell of the terminal. Call it before any await. */
    click(at: { readonly x: number; readonly y: number }): SubmitKey | undefined {
      if (!chunk || !stdin.isRaw) return
      const cell = `${at.x + 1};${at.y + 1}m`
      // A busy process reads the press and the release at once. Only a release cut in two began before this chunk.
      const whole = chunk.bytes.toString("latin1").search(new RegExp(`\x1b\\[<\\d+;${cell}`))
      // Modifier keys can make the button's number two digits long.
      const start = chunk.start + (whole === -1 ? 1 - `\x1b[<28;${cell}`.length : whole)
      return { start, end: received, reading }
    },
    /** Where the key came from. Settles within `timeoutMs` and never rejects. */
    origin(key: SubmitKey): Promise<InputOrigin | undefined> {
      const signal = AbortSignal.any([AbortSignal.timeout(timeoutMs), leave.signal])
      const expired = new Promise<undefined>((resolve) =>
        signal.addEventListener("abort", () => resolve(undefined), { once: true }),
      )
      const proof = last
        .then(() => align(signal))
        .then((aligned) => confirmed(key, aligned))
        .catch(() => undefined)
      // One at a time, so prompts submitted in quick succession are still sent in order.
      const settled = Promise.race([proof, expired])
      last = settled
      return settled
    },
    /** A prompt still waiting for its proof goes out at once, without one. */
    dispose() {
      watching = false
      leave.abort()
      stdin.off("data", onData)
      stdin.off("pause", onPause)
      stdin.off("resume", onResume)
      terminal.keyInput.off("keypress", onKey)
    },
  }
}

/**
 * The earliest offset the key can start at. A key ends inside the chunk that completes it, so the rest of the chunk may
 * hold other input; the range then covers that too, and one untrusted byte in it is enough for no proof.
 */
export function keyStart(chunkStart: number, raw: string | undefined) {
  // The two keys OpenTUI can hold back and report only with a later chunk: "[" after a lone Escape, and a stray high byte.
  if (!raw || raw === "[" || raw.charCodeAt(raw.length - 1) > 0x7f) return
  return chunkStart + 1 - Buffer.byteLength(raw)
}

/** The one kind of record every byte from `start` up to `end` lies in. Records follow one another without gaps. */
export function coveredBy(records: readonly InputRecord[], start: number, end: number): InputOrigin | undefined {
  const first = records[0]
  const last = records.at(-1)
  if (!first || !last || start >= end || start < first.start || end > last.end) return
  const spanned = records.filter((record) => record.end > start && record.start < end)
  if (spanned.every((record) => record.trusted)) return "human"
  if (spanned.every((record) => !record.trusted)) return "untrusted"
}

/** Reads the answer to `paneCoverage`. Anything but a complete, consistent version 1 answer is undefined. */
export function parseCoverage(output: string) {
  const [version, fenced, header, ...lines] = output.trimEnd().split("\n")
  if (version !== "1") return
  const fence = fenced?.match(/^epoch (\d+) cursor \d+ first \d+ next \d+ fence (\d+) (\d+) ([0-9a-f]{32})$/)
  const current = header?.match(/^epoch (\d+) cursor (\d+) first (\d+) next (\d+)$/)
  if (!fence || !current || fence[1] !== current[1]) return
  const bytes = Buffer.from(`\x1b]9997;fence;${fence[4]}\x1b\\`)
  if (Number(fence[3]) !== bytes.length) return

  // A line that is not a record gives NaN offsets, which follow nothing.
  const records = lines.map((line) => {
    const [, seq, from, length, provenance] = line.match(/^(\d+) (\d+) (\d+) ([tu])$/) ?? []
    return { seq: Number(seq), start: Number(from), end: Number(from) + Number(length), trusted: provenance === "t" }
  })
  const [, , cursor, first, next] = current.map(Number)
  if (Number(first) + records.length !== next || records.at(-1)?.end !== cursor) return
  if (!records.every((record, index) => record.seq === Number(first) + index)) return
  if (!records.every((record, index) => index === 0 || record.start === records[index - 1]?.end)) return
  return { epoch: current[1], fence: { start: Number(fence[2]), bytes }, records }
}

/**
 * Pasted bytes without the fences tmux wrote between two pieces of the paste. Bytes, not text: a piece can end inside a
 * character, whose two halves only fit together again once the fence between them is gone.
 */
export function withoutFences(bytes: Uint8Array) {
  const text = Buffer.from(bytes).toString("latin1")
  return Buffer.from(text.replace(/\x1b\]9997;fence;[0-9a-f]{32}\x1b\\/g, ""), "latin1")
}

/**
 * One tmux command for the version, a fence and the records, or undefined when this process is not in a tmux pane.
 *
 * tmux writes the fence only if this process itself reads the pane. TMUX_PANE is inherited, so a TUI on a terminal of
 * its own (`script`, screen, an agent's PTY) would otherwise put those bytes into whatever program has the pane.
 */
export function paneCoverage(stdin: CliRenderer["stdin"], env: NodeJS.ProcessEnv = process.env) {
  const scope = tmuxScope(env.TMUX, env.TMUX_PANE)
  const tty = scope && "fd" in stdin && typeof stdin.fd === "number" ? terminalPath(stdin.fd) : undefined
  if (!scope || !tty) return
  const command = [
    "-S",
    scope.path,
    "display-message",
    "-p",
    "#{input_provenance_version}",
    ";",
    "if-shell",
    "-F",
    "-t",
    scope.pane,
    `#{&&:#{==:#{input_provenance_version},1},#{==:#{pane_tty},${tty}}}`,
    `input-coverage -f -t ${scope.pane} ; input-coverage -t ${scope.pane}`,
  ]
  return (signal: AbortSignal) => exec("tmux", command, { signal }).then((result) => result.stdout)
}

function terminalPath(fd: number) {
  try {
    if (process.platform === "linux") return readlinkSync(`/proc/self/fd/${fd}`)
    if (process.platform !== "darwin") return
    // macOS numbers its PTYs by minor device number.
    const device = fstatSync(fd).rdev
    const path = `/dev/ttys${String(device & 0xffffff).padStart(3, "0")}`
    if (statSync(path).rdev === device) return path
  } catch {
    // Without a path nothing is ever proven; the TUI itself must still start.
    return
  }
}
