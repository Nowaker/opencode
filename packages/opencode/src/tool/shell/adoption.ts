export * as ShellAdoption from "./adoption"

import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { ShellBackgroundEvent } from "@opencode-ai/schema/shell-background-event"
import { Cause, Context, Deferred, Effect, Exit, Fiber, Layer, Scope, Stream } from "effect"
import { ChildProcess } from "effect/unstable/process"
import { ChildProcessSpawner } from "effect/unstable/process/ChildProcessSpawner"
import { appendFileSync, closeSync, fstatSync, ftruncateSync, openSync, readSync } from "node:fs"
import { homedir } from "node:os"
import { BackgroundJob } from "@/background/job"
import { Config } from "@/config/config"
import { InstanceRef } from "@/effect/instance-ref"
import { InstanceState } from "@/effect/instance-state"
import { EventV2Bridge } from "@/event-v2-bridge"
import { OwnerQuiescence } from "@/owner/quiescence"
import { Session } from "@/session/session"
import { SessionID } from "@/session/schema"
import { ToolBackground } from "../background"
import { ShellBackgroundOutput } from "./background-output"
import { FOREGROUND_TERM_GRACE_MS } from "./foreground"
import { ShellID } from "./id"
import { ShellJobEnd } from "./job-end"
import { ShellJobRecord } from "./job-record"

/**
 * How often a command that another live process follows is looked at again: it may let go, or die. As often, a tab looks
 * whether another process has started one for its session.
 */
const LOOK_MS = 10_000
/** How often a follower that ended without a result is started again at once, and how long that takes after it. */
const MAX_FOLLOWS = 5
const FOLLOW_AGAIN_MS = 60_000
/** How long a follower may take to hand on the rest of the output of a command that was stopped. */
const DRAIN_MS = 5_000
/** How much of the missed output is searched for matching lines at a time. */
const CHUNK_BYTES = 256 * 1024

export interface Interface {
  /**
   * Follows again, in this instance, the background commands of a session and its subagents that nobody follows any
   * more. For the process that opened the session: a command has one follower, and its session hears of it once.
   */
  readonly open: (sessionID: SessionID) => Effect.Effect<void>
  /** The directories of the instances those commands belong to. */
  readonly directories: (sessionID: SessionID) => Effect.Effect<string[]>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/ShellAdoption") {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const background = yield* BackgroundJob.Service
    const config = yield* Config.Service
    const events = yield* EventV2Bridge.Service
    const spawner = yield* ChildProcessSpawner
    const follows = new Map<string, number>()

    const state = yield* InstanceState.make(() =>
      Effect.gen(function* () {
        return { scope: yield* Scope.Scope, open: new Set<SessionID>() }
      }),
    )

    const within = Effect.fnUntraced(function* (id: string, ancestor: SessionID) {
      const seen = new Set<string>()
      let current: string | undefined = id
      while (current && current !== ancestor && !seen.has(current)) {
        seen.add(current)
        const session: Session.Info | undefined = yield* sessions
          .get(SessionID.make(current))
          .pipe(Effect.catch(() => Effect.succeed(undefined)))
        current = session?.parentID
      }
      return current === ancestor
    })

    const recordsOf = (sessionID: SessionID) =>
      ShellJobRecord.all.pipe(
        Effect.map((found) => found.filter(({ info, kept }) => kept || info.state !== "foreground")),
        Effect.flatMap(Effect.filter(({ info }) => within(info.sessionID, sessionID))),
      )

    const directories = Effect.fn("ShellAdoption.directories")(function* (sessionID: SessionID) {
      return [...new Set((yield* recordsOf(sessionID)).map(({ info }) => info.directory))]
    })

