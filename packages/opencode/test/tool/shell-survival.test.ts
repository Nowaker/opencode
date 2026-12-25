import { describe, expect } from "bun:test"
import { Database } from "@opencode-ai/core/database/database"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { SessionTable } from "@opencode-ai/core/session/sql"
import { eq } from "drizzle-orm"
import { Effect, Fiber, Layer } from "effect"
import { chmodSync, existsSync, readFileSync, statSync } from "node:fs"
import path from "node:path"
import { BackgroundJob } from "@/background/job"
import { Config } from "@/config/config"
import { InstanceState } from "@/effect/instance-state"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { EventV2Bridge } from "@/event-v2-bridge"
import { InstanceStore } from "@/project/instance-store"
import { Session } from "@/session/session"
import { ShellAdoption } from "@/tool/shell/adoption"
import { ShellHandoff } from "@/tool/shell/handoff"
import { ShellJobRecord } from "@/tool/shell/job-record"
import { Truncate } from "@/tool/truncate"
import { Tool } from "@/tool/tool"
import { Agent } from "../../src/agent/agent"
import { Plugin } from "../../src/plugin"
import { MessageID, SessionID } from "../../src/session/schema"
import { ShellTool } from "../../src/tool/shell"
import { provideInstance, testInstanceStoreLayer, tmpdirScoped } from "../fixture/fixture"
import { awaitWithTimeout, pollWithTimeout, testEffectShared } from "../lib/effect"

const it = testEffectShared(
  Layer.mergeAll(
    LayerNode.compile(
      LayerNode.group([
        CrossSpawnSpawner.node,
        FSUtil.node,
        Plugin.node,
        Truncate.node,
        Config.node,
        Agent.node,
        RuntimeFlags.node,
        BackgroundJob.node,
        Database.node,
        EventV2Bridge.node,
        Session.node,
        SessionProjector.node,
        ShellAdoption.node,
      ]),
    ),
    testInstanceStoreLayer,
  ),
)

const SHELL = path.join(import.meta.dir, "fixtures", "following-shell.ts")
chmodSync(SHELL, 0o755)

type Seen = { type: string; data: Record<string, unknown> }

/** One project whose opencode can end and start again while its commands run on. */
const project = Effect.fnUntraced(function* (keep = true) {
  const dir = yield* tmpdirScoped({ config: { shell: SHELL, bash_background: { keep_on_restart: keep, timeout: 60_000 } } })
  const store = yield* InstanceStore.Service
  const records: ShellJobRecord.Record[] = []
  // Before the project's directory goes, also after a failure: these commands outlive their opencode on purpose.
  yield* Effect.addFinalizer(() =>
    store.disposeDirectory(dir, "exit").pipe(
      Effect.andThen(
        Effect.sync(() => {
          for (const record of records) {
            if (existsSync(path.join(record.dir, "code")) || !existsSync(path.join(record.dir, "pid"))) continue
            if (alive(pidOf(record))) process.kill(-pidOf(record), "SIGKILL")
          }
        }),
      ),
    ),
  )
  const adoption = yield* ShellAdoption.Service
  const events = yield* EventV2Bridge.Service
  const seen: Seen[] = []
  const off = yield* events.listen((event) =>
    Effect.sync(() => {
      if (event.type.startsWith("shell.background.")) seen.push({ type: event.type.slice(17), data: event.data as Record<string, unknown> })
    }),
  )
  yield* Effect.addFinalizer(() => off)
  const inside = <A, E, R>(work: Effect.Effect<A, E, R>) => work.pipe(provideInstance(dir))
  const session = yield* inside(Session.Service.use((sessions) => sessions.create({})))
  const start = Effect.fnUntraced(function* (command: string, args: { notify?: string[]; run_in_background?: boolean } = {}, sessionID = session.id) {
    const info = yield* ShellTool
    const tool = yield* info.init()
    const result = yield* tool.execute({ command, run_in_background: true, ...args }, {
      sessionID, messageID: MessageID.make("msg_test"), callID: "call_test", agent: "build", abort: AbortSignal.any([]), messages: [],
      metadata: () => Effect.void, ask: () => Effect.void,
    } satisfies Tool.Context)
    const id = String((result.metadata as { jobId?: string }).jobId)
    const record = ShellJobRecord.open(id)
    records.push(record)
    return { id, record, output: result.output, outputPath: String((result.metadata as { outputPath?: string }).outputPath) }
  })
  const wait = (type: string, id: string) =>
    pollWithTimeout(
      Effect.sync(() => seen.find((event) => event.type === type && event.data.id === id)?.data),
      `no ${type} event for ${id}`,
      "15 seconds",
    )
  return {
    dir, session, seen, wait,
    start: (...input: Parameters<typeof start>) => inside(start(...input)),
    inside,
    /** What a tab restart does to the server: every instance is disposed. */
    end: store.disposeDirectory(dir, "exit"),
    open: (sessionID = session.id) => inside(adoption.open(sessionID)),
    file: (name: string) => path.join(dir, name),
    touch: (name: string) => Effect.promise(() => Bun.write(path.join(dir, name), "")),
  }
})

