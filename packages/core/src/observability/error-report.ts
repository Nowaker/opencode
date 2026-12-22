import { randomUUID } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { paths } from "../global-path"

// Reports opencode's own uncaught exceptions and unhandled rejections to a
// Sentry-compatible collector such as GlitchTip. Off unless
// OPENCODE_ERROR_REPORT_DSN names one. The event and envelope shape is the one
// Vibeterm's own reporter (opencode-tools _lib/error-reporter) writes.
//
// IT NEVER CHANGES WHETHER THE PROCESS DIES. An uncaught exception is observed
// with `uncaughtExceptionMonitor`, which does not handle it. Bun fires that
// monitor for no unhandled rejection, so a rejection needs an
// `unhandledRejection` listener, and any listener suppresses the crash: the
// reporter rethrows when no other listener handles rejections. Other reporters
// in the process (Vibeterm's plugin reporter) mark their listener the same
// way, so two reporters never each defer to the other and swallow a crash.
//
// IT NEVER THROWS OR BLOCKS. An event is one synchronous write into a spool;
// the network is touched only by a flush that runs later, unref'd. A process
// that dies leaves its event in the spool, and the next opencode start
// delivers it, as it delivers whatever an unreachable collector left behind.
//
// IT SENDS ONLY THE ERROR. The exception chain, its frames with the home
// directory written as ~, the component, version, runtime and host name. No
// environment, argv, breadcrumbs, traces or profiles: that is where
// credentials and prompts end up.

export const DSN_ENV = "OPENCODE_ERROR_REPORT_DSN"
export const MAX_EVENTS_PER_MINUTE = 30
/** Past this many queued events, new ones are dropped rather than filling the disk. */
export const MAX_SPOOLED = 500
/** An event nobody could deliver in a week is not going to be read. */
export const MAX_SPOOL_AGE_MS = 7 * 24 * 60 * 60 * 1000
/** A claim this old belongs to a flush that died mid-send. */
export const STALE_CLAIM_MS = 5 * 60 * 1000
export const CLIENT = "opencode-error-report/1"

const MAX_FRAMES = 60
const MAX_VALUE = 2_000
const MAX_CAUSES = 5
const CLAIM = ".sending-"
const FRAME = /^\s*at (?:(?:async )?(.*?) \()?(.*?):(\d+):(\d+)\)?\s*$/u
const BARE_FRAME = /^\s*at (?:async )?(.+?)\s*$/u
/** The repository root when running from source; a compiled binary's frames are under /$bunfs/. */
const SOURCE_ROOT = path.resolve(import.meta.dir, "../../../..")
/** Shared with every reporter in the process that follows the same protocol. */
const SHARED = Symbol.for("vibeterm.error-reporter.shared")
export const REPORTER_LISTENER = Symbol.for("vibeterm.error-reporter.listener")
const STATE = Symbol.for("opencode.error-report")

type Environment = Readonly<Record<string, string | undefined>>
export type Mechanism = "onuncaughtexception" | "onunhandledrejection" | "generic"

export type Frame = {
  readonly filename: string
  readonly abs_path: string
  readonly function: string
  readonly lineno?: number
  readonly colno?: number
  readonly in_app: boolean
}

export type Exception = {
  readonly type: string
  readonly value: string
  readonly stacktrace?: { readonly frames: readonly Frame[] }
  readonly mechanism: { readonly type: Mechanism; readonly handled: boolean }
}

export type Event = {
  readonly event_id: string
  readonly timestamp: number
  readonly platform: "node"
  readonly level: "error" | "fatal"
  readonly logger: string
  readonly server_name: string
  readonly release?: string
  readonly environment: string
  readonly tags: Readonly<Record<string, string>>
  readonly exception: { readonly values: readonly Exception[] }
  readonly contexts: Readonly<Record<string, Readonly<Record<string, string>>>>
}

export type SpoolRecord = { readonly schema: 1; readonly dsn: string; readonly event: Event }
export type Poster = (url: string, init: { readonly headers: Record<string, string>; readonly body: string }) => Promise<number>
export type FlushSummary = { readonly delivered: number; readonly rejected: number; readonly retained: number }