    const follow = Effect.fnUntraced(function* (record: ShellJobRecord.Record, info: ShellJobRecord.Info) {
      if (info.state === "ended") return record.told() ? record.remove() : yield* ShellJobEnd.announce(events, record)
      if (ShellJobRecord.neverKept(record, info) === "yes") {
        ShellJobRecord.lose(record)
        return yield* ShellJobEnd.announce(events, record)
      }
      const handle = record.handle()
      if (!handle) return
      const sessionID = SessionID.make(info.sessionID)
      const observation = info.notify.length
        ? yield* ShellBackgroundOutput.prepare({ command: info.command, run_in_background: true, notify: [...info.notify] }).pipe(Effect.orDie)
        : undefined
      const observed = observation && ShellBackgroundOutput.observe(observation, info.lines.sequence)
      let capped = false
      let running = true

      const run = Effect.scoped(
        Effect.gen(function* () {
          const written = settledLength(info.outputPath)
          let bytes = written
          // Lines that were written but not announced yet when the last follower ended.
          if (observed) for (const text of textBetween(info.outputPath, info.lines.bytes, written)) observed.append(text)
          if (info.state === "background" && !record.result()) {
            yield* events.publish(ShellBackgroundEvent.Started, {
              sessionID,
              messageID: info.messageID,
              callID: info.callID,
              id: info.id,
              command: info.command,
              outputPath: info.outputPath,
              reason: info.reason ?? "requested",
              timeoutMs: info.timeoutMs,
              cancelToolReceipt: 1,
              startedAt: info.startedAt,
              ...(info.wake ? { wake: info.wake } : {}),
            })
            yield* events.publish(ShellBackgroundEvent.Kept, { sessionID, id: info.id })
          }
          const [command, ...args] = handle.attach
          const shell = yield* spawner.spawn(
            ChildProcess.make(command, [...args, "--skip", String(written)], {
              // The command's own folder can be gone by now, and nothing can be started from there then.
              cwd: homedir(),
              env: { ...process.env },
              stdin: "ignore",
              detached: true,
            }),
          )
          const kill = Effect.suspend(() => shell.kill({ forceKillAfter: FOREGROUND_TERM_GRACE_MS }))
          return yield* Effect.gen(function* () {
            const reader = yield* Stream.runForEach(Stream.decodeText(shell.stdout), (chunk) =>
              Effect.sync(() => {
                appendFileSync(info.outputPath, chunk)
                bytes += Buffer.byteLength(chunk)
                observed?.append(chunk)
              }),
            ).pipe(Effect.forkScoped)
            if (observed)
              yield* observed
                .drain((batch) =>
                  Effect.sync(() => record.update({ lines: { sequence: batch.sequence, bytes } })).pipe(
                    Effect.andThen(
                      events.publish(ShellBackgroundEvent.Lines, { sessionID, id: info.id, outputPath: info.outputPath, ...batch }),
                    ),
                    Effect.asVoid,
                    Effect.catchCause((cause) => Effect.logError("shell background lines event failed", { id: info.id, cause })),
                  ),
                )
                .pipe(Effect.forkScoped)
            const limit =
              info.timeoutMs === null || info.state === "stopping" || record.result()
                ? Effect.never
                : Effect.sleep(Math.max(0, info.startedAt + info.timeoutMs - Date.now())).pipe(Effect.as("limit" as const))
            // Waiting for it is no work that would be lost with this process, so it can be sealed meanwhile.
            const over = Effect.raceFirst(shell.exitCode.pipe(Effect.as("exit" as const)), limit)
            const ended = yield* record.survives() ? OwnerQuiescence.park(info.id, over) : over
            if (ended === "limit") {
              capped = true
              record.stopping("timeout")
              // Beside the follower, which still hands on what the command wrote, also when it had ended in time.
              yield* Effect.promise(() => ShellJobRecord.finishStop(record))
              if (!record.pendingStop()) yield* shell.exitCode.pipe(Effect.timeoutOption(DRAIN_MS), Effect.ignore)
              yield* kill
            }
            running = false
            yield* Fiber.join(reader)
            return ""
          }).pipe(Effect.onInterrupt(() => kill.pipe(Effect.ignore)))
        }),
      )

      const settle = (exit: Exit.Exit<string, unknown>) =>
        Effect.gen(function* () {
          if (Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause))
            yield* Effect.logError("shell background command could not be followed", { id: info.id, cause: exit.cause })
          yield* Effect.promise(() => ShellJobRecord.finishStop(record))
          if (record.pendingStop()) {
            ToolBackground.noteReleased(info.id)
            return ShellJobRecord.stopLater(record)
          }
          const current = record.read()
          const result = record.result()
          if (!current) return void ToolBackground.noteEnded(info.id)
          const interrupted = Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)
          if (!result || (interrupted && record.survives())) {
            // It runs on without this process, which ends or lost sight of it. Only its shell can say that it is gone. Or it
            // ended while this process was sealed to end too: the next one has the result, and tells it with its lines.
            ToolBackground.noteReleased(info.id)
            record.update({ owner: null })
            if (!interrupted) {
              const tries = (follows.get(info.id) ?? 0) + 1
              follows.set(info.id, tries)
              ShellJobRecord.released(info.id, tries < MAX_FOLLOWS ? 0 : FOLLOW_AGAIN_MS)
            }
            return
          }
          follows.delete(info.id)
          const end = ShellJobRecord.ending(current, result)
          const job = yield* background.get(info.id)
          const takenBack = ToolBackground.takenBack(info.id)
          const turnStopped = ToolBackground.noteEnded(info.id)
          const told = end.status === "cancelled" && ((yield* takenBack) || job?.cancelReportedBy === "background_cancel")
          record.update({
            state: "ended",
            ended: {
              ...end,
              ...(told ? { reportedBy: "background_cancel" as const } : {}),
              ...(turnStopped && { turnStopped: true }),
              durationMs: result.endedAt - info.startedAt,
              endedAt: result.endedAt,
            },
          })
          yield* ShellJobEnd.announce(events, record, observed?.finish())
        }).pipe(
          Effect.catchCause((cause) => Effect.logError("shell background exit event failed", { id: info.id, cause })),
        )

