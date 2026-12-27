import { expect, test } from "bun:test"
import path from "path"
import { tmpdir } from "../../fixture/fixture"

// Other TUI tests leave OpenTUI's loader active, which rewrites this file as well. It must not find the plugin's imports here.
const quote = '"'

test("a tui plugin's package names are looked up once, not until the stack overflows", async () => {
  await using tmp = await tmpdir({
    init: async (dir) => {
      const pkg = path.join(dir, "node_modules", "dotted.pkg")
      await Bun.write(
        path.join(pkg, "package.json"),
        JSON.stringify({ name: "dotted.pkg", type: "module", main: "index.js" }),
      )
      await Bun.write(path.join(pkg, "index.js"), `export const id = "demo.dotted"\n`)
      await Bun.write(
        path.join(dir, "plugin.ts"),
        `import { createSignal } from ${quote}solid-js${quote}
import { id } from ${quote}dotted.pkg${quote}

// Tells a process started from ${quote}missing.ts${quote} apart from ${quote}a process that
// only mentions other.ts${quote}.
export default { id, tui: async () => void createSignal(0) }
`,
      )
    },
  })

  const run = Bun.spawnSync(
    [
      process.execPath,
      path.join(import.meta.dir, "../../fixture/tui-plugin-lookups.ts"),
      path.join(tmp.path, "plugin.ts"),
    ],
    { cwd: path.join(import.meta.dir, "../../.."), stdout: "pipe", stderr: "pipe" },
  )
  expect(run.stderr.toString()).toBe("")

  const { id, lookups } = JSON.parse(run.stdout.toString()) as { id: string; lookups: Record<string, number> }
  expect(id).toBe("demo.dotted")
  expect(Object.keys(lookups).filter((name) => name.includes("\n"))).toEqual([])
  expect(lookups["missing.ts"]).toBeLessThanOrEqual(2)
  expect(Object.values(lookups).filter((count) => count > 4)).toEqual([])
})