export interface Options {
  /** Which process this is: the `component` tag and the logger. */
  readonly component: string
  readonly version: string
  /**
   * Install the process hooks. A process with its own handlers (the TUI
   * worker survives what it catches) passes false and calls `capture` from them.
   */
  readonly listen?: boolean
  readonly env?: Environment
  readonly spoolDir?: string
  readonly post?: Poster
}

type State = {
  readonly component: string
  readonly version: string
  readonly dsn: string
  readonly dir: string
  readonly post: Poster
  windowStart: number
  windowCount: number
  flushing: boolean
}

type Shared = { readonly rethrowing: Set<unknown>; readonly reported: WeakSet<object> }

// ---------------------------------------------------------------------------- configuration

export function dsn(env: Environment = process.env): string | undefined {
  const flag = env["OPENCODE_ERROR_REPORTING"]
  if (flag === "0") return undefined
  if (flag !== "1" && env["NODE_ENV"] === "test") return undefined
  const value = env[DSN_ENV]?.trim()
  return value && parseDsn(value) ? value : undefined
}

export function defaultSpoolDir() {
  return path.join(paths.state, "error-report", "spool")
}

// ---------------------------------------------------------------------------- events

function scrub(text: string) {
  const home = os.homedir()
  return home.length > 1 ? text.split(home).join("~") : text
}

function truncate(text: string) {
  return text.length > MAX_VALUE ? `${text.slice(0, MAX_VALUE)}...` : text
}

/** Innermost call first in, outermost first out, as Sentry expects. */
export function parseStack(stack: string, root: string = SOURCE_ROOT): readonly Frame[] {
  const prefix = root.endsWith("/") ? root : `${root}/`
  return stack
    .split("\n")
    .flatMap((line): Frame[] => {
      const match = FRAME.exec(line)
      if (match) {
        const absolute = (match[2] ?? "").replace(/^file:\/\//u, "")
        const ours = (absolute.startsWith(prefix) || absolute.startsWith("/$bunfs/")) && !absolute.includes("/node_modules/")
        return [{
          filename: scrub(absolute.startsWith(prefix) ? absolute.slice(prefix.length) : absolute),
          abs_path: scrub(absolute),
          function: match[1] ? match[1] : "<anonymous>",
          lineno: Number(match[3]),
          colno: Number(match[4]),
          in_app: ours,
        }]
      }
      const bare = line.trimStart().startsWith("at ") ? BARE_FRAME.exec(line) : null
      return bare ? [{ filename: scrub(bare[1] ?? ""), abs_path: scrub(bare[1] ?? ""), function: bare[1] ?? "", in_app: false }] : []
    })
    .slice(0, MAX_FRAMES)
    .reverse()
}

function describe(value: unknown) {
  if (value instanceof Error)
    return {
      type: value.name || "Error",
      value: scrub(truncate(value.message)),
      ...(typeof value.stack === "string" ? { stack: value.stack } : {}),
    }
  let text: string
  try {
    text = typeof value === "string" ? value : (JSON.stringify(value) ?? String(value))
  } catch {
    // A circular or throwing value still has a String() form.
    text = String(value)
  }
  return { type: "NonErrorThrown", value: scrub(truncate(text)) }
}

/** The thrown value and its `cause` chain, outermost cause first. */
export function exceptionChain(thrown: unknown, mechanism: Mechanism, handled: boolean, root: string = SOURCE_ROOT) {
  const chain: Exception[] = []
  const seen = new Set<unknown>()
  for (let current = thrown; chain.length <= MAX_CAUSES && !seen.has(current); ) {
    seen.add(current)
    const described = describe(current)
    const frames = described.stack === undefined ? [] : parseStack(described.stack, root)
    chain.push({
      type: described.type,
      value: described.value,
      ...(frames.length > 0 ? { stacktrace: { frames } } : {}),
      mechanism: { type: mechanism, handled },
    })
    if (!(current instanceof Error) || current.cause === undefined) break
    current = current.cause
  }
  return chain.reverse()
}

export function buildEvent(input: {
  readonly thrown: unknown
  readonly mechanism: Mechanism
  readonly handled: boolean
  readonly component: string
  readonly version: string
  readonly timestampMs: number
  readonly eventId?: string
  readonly root?: string
}): Event {
  return {
    event_id: input.eventId ?? randomUUID().replaceAll("-", ""),
    timestamp: input.timestampMs / 1000,
    platform: "node",
    level: input.handled ? "error" : "fatal",
    logger: input.component,
    server_name: os.hostname(),
    release: `opencode@${input.version}`,
    environment: "production",
    tags: { component: input.component, mechanism: input.mechanism },
    exception: { values: exceptionChain(input.thrown, input.mechanism, input.handled, input.root) },
    contexts: { runtime: { name: "bun", version: typeof Bun === "undefined" ? process.version : Bun.version } },
  }
}

/** `scheme://key@host[/path]/projectId` -> the envelope endpoint and the key that authorises it. */
export function parseDsn(value: string) {
  const url = URL.parse(value)
  if (!url || (url.protocol !== "https:" && url.protocol !== "http:")) return undefined
  const segments = url.pathname.split("/").filter((segment) => segment !== "")
  const project = segments.pop()
  if (url.username === "" || project === undefined || !/^\d+$/u.test(project)) return undefined
  const prefix = segments.length > 0 ? `/${segments.join("/")}` : ""
  return { envelopeUrl: `${url.protocol}//${url.host}${prefix}/api/${project}/envelope/`, publicKey: url.username }
}

export function buildEnvelope(event: Event, sentAt: string) {
  const payload = JSON.stringify(event)
  const item = { type: "event", content_type: "application/json", length: Buffer.byteLength(payload) }
  return `${JSON.stringify({ event_id: event.event_id, sent_at: sentAt })}\n${JSON.stringify(item)}\n${payload}\n`
}

// ---------------------------------------------------------------------------- spool and delivery

function list(dir: string) {
  try {
    return fs.readdirSync(dir)
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return []
    throw error
  }
}

/** One 0600 file per event in a 0700 directory; false when the queue is full. Synchronous by design. */
export function spool(record: SpoolRecord, dir: string) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (list(dir).length >= MAX_SPOOLED) return false
  const name = `${Date.now().toString(36).padStart(9, "0")}-${record.event.event_id}.json`
  const temporary = path.join(dir, `.${name}.tmp`)
  fs.writeFileSync(temporary, `${JSON.stringify(record)}\n`, { mode: 0o600 })
  fs.renameSync(temporary, path.join(dir, name))
  return true
}