      const instance = yield* InstanceState.context
      ToolBackground.noteFollowed(info)
      yield* background
        .start({
          id: info.id,
          type: ShellID.ToolID,
          title: info.command,
          metadata: {
            parentSessionId: info.sessionID,
            messageID: info.messageID,
            callID: info.callID,
            command: info.command,
            background: true,
            recorded: true,
          },
          canReportCancellation: Effect.sync(() => running && !capped),
          onCancel: Effect.sync(() => record.stopping("cancelled")),
          run: OwnerQuiescence.shellJob(run.pipe(Effect.onExit(settle), Effect.provideService(InstanceRef, instance))),
        })
        .pipe(OwnerQuiescence.subject(info.id))
    })

    /** Ends a foreground command whose call ended with its opencode, so nothing waits for it. */
    const abandon = (record: ShellJobRecord.Record) =>
      Effect.gen(function* () {
        if (record.handle() && !record.result()) yield* Effect.promise(() => ShellJobRecord.end(record))
        if (record.handle() && !record.result()) return ShellJobRecord.stopLater(record)
        record.remove()
      })

    /** Takes every command nobody follows; true when another process still follows one. */
    const sweep = Effect.fnUntraced(function* (sessionID: SessionID) {
      const directory = yield* InstanceState.directory
      let others = false
      for (const { record, info } of yield* recordsOf(sessionID)) {
        if (info.directory !== directory) continue
        const follower = ShellJobRecord.follower(info)
        if (follower === "other") others = true
        if (follower !== "none") continue
        if (ShellJobRecord.neverKept(record, info) === "unclear") {
          others = true
          continue
        }
        if (info.state === "foreground") {
          if (yield* Effect.promise(() => ShellJobRecord.claim(record)))
            yield* abandon(record).pipe(Effect.forkIn((yield* InstanceState.get(state)).scope))
          continue
        }
        // Only a session at home elsewhere is left alone; any other failure is logged, and the sweep tried again.
        const home = yield* sessions.requireExecutionHome(SessionID.make(info.sessionID)).pipe(
          Effect.as(true),
          Effect.catch(() => Effect.succeed(false)),
        )
        if (!home) continue
        const claimed = yield* Effect.promise(() => ShellJobRecord.claim(record))
        if (claimed) yield* follow(record, claimed)
        else others = true
      }
      return others
    })

    const open = Effect.fn("ShellAdoption.open")(function* (sessionID: SessionID) {
      const data = yield* InstanceState.get(state)
      if (data.open.has(sessionID)) return
      const cfg = yield* config.get()
      const keeps = cfg.bash_background?.keep_on_restart === true
      // Switched off, only what was started before that is still followed.
      if (!keeps && (yield* ShellJobRecord.all).length === 0) return
      data.open.add(sessionID)
      yield* Effect.gen(function* () {
        let released = Deferred.makeUnsafe<void>()
        yield* Effect.acquireRelease(
          Effect.sync(() => ShellJobRecord.onReleased(() => Deferred.doneUnsafe(released, Effect.void))),
          (off) => Effect.sync(off),
        )
        while (true) {
          const seen = ShellJobRecord.changedAt()
          const others = yield* sweep(sessionID).pipe(
            Effect.catchCause((cause) =>
              Effect.logError("background commands could not be followed again", { sessionID, cause }).pipe(Effect.as(true)),
            ),
          )
          const again = Deferred.await(released).pipe(Effect.andThen(Effect.sleep("1 second")))
          const changed = Effect.sleep(LOOK_MS).pipe(
            Effect.repeat({ until: () => others || ShellJobRecord.changedAt() !== seen }),
            Effect.asVoid,
          )
          yield* others || keeps ? Effect.raceFirst(again, changed) : again
          released = Deferred.makeUnsafe<void>()
        }
      }).pipe(Effect.scoped, Effect.forkIn(data.scope))
    })

    return Service.of({ open, directories })
  }),
)

/** The text a file holds from one byte to another, in pieces. */
function* textBetween(file: string, from: number, to: number) {
  const decoder = new TextDecoder()
  const buffer = Buffer.alloc(Math.max(0, Math.min(CHUNK_BYTES, to - from)))
  if (buffer.length === 0) return
  const fd = openSync(file, "r")
  try {
    for (let at = from; at < to; ) {
      const read = readSync(fd, buffer, 0, Math.min(buffer.length, to - at), at)
      if (read === 0) return
      at += read
      yield decoder.decode(buffer.subarray(0, read), { stream: true })
    }
  } finally {
    closeSync(fd)
  }
}

/** The file's length without a character its last writer did not finish, which the next one writes whole. */
function settledLength(file: string) {
  const fd = openSync(file, "a+")
  try {
    const size = fstatSync(fd).size
    const end = Buffer.alloc(Math.min(size, 4))
    readSync(fd, end, 0, end.length, size - end.length)
    const start = end.findLastIndex((byte) => (byte & 0xc0) !== 0x80)
    if (start < 0) return size
    const lead = end[start]!
    const length = lead < 0x80 ? 1 : lead < 0xe0 ? 2 : lead < 0xf0 ? 3 : 4
    if (end.length - start >= length) return size
    ftruncateSync(fd, size - (end.length - start))
    return size - (end.length - start)
  } finally {
    closeSync(fd)
  }
}

export const node = LayerNode.make({
  service: Service,
  layer,
  deps: [Session.node, BackgroundJob.node, Config.node, EventV2Bridge.node, CrossSpawnSpawner.node],
})
