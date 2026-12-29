import { deepStrictEqual, strictEqual } from "node:assert"
import { mkdir, symlink } from "node:fs/promises"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { ModelV2 } from "@opencode-ai/core/model"
import { Npm } from "@opencode-ai/core/npm"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { Effect } from "effect"
import { Account } from "../../src/account/account"
import { Auth } from "../../src/auth"
import { RuntimeFlags } from "../../src/effect/runtime-flags"
import { disposeInstance } from "../../src/effect/instance-registry"
import { EventV2Bridge } from "../../src/event-v2-bridge"
import { OwnerQuiescence } from "../../src/owner/quiescence"
import { Plugin } from "../../src/plugin"
import { isRecord } from "../../src/util/record"
import { AccountTest } from "../fake/account"
import { AuthTest } from "../fake/auth"
import { NpmTest } from "../fake/npm"
import { TestInstance, withTmpdirInstance } from "../fixture/fixture"

const scenario = process.argv[2]
const systemHook = "experimental.chat.system.transform"
const layer = AppNodeBuilder.build(LayerNode.group([Plugin.node, CrossSpawnSpawner.node, EventV2Bridge.node]), [
  [Auth.node, AuthTest.empty],
  [Account.node, AccountTest.empty],
  [Npm.node, NpmTest.noop],
  [RuntimeFlags.node, RuntimeFlags.layer({ disableDefaultPlugins: true })],
])

const reporting = (dispose: boolean) => `
  export const work = Promise.withResolvers()
  export const finished = Promise.withResolvers()
  export let withdraw
  export default { id: "oh-my-openagent", async server({ ownerQuiescence: owner }) {
    const registration = owner.omoIdleV1.register(() => ({
      queuedTasks: 0, runningTasks: 0, pendingParentWakes: 0, monitors: 0,
    }))
    withdraw = () => registration[Symbol.dispose]()
    return {
      [${JSON.stringify(systemHook)}]: async (_, out) => { out.system.push("reporter") },
      ${dispose ? "dispose: async () => withdraw()," : ""}
    }
  } }
`

