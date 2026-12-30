import { expect, setDefaultTimeout, test } from "bun:test"
import path from "node:path"
import { pathToFileURL } from "node:url"
import SidebarFooter from "../../src/feature-plugins/sidebar/footer"
import { tmpdir } from "../fixture/fixture"
import { withPrompt } from "../fixture/prompt-app"
import { json } from "../fixture/tui-sdk"

// The first test in the file also pays for starting the whole app.
setDefaultTimeout(60_000)

async function footer(plugin: string, names?: string[]) {
  let rows: string[] = []
  await withPrompt(
    async (rig) => {
      rows = (await rig.settle()).split("\n").map((line) => line.slice(118).trim())
    },
    {
      width: 160,
      plugins: [SidebarFooter],
      config: { sidebar: { plugin_versions: names } },
      fetch: (url) => (url.pathname === "/config" ? json({ plugin: [plugin] }) : undefined),
    },
  )
  return rows.slice(rows.findIndex((row) => row.includes("OpenCode"))).filter(Boolean)
}

test("sidebar.plugin_versions adds the version of a plugin's checkout below OpenCode's", async () => {
  await using tmp = await tmpdir()
  const directory = path.join(tmp.path, "oh-my-openagent")
  await Bun.write(path.join(directory, "package.json"), JSON.stringify({ version: "5.1.90" }))
  const spec = pathToFileURL(directory).href
  expect((await footer(spec, ["OhMyOpenAgent", "missing"])).slice(1)).toEqual(["• OhMyOpenAgent 5.1.90"])
  expect((await footer(spec)).slice(1)).toEqual([])
  // Neither a package from npm, whose installed version is not known here, nor a checkout that is gone.
  expect((await footer("oh-my-openagent@latest", ["OhMyOpenAgent"])).slice(1)).toEqual([])
  const gone = pathToFileURL(path.join(tmp.path, "gone/oh-my-openagent")).href
  expect((await footer(gone, ["OhMyOpenAgent"])).slice(1)).toEqual([])
})