/** Waits for a file of the project. Ends by itself without the project, and after about a minute at the latest. */
const until = (gate: string) =>
  `n=0; while [ ! -e ${gate} ] && [ -e "$PWD" ] && [ $((n+=1)) -lt 2000 ]; do sleep 0.03; done`
const forever = until("never")
const pidOf = (record: ShellJobRecord.Record) => Number(readFileSync(path.join(record.dir, "pid"), "utf8"))
const alive = (pid: number) => {
  try {
    process.kill(-pid, 0)
    return true
  } catch {
    return false
  }
}
const gone = (pid: number) =>
  pollWithTimeout(Effect.sync(() => (alive(pid) ? undefined : true)), `command ${pid} still runs`, "15 seconds")
const DEAD = { pid: 999_999_999, start: "gone" }

describe.skipIf(process.platform === "win32")("a background command and the end of its opencode", () => {
  it.live("goes on, and the next opencode has its whole output, its exit code and one exit event", () =>
    Effect.gen(function* () {
      const p = yield* project()
      const { id, record, outputPath } = yield* p.start(`echo before; ${until("go")}; echo after; exit 3`)
      yield* p.wait("kept", id)
      yield* pollWithTimeout(Effect.sync(() => readFileSync(outputPath, "utf8") === "before\n" || undefined), "no output")
      yield* p.end
      expect(alive(pidOf(record))).toBe(true)
      expect(record.read()).toMatchObject({ state: "background", owner: null })
      expect(p.seen.filter((event) => event.type === "exited")).toEqual([])
      expect([statSync(record.dir).mode & 0o777, statSync(path.join(record.dir, "job.json")).mode & 0o777]).toEqual([0o700, 0o600])

      p.seen.length = 0
      yield* p.open()
      expect(yield* p.wait("started", id)).toMatchObject({ startedAt: record.read()?.startedAt, outputPath })
      yield* p.touch("go")
      expect(yield* p.wait("exited", id)).toMatchObject({ status: "failed", exitCode: 3, output: "before\nafter\n" })
      expect(readFileSync(outputPath, "utf8")).toBe("before\nafter\n")
      yield* p.open()
      expect(p.seen.map((event) => event.type)).toEqual(["started", "kept", "exited"])
    }), 40_000)

  it.live("delivers the result of a command that ended while no opencode was open, with the time it ended and the stored wake", () =>
    Effect.gen(function* () {
      const p = yield* project()
      const { id, record } = yield* p.start(`${until("go")}; echo late`)
      yield* p.wait("kept", id)
      expect(ShellJobRecord.setWake(id, "queue")).toBe(true)
      yield* p.end
      expect(ShellJobRecord.setWake(id, "turn")).toBe(false)
      yield* p.touch("go")
      yield* gone(pidOf(record))
      p.seen.length = 0
      yield* p.open()
      expect(yield* p.wait("exited", id)).toMatchObject({ status: "completed", exitCode: 0, output: "late\n", wake: "queue", endedAt: expect.any(Number) })
      expect(p.seen.at(-1)?.type).toBe("exited")
    }), 40_000)

  it.live("is taken over after a hard kill, but never while its follower lives, and by one session's opencode only", () =>
    Effect.gen(function* () {
      const p = yield* project()
      const other = yield* p.inside(Session.Service.use((sessions) => sessions.create({})))
      const { id, record } = yield* p.start(until("go"))
      yield* p.wait("kept", id)
      yield* p.end
      // The runner of this test stands in for another live opencode.
      const { ProcessIdentity } = yield* Effect.promise(() => import("@opencode-ai/core/util/process-identity"))
      record.update({ owner: { pid: process.ppid, start: ProcessIdentity.of(process.ppid)! } })
      p.seen.length = 0
      yield* p.open()
      yield* p.open(other.id)
      yield* Effect.sleep("300 millis")
      expect(p.seen).toEqual([])
      expect(record.read()?.owner?.pid).toBe(process.ppid)

      record.update({ owner: DEAD })
      yield* p.wait("started", id)
      expect(record.read()?.owner?.pid).toBe(process.pid)
      yield* p.touch("go")
      yield* p.wait("exited", id)
      expect(p.seen.filter((event) => event.type === "exited")).toHaveLength(1)
    }), 40_000)

  it.live("belongs to the opencode of its subagent's parent session too", () =>
    Effect.gen(function* () {
      const p = yield* project()
      const child = yield* p.inside(Session.Service.use((sessions) => sessions.create({ parentID: p.session.id })))
      const { id } = yield* p.start(until("go"), {}, child.id)
      yield* p.wait("kept", id)
      yield* p.end
      p.seen.length = 0
      yield* p.open()
      expect(yield* p.wait("started", id)).toMatchObject({ sessionID: child.id })
      yield* p.touch("go")
      yield* p.wait("exited", id)
    }), 40_000)

  it.live("is left alone while its session is at home on another machine", () =>
    Effect.gen(function* () {
      const previous = process.env.VIBETERM_MACHINE_ID
      process.env.VIBETERM_MACHINE_ID = "engine-local"
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          if (previous === undefined) delete process.env.VIBETERM_MACHINE_ID
          else process.env.VIBETERM_MACHINE_ID = previous
        }),
      )
      const p = yield* project()
      const { id, record } = yield* p.start(forever)
      yield* p.wait("kept", id)
      yield* p.end
      const { db } = yield* Database.Service
      const home = (machineId: string) =>
        db
          .update(SessionTable)
          .set({
            metadata: {
              vibeterm: {
                lastExecution: {
                  sessionId: p.session.id, executionId: machineId, machineId, machine: null, hostname: null, platform: process.platform, at: 10,
                },
              },
            },
          })
          .where(eq(SessionTable.id, p.session.id))
          .run()
      yield* home("engine-remote")
      p.seen.length = 0
      yield* p.open()
      yield* Effect.sleep("500 millis")
      expect(p.seen).toEqual([])
      expect(record.read()).toMatchObject({ state: "background", owner: null })

      yield* p.end
      yield* home("engine-local")
      yield* p.open()
      yield* p.wait("started", id)
    }), 40_000)

  it.live("is announced again by the next opencode when the one that announced its end died right after", () =>
    Effect.gen(function* () {
      const p = yield* project()
      const { id, record } = yield* p.start("exit 4")
      const first = yield* p.wait("exited", id)
      record.update({ owner: DEAD })
      yield* p.end
      p.seen.length = 0
      yield* p.open()
      expect(yield* p.wait("exited", id)).toEqual(first)
    }), 40_000)

  it.live("is reported lost, without an exit code, when nothing knows how it ended", () =>
    Effect.gen(function* () {
      const p = yield* project()
      const { id, record } = yield* p.start(`echo so far; ${forever}`)
      yield* p.wait("kept", id)
      yield* p.end
      process.kill(-pidOf(record), "SIGKILL")
      yield* gone(pidOf(record))
      p.seen.length = 0
      yield* p.open()
      const exited = yield* p.wait("exited", id)
      expect(exited).toMatchObject({ status: "lost" })
      expect(exited).not.toHaveProperty("exitCode")
    }), 40_000)

  it.live("announces matching lines once across the restart, numbered on from the last batch", () =>
    Effect.gen(function* () {
      const p = yield* project()
      const { id } = yield* p.start(`echo match 1; ${until("go")}; echo match 2; ${until("end")}`, { notify: ["match"] })
      yield* p.wait("lines", id)
      yield* p.wait("kept", id)
      yield* p.end
      yield* p.open()
      yield* p.touch("go")
      const lines = () => p.seen.filter((event) => event.type === "lines").map(({ data }) => [data.sequence, data.lines])
      yield* pollWithTimeout(Effect.sync(() => (lines().length > 1 ? true : undefined)), "no second batch", "15 seconds")
      yield* p.touch("end")
      yield* p.wait("exited", id)
      expect(lines()).toEqual([[1, ["match 1"]], [2, ["match 2"]]])
    }), 40_000)
})