const run = Effect.gen(function* () {
  const instance = yield* TestInstance
  const plugin = yield* Plugin.Service
  const initial = join(instance.directory, "initial.ts")
  const fresh = join(instance.directory, "fresh")
  yield* Effect.promise(() => mkdir(fresh))
  yield* Effect.promise(() => Bun.write(join(fresh, "package.json"), '{"name":"oh-my-opencode"}'))
  yield* Effect.promise(() => Bun.write(join(fresh, "index.ts"), reporting(true).replace('id: "oh-my-openagent"', 'id: "fixture-wrapper"')))
  yield* Effect.promise(() => Bun.write(initial, scenario === "clean"
    ? `export default { id: "not-omo", async server() {
      return { [${JSON.stringify(systemHook)}]: async (_, out) => { out.system.push("unrelated") } }
    } }`
    : reporting(scenario !== "missing-disposer")))

  const config = (files: readonly string[]) => Effect.promise(() => Bun.write(
    join(instance.directory, "opencode.json"), JSON.stringify({ plugin: files.map((file) => pathToFileURL(file).href) }),
  ))
  const mixed = scenario === "mixed" || scenario === "symlinked-legacy"
  const detached = mixed || scenario === "legacy" || scenario === "unidentified"
  if (detached) {
    const nested = join(instance.directory, "legacy", "dist")
    yield* Effect.promise(() => mkdir(nested, { recursive: true }))
    if (scenario !== "unidentified")
      yield* Effect.promise(() => Bun.write(join(nested, "..", "package.json"), '{"name":"oh-my-opencode"}'))
    const entry = join(nested, "entry.ts")
    yield* Effect.promise(() => Bun.write(entry, `
      import { work, finished } from ${JSON.stringify(pathToFileURL(initial).href)}
      export default async () => {
        void work.promise.then(() => finished.resolve("legacy work settled after reload"))
        return { [${JSON.stringify(systemHook)}]: async (_, out) => { out.system.push("legacy detached") } }
      }
    `))
    const configured = scenario === "symlinked-legacy" ? join(instance.directory, "linked", "plugin.ts") : entry
    if (scenario === "symlinked-legacy") {
      const linkDir = join(instance.directory, "linked")
      yield* Effect.promise(() => mkdir(linkDir))
      yield* Effect.promise(() => Bun.write(join(linkDir, "package.json"), '{"name":"unrelated-plugin"}'))
      yield* Effect.promise(() => symlink(entry, configured, "file"))
    }
    yield* config(mixed ? [initial] : [])
    process.env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ plugin: [pathToFileURL(configured).href] })
  } else if (scenario === "missing-disposer") {
    const other = join(instance.directory, "withdraw.ts")
    yield* Effect.promise(() => Bun.write(other, `
      import { withdraw } from ${JSON.stringify(pathToFileURL(initial).href)}
      export default { id: "withdraw-test", async server() {
        return { dispose: async () => withdraw() }
      } }
    `))
    yield* config([initial, other])
  } else if (scenario === "named-callable") {
    // What Meridian's plugin looks like: a bare function, no module id, in a package that names itself.
    const named = join(instance.directory, "named", "plugin")
    yield* Effect.promise(() => mkdir(named, { recursive: true }))
    yield* Effect.promise(() => Bun.write(join(named, "..", "package.json"), '{"name":"@fixture/named"}'))
    const other = join(named, "entry.ts")
    yield* Effect.promise(() => Bun.write(other, `
      export default async () => ({ [${JSON.stringify(systemHook)}]: async (_, out) => { out.system.push("named") } })
    `))
    yield* config([initial, other])
  } else {
    yield* config([initial])
  }

  const invoke = Effect.gen(function* () {
    const out = { system: [] as string[] }
    yield* plugin.trigger(systemHook, { model: {
      providerID: ProviderV2.ID.anthropic, modelID: ModelV2.ID.make("test"),
    } }, out)
    return out.system.sort()
  })
  deepStrictEqual(yield* invoke, mixed ? ["legacy detached", "reporter"]
    : detached ? ["legacy detached"] : scenario === "clean" ? ["unrelated"]
    : scenario === "named-callable" ? ["named", "reporter"] : ["reporter"])

  const owner = OwnerQuiescence.control
  const prior = owner.acquireOmoIdle()
  if (prior.status === "acquired") prior.lease[Symbol.dispose]()
  if (scenario !== "symlinked-legacy")
    strictEqual(prior.status, scenario === "missing-disposer" || scenario === "named-callable" ? "acquired" : "unknown",
      "initial scope strict acquisition")
  if (scenario === "unidentified")
    deepStrictEqual(prior, { status: "unknown",
      reason: "plugin entry.ts has neither an id nor a package.json that names it; OMO is not loaded" })
  delete process.env.OPENCODE_CONFIG_CONTENT
  yield* Effect.promise(() => disposeInstance(instance.directory, "reload"))
  yield* config([fresh])
  deepStrictEqual(yield* invoke, ["reporter"])

  const acquired = owner.acquireOmoIdle()
  if (acquired.status === "acquired") acquired.lease[Symbol.dispose]()
  if (detached) {
    const observed: unknown = yield* Effect.promise(() => import(pathToFileURL(initial).href))
    if (!isRecord(observed) || !isRecord(observed.work) || typeof observed.work.resolve !== "function" ||
        !isRecord(observed.finished) || !(observed.finished.promise instanceof Promise))
      throw new Error("legacy fixture lost its deferred work")
    observed.work.resolve()
    const settled = observed.finished.promise
    strictEqual(yield* Effect.promise(() => settled), "legacy work settled after reload")
  }
  const stale = OwnerQuiescence.acquire()
  strictEqual(owner.release(stale), true)
  using ordinary = OwnerQuiescence.lease()
  strictEqual(owner.release(stale), false)
  strictEqual(owner.commit(stale), false)
  strictEqual(owner.status().sealed, true)
  strictEqual(owner.status().omoIdle, undefined)
  strictEqual(owner.release(ordinary), true)
  strictEqual(owner.status().sealed, false)
  strictEqual(acquired.status, scenario === "clean" || scenario === "named-callable" ? "acquired" : "unknown",
    "replacement scope strict acquisition")
  if (scenario === "symlinked-legacy") strictEqual(prior.status, "unknown", "symlinked mixed scope strict acquisition")
})

await Effect.runPromise(run.pipe(withTmpdirInstance(), Effect.scoped, Effect.provide(layer)))