export function outcome(status: number): "delivered" | "rejected" | "retry" {
  if (status >= 200 && status < 300) return "delivered"
  if (status >= 400 && status < 500 && status !== 429) return "rejected"
  return "retry"
}

const fetchPoster: Poster = async (url, init) =>
  (await fetch(url, { method: "POST", headers: init.headers, body: init.body, signal: AbortSignal.timeout(10_000) })).status

function readRecord(file: string): SpoolRecord | undefined {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"))
    if (typeof parsed !== "object" || parsed === null) return undefined
    const record = parsed as Record<string, unknown>
    if (record.schema !== 1 || typeof record.dsn !== "string" || typeof record.event !== "object" || record.event === null)
      return undefined
    return record as SpoolRecord
  } catch {
    // A torn file is unreadable forever; the caller drops it.
    return undefined
  }
}

/**
 * Deliver every spooled event, oldest first. A 2xx is delivered; a 4xx other
 * than 429 will never be accepted and is dropped; anything else (refused,
 * timed out, 5xx, 429) puts the event back and ends the pass, so a collector
 * that is down is not hammered with the backlog.
 */
export async function flush(dir: string, post: Poster = fetchPoster): Promise<FlushSummary> {
  const now = Date.now()
  for (const name of list(dir)) {
    const file = path.join(dir, name)
    const mtime = fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs
    if (mtime === undefined) continue
    if (now - mtime > MAX_SPOOL_AGE_MS) fs.rmSync(file, { force: true })
    else if (name.includes(CLAIM) && now - mtime > STALE_CLAIM_MS) fs.renameSync(file, file.slice(0, file.lastIndexOf(CLAIM)))
  }
  const names = list(dir).filter((name) => name.endsWith(".json") && !name.startsWith(".")).sort()
  let delivered = 0
  let rejected = 0
  for (const [index, name] of names.entries()) {
    const claimed = path.join(dir, `${name}${CLAIM}${process.pid}`)
    try {
      fs.renameSync(path.join(dir, name), claimed)
    } catch {
      // Another flush claimed it first, which is the point of renaming.
      continue
    }
    const record = readRecord(claimed)
    const target = record && parseDsn(record.dsn)
    if (!record || !target) {
      fs.rmSync(claimed, { force: true })
      rejected++
      continue
    }
    const result = await post(target.envelopeUrl, {
      headers: {
        "content-type": "application/x-sentry-envelope",
        "x-sentry-auth": `Sentry sentry_version=7, sentry_client=${CLIENT}, sentry_key=${target.publicKey}`,
      },
      body: buildEnvelope(record.event, new Date().toISOString()),
    }).then(outcome, () => "retry" as const)
    if (result === "retry") {
      fs.renameSync(claimed, path.join(dir, name))
      return { delivered, rejected, retained: names.length - index }
    }
    fs.rmSync(claimed, { force: true })
    if (result === "delivered") delivered++
    else rejected++
  }
  return { delivered, rejected, retained: 0 }
}