describe.skipIf(process.platform === "win32")("a foreground command whose opencode is about to restart", () => {
  it.live("moves to the background, which ends its call, and goes on in the next opencode", () =>
    Effect.gen(function* () {
      const p = yield* project()
      const other = yield* p.inside(Session.Service.use((sessions) => sessions.create({})))
      const foreground = (sessionID: SessionID, gate: string) =>
        p.start(`echo before; ${until(gate)}; echo after`, { run_in_background: false }, sessionID).pipe(Effect.forkScoped({ startImmediately: true }))
      const ready = (sessionID: SessionID) =>
        pollWithTimeout(
          Effect.sync(() => ShellJobRecord.list().find(({ record, info }) => info.sessionID === sessionID && record.handle()?.ready)?.record),
          "the command did not start",
          "15 seconds",
        )
      const call = yield* foreground(p.session.id, "go")
      const untouched = yield* foreground(other.id, "end")
      const record = yield* ready(p.session.id)
      const otherRecord = yield* ready(other.id)

      yield* p.inside(ShellHandoff.moveSurviving(p.session.id))
      const moved = yield* awaitWithTimeout(Fiber.join(call), "the call did not end")
      expect(moved.id).toBe(record.id)
      expect(moved.output).toContain("opencode restarts")
      expect(otherRecord.read()?.state).toBe("foreground")
      yield* p.touch("end")
      expect((yield* awaitWithTimeout(Fiber.join(untouched), "the other call did not end")).output).toContain("after")

      yield* p.wait("kept", record.id)
      yield* p.end
      expect(alive(pidOf(record))).toBe(true)
      yield* p.open()
      yield* p.touch("go")
      expect(yield* p.wait("exited", record.id)).toMatchObject({ status: "completed", output: "before\nafter\n" })
    }), 40_000)

  it.live("stays in the foreground when it would end with its opencode anyway", () =>
    Effect.gen(function* () {
      const p = yield* project(false)
      const call = yield* p.start(`: > running; ${until("go")}; echo done`, { run_in_background: false }).pipe(Effect.forkScoped({ startImmediately: true }))
      yield* pollWithTimeout(Effect.sync(() => (existsSync(p.file("running")) ? true : undefined)), "not started")
      yield* p.inside(ShellHandoff.moveSurviving(p.session.id))
      yield* p.touch("go")
      expect((yield* awaitWithTimeout(Fiber.join(call), "the call did not end")).output).toContain("done")
      expect(p.seen).toEqual([])
    }), 40_000)
})

