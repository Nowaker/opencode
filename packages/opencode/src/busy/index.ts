import { appendFileSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import path from "node:path"
import { threadId } from "node:worker_threads"
import { Cause, Context, Effect, Exit } from "effect"
import { Global } from "@opencode-ai/core/global"
import { SlowStatement } from "@opencode-ai/core/database/slow-statement"
import { DatabaseTransaction } from "@opencode-ai/core/database/transaction"
import type { SessionStatusEvent } from "@opencode-ai/schema/session-status-event"
import { samplingProfilerStackTraces, startSamplingProfiler } from "bun:jsc"

// Bun ships this reader without a declaration. It returns, and clears, the stacks sampled since the last call.
declare module "bun:jsc" {
  function samplingProfilerStackTraces(): {
    readonly interval: number
    readonly traces: readonly {
      readonly frames: readonly { readonly name: string; readonly sourceURL: string; readonly line: number; readonly column: number }[]
    }[]
  }
}

/*
 * What this process is busy with. Every logical piece of work (a turn's step, a snapshot, a plugin hook, the wait for
 * a model's first byte, an HTTP request) opens a span here and closes it when it ends. Open spans nest: the stage a
 * session is in is the path from its outermost open span to the newest innermost one. Opening and closing are a Map
 * operation; listeners hear about changed sessions at most every 250 ms, and the state file Vibeterm reads for portless
 * tabs is rewritten at most once a second while anything is open.
 */

export type Outcome = "ok" | "error" | "interrupt"

export interface Span {
  readonly id: number
  readonly name: string
  detail: string | undefined
  /** The `x-request-id` a model request was sent with, which joins this span to the server's own telemetry. */
  requestID: string | undefined
  readonly session: string | undefined
  readonly parent: Span | undefined
  readonly start: number
  readonly background: boolean
  readonly quiet: boolean
  children: number
  closed: boolean
  /** The child that later work started under this span belongs to, such as a turn's current step. */
  cursor: Span | undefined
}

export interface Options {
  readonly detail?: string
  readonly session?: string
  readonly parent?: Span
  /** Work beside the main path, such as a background snapshot: shown under `also`, never as the stage itself. */
  readonly background?: boolean
  /** Frequent work that changes no stage by itself (plugin event hooks): it notifies nobody when it opens or closes. */
  readonly quiet?: boolean
  /** Starts a tree of its own instead of nesting under whatever work is current, such as a session's turn. */
  readonly root?: boolean
}

export interface Finished {
  readonly id: number
  readonly name: string
  readonly detail?: string
  readonly requestID?: string
  readonly session?: string
  readonly parent?: number
  readonly start: number
  readonly end: number
  readonly outcome: Outcome
  readonly background?: boolean
}

export type Listener = (sessions: ReadonlySet<string>) => void

const RECENT = 200
// Spans shorter than this are not kept in the recent list, which would otherwise fill with instant hooks (every
// request runs `chat.params` once per plugin). A turn and its steps are always kept, since they mark its boundaries,
// and so is anything that failed or was interrupted. So is a model request's own time beside Meridian's stages: 0 ms
// of it still says Meridian's stages covered the whole wait.
const RECENT_MIN_MS = 5
const ALWAYS_RECENT = new Set(["session.turn", "session.step", "llm.model", "llm.upstream.derived"])
// The log keeps every span of at least a millisecond (quiet ones from 5 ms), so averages over time cover the work
// itself; sub-millisecond hooks would only multiply its size.
const LOG_MIN_MS = 1
const LOG_MAX_BYTES = 8 * 1024 * 1024
const NOTIFY_MS = 250
const WRITE_MS = 1000
// The writer running this much later than due means the event loop was blocked; a block is recorded and blamed.
const BLOCK_MS = 1000
// A block is shown with a session's stage while it is this recent and happened during the stage's innermost work.
const BLOCK_SHOWN_MS = 10 * 60_000
const BLOCKS = 10
const RING = 256
// Synchronous code a promise hook runs before its first await holds the thread; this long is recorded and blamed.
const SYNC_MS = 100
// JavaScriptCore samples the thread's stack this often (µs) from the first tick on, which costs about 1 ms of CPU a
// second; only running JavaScript and native calls made from it are sampled, so the stacks drained on the tick that
// noticed a block are the block's.
const PROFILE_INTERVAL_US = 10_000
const SAMPLED_MIN = 3

let seq = 0
const open = new Map<number, Span>()
const recent: Finished[] = []
const unlogged: Finished[] = []
// What ran lately, for blaming a block: slow SQLite statements, and work that finished.
const slowRing: { readonly span: Span; readonly end: number }[] = []
const endedRing: { readonly span: Span; readonly end: number }[] = []
const blocks: Block[] = []

export interface Block {
  readonly at: number
  readonly ms: number
  /** The work that held the thread, with the work around it: `sqlite.query select message · ... < http.request ...`. */
  readonly by: string
}
const dirty = new Set<string>()
const listeners = new Set<Listener>()
let notifyTimer: ReturnType<typeof setTimeout> | undefined

export const Current = Context.Reference<Span | undefined>("~opencode/Busy/Current", { defaultValue: () => undefined })

/** The span new work starts under: the current span, or the child it points later work at (a turn's step). */
export const here = Current.useSync((span) => live(span?.cursor) ?? live(span))

export function enter(name: string, options: Options = {}) {
  const parent = options.root
    ? undefined
    : (live(options.parent) ?? (options.session ? newest(options.session) : undefined))
  const span: Span = {
    id: ++seq,
    name,
    detail: options.detail,
    requestID: undefined,
    session: options.session ?? parent?.session,
    parent,
    start: Date.now(),
    background: options.background ?? parent?.background ?? false,
    quiet: options.quiet ?? false,
    children: 0,
    closed: false,
    cursor: undefined,
  }
  if (parent) parent.children++
  open.set(span.id, span)
  changed(span)
  return span
}

export function exit(span: Span | undefined, outcome: Outcome = "ok") {
  if (!span || span.closed) return
  exit(span.cursor, outcome)
  span.closed = true
  open.delete(span.id)
  if (span.parent) {
    span.parent.children--
    if (span.parent.cursor === span) span.parent.cursor = undefined
  }
  finish(span, Date.now(), outcome)
  changed(span)
}

/**
 * Records work that is known only once it is over, such as a slow SQLite statement, as a finished span under
 * `parent`. It never opens, so it changes no stage.
 */
export function record(name: string, options: Options & { readonly start: number; readonly end: number; readonly outcome?: Outcome }) {
  const parent = live(options.parent)
  const span: Span = {
    id: ++seq,
    name,
    detail: options.detail,
    requestID: undefined,
    session: options.session ?? parent?.session,
    parent,
    start: options.start,
    background: options.background ?? parent?.background ?? false,
    quiet: false,
    children: 0,
    closed: true,
    cursor: undefined,
  }
  finish(span, options.end, options.outcome ?? "ok")
  state.start()
  return span
}

function finish(span: Span, end: number, outcome: Outcome) {
  endedRing.push({ span, end })
  if (endedRing.length > RING) endedRing.shift()
  const kept = outcome !== "ok" || ALWAYS_RECENT.has(span.name)
  const record: Finished = {
    id: span.id,
    name: span.name,
    ...(span.detail !== undefined && { detail: span.detail }),
    ...(span.requestID !== undefined && { requestID: span.requestID }),
    ...(span.session !== undefined && { session: span.session }),
    ...(span.parent && { parent: span.parent.id }),
    start: span.start,
    end,
    outcome,
    ...(span.background && { background: true }),
  }
  if (kept || end - span.start >= RECENT_MIN_MS) {
    recent.push(record)
    if (recent.length > RECENT) recent.splice(0, recent.length - RECENT)
  }
  if (kept || end - span.start >= (span.quiet ? RECENT_MIN_MS : LOG_MIN_MS)) unlogged.push(record)
}

// A statement over the threshold held the thread for its whole run; it is recorded under the work that issued it.
SlowStatement.observe((slow) => {
  const current = Context.get(slow.fiber.context, Current)
  const span = record("sqlite.query", {
    parent: live(current?.cursor) ?? live(current),
    start: slow.started,
    end: slow.started + slow.ms,
    detail: `${slow.label} · ${slow.rows} rows ${(slow.bytes / 1_048_576).toFixed(1)} MB`,
    outcome: slow.failed ? "error" : "ok",
  })
  slowRing.push({ span, end: slow.started + slow.ms })
  if (slowRing.length > RING) slowRing.shift()
})

// A transaction waiting for SQLite's writer, which another process or connection holds: shown as what the turn waits on.
DatabaseTransaction.observeWait((context) => {
  const current = Context.get(context, Current)
  const span = enter("sqlite.wait", { parent: live(current?.cursor) ?? live(current) })
  return () => exit(span)
})

/** The work that held the event loop from `from` to `to`, and what it was done for. */
function blame(from: number, to: number, samples: Samples | undefined) {
  const inside = (start: number, end: number) => Math.min(end, to) - Math.max(start, from)
  // A slow statement or a hook's long synchronous part held the thread for its whole length, so when it fills most of
  // the block it is the cause. One that only clipped the block is not: on m4max 271 of 310 blocks blamed on a
  // statement had it run for under a fifth of the block, and the sampled stacks name what held the rest.
  const statement = slowRing
    .map((item) => ({ span: item.span, overlap: inside(item.span.start, item.end) }))
    .filter((item) => item.overlap > 0)
    .sort((a, b) => b.overlap - a.overlap)[0]
  if (statement && statement.overlap * 2 >= to - from) return describeChain(statement.span)
  const share = statement && `${describeChain(statement.span)} for ${statement.overlap} ms`
  const sampled = samples && describeSamples(samples, to - from)
  if (sampled) return share ? `${sampled} · also ${share}` : sampled
  if (share) return `${share} of the block`
  // Without samples, the work that finished during the block and spent most of it running: synchronous code holds
  // the thread until it returns, and the span around it closes right after. A quiet span (a plugin's event hook)
  // only waited: every one queued before the block resumes as it ends, whatever held the thread.
  const ended = endedRing
    .filter(
      (item) =>
        item.end >= from &&
        item.end <= to &&
        !item.span.quiet &&
        !["loop.blocked", "sqlite.query", "js.sync"].includes(item.span.name),
    )
    .sort((a, b) => inside(b.span.start, b.end) - inside(a.span.start, a.end))[0]?.span
  if (ended) return `${describeChain(ended)} (finished as the block ended)`
  return "unattributed: no recorded work ran or finished during it"
}

type Samples = ReturnType<typeof samplingProfilerStackTraces>

/**
 * The stacks seen most often during a block, innermost frame first: `js parse@native < fromRow@chunk-3.js:1:4521 <
 * page@chunk-3.js:1:9932 (61%), ... · 84 samples over 1.9 s`. Time the sampler never saw (garbage collection, the
 * sampler itself starved) shows as the gap between samples and the block's length.
 */
function describeSamples(samples: Samples, ms: number) {
  if (samples.traces.length < SAMPLED_MIN) return
  const counts = new Map<string, number>()
  for (const trace of samples.traces) {
    // Four frames reach past a native call and one wrapper (`run@native < run@bun:sqlite < observe@…`) to its caller.
    const key = trace.frames.slice(0, 4).map(frame).join(" < ") || "(no frames)"
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const top = [...counts]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 2)
    .map(([key, count]) => `${key} (${Math.round((count / samples.traces.length) * 100)}%)`)
  const seen = Math.min(100, Math.round(((samples.traces.length * samples.interval * 1000) / ms) * 100))
  return `js ${top.join(", ")} · ${samples.traces.length} samples, ${seen}% of the block`
}

function frame(item: Samples["traces"][number]["frames"][number]) {
  const name = item.name || "(anonymous)"
  // Native functions carry no position (line 2^32 - 1).
  if (!item.sourceURL || item.line >= 0xffffffff) return `${name}@native`
  return `${name}@${path.basename(item.sourceURL)}:${item.line}:${item.column}`
}

function describeChain(span: Span) {
  const label = (item: Span) => (item.detail ? `${item.name} ${item.detail}` : item.name)
  const chain = [label(span)]
  for (let parent = span.parent; parent && chain.length < 4; parent = parent.parent) chain.push(label(parent))
  return chain.join(" < ")
}

function blocked(from: number, to: number, ms: number, samples: Samples | undefined) {
  const block: Block = { at: to, ms, by: blame(from, to, samples) }
  blocks.push(block)
  if (blocks.length > BLOCKS) blocks.shift()
  record("loop.blocked", { start: to - ms, end: to, detail: `by ${block.by}` })
  // Every session with open work waited through it; their stages now say why.
  for (const span of open.values()) if (span.session && !span.quiet) dirty.add(span.session)
  if (!notifyTimer) {
    notifyTimer = setTimeout(notify, NOTIFY_MS)
    notifyTimer.unref?.()
  }
}

/** Closes `previous` and opens its successor in one move: a model request going from its first byte to text. */
export function swap(previous: Span | undefined, name: string, options: Options = {}) {
  exit(previous)
  return enter(name, options)
}

/** Renames what an open span is doing without closing it, such as a step learning which model it calls. */
export function describe(span: Span | undefined, detail: string) {
  if (!span || span.closed || span.detail === detail) return
  span.detail = detail
  changed(span)
}

/** Points later work started under `span` (through `track`) at `child`; a turn does this with each step. */
export function focus(span: Span | undefined, child: Span | undefined) {
  if (span) span.cursor = child
}

export const track =
  (name: string, options: Options = {}) =>
  <A, E, R>(self: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.acquireUseRelease(
      Effect.gen(function* () {
        const current = yield* Current
        const parent = options.root ? undefined : (options.parent ?? live(current?.cursor) ?? live(current))
        return enter(name, { ...options, parent })
      }),
      (span) => self.pipe(Effect.provideService(Current, span)),
      (span, result) => Effect.sync(() => exit(span, outcome(result))),
    )

/**
 * Runs `work` as a span under `parent`: promise work such as a plugin hook, or a tool the AI SDK executes. A result
 * that is not a promise (a streamed tool's iterable) is returned untouched and its span ends at once.
 */
export function within<T>(name: string, options: Options, work: () => T): T {
  const span = enter(name, options)
  const begin = performance.now()
  try {
    const result = work()
    held(span, begin)
    if (!isThenable(result)) {
      exit(span)
      return result
    }
    return result.then(
      (value) => {
        exit(span)
        return value
      },
      (error: unknown) => {
        exit(span, "error")
        throw error
      },
    ) as T
  } catch (error) {
    held(span, begin)
    exit(span, "error")
    throw error
  }
}

// The synchronous part of `within`'s work, when long, is certain blame like a slow statement: nothing else ran.
function held(span: Span, begin: number) {
  const ms = performance.now() - begin
  if (ms < SYNC_MS) return
  const end = Date.now()
  slowRing.push({ span: record("js.sync", { parent: span, start: end - Math.round(ms), end }), end })
  if (slowRing.length > RING) slowRing.shift()
}

export function stage(session: string): SessionStatusEvent.Stage | undefined {
  const leaves = [...open.values()].filter((span) => span.session === session && span.children === 0)
  const primary = leaves.findLast((span) => !span.background) ?? leaves.at(-1)
  if (!primary) return
  const chain = new Set<Span>()
  for (let span: Span | undefined = primary; span; span = span.parent) if (!span.closed) chain.add(span)
  // A request waiting for the turn it started (the TUI's own prompt call) is not work beside it.
  const also = leaves.filter((span) => !chain.has(span) && span.name !== "http.request").slice(-3).map(node)
  // The latest block that fell during the innermost work explains why that work is taking so long.
  const block = blocks.at(-1)
  const blocked = block && block.at >= primary.start && Date.now() - block.at < BLOCK_SHOWN_MS ? block : undefined
  return { path: [...chain].reverse().map(node), ...(also.length && { also }), ...(blocked && { blocked }) }
}

/** When the session's open work of this name started, or undefined while it has none. */
export function since(session: string, name: string) {
  return [...open.values()].find((span) => span.session === session && span.name === name)?.start
}

export function snapshot() {
  const spans = [...open.values()]
  const sessions = [...new Set(spans.flatMap((span) => (span.session ? [span.session] : [])))]
  return {
    open: spans.map((span) => ({
      id: span.id,
      name: span.name,
      ...(span.detail !== undefined && { detail: span.detail }),
      ...(span.requestID !== undefined && { requestID: span.requestID }),
      ...(span.session !== undefined && { session: span.session }),
      ...(span.parent && { parent: span.parent.id }),
      since: span.start,
      ...(span.background && { background: true }),
    })),
    stages: Object.fromEntries(sessions.flatMap((id) => {
      const value = stage(id)
      return value ? [[id, value]] : []
    })),
    recent: [...recent],
    blocks: [...blocks],
  }
}

export function listen(listener: Listener) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function node(span: Span): SessionStatusEvent.StageNode {
  return { name: span.name, ...(span.detail !== undefined && { detail: span.detail }), since: span.start }
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return typeof value === "object" && value !== null && typeof (value as { then?: unknown }).then === "function"
}

function live(span: Span | undefined) {
  return span && !span.closed ? span : undefined
}

function newest(session: string) {
  let found: Span | undefined
  for (const span of open.values()) if (span.session === session && !span.background) found = span
  return found
}

function outcome(result: Exit.Exit<unknown, unknown>): Outcome {
  if (Exit.isSuccess(result)) return "ok"
  return Cause.hasInterruptsOnly(result.cause) ? "interrupt" : "error"
}

function changed(span: Span) {
  state.start()
  if (span.quiet) return
  dirty.add(span.session ?? "")
  if (notifyTimer) return
  notifyTimer = setTimeout(notify, NOTIFY_MS)
  notifyTimer.unref?.()
}

function notify() {
  notifyTimer = undefined
  if (dirty.size === 0) return
  const sessions = new Set(dirty)
  dirty.clear()
  for (const listener of listeners) listener(sessions)
}

/*
 * The state file of this process, `<state>/busy/<pid>.json` (`<pid>-<thread>.json` off the main thread: a TUI runs its
 * server in a worker). It is written by rename while anything is open and once more when the process goes idle, and
 * removed at exit. The writer's own lateness is the event loop's lag: a thread held in synchronous SQLite cannot run
 * it, so a large `loop.lagMs` names a blocked process even when no span could say so.
 *
 * Beside it, `<pid>.jsonl` gets one line per finished span on the same tick. It outlives the process, so the history
 * of a turn that ended with it can still be read, and is renamed to `<pid>.1.jsonl` (replacing the older one) past
 * 8 MB. Vibeterm's collector reads these logs and removes the ones of processes that are gone.
 */
const state = (() => {
  const disabled = process.env.OPENCODE_BUSY_STATE === "0"
  const file = path.join(
    process.env.OPENCODE_BUSY_STATE_DIR ?? path.join(Global.Path.state, "busy"),
    threadId ? `${process.pid}-${threadId}.json` : `${process.pid}.json`,
  )
  const log = file.replace(/\.json$/, ".jsonl")
  const started = Date.now()
  let timer: ReturnType<typeof setInterval> | undefined
  let expected = 0
  // When the writer last ran: a block lies between it and the late run that noticed it.
  let last = 0
  let lag = 0
  let maxLag = 0
  let ready = false
  let failure: string | undefined
  let profiling = false

  function write() {
    if (!ready) {
      mkdirSync(path.dirname(file), { recursive: true })
      process.once("exit", () => {
        rmSync(file, { force: true })
        flush()
      })
      ready = true
    }
    flush()
    const tmp = `${file}.tmp`
    writeFileSync(
      tmp,
      JSON.stringify({
        version: 1,
        pid: process.pid,
        thread: threadId,
        startedAt: started,
        updatedAt: Date.now(),
        loop: { lagMs: lag, maxLagMs: maxLag },
        ...snapshot(),
      }),
    )
    renameSync(tmp, file)
  }

  function flush() {
    if (unlogged.length === 0) return
    const lines = unlogged.map((record) => JSON.stringify(record)).join("\n") + "\n"
    unlogged.length = 0
    appendFileSync(log, lines)
    if (statSync(log).size > LOG_MAX_BYTES) renameSync(log, log.replace(/\.jsonl$/, ".1.jsonl"))
  }

  function tick() {
    const now = Date.now()
    const samples = profiling ? samplingProfilerStackTraces() : undefined
    lag = Math.max(0, now - expected)
    maxLag = Math.max(maxLag, lag)
    expected = now + WRITE_MS
    // The thread was held from when this tick was due; work that ended before then did not delay it.
    if (lag >= BLOCK_MS) blocked(now - lag, now, lag, samples)
    last = now
    // A full disk or a read-only state directory must not take the engine down; the HTTP view reports the failure.
    try {
      write()
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error)
    }
    if (open.size > 0 && !failure) return
    clearInterval(timer)
    timer = undefined
    maxLag = 0
  }

  return {
    file,
    log,
    get failure() {
      return failure
    },
    start() {
      if (disabled || failure || timer) return
      // Stacks sampled while no writer ran belong to no block it can notice.
      if (profiling) samplingProfilerStackTraces()
      if (!profiling && process.env.OPENCODE_BUSY_PROFILE !== "0") {
        startSamplingProfiler(undefined, PROFILE_INTERVAL_US)
        profiling = true
      }
      last = Date.now()
      expected = last + WRITE_MS
      timer = setInterval(tick, WRITE_MS)
      timer.unref?.()
    },
  }
})()

export function stateFile() {
  return { path: state.file, log: state.log, ...(state.failure && { failure: state.failure }) }
}

export * as Busy from "."