// ---------------------------------------------------------------------------- process hooks

function shared(): Shared {
  const slot = globalThis as { [SHARED]?: Shared }
  return (slot[SHARED] ??= { rethrowing: new Set(), reported: new WeakSet() })
}

function state(): State | undefined {
  return (globalThis as { [STATE]?: State })[STATE]
}

function flushSoon(current: State) {
  if (current.flushing) return
  current.flushing = true
  setTimeout(() => {
    flush(current.dir, current.post)
      .catch(() => undefined)
      .finally(() => {
        current.flushing = false
      })
  }, 0).unref?.()
}

/** Record one error for delivery; false when reporting is off, rate-limited or the spool is full. Never throws. */
export function capture(thrown: unknown, mechanism: Mechanism, handled: boolean) {
  try {
    const current = state()
    if (!current) return false
    // Another reporter in the process (Vibeterm's plugin reporter) may have reported this very value already.
    const known = shared().reported
    if (typeof thrown === "object" && thrown !== null) {
      if (known.has(thrown)) return false
      known.add(thrown)
    }
    const now = Date.now()
    if (now - current.windowStart >= 60_000) {
      current.windowStart = now
      current.windowCount = 0
    }
    if (++current.windowCount > MAX_EVENTS_PER_MINUTE) return false
    const event = buildEvent({ thrown, mechanism, handled, component: current.component, version: current.version, timestampMs: now })
    if (!spool({ schema: 1, dsn: current.dsn, event }, current.dir)) return false
    if (handled) flushSoon(current)
    return true
  } catch {
    // Reporting must never replace the error it reports.
    return false
  }
}

/** Install once per thread; returns whether reporting is on. Never throws. */
export function install(options: Options) {
  try {
    if (state()) return true
    const target = dsn(options.env)
    if (!target) return false
    const current: State = {
      component: options.component,
      version: options.version,
      dsn: target,
      dir: options.spoolDir ?? defaultSpoolDir(),
      post: options.post ?? fetchPoster,
      windowStart: 0,
      windowCount: 0,
      flushing: false,
    }
    ;(globalThis as { [STATE]?: State })[STATE] = current
    if (options.listen !== false) {
      const { rethrowing } = shared()
      process.on("uncaughtExceptionMonitor", (error, origin) => {
        if (rethrowing.has(error)) return
        // The monitor only observes: an uncaughtException listener (serve has one) means the process survives it.
        const survives = origin !== "unhandledRejection" && process.listenerCount("uncaughtException") > 0
        capture(error, origin === "unhandledRejection" ? "onunhandledrejection" : "onuncaughtexception", survives)
      })
      const onRejection = Object.assign(
        (reason: unknown) => {
          const listeners = process.listeners("unhandledRejection")
          const reporters = listeners.filter((listener) => REPORTER_LISTENER in listener)
          // Rethrown once, by the first reporter, and only when nobody else handles rejections.
          const crash = reporters.length === listeners.length && reporters[0] === onRejection
          capture(reason, "onunhandledrejection", !(reporters.length === listeners.length))
          if (!crash) return
          rethrowing.add(reason)
          throw reason
        },
        { [REPORTER_LISTENER]: true },
      )
      process.on("unhandledRejection", onRejection)
    }
    // Deliver what an earlier process left behind: one that died, or one whose collector was down.
    setTimeout(() => flushSoon(current), 5_000).unref?.()
    return true
  } catch {
    // opencode must still start when the reporter cannot install.
    return false
  }
}

export * as ErrorReport from "./error-report"