describe.skipIf(process.platform === "win32")("stopping a background command that outlives its opencode", () => {
  it.live("works after it was taken over: by cancel, and by its time limit", () =>
    Effect.gen(function* () {
      const p = yield* project()
      const [one, two] = [yield* p.start(forever), yield* p.start(forever)]
      yield* p.wait("kept", one.id)
      yield* p.wait("kept", two.id)
      yield* p.end
      two.record.update({ timeoutMs: 1 })
      p.seen.length = 0
      yield* p.open()
      expect(yield* p.wait("exited", two.id)).toMatchObject({ status: "timeout" })
      yield* p.wait("started", one.id)
      yield* p.inside(BackgroundJob.Service.use((jobs) => jobs.cancel(one.id)))
      expect(yield* p.wait("exited", one.id)).toMatchObject({ status: "cancelled" })
      for (const { record } of [one, two]) yield* gone(pidOf(record))
    }), 40_000)

  it.live("ends the command before its end is announced, also when its follower dies without passing the stop on", () =>
    Effect.gen(function* () {
      const p = yield* project()
      const { id, record } = yield* p.start(forever)
      yield* p.wait("kept", id)
      yield* p.end
      yield* Effect.promise(() => Bun.write(path.join(record.dir, "deaf"), ""))
      p.seen.length = 0
      yield* p.open()
      yield* p.wait("started", id)
      yield* p.inside(BackgroundJob.Service.use((jobs) => jobs.cancel(id)))
      expect(yield* p.wait("exited", id)).toMatchObject({ status: "cancelled" })
      expect(alive(pidOf(record))).toBe(false)
    }), 40_000)

  it.live("happens to a command whose shell ended while it started it", () =>
    Effect.gen(function* () {
      const p = yield* project()
      const { id, record } = yield* p.start(forever)
      yield* p.wait("kept", id)
      yield* p.end
      const pid = pidOf(record)
      const handle = path.join(record.dir, "handle.json")
      yield* Effect.promise(async () => Bun.write(handle, JSON.stringify({ ...(await Bun.file(handle).json()), ready: false })))
      p.seen.length = 0
      yield* p.open()
      yield* gone(pid)
      yield* pollWithTimeout(Effect.sync(() => (existsSync(record.dir) ? undefined : true)), "the record is still there")
      expect(p.seen).toEqual([])
    }), 40_000)

  it.live("is finished by the next opencode when the one that asked for it died before it was sent", () =>
    Effect.gen(function* () {
      const p = yield* project()
      const { id, record } = yield* p.start(forever)
      yield* p.wait("kept", id)
      yield* p.end
      record.update({ state: "stopping", stopReason: "cancelled", owner: DEAD })
      p.seen.length = 0
      yield* p.open()
      expect(yield* p.wait("exited", id)).toMatchObject({ status: "cancelled" })
      expect(p.seen.map((event) => event.type)).toEqual(["exited"])
      yield* gone(pidOf(record))
    }), 40_000)

  for (const [name, away] of [
    ["archived", (sessions: Session.Interface, id: SessionID) => sessions.setArchived({ sessionID: id, time: Date.now() })],
    ["deleted", (sessions: Session.Interface, id: SessionID) => sessions.remove(id).pipe(Effect.orDie)],
  ] as const)
    it.live(`happens when its session is ${name}, whether this opencode follows it or nobody does`, () =>
      Effect.gen(function* () {
        const p = yield* project()
        const { id: followedID, record: followed } = yield* p.start(forever)
        const { id: orphanID, record: orphan } = yield* p.start(forever)
        const { id: claimedID, record: claimed } = yield* p.start(forever)
        yield* p.wait("kept", followedID)
        yield* p.wait("kept", orphanID)
        yield* p.wait("kept", claimedID)
        yield* p.end
        orphan.update({ directory: "/elsewhere" })
        // Taken over an instant ago: this opencode's list of running jobs does not have it yet.
        yield* Effect.promise(() => ShellJobRecord.claim(claimed))
        p.seen.length = 0
        yield* p.open()
        yield* p.wait("started", followedID)
        const pids = [followed, orphan, claimed].map(pidOf)
        yield* p.inside(Session.Service.use((sessions) => away(sessions, p.session.id)))
        for (const pid of pids) yield* gone(pid)
      }), 40_000)

  it.live("happens with its opencode when keeping is switched off, or the shell cannot follow it", () =>
    Effect.gen(function* () {
      const p = yield* project(false)
      const { id, record } = yield* p.start(`echo $$ > pid; ${forever}`)
      yield* pollWithTimeout(Effect.sync(() => (existsSync(p.file("pid")) && readFileSync(p.file("pid"), "utf8") ? true : undefined)), "not started")
      const pid = Number(readFileSync(p.file("pid"), "utf8"))
      expect(ShellJobRecord.setWake(id, "queue")).toBe(true)
      expect(record.kept()).toBe(false)
      yield* p.end
      yield* pollWithTimeout(
        Effect.sync(() => {
          try {
            process.kill(pid, 0)
          } catch {
            return true
          }
        }),
        "the command still runs",
      )
      expect(p.seen.some((event) => event.type === "kept")).toBe(false)
    }), 40_000)
})
