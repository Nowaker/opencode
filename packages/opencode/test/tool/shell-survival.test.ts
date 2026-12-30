import { describe, expect } from "bun:test"
import { Database } from "@opencode-ai/core/database/database"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { SessionTable } from "@opencode-ai/core/session/sql"
import { eq } from "drizzle-orm"
import { Effect, Layer } from "effect"
import { chmodSync, existsSync, readFileSync, renameSync, rmSync, statSync, utimesSync } from "node:fs"
import path from "node:path"
import { BackgroundJob } from "@/background/job"
import { Config } from "@/config/config"
import { InstanceState } from "@/effect/instance-state"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { EventV2Bridge } from "@/event-v2-bridge"
import { OwnerQuiescence } from "@/owner/quiescence"
import { InstanceStore } from "@/project/instance-store"
import { Session } from "@/session/session"
import { ToolBackground } from "@/tool/background"
import { ShellAdoption } from "@/tool/shell/adoption"
import { ShellJobRecord } from "@/tool/shell/job-record"
import { Truncate } from "@/tool/truncate"
import { Tool } from "@/tool/tool"
import { Agent } from "../../src/agent/agent"
import { Plugin } from "../../src/plugin"
import { MessageID, SessionID } from "../../src/session/schema"
import { ShellTool } from "../../src/tool/shell"
import { provideInstance, testInstanceStoreLayer, tmpdirScoped } from "../fixture/fixture"
import { pollWithTimeout, testEffectShared } from "../lib/effect"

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
    return { id, record, outputPath: String((result.metadata as { outputPath?: string }).outputPath) }
  })
  const wait = (type: string, id: string) =>
    pollWithTimeout(
      Effect.sync(() => seen.find((event) => event.type === type && event.data.id === id)?.data),
      `no ${type} event for ${id}`,
      "25 seconds",
    )
  return {
    dir, session, seen, wait,
    start: (...input: Parameters<typeof start>) => inside(start(...input)),
    /** Starts a command that moves to the background by itself, as when a message waits. */
    moved: (command: string) =>
      inside(start(command, { run_in_background: false })).pipe(
        Effect.provideService(ToolBackground.Due, () => Effect.succeed("prompt" as const)),
      ),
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
/** This test's opencode ends inside one process. What a real one had only in its memory goes with it. */
const forget = (id: string) => void ToolBackground.noteEnded(id)
const DEAD = { pid: 999_999_999, start: "gone" }
/** Names the one test that may retire its opencode, in the process started for it. */
const RETIRES = "SHELL_SURVIVAL_TEST_RETIRES"
/** As Vibeterm does before it puts an idle tab away: nothing this process works on may be lost. */
const seal = pollWithTimeout(
  Effect.sync(() => {
    const result = OwnerQuiescence.control.acquire()
    return result.status === "acquired" ? result.lease : undefined
  }),
  "this opencode could not be sealed",
  "15 seconds",
)

describe.skipIf(process.platform === "win32")("a background command and the seal of its opencode", () => {
  for (const [name, followed] of [["the opencode that started it", false], ["the one that took it over", true]] as const) {
    it.live(`does not keep ${name} busy, and its lines and its end wait for the seal to be lifted`, () =>
      Effect.gen(function* () {
        const p = yield* project()
        const { id, record } = yield* p.start(`${until("line")}; echo 3 passed; ${until("go")}; exit 3`, { notify: ["passed"] })
        yield* p.wait("kept", id)
        if (followed) {
          yield* p.end
          p.seen.length = 0
          yield* p.open()
          yield* p.wait("kept", id)
        }
        const lease = yield* seal
        expect(OwnerQuiescence.status()).toMatchObject({ sealed: true, active: 0, parked: 1 })
        lease[Symbol.dispose]()
        // Its history is not rewritten under a running command, as ever.
        expect([OwnerQuiescence.runsCommands(), OwnerQuiescence.tryExclusive().status]).toEqual([true, "busy"])
        const again = yield* seal
        p.seen.length = 0
        yield* p.touch("line")
        yield* Effect.sleep("1500 millis")
        yield* p.touch("go")
        yield* gone(pidOf(record))
        yield* Effect.sleep("1 second")
        // Whoever puts the tab away now loses nothing: the next opencode finds both as not told.
        expect(p.seen).toEqual([])
        expect(record.read()).toMatchObject({ state: "background", lines: { sequence: 0 } })

        again[Symbol.dispose]()
        expect(yield* p.wait("exited", id)).toMatchObject({ status: "failed", exitCode: 3 })
        const lines = p.seen.flatMap(({ type, data }) => type === "lines" ? data.lines : (data.finalLines as { lines: string[] } | undefined)?.lines ?? [])
        expect(lines).toEqual(["3 passed"])
      }), 40_000)
  }

  // A committed seal stays for good, so each of these runs in a process of its own.
  for (const [name, followed] of [["the opencode that started it", false], ["the one that took it over", true]] as const) {
    const title = `leaves its lines and its end to the next opencode when both come while ${name} is sealed to end`
    if (process.env[RETIRES] !== title) {
      it.live(title, () =>
        Effect.gen(function* () {
          const child = Bun.spawn([process.execPath, "test", "--timeout", "60000", import.meta.path, "-t", title], {
            cwd: path.join(import.meta.dir, "../.."), env: { ...process.env, [RETIRES]: title }, stdout: "pipe", stderr: "pipe",
          })
          const said = yield* Effect.promise(async () => `${await new Response(child.stdout).text()}${await new Response(child.stderr).text()}`)
          expect({ code: yield* Effect.promise(() => child.exited), ran: said.includes(" 1 pass"), said }).toMatchObject({ code: 0, ran: true })
        }), 70_000)
      continue
    }
    it.live(title, () =>
      Effect.gen(function* () {
        const p = yield* project()
        const { id, record } = yield* p.start(`${until("go")}; echo 3 passed; exit 3`, { notify: ["passed"] })
        yield* p.wait("kept", id)
        if (followed) {
          yield* p.end
          p.seen.length = 0
          yield* p.open()
          yield* p.wait("kept", id)
        }
        const lease = yield* seal
        yield* p.touch("go")
        yield* gone(pidOf(record))
        yield* Effect.sleep("1 second")
        p.seen.length = 0
        expect(OwnerQuiescence.control.commit(lease)).toBe(true)
        yield* p.end
        expect(p.seen).toEqual([])
        expect(record.read()).toMatchObject({ state: "background", owner: null, lines: { sequence: 0 } })
        expect(record.result()).toMatchObject({ kind: "exit", exitCode: 3 })
      }), 40_000)
  }

  it.live("keeps it busy when it would end with it", () =>
    Effect.gen(function* () {
      const p = yield* project(false)
      yield* p.start(until("go"))
      yield* Effect.sleep("1500 millis")
      expect(OwnerQuiescence.control.acquire().status).toBe("busy")
      yield* p.touch("go")
    }), 40_000)
})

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

  it.live("is taken over by a tab that was open on the session before the command started", () =>
    Effect.gen(function* () {
      const p = yield* project()
      const { ProcessIdentity } = yield* Effect.promise(() => import("@opencode-ai/core/util/process-identity"))
      const { id, record } = yield* p.start(until("go"))
      yield* p.wait("kept", id)
      yield* p.end
      // Out of sight, as before it started; then as another live opencode, for which the runner of this test stands in, starts it.
      const elsewhere = path.join(p.dir, "not-started")
      renameSync(record.dir, elsewhere)
      p.seen.length = 0
      yield* p.open()
      yield* Effect.sleep("500 millis")
      renameSync(elsewhere, record.dir)
      record.update({ owner: { pid: process.ppid, start: ProcessIdentity.of(process.ppid)! } })
      yield* Effect.sleep("11 seconds")
      expect(p.seen).toEqual([])

      record.update({ owner: DEAD })
      yield* p.wait("started", id)
      yield* p.touch("go")
      yield* p.wait("exited", id)
      expect(p.seen.map((event) => event.type)).toEqual(["started", "kept", "exited"])
    }), 60_000)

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

  it.live("has one owner when a message moved it: it survives, and its end is told once, with the stop of its turn", () =>
    Effect.gen(function* () {
      const p = yield* project()
      const { id, record } = yield* p.moved(until("go"))
      yield* p.wait("kept", id)
      expect(record.read()).toMatchObject({ state: "background", reason: "message" })
      ToolBackground.stopTurn(p.session.id)
      // Stored at once, for an opencode that is killed.
      expect(record.read()?.turn).toBe("stopped")
      yield* p.end
      forget(id)
      p.seen.length = 0
      yield* p.open()
      expect(yield* p.wait("started", id)).toMatchObject({ reason: "message" })
      yield* p.touch("go")
      expect(yield* p.wait("exited", id)).toMatchObject({ status: "completed", turnStopped: true })
      expect(p.seen.map((event) => event.type)).toEqual(["started", "kept", "exited"])
    }), 40_000)

  it.live("starts a turn with its end when a later turn waits for it, also after a restart", () =>
    Effect.gen(function* () {
      const p = yield* project()
      const { id, record } = yield* p.moved(until("go"))
      yield* p.wait("kept", id)
      ToolBackground.stopTurn(p.session.id)
      ToolBackground.beginTurn(p.session.id)
      expect(record.read()?.turn).toBe("past")
      yield* p.end
      forget(id)
      p.seen.length = 0
      yield* p.open()
      yield* p.wait("started", id)
      // Stops a later turn than the one the command moved in.
      ToolBackground.stopTurn(p.session.id)
      yield* p.touch("go")
      expect(yield* p.wait("exited", id)).not.toHaveProperty("turnStopped")
    }), 40_000)

  for (const [when, before] of [["before", true], ["after", false]] as const)
    it.live(`is told with its whole output when its folder was removed and it ended ${when} its session opened`, () =>
      Effect.gen(function* () {
        const p = yield* project()
        const go = path.join(yield* tmpdirScoped(), "go")
        const { id, record } = yield* p.start(`echo first; n=0; while [ ! -e ${go} ] && [ $((n+=1)) -lt 1000 ]; do sleep 0.03; done; echo last; exit 3`)
        yield* p.wait("kept", id)
        yield* p.end
        const end = Effect.promise(() => Bun.write(go, ""))
        if (before) {
          yield* end
          yield* gone(pidOf(record))
        }
        rmSync(p.dir, { recursive: true, force: true })
        p.seen.length = 0
        yield* p.open()
        if (!before) {
          yield* p.wait("started", id)
          yield* end
        }
        expect(yield* p.wait("exited", id)).toMatchObject({ status: "failed", exitCode: 3, output: "first\nlast\n" })
      }), 60_000)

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

  it.live("is announced by every next opencode until its session has the news, and then forgotten", () =>
    Effect.gen(function* () {
      const p = yield* project()
      const { id, record } = yield* p.start(`${until("go")}; exit 4`)
      yield* p.wait("kept", id)
      yield* p.touch("go")
      const first = yield* p.wait("exited", id)
      for (const _ of [1, 2]) {
        yield* p.end
        record.update({ owner: DEAD })
        p.seen.length = 0
        yield* p.open()
        expect(yield* p.wait("exited", id)).toEqual(first)
      }

      yield* Effect.promise(() => Bun.write(path.join(record.dir, "notice.json"), JSON.stringify({ version: 3, outcome: "accepted", at: 1 })))
      yield* p.end
      record.update({ owner: DEAD })
      p.seen.length = 0
      yield* p.open()
      yield* pollWithTimeout(Effect.sync(() => (existsSync(record.dir) ? undefined : true)), "the record is still there")
      expect(p.seen).toEqual([])
    }), 40_000)

  it.live("keeps its real end when it ended before its time limit and its session opens after it", () =>
    Effect.gen(function* () {
      const p = yield* project()
      const { id, record } = yield* p.start(`${until("go")}; echo in time; exit 5`)
      yield* p.wait("kept", id)
      yield* p.end
      yield* p.touch("go")
      yield* gone(pidOf(record))
      record.update({ timeoutMs: 1 })
      p.seen.length = 0
      yield* p.open()
      expect(yield* p.wait("exited", id)).toMatchObject({ status: "failed", exitCode: 5, output: "in time\n" })
    }), 40_000)

  // Longer than opencode used to look for the handle; such a command went on, and OMO never heard that it would.
  it.live("is marked as one that goes on however long its shell takes to start it", () =>
    Effect.gen(function* () {
      const p = yield* project()
      const { id, record } = yield* p.start(`: late; ${until("go")}`)
      yield* Effect.sleep("27 seconds")
      expect(p.seen.filter((event) => event.type === "kept")).toEqual([])
      yield* Effect.promise(() => Bun.write(path.join(record.dir, "late"), ""))
      yield* p.wait("kept", id)
      yield* p.touch("go")
      expect(yield* p.wait("exited", id)).toMatchObject({ exitCode: 0 })
    }), 70_000)

  it.live("is told as never started when what was to become it ended first", () =>
    Effect.gen(function* () {
      const p = yield* project()
      const { id, record } = yield* p.start(forever)
      yield* p.wait("kept", id)
      yield* p.end
      p.seen.length = 0
      yield* Effect.promise(() => Bun.write(path.join(record.dir, "result.json"), JSON.stringify({ version: 3, kind: "lost", neverStarted: true, endedAt: Date.now() })))
      process.kill(-pidOf(record), "SIGKILL")
      yield* p.open()
      const exit = yield* p.wait("exited", id)
      expect(exit).toMatchObject({ status: "lost", neverStarted: true })
      expect(exit).not.toHaveProperty("exitCode")
    }), 40_000)

  it.live("is told as lost when its opencode ends before its shell has taken it over", () =>
    Effect.gen(function* () {
      const p = yield* project()
      const { id, record } = yield* p.start(`: late; ${forever}`)
      expect(record.read()?.state).toBe("background")
      yield* p.end
      expect(record.handle()).toBeUndefined()
      expect(p.seen.filter((event) => event.type === "exited")).toEqual([])
      yield* p.open()
      const exited = yield* p.wait("exited", id)
      expect(exited).toMatchObject({ status: "lost" })
      expect(exited).not.toHaveProperty("exitCode")
    }), 40_000)

  it.live("is told as lost after a hard kill before that too, once its shell can no longer be at it", () =>
    Effect.gen(function* () {
      const p = yield* project()
      const left = (id: string, ageMs: number, state: "foreground" | "background") => {
        const record = ShellJobRecord.create({
          id, sessionID: p.session.id, messageID: "msg_test", callID: "call_test", command: "true", directory: p.dir,
          startedAt: Date.now() - ageMs, timeoutMs: null, notify: [],
        })
        record.update({ state, outputPath: p.file("output"), owner: DEAD })
        return record
      }
      const young = left("bash_0young", 0, "background")
      const foreground = left("bash_1foreground", 3_600_000, "foreground")
      left("bash_2old", 3_600_000, "background").update({ reason: "message", turn: "stopped" })
      young.update({ reason: "message" })
      yield* p.open()
      expect(yield* p.wait("exited", "bash_2old")).toMatchObject({ status: "lost", turnStopped: true })
      expect(p.seen.filter((event) => event.type === "exited").map((event) => event.data.id)).toEqual(["bash_2old"])
      expect(young.read()?.state).toBe("background")
      // Its shell may be about to start it, so an undo has to wait for it.
      expect(yield* p.inside(ToolBackground.elsewhere(p.session.id, new Set(["bash_0young", "bash_2old"])))).toHaveLength(1)
      for (const record of [young, foreground]) record.remove()
    }), 40_000)

  it.live("keeps its output file as long as its record, however quiet it is", () =>
    Effect.gen(function* () {
      const p = yield* project()
      const { id, outputPath } = yield* p.start(`echo early; ${until("go")}`)
      yield* p.wait("kept", id)
      const old = path.join(path.dirname(outputPath), "tool_unrelated")
      yield* Effect.promise(() => Bun.write(old, ""))
      for (const file of [outputPath, old]) utimesSync(file, 1, 1)
      yield* Truncate.Service.use((truncate) => truncate.cleanup())
      expect([outputPath, old].map((file) => existsSync(file))).toEqual([true, false])
    }), 40_000)

  it.live("is followed again although another one's record cannot be read", () =>
    Effect.gen(function* () {
      const p = yield* project()
      const { id: unreadableID, record: unreadable } = yield* p.start(until("go"))
      const { id } = yield* p.start(until("go"))
      yield* p.wait("kept", unreadableID)
      yield* p.wait("kept", id)
      yield* p.end
      p.seen.length = 0
      const handle = path.join(unreadable.dir, "handle.json")
      chmodSync(handle, 0o000)
      yield* p.open()
      yield* p.wait("started", id)
      expect(p.seen.filter((event) => event.data.id === unreadableID)).toEqual([])
      chmodSync(handle, 0o600)
      yield* p.touch("go")
      yield* p.wait("exited", id)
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

  it.live("by name says that it has ended once its shell does, also after it was taken over", () =>
    Effect.gen(function* () {
      const p = yield* project()
      const { id, record } = yield* p.start(forever)
      yield* p.wait("kept", id)
      yield* p.end
      p.seen.length = 0
      yield* p.open()
      yield* p.wait("started", id)
      const stopped = yield* p.inside(
        // Longer than the test: an end nobody tells of fails it.
        ToolBackground.stopLeft(yield* BackgroundJob.Service, p.session.id, new Set([id])).pipe(
          Effect.provideService(ToolBackground.StopWait, 120_000),
        ),
      )
      expect(stopped).toMatchObject([{ id, ended: true }])
      expect(alive(pidOf(record))).toBe(false)
    }), 40_000)

  it.live("comes with an undo of its turn after a restart, and nobody is told of its end", () =>
    Effect.gen(function* () {
      const p = yield* project()
      const { id, record } = yield* p.moved(forever)
      yield* p.wait("kept", id)
      yield* p.end
      forget(id)
      p.seen.length = 0
      const calls = new Set([id])
      const elsewhere = p.inside(ToolBackground.elsewhere(p.session.id, calls))
      // Until somebody follows it again no stop reaches it, so an undo has to wait.
      expect(yield* elsewhere).toEqual([{ tool: "bash", command: forever }])
      yield* p.open()
      yield* p.wait("started", id)
      expect(yield* elsewhere).toEqual([])
      const undone = yield* p.inside(
        Effect.scoped(ToolBackground.stopUndone(yield* BackgroundJob.Service, p.session.id, calls)),
      )
      expect(undone).toMatchObject({ stopped: [{ id }], stuck: [], left: [] })
      expect(alive(pidOf(record))).toBe(false)
      expect(yield* p.wait("exited", id)).toMatchObject({ status: "cancelled", reportedBy: "background_cancel", turnStopped: true })
    }), 40_000)

  it.live("is left to the opencode that follows it, and an undo is free once it ended there", () =>
    Effect.gen(function* () {
      const p = yield* project()
      const { ProcessIdentity } = yield* Effect.promise(() => import("@opencode-ai/core/util/process-identity"))
      const { id, record } = yield* p.moved(until("go"))
      yield* p.wait("kept", id)
      yield* p.end
      // The runner of this test stands in for another live opencode.
      const owner = { pid: process.ppid, start: ProcessIdentity.of(process.ppid)! }
      record.update({ owner })
      const calls = new Set([id])
      const elsewhere = p.inside(ToolBackground.elsewhere(p.session.id, calls))
      expect(yield* elsewhere).toMatchObject([{ tool: "bash" }])

      record.update({ state: "ended", ended: { status: "completed", exitCode: 0, durationMs: 1, endedAt: Date.now() } })
      expect(yield* elsewhere).toEqual([])
      const undone = yield* p.inside(
        Effect.scoped(ToolBackground.stopUndone(yield* BackgroundJob.Service, p.session.id, calls)),
      )
      expect(undone).toMatchObject({ stopped: [], stuck: [], left: [] })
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

  it.live("is not reported before it is confirmed: the stop goes on until nothing of the command runs", () =>
    Effect.gen(function* () {
      const p = yield* project()
      const { id, record } = yield* p.start(forever)
      yield* p.wait("kept", id)
      yield* p.open()
      yield* Effect.promise(() => Bun.write(path.join(record.dir, "stubborn"), ""))
      const stopped = yield* p.inside(
        ToolBackground.stopLeft(yield* BackgroundJob.Service, p.session.id, new Set([id])).pipe(
          Effect.provideService(ToolBackground.StopWait, 3_000),
        ),
      )
      expect(stopped).toMatchObject([{ id, ended: false }])
      expect(record.pendingStop()).toBe(true)
      expect(p.seen.some((event) => event.type === "exited")).toBe(false)
      expect(alive(pidOf(record))).toBe(true)

      rmSync(path.join(record.dir, "stubborn"))
      expect(yield* p.wait("exited", id)).toMatchObject({ status: "cancelled" })
      expect(alive(pidOf(record))).toBe(false)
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

  it.live("happens to a foreground command whose opencode was killed, and its record goes only after it", () =>
    Effect.gen(function* () {
      const p = yield* project()
      const { id, record } = yield* p.start(forever)
      yield* p.wait("kept", id)
      yield* p.end
      yield* Effect.promise(() => Bun.write(path.join(record.dir, "stubborn"), ""))
      record.update({ state: "foreground", owner: DEAD })
      const pid = pidOf(record)
      p.seen.length = 0
      yield* p.open()
      yield* pollWithTimeout(Effect.sync(() => (record.read()?.owner === null ? true : undefined)), "the stop was not tried")
      expect(alive(pid)).toBe(true)
      rmSync(path.join(record.dir, "stubborn"))
      yield* gone(pid)
      yield* pollWithTimeout(Effect.sync(() => (existsSync(record.dir) ? undefined : true)), "the record is still there")
      expect(p.seen).toEqual([])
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

  it.live("happens to no other command of the archived session, as before any could outlive its opencode", () =>
    Effect.gen(function* () {
      const p = yield* project()
      const { id: keptID, record } = yield* p.start(forever)
      yield* p.wait("kept", keptID)
      // The shell took no part in this one, as with the setting switched off after the tab started.
      const { id, record: ordinary } = yield* p.start(`: no-handle; echo $$ > pid; ${forever}`)
      const pid = yield* pollWithTimeout(
        Effect.sync(() => (existsSync(p.file("pid")) && Number(readFileSync(p.file("pid"), "utf8"))) || undefined),
        "not started",
      )
      yield* p.inside(Session.Service.use((sessions) => sessions.setArchived({ sessionID: p.session.id, time: Date.now() })))
      yield* gone(pidOf(record))
      yield* p.wait("exited", keptID)
      expect(p.seen.some((event) => event.type === "exited" && event.data.id === id)).toBe(false)
      process.kill(pid, 0)
      yield* p.inside(BackgroundJob.Service.use((jobs) => jobs.cancel(id)))
      expect(yield* p.wait("exited", id)).toMatchObject({ status: "cancelled" })
      expect(existsSync(ordinary.dir)).toBe(false)
    }), 40_000)

  it.live("happens with its opencode when keeping is switched off, or the shell cannot follow it", () =>
    Effect.gen(function* () {
      const p = yield* project(false)
      const { id, record } = yield* p.start(`echo $$ > pid; ${forever}`)
      yield* pollWithTimeout(Effect.sync(() => (existsSync(p.file("pid")) && readFileSync(p.file("pid"), "utf8") ? true : undefined)), "not started")
      const pid = Number(readFileSync(p.file("pid"), "utf8"))
      // It has no record at all, so nothing of what follows from one can happen to it.
      expect(ShellJobRecord.setWake(id, "queue")).toBe(false)
      expect(existsSync(record.dir)).toBe(false)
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
