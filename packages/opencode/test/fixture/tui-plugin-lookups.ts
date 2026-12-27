// Loads the TUI plugin at argv[2] the way the TUI does and prints how often Bun asked its plugins about each package name.
import { plugin } from "bun"
import { ensureRuntimePluginSupport } from "@opentui/solid/runtime-plugin-support/configure"

const lookups: Record<string, number> = {}

// Bun asks plugins in order of registration, so this one sees every lookup before OpenTUI's does.
plugin({
  name: "lookup-counter",
  setup(build) {
    build.onResolve({ filter: /.*/ }, ({ path }) => {
      if (!/^[./]|^[a-z]+:/.test(path)) lookups[path] = (lookups[path] ?? 0) + 1
      return undefined
    })
  },
})
ensureRuntimePluginSupport()

const { default: loaded } = await import(process.argv[2]!)
console.log(JSON.stringify({ id: loaded.id, lookups }))
