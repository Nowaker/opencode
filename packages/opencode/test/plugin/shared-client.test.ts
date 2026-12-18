import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import path from "path"
import { pathToFileURL } from "url"
import { Account } from "../../src/account/account"
import { Auth } from "../../src/auth"
import { RuntimeFlags } from "../../src/effect/runtime-flags"
import { Plugin } from "../../src/plugin/index"
import { TestInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"
import { AccountTest } from "../fake/account"
import { AuthTest } from "../fake/auth"
import { NpmTest } from "../fake/npm"
import { Npm } from "@opencode-ai/core/npm"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"

const it = testEffect(
  AppNodeBuilder.build(LayerNode.group([Plugin.node, CrossSpawnSpawner.node]), [
    [Auth.node, AuthTest.empty],
    [Account.node, AccountTest.empty],
    [Npm.node, NpmTest.noop],
    [RuntimeFlags.node, RuntimeFlags.layer({ disableDefaultPlugins: true })],
  ]),
)

describe("plugin input client", () => {
  // OMO registers its continuation consumer under its client and Vibeterm's plugin looks it up under its own, so the
  // OMO input and an ordinary plugin's input must carry the same object.
  it.instance(
    "is one object for every plugin of an instance, OMO included",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const omo = path.join(test.directory, "omo.ts")
        const other = path.join(test.directory, "other.ts")
        yield* Effect.promise(() =>
          Promise.all([
            Bun.write(
              omo,
              `export const clients = []
export default { id: "oh-my-openagent", async server(input) { clients.push(input.client); return {} } }
`,
            ),
            Bun.write(
              other,
              `import { clients } from "./omo.ts"
export default { id: "unrelated-plugin", async server(input) { clients.push(input.client); return {} } }
`,
            ),
            Bun.write(
              path.join(test.directory, "opencode.json"),
              JSON.stringify({
                $schema: "https://opencode.ai/config.json",
                plugin: [pathToFileURL(omo).href, pathToFileURL(other).href],
              }),
            ),
          ]),
        )
        const plugin = yield* Plugin.Service
        yield* plugin.init()
        const fixture: { readonly clients: readonly unknown[] } = yield* Effect.promise(() =>
          import(pathToFileURL(omo).href),
        )
        expect(fixture.clients).toHaveLength(2)
        expect(fixture.clients[0]).toBe(fixture.clients[1])
      }),
    30_000,
  )
})
