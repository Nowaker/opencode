import { describe, expect, test } from "bun:test"
import { Deferred, Effect, Fiber } from "effect"
import { OwnerQuiescence } from "../../src/owner/quiescence"
import { EventV2Bridge } from "../../src/event-v2-bridge"
import { Session } from "../../src/session/session"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Npm } from "@opencode-ai/core/npm"
import path from "path"
import { pathToFileURL } from "url"
import { Account } from "../../src/account/account"
import { Auth } from "../../src/auth"
import { RuntimeFlags } from "../../src/effect/runtime-flags"
import { disposeInstance } from "../../src/effect/instance-registry"
import { Plugin } from "../../src/plugin/index"

import { TestInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"
import { AccountTest } from "../fake/account"
import { AuthTest } from "../fake/auth"
import { NpmTest } from "../fake/npm"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"

const it = testEffect(
  AppNodeBuilder.build(LayerNode.group([Plugin.node, CrossSpawnSpawner.node, EventV2Bridge.node]), [
    [Auth.node, AuthTest.empty],
    [Account.node, AccountTest.empty],
    [Npm.node, NpmTest.noop],
    [RuntimeFlags.node, RuntimeFlags.layer({ disableDefaultPlugins: true })],
  ]),
)
const systemHook = "experimental.chat.system.transform"
const registerIdle = `const registration = owner.omoIdleV1.register(() => ({
  queuedTasks: 0, runningTasks: 0, pendingParentWakes: 0, monitors: 0,
}))`

function withProject<A, E, R>(source: string, self: Effect.Effect<A, E, R>) {
  return Effect.gen(function* () {
    const test = yield* TestInstance
    const file = path.join(test.directory, "plugin.ts")
    yield* Effect.all(
      [
        Effect.promise(() => Bun.write(file, source)),
        Effect.promise(() =>
          Bun.write(
            path.join(test.directory, "opencode.json"),
            JSON.stringify(
              {
                $schema: "https://opencode.ai/config.json",
                plugin: [pathToFileURL(file).href],
              },
              null,
              2,
            ),
          ),
        ),
      ],
      { discard: true, concurrency: 2 },
    )
    return yield* self
  })
}

const triggerSystemTransform = Effect.fn("PluginTriggerTest.triggerSystemTransform")(function* () {
  const plugin = yield* Plugin.Service
  const out = { system: [] as string[] }
  yield* plugin.trigger(
    systemHook,
    {
      model: {
        providerID: ProviderV2.ID.anthropic,
        modelID: ModelV2.ID.make("claude-sonnet-4-6"),
      },
    },
    out,
  )
  return out.system
})

const isolatedScope = process.env.OPENCODE_TEST_PLUGIN_SCOPE === "1"

if (isolatedScope) describe("plugin.trigger strict scope", () => {
  it.instance("a disposed plugin input cannot issue strict authority for a fresh scope", () =>
    withProject(
      `let previous, current
      export function observeAuthority() {
        const stale = previous.acquireOmoIdle()
        if (stale.status === "acquired") stale.lease[Symbol.dispose]()
        const ordinary = previous.acquire()
        if (ordinary.status === "acquired") ordinary.lease[Symbol.dispose]()
        const fresh = current.acquireOmoIdle()
        if (fresh.status !== "acquired") throw new Error("fresh scope was " + fresh.status)
        try {
          return {
            stale: stale.status,
            ordinary: ordinary.status,
            staleDuringSeal: previous.acquireOmoIdle().status,
            oldStatusSealed: previous.status().sealed,
            oldProof: previous.status().omoIdle,
            freshProofGeneration: current.status().omoIdle?.generation,
            leaseGeneration: fresh.lease.generation,
            exactReleaseViaOldInput: previous.release(fresh.lease),
          }
        } finally { fresh.lease[Symbol.dispose]() }
      }
      export default { id: "oh-my-openagent", async server({ ownerQuiescence: owner }) {
        previous = current
        current = owner
        ${registerIdle}
        return { dispose: async () => registration[Symbol.dispose]() }
      } }`,
      Effect.gen(function* () {
        const instance = yield* TestInstance
        const plugin = yield* Plugin.Service
        const reporting = pathToFileURL(path.join(instance.directory, "plugin.ts")).href
        const other = path.join(instance.directory, "nearby.ts")
        yield* Effect.promise(() => Bun.write(other, `export default { id: "unrelated-plugin", async server(input) {
          return {
            [${JSON.stringify(systemHook)}]: async (_, out) => { out.system.push(typeof input.ownerQuiescence.omoIdleV1) },
          }
        } }`))
        yield* Effect.promise(() => Bun.write(path.join(instance.directory, "opencode.json"), JSON.stringify({
          plugin: [reporting, pathToFileURL(other).href],
        })))
        yield* plugin.init()
        yield* Effect.promise(() => disposeInstance(instance.directory, "reload"))
        yield* plugin.init()
        const fixture: unknown = yield* Effect.promise(() => import(pathToFileURL(path.join(instance.directory, "plugin.ts")).href))
        if (!fixture || typeof fixture !== "object" || !("observeAuthority" in fixture) || typeof fixture.observeAuthority !== "function")
          throw new Error("plugin fixture did not expose its captured inputs")
        const observed: unknown = fixture.observeAuthority()
        expect(observed).toMatchObject({
          stale: "unknown",
          ordinary: "acquired",
          staleDuringSeal: "unknown",
          oldStatusSealed: true,
          oldProof: undefined,
          exactReleaseViaOldInput: true,
        })
        if (!observed || typeof observed !== "object" || !("leaseGeneration" in observed) || !("freshProofGeneration" in observed))
          throw new Error("plugin fixture did not produce a fresh proof")
        expect(observed.freshProofGeneration).toBe(observed.leaseGeneration)
        expect(yield* triggerSystemTransform()).toEqual(["undefined"])
      }),
    ),
  )

  it.instance("retires the real plugin-state slot only after its plugin disposes", () =>
    withProject(
      `export default { id: "oh-my-openagent", async server({ ownerQuiescence: owner }) {
        const participant = owner.omoIdleV1
        const startup = participant.reserve()
        if (startup.kind !== "admitted") throw new Error(startup.kind)
        const registration = participant.register(() => ({
          queuedTasks: 0, runningTasks: 0, pendingParentWakes: 0, monitors: 0,
        }))
        startup.hold[Symbol.dispose]()
        return { async dispose() {
          if (owner.acquireOmoIdle().status !== "unknown") throw new Error("slot was not closing")
          if (participant.reserve().kind !== "closed") throw new Error("retiring plugin could reserve")
          registration[Symbol.dispose]()
        } }
      } }`,
      Effect.gen(function* () {
        const instance = yield* TestInstance
        const plugin = yield* Plugin.Service
        yield* plugin.init()
        const owner = OwnerQuiescence.control
        const before = owner.acquireOmoIdle()
        if (before.status !== "acquired") throw new Error(before.status)
        before.lease[Symbol.dispose]()

        const survivor = OwnerQuiescence.openOmoIdleSlot()
        const registration = survivor.participant.register(() => ({
          queuedTasks: 0, runningTasks: 0, pendingParentWakes: 0, monitors: 0,
        }))
        survivor.ready()
        try {
          yield* Effect.promise(() => disposeInstance(instance.directory))
          const after = owner.acquireOmoIdle()
          if (after.status !== "acquired") throw new Error(after.status)
          using lease = after.lease
          expect(owner.status().omoIdle?.generation).toBe(lease.generation)
        } finally {
          survivor.beginClose()
          registration[Symbol.dispose]()
          survivor.close(true)
        }
      }),
    ),
  )
})

if (!isolatedScope) describe("plugin.trigger", () => {
  const scenarios = ["clean", "named-callable", "mixed", "legacy", "unidentified", "missing-disposer", "symlinked-legacy"] as const
  for (const scenario of [...scenarios, "scope-authority"] as const) {
    test(`plugin-state retirement ${scenario} preserves the owner's coverage boundary`, async () => {
      const scope = scenario === "scope-authority"
      const child = Bun.spawn(
        scope
          ? [process.execPath, "test", "test/plugin/trigger.test.ts"]
          : [process.execPath, "test/fixtures/plugin-omo-retirement.ts", scenario],
        {
          cwd: path.resolve(import.meta.dir, "../.."),
          env: { ...process.env, OPENCODE_TEST_PLUGIN_SCOPE: scope ? "1" : "0" },
          stdout: "pipe",
          stderr: "pipe",
        },
      )
      try {
        const [code, output, errors] = await Promise.all([
          child.exited,
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
        ])
        if (code !== 0) throw new Error(`${output}${errors}`)
      } finally {
        if (child.exitCode === null) child.kill("SIGTERM")
        await child.exited
      }
    }, 15_000)
  }

  it.instance("delivers events after an abandoned seal instead of dropping them", () =>
    withProject("export default async () => ({})", Effect.gen(function* () {
      const plugin = yield* Plugin.Service
      const hooks = yield* plugin.list()
      const delivered = yield* Deferred.make<void>()
      const received: string[] = []
      const hook = hooks[0]
      if (!hook) throw new Error("plugin did not load")
      hook.event = async ({ event }) => {
        received.push(event.type)
        Deferred.doneUnsafe(delivered, Effect.void)
      }
      const events = yield* EventV2Bridge.Service
      {
        using seal = OwnerQuiescence.lease()
        yield* events.publish(Session.Event.Error, { error: { name: "UnknownError", data: { message: "probe" } } })
        expect(received).toEqual([])
      }
      yield* Deferred.await(delivered)
      expect(received).toEqual([Session.Event.Error.type])
    })),
  )

  for (const name of ["experimental.session.step.failed", "experimental.session.step.retry"] as const)
    it.instance(`${name} no longer holds the owner once its caller has given up on it`, () =>
      withProject("export default async () => ({})", Effect.gen(function* () {
        const plugin = yield* Plugin.Service
        const asked = yield* Deferred.make<void>()
        const hook = (yield* plugin.list())[0]
        if (!hook) throw new Error("plugin did not load")
        hook[name] = () => {
          // Only once the caller waits for the answer: waking the test in here would end the call before it does.
          queueMicrotask(() => Deferred.doneUnsafe(asked, Effect.void))
          return new Promise<void>(() => {})
        }
        const before = OwnerQuiescence.status().active
        const route = { agent: "build", providerID: "test", modelID: "test-model", variant: null }
        const waiting = yield* (name === "experimental.session.step.failed"
          ? plugin.trigger(name, { version: 1, sessionID: "ses_a", messageID: "msg_a", route, error: { name: "APIError" }, toolCalled: false }, {})
          : plugin.trigger(name, { version: 1, sessionID: "ses_a" }, {})).pipe(Effect.forkChild)
        yield* Deferred.await(asked)
        expect(OwnerQuiescence.status().active).toBe(before + 1)
        yield* Fiber.interrupt(waiting)
        expect(OwnerQuiescence.status().active).toBe(before)
      })),
    )

  it.instance("runs synchronous hooks without crashing", () =>
    withProject(
      [
        "export default async () => ({",
        `  ${JSON.stringify(systemHook)}: (_input, output) => {`,
        '    output.system.unshift("sync")',
        "  },",
        "})",
        "",
      ].join("\n"),
      Effect.gen(function* () {
        expect(yield* triggerSystemTransform()).toEqual(["sync"])
      }),
    ),
  )

  it.instance("awaits asynchronous hooks", () =>
    withProject(
      [
        "export default async () => ({",
        `  ${JSON.stringify(systemHook)}: async (_input, output) => {`,
        "    await Bun.sleep(1)",
        '    output.system.unshift("async")',
        "  },",
        "})",
        "",
      ].join("\n"),
      Effect.gen(function* () {
        expect(yield* triggerSystemTransform()).toEqual(["async"])
      }),
    ),
  )
})
