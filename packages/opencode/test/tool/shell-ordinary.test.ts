import { describe, expect } from "bun:test"
import { Global } from "@opencode-ai/core/global"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { Database } from "@opencode-ai/core/database/database"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { Effect, Layer } from "effect"
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, utimesSync } from "node:fs"
import path from "node:path"
import { BackgroundJob } from "@/background/job"
import { Config } from "@/config/config"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { EventV2Bridge } from "@/event-v2-bridge"
import { InstanceStore } from "@/project/instance-store"
import { SessionRunState } from "@/session/run-state"
import { Session } from "@/session/session"
import { Truncate } from "@/tool/truncate"
import { Tool } from "@/tool/tool"
import { Agent } from "../../src/agent/agent"
import { Plugin } from "../../src/plugin"
import { MessageID } from "../../src/session/schema"
import { ShellTool } from "../../src/tool/shell"
import { provideInstance, testInstanceStoreLayer, tmpdirScoped } from "../fixture/fixture"
import { pollWithTimeout, testEffectShared } from "../lib/effect"

/*
 * A background command that ends with its opencode: what it was before any could outlive one, and has to stay while
 * `bash_background.keep_on_restart` is not set. Nothing here uses what came with that setting, so the same file runs on
 * a checkout from before it (e351c93275).
 */
const it = testEffectShared(
  Layer.mergeAll(
    LayerNode.compile(
      LayerNode.group([
        CrossSpawnSpawner.node, FSUtil.node, Plugin.node, Truncate.node, Config.node, Agent.node, RuntimeFlags.node,
        BackgroundJob.node, Database.node, EventV2Bridge.node, Session.node, SessionProjector.node, SessionRunState.node,
      ]),
    ),
    testInstanceStoreLayer,
  ),
)

const setup = Effect.fnUntraced(function* () {
  // Test files of one run share this folder, and run in no fixed order.
  rmSync(path.join(Global.Path.data, "shell-jobs"), { recursive: true, force: true })
  const dir = yield* tmpdirScoped({ config: { shell: "/bin/sh" } })
  const store = yield* InstanceStore.Service
  yield* Effect.addFinalizer(() => store.disposeDirectory(dir))
  const events = yield* EventV2Bridge.Service
  const exits: Record<string, unknown>[] = []
  const off = yield* events.listen((event) =>
    Effect.sync(() => {
      if (event.type === "shell.background.exited") exits.push(event.data as Record<string, unknown>)
    }),
  )
  yield* Effect.addFinalizer(() => off)
  const inside = <A, E, R>(work: Effect.Effect<A, E, R>) => work.pipe(provideInstance(dir))
  const session = yield* inside(Session.Service.use((sessions) => sessions.create({})))
  const start = Effect.fnUntraced(function* (command: string) {
    const tool = yield* (yield* ShellTool).init()
    const result = yield* tool.execute({ command, run_in_background: true }, {
      sessionID: session.id, messageID: MessageID.make("msg_test"), callID: "call_test", agent: "build", abort: AbortSignal.any([]), messages: [],
      metadata: () => Effect.void, ask: () => Effect.void,
    } satisfies Tool.Context)
    return String((result.metadata as { jobId?: string }).jobId)
  })
  const pid = pollWithTimeout(
    Effect.sync(() => (existsSync(path.join(dir, "pid")) && Number(readFileSync(path.join(dir, "pid"), "utf8"))) || undefined),
    "the command did not start",
  )
  return {
    session, exits, inside, pid,
    start: (command: string) => inside(start(command)),
    end: store.disposeDirectory(dir),
    exited: (id: string) => pollWithTimeout(Effect.sync(() => exits.find((exit) => exit.id === id)), "no exit", "15 seconds"),
    touch: (name: string) => Effect.promise(() => Bun.write(path.join(dir, name), "")),
  }
})
const waits = `echo $$ > pid; n=0; while [ ! -e go ] && [ -e "$PWD" ] && [ $((n+=1)) -lt 2000 ]; do sleep 0.03; done`
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const gone = (pid: number) => pollWithTimeout(Effect.sync(() => (alive(pid) ? undefined : true)), "the command still runs", "15 seconds")

