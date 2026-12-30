export * as ShellJobRecord from "./job-record"

import { Flock } from "@opencode-ai/core/util/flock"
import { Global } from "@opencode-ai/core/global"
import { ProcessIdentity } from "@opencode-ai/core/util/process-identity"
import { ShellBackgroundEvent } from "@opencode-ai/schema/shell-background-event"
import { Effect, Option, Schema } from "effect"
import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { chmodSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { errorMessage } from "@/util/error"

/*
 * What is kept on disk about a bash command that may outlive the opencode that started it, one directory per command.
 * Whether it may is decided once, at its start: `bash_background.keep_on_restart` is set, and the shell answers with a
 * handle. Any other command has no record here, and nothing in this directory knows of it.
 *
 *   job.json     written here only: whose command it is, who follows it now, and whether it stays or has to stop.
 *   handle.json  written by the configured shell right before the command starts: how to follow or stop it later.
 *                Without it the command ends with its opencode, or never started.
 *   result.json  written by the configured shell: how the command really ended, once nothing of it runs.
 *   notice.json  written by the plugin that tells the session, once the news cannot get lost any more.
 *
 * The database is copied to other machines and a command is not, so none of this is in the session.
 * A process changes only the records it owns, each change one synchronous read and atomic replace.
 */

/**
 * The version of these files. A shell that speaks another one takes no part, and the command ends with its opencode.
 */
const PROTOCOL = 3

/** Names the directory to the configured shell. */
export const DIR_ENV = "OPENCODE_SHELL_JOB_DIR"

const Ended = Schema.Struct({
  status: ShellBackgroundEvent.Exited.data.fields.status,
  reportedBy: Schema.optional(Schema.Literal("background_cancel")),
  turnStopped: Schema.optional(Schema.Boolean),
  exitCode: Schema.optional(Schema.Int),
  neverStarted: Schema.optional(Schema.Literal(true)),
  durationMs: Schema.Number,
  endedAt: Schema.Number,
})

const Info = Schema.Struct({
  version: Schema.Literal(PROTOCOL),
  id: Schema.String,
  sessionID: Schema.String,
  messageID: Schema.String,
  callID: Schema.String,
  command: Schema.String,
  /** The instance the command belongs to, whose plugins hear about it. */
  directory: Schema.String,
  /** "stopping" is stored before the stop is sent, so whoever finds it after a crash finishes the stop. */
  state: Schema.Literals(["foreground", "background", "stopping", "ended"]),
  stopReason: Schema.optional(Schema.Literals(["cancelled", "timeout"])),
  startedAt: Schema.Number,
  timeoutMs: Schema.NullOr(Schema.Number),
  reason: Schema.optional(ShellBackgroundEvent.Started.data.fields.reason),
  /** What became of the turn it moved in by itself, once a person stopped that or the session's next one began. */
  turn: Schema.optional(Schema.Literals(["stopped", "past"])),
  wake: Schema.optional(ShellBackgroundEvent.Wake),
  outputPath: Schema.String,
  notify: Schema.Array(Schema.String),
  /** The last batch of matching lines announced, and how much of the output it covered. */
  lines: Schema.Struct({ sequence: Schema.Number, bytes: Schema.Number }),
  machine: Schema.String,
  /** The process that follows the command; null once it let go. */
  owner: Schema.NullOr(Schema.Struct({ pid: Schema.Number, start: Schema.String })),
  ended: Schema.optional(Ended),
})
export type Info = typeof Info.Type

const Handle = Schema.Struct({
  version: Schema.Literal(PROTOCOL),
  attach: Schema.NonEmptyArray(Schema.String),
  stop: Schema.NonEmptyArray(Schema.String),
})

const Result = Schema.Struct({
  version: Schema.Literal(PROTOCOL),
  kind: Schema.Literals(["exit", "lost"]),
  exitCode: Schema.optional(Schema.Int),
  signal: Schema.optional(Schema.Int),
  endedAt: Schema.Number,
  /** The command still ran when it was stopped; without it the command had ended by itself. */
  stopped: Schema.optional(Schema.Boolean),
  stopReason: Schema.optional(Schema.Literal("timeout")),
  /** What was to become the command ended first. */
  neverStarted: Schema.optional(Schema.Literal(true)),
})
export type Result = typeof Result.Type

const Notice = Schema.Struct({ version: Schema.Literal(PROTOCOL), outcome: Schema.Literals(["accepted", "undeliverable"]) })

const decodeInfo = Schema.decodeUnknownOption(Schema.fromJsonString(Info))
const decodeHandle = Schema.decodeUnknownOption(Schema.fromJsonString(Handle))
const decodeResult = Schema.decodeUnknownOption(Schema.fromJsonString(Result))
const decodeNotice = Schema.decodeUnknownOption(Schema.fromJsonString(Notice))

const root = () => path.join(Global.Path.data, "shell-jobs")
const machine = () => process.env.VIBETERM_MACHINE_ID || os.hostname()

let self: Info["owner"] | undefined
function me(): Info["owner"] {
  const start = self === undefined ? ProcessIdentity.of(process.pid) : undefined
  self ??= start === undefined ? null : { pid: process.pid, start }
  return self
}

function text(file: string) {
  try {
    return readFileSync(file, "utf8")
  } catch (error) {
    if (error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR")) return
    throw error
  }
}

export type Record = ReturnType<typeof open>

export function open(id: string) {
  const dir = path.join(root(), id)
  const file = path.join(dir, "job.json")
  const read = () => Option.getOrUndefined(decodeInfo(text(file)))
  const write = (info: Info) => {
    const partial = `${file}.${randomUUID()}`
    writeFileSync(partial, JSON.stringify(info), { mode: 0o600, flag: "wx" })
    renameSync(partial, file)
    return info
  }
  return {
    id,
    dir,
    read,
    write,
    /** Changes what is stored; undefined, changing nothing, once the record is gone. */
    update(change: Partial<Info>) {
      const info = read()
      return info && write({ ...info, ...change })
    },
    handle: () => Option.getOrUndefined(decodeHandle(text(path.join(dir, "handle.json")))),
    result: () => Option.getOrUndefined(decodeResult(text(path.join(dir, "result.json")))),
    /** Whether its session has the news of its end, or can never have it. */
    told: () => Option.isSome(decodeNotice(text(path.join(dir, "notice.json")))),
    /** Whether the command goes on when this process ends. */
    survives() {
      return read()?.state === "background" && this.handle() !== undefined
    },
    /** Whether the command has to stop and may still run. */
    pendingStop() {
      return read()?.state === "stopping" && this.handle() !== undefined && this.result() === undefined
    },
    /** To be stored before the command is stopped: whoever is told to end while it says "background" leaves it running. */
    stopping(reason: NonNullable<Info["stopReason"]>) {
      const info = read()
      if (info && info.state !== "ended" && info.state !== "stopping") write({ ...info, state: "stopping", stopReason: reason })
    },
    remove: () => rmSync(dir, { recursive: true, force: true }),
  }
}

export function create(
  info: Pick<Info, "id" | "sessionID" | "messageID" | "callID" | "command" | "directory" | "startedAt" | "timeoutMs" | "notify">,
) {
  const record = open(info.id)
  mkdirSync(record.dir, { recursive: true, mode: 0o700 })
  // An existing root keeps the mode it was made with; the records hold command lines.
  chmodSync(root(), 0o700)
  record.write({
    ...info,
    version: PROTOCOL,
    state: "foreground",
    outputPath: "",
    lines: { sequence: 0, bytes: 0 },
    machine: machine(),
    owner: me(),
  })
  return record
}

/**
 * Differs once a record came or went, or got its handle: a cheap look for whoever waits for one another process makes.
 * Undefined while it cannot be read, so whoever looks goes on looking.
 */
export function changedAt() {
  try {
    return statSync(root(), { throwIfNoEntry: false })?.mtimeMs
  } catch (error) {
    if (error instanceof Error && "code" in error) return
    throw error
  }
}

/** What cannot be read is logged and counts as absent: no prompt, archive, deletion or cleanup may fail over it. */
const readable = <A>(file: string, read: () => A) =>
  Effect.try({ try: read, catch: (error) => error }).pipe(
    Effect.catch((error) =>
      error instanceof Error && "code" in error && error.code === "ENOENT"
        ? Effect.succeed(undefined)
        : Effect.logWarning("what is kept about background commands could not be read", { file, error }).pipe(Effect.as(undefined)),
    ),
  )

/** What is stored about one command, if anything is and it can be read. */
export const find = (id: string) => Effect.suspend(() => readable(path.join(root(), id), open(id).read))

/** Everything stored about commands, without what cannot be read. Without a handle a command ends with its opencode. */
export const all = Effect.suspend(() => readable(root(), () => readdirSync(root()))).pipe(
  Effect.flatMap((ids = []) =>
    Effect.forEach(ids, (id) => {
      const record = open(id)
      return readable(record.dir, () => {
        const info = record.read()
        return info ? [{ record, info, kept: record.handle() !== undefined }] : []
      })
    }),
  ),
  Effect.map((found) => found.flatMap((entry) => entry ?? [])),
)

/** The commands that may outlive their opencode. */
export const list = all.pipe(Effect.map((found) => found.filter(({ kept }) => kept)))

/** How long a shell may still write a command's handle, and start it, after the opencode that asked for it is gone. */
const TAKE_OVER_MS = 60_000

/**
 * Whether a background command is gone because its opencode ended before the shell had taken it over: "unclear" while the
 * shell may still be at it.
 */
export function neverKept(record: Record, info: Info): "no" | "unclear" | "yes" {
  if (record.handle() || (info.state !== "background" && info.state !== "stopping")) return "no"
  return Date.now() - info.startedAt < TAKE_OVER_MS ? "unclear" : "yes"
}

/** Stores that such a command is gone, for the next opencode of its session to tell. */
export function lose(record: Record) {
  const info = record.read()
  if (!info) return
  const endedAt = Date.now()
  const status = info.state === "stopping" ? (info.stopReason ?? "cancelled") : "lost"
  record.write({
    ...info,
    state: "ended",
    owner: null,
    ended: {
      status,
      ...(info.turn === "stopped" && { turnStopped: true }),
      durationMs: endedAt - info.startedAt,
      endedAt,
    },
  })
}

/** Which of these commands may still run, also one whose shell may be about to start it. */
export const running = (ids: ReadonlySet<string>) =>
  all.pipe(
    Effect.flatMap(
      Effect.filter(({ record, info, kept }) =>
        ids.has(info.id) && info.machine === machine() && (info.state === "background" || info.state === "stopping")
          ? readable(record.dir, () => (kept ? record.result() === undefined : neverKept(record, info) === "unclear")).pipe(
              Effect.map((open) => open !== false),
            )
          : Effect.succeed(false),
      ),
    ),
    Effect.map((found) => found.map(({ info }) => info)),
  )

export function follower(info: Info): "self" | "other" | "none" {
  if (!info.owner) return "none"
  if (info.owner.pid === process.pid && info.owner.start === me()?.start) return "self"
  return ProcessIdentity.of(info.owner.pid) === info.owner.start ? "other" : "none"
}

/** Makes this process the one that follows the command, if nobody does. Two that try at once cannot both succeed. */
export const claim = (record: Record) =>
  Flock.withLock(`shell-job:${record.id}`, async () => {
    const info = record.read()
    if (!info || info.machine !== machine() || follower(info) !== "none") return
    return record.write({ ...info, owner: me() })
  })

/** How a command ended, by what its shell found: a stop counts only when it hit a command that still ran. */
export function ending(info: Info, result: Result) {
  const code = result.exitCode ?? (result.signal === undefined ? undefined : 128 + result.signal)
  if (result.stopped || (result.kind === "lost" && info.state === "stopping"))
    return { status: info.stopReason ?? result.stopReason ?? ("cancelled" as const) }
  if (code === undefined) return { status: "lost" as const, ...(result.neverStarted ? { neverStarted: true as const } : {}) }
  return { status: code === 0 ? ("completed" as const) : ("failed" as const), exitCode: code }
}

/** How long a stop may take: the shell gives a command time to end by itself first. */
export const STOP_MS = 15_000

/** Asks the shell to end a command, in a process that goes on without this one. */
function stop(record: Record, handle: typeof Handle.Type) {
  const [command, ...args] = handle.stop
  const child = spawn(command, args, { cwd: os.homedir(), detached: true, stdio: "ignore" })
  // The record still says "stopping", so whoever looks at it next ends the command.
  child.on("error", (error) => process.emitWarning(`could not stop background command ${record.id}: ${error.message}`))
  child.unref()
  return child
}

/**
 * Finishes a stop that nothing confirms: the shell that followed the command can end before it passes the stop on, right
 * after its start for one. The stop may fail too; only a result says that nothing of the command runs.
 */
export async function finishStop(record: Record) {
  if (record.pendingStop()) await end(record)
}

/** Ends a command, or gives up after a while; `result` tells which. */
export async function end(record: Record) {
  const handle = record.handle()
  if (!handle) return
  const child = stop(record, handle)
  await new Promise<void>((resolve) => {
    const limit = setTimeout(resolve, STOP_MS)
    const done = () => {
      clearTimeout(limit)
      resolve()
    }
    child.once("exit", done).once("error", done)
  })
}

/**
 * Stops a background command of the session by its ID, for one this process does not follow yet, or could not stop before.
 * Undefined for any other ID; `ended` once its shell says so.
 */
export const stopByID = Effect.fnUntraced(function* (sessionID: string, id: string, waitMs: number) {
  // The ID comes from a request, and names a directory here.
  if (path.basename(id) !== id) return
  const info = yield* find(id)
  const record = open(id)
  if (!info || info.sessionID !== sessionID || info.machine !== machine() || info.state === "foreground") return
  if (info.state !== "ended" && record.handle() && !record.result()) {
    keepQuiet(id)
    record.stopping("cancelled")
    yield* Effect.promise(() => end(record)).pipe(Effect.timeoutOption(waitMs))
  }
  return { command: info.command, ended: info.state === "ended" || record.result() !== undefined }
})

/**
 * Ends what cancelling this process's own jobs leaves of these sessions' background commands, for a session that goes
 * away: those it does not follow, and one it claimed but has not registered yet. Nothing waits for a command that takes
 * its time to stop.
 */
export const stopRemaining = Effect.fnUntraced(function* (sessionIDs: ReadonlySet<string>) {
  for (const { record, info } of yield* list) {
    if (!sessionIDs.has(info.sessionID) || info.machine !== machine()) continue
    if (info.state !== "background" && (info.state !== "stopping" || follower(info) === "self")) continue
    const handle = record.handle()
    if (!handle) continue
    record.stopping("cancelled")
    stop(record, handle)
  }
})

/**
 * Chooses what the result of a background command that may outlive its opencode does to its session. False for any other
 * command, when it ended already, or when another process follows it: only the follower may change a record.
 */
export function setWake(id: string, wake: ShellBackgroundEvent.Wake) {
  const record = open(id)
  const info = record.read()
  if (!info || info.state !== "background" || follower(info) !== "self") return false
  record.write({ ...info, wake })
  return true
}

/** Stores what became of the turn a command moved in. A stop or a new turn must not fail over it. */
export function setTurn(id: string, turn: NonNullable<Info["turn"]>) {
  try {
    const record = open(id)
    const info = record.read()
    if (info && info.state !== "ended" && info.turn !== turn && follower(info) === "self") record.write({ ...info, turn })
  } catch (error) {
    process.emitWarning(`could not store the turn of background command ${id}: ${errorMessage(error)}`)
  }
}

/** A person is about to stop the command, so its end starts no turn, unless they had chosen what it does. */
export function keepQuiet(id: string) {
  const record = open(id)
  const info = record.read()
  if (info?.state === "background" && info.wake === undefined) record.write({ ...info, wake: "queue" })
}

const waiting = new Set<(id: string) => void>()

/** Tells this process's sessions, now or in a while, that a command of theirs is followed by nobody, though it still runs. */
export function released(id: string, delayMs = 0) {
  if (delayMs > 0) return void setTimeout(released, delayMs, id).unref()
  for (const notify of waiting) notify(id)
}

/** How long after a stop that failed the next one is tried. */
const STOP_AGAIN_MS = 5_000

/** Leaves a command that could not be stopped to whoever looks at it next: this process soon, or a later one. */
export function stopLater(record: Record) {
  record.update({ owner: null })
  released(record.id, STOP_AGAIN_MS)
}

export function onReleased(notify: (id: string) => void) {
  waiting.add(notify)
  return () => {
    waiting.delete(notify)
  }
}
