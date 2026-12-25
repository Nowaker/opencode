import { describe, expect } from "bun:test"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Npm } from "@opencode-ai/core/npm"
import { BackgroundActivityEvent } from "@opencode-ai/schema/background-activity"
import { Effect } from "effect"
import path from "path"
import { pathToFileURL } from "url"
import { Account } from "../../src/account/account"
import { Auth } from "../../src/auth"
import { BackgroundActivity } from "../../src/background/activity"
import { BackgroundJob } from "../../src/background/job"
import { RuntimeFlags } from "../../src/effect/runtime-flags"
import { EventV2Bridge } from "../../src/event-v2-bridge"
import { SessionID } from "../../src/session/schema"
import { AccountTest } from "../fake/account"
import { AuthTest } from "../fake/auth"
import { NpmTest } from "../fake/npm"
import { TestInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([BackgroundActivity.node, BackgroundJob.node, CrossSpawnSpawner.node, EventV2Bridge.node]),
    [
      [Auth.node, AuthTest.empty],
      [Account.node, AccountTest.empty],
      [Npm.node, NpmTest.noop],
      [RuntimeFlags.node, RuntimeFlags.layer({ disableDefaultPlugins: true })],
    ],
  ),
)

const sessionID = SessionID.make("ses_activity")
const other = SessionID.make("ses_other")

const withPlugin = <A, E, R>(source: string, self: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const test = yield* TestInstance
    const file = path.join(test.directory, "plugin.ts")
    yield* Effect.promise(async () => {
      await Bun.write(file, source)
      await Bun.write(path.join(test.directory, "opencode.json"), JSON.stringify({ plugin: [pathToFileURL(file).href] }))
    })
    return yield* self
  })

const startShell = Effect.fnUntraced(function* (id: string, input: { parent: SessionID; background: boolean }) {
  const jobs = yield* BackgroundJob.Service
  return yield* jobs.start({
    id,
    type: "bash",
    title: `sleep ${id}`,
    metadata: { parentSessionId: input.parent, ...(input.background ? { background: true } : {}) },
    run: Effect.never,
  })
})

const owner = `export default { id: "owner", async server() {
  const task = { id: "bg_1", tool: "task", title: "Explore", startedAt: 5, status: "running", wake: "queue" }
  return {
    "background.list": async (input, output) => {
      for (const item of output.items) if (item.tool === "bash") item.wake = "turn"
      if (input.sessionID === "ses_activity") output.items.push({ ...task }, { id: "broken" })
    },
    "background.wake": async (input, output) => {
      if (input.id === "bg_late") { output.wake = "turn"; output.late = true }
      if (input.id !== task.id) return
      task.wake = input.wake
      output.wake = task.wake
    },
  }
} }`

describe("background activity", () => {
  it.instance("lists the session's own background commands, without a toggle when nobody delivers their result", () =>
    Effect.gen(function* () {
      const activity = yield* BackgroundActivity.Service
      const shell = yield* startShell("bash_1", { parent: sessionID, background: true })
      yield* startShell("bash_foreground", { parent: sessionID, background: false })
      yield* startShell("bash_elsewhere", { parent: other, background: true })

      expect(yield* activity.list(sessionID)).toEqual([
        { id: "bash_1", tool: "bash", title: "sleep bash_1", startedAt: shell.started_at, status: "running" },
      ])
    }),
  )

  it.instance("a command that ended is no longer listed", () =>
    Effect.gen(function* () {
      const activity = yield* BackgroundActivity.Service
      const jobs = yield* BackgroundJob.Service
      yield* startShell("bash_1", { parent: sessionID, background: true })
      yield* jobs.cancel("bash_1")

      expect(yield* activity.list(sessionID)).toEqual([])
    }),
  )

  it.instance("plugins add their items and say what happens to a command's result; a malformed item is left out", () =>
    withPlugin(
      owner,
      Effect.gen(function* () {
        const activity = yield* BackgroundActivity.Service
        yield* startShell("bash_1", { parent: sessionID, background: true })

        expect(yield* activity.list(sessionID)).toMatchObject([
          { id: "bash_1", wake: "turn" },
          { id: "bg_1", tool: "task", wake: "queue" },
        ])
      }),
    ),
  )

  it.instance("a switch answers with what the owner did, and tells viewers", () =>
    withPlugin(
      owner,
      Effect.gen(function* () {
        const activity = yield* BackgroundActivity.Service
        const events = yield* EventV2Bridge.Service
        const changed: unknown[] = []
        const unsubscribe = yield* events.listen((event) =>
          Effect.sync(() => {
            if (event.type === BackgroundActivityEvent.Changed.type) changed.push(event.data)
          }),
        )
        yield* Effect.addFinalizer(() => unsubscribe)

        expect(yield* activity.setWake({ sessionID, id: "bg_1", wake: "turn" })).toEqual({ wake: "turn", late: false })
        expect((yield* activity.list(sessionID)).at(-1)).toMatchObject({ id: "bg_1", wake: "turn" })
        expect(changed).toEqual([{ sessionID }])
      }),
    ),
  )

  it.instance("a switch that came too late says so, and one nobody owns has no answer", () =>
    withPlugin(
      owner,
      Effect.gen(function* () {
        const activity = yield* BackgroundActivity.Service

        expect(yield* activity.setWake({ sessionID, id: "bg_late", wake: "queue" })).toEqual({ wake: "turn", late: true })
        expect(yield* activity.setWake({ sessionID, id: "bg_missing", wake: "queue" })).toBeUndefined()
      }),
    ),
  )
})