describe.skipIf(process.platform === "win32")("a background command that ends with its opencode", () => {
  it.live("runs on when its session is archived, and tells its end as ever", () =>
    Effect.gen(function* () {
      const p = yield* setup()
      const id = yield* p.start(`${waits}; echo done; exit 3`)
      const pid = yield* p.pid
      yield* p.inside(Session.Service.use((sessions) => sessions.setArchived({ sessionID: p.session.id, time: Date.now() })))
      expect(alive(pid)).toBe(true)
      expect((yield* p.inside(BackgroundJob.Service.use((jobs) => jobs.get(id))))?.status).toBe("running")
      yield* p.touch("go")
      expect(yield* p.exited(id)).toMatchObject({ status: "failed", exitCode: 3, output: "done\n" })
      expect(p.exits).toHaveLength(1)
    }), 40_000)

  it.live("ends when its session is deleted", () =>
    Effect.gen(function* () {
      const p = yield* setup()
      const id = yield* p.start(waits)
      const pid = yield* p.pid
      yield* p.inside(Session.Service.use((sessions) => sessions.remove(p.session.id).pipe(Effect.orDie)))
      yield* gone(pid)
      expect(yield* p.exited(id)).toMatchObject({ status: "cancelled" })
    }), 40_000)

  it.live("ends with its opencode, and leaves nothing behind for the next one", () =>
    Effect.gen(function* () {
      const p = yield* setup()
      yield* p.start(waits)
      const pid = yield* p.pid
      yield* p.end
      yield* gone(pid)
      expect(existsSync(path.join(Global.Path.data, "shell-jobs"))).toBe(false)
    }), 40_000)

  // As it may be left by a time when the setting was on; there is none on a machine that never had it on.
  it.live("does not notice that the records of commands that could outlive an opencode cannot be read", () =>
    Effect.gen(function* () {
      const p = yield* setup()
      const records = path.join(Global.Path.data, "shell-jobs")
      mkdirSync(records, { mode: 0o000 })
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          chmodSync(records, 0o700)
          rmSync(records, { recursive: true })
        }),
      )
      const id = yield* p.start(waits)
      const pid = yield* p.pid
      const info = yield* p.inside(Session.Service.use((sessions) => sessions.createMessage({
        id: MessageID.ascending(), sessionID: p.session.id, role: "user", time: { created: 1 }, agent: "build",
        model: { providerID: ProviderV2.ID.make("test"), modelID: ModelV2.ID.make("test") },
      })))
      const reply = { info, parts: [] }
      const turn = SessionRunState.Service.use((state) => state.ensureRunning(p.session.id, Effect.succeed(reply), Effect.succeed(reply)))
      expect(yield* p.inside(turn)).toEqual(reply)

      const old = path.join(Global.Path.data, "tool-output", "tool_unrelated")
      yield* Effect.promise(() => Bun.write(old, ""))
      utimesSync(old, 1, 1)
      yield* Truncate.Service.use((truncate) => truncate.cleanup())
      expect(existsSync(old)).toBe(false)

      yield* p.inside(Session.Service.use((sessions) => sessions.setArchived({ sessionID: p.session.id, time: Date.now() })))
      expect(alive(pid)).toBe(true)
      yield* p.inside(Session.Service.use((sessions) => sessions.remove(p.session.id).pipe(Effect.orDie)))
      yield* gone(pid)
      expect(yield* p.exited(id)).toMatchObject({ status: "cancelled" })
    }), 40_000)

  it.live("is cancelled by the job list", () =>
    Effect.gen(function* () {
      const p = yield* setup()
      const id = yield* p.start(waits)
      const pid = yield* p.pid
      expect((yield* p.inside(BackgroundJob.Service.use((jobs) => jobs.cancel(id))))?.status).toBe("cancelled")
      yield* gone(pid)
      const exit = yield* p.exited(id)
      expect(exit).toMatchObject({ status: "cancelled" })
      expect(exit).not.toHaveProperty("exitCode")
    }), 40_000)
})
