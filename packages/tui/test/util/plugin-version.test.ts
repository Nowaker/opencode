import { expect, test } from "bun:test"
import { $ } from "bun"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { findPlugin, pluginVersion } from "../../src/util/plugin-version"
import { tmpdir } from "../fixture/fixture"

test("a plugin is found by its directory's or its package's name", () => {
  const specs = ["file:///work/tools/route-plugin/index.ts", "file:///work/oh-my-openagent", "@scope/other@1.2.3"]
  expect(findPlugin(specs, "OhMyOpenAgent")).toBe(specs[1])
  expect(findPlugin(specs, "route plugin")).toBe(specs[0])
  expect(findPlugin(specs, "@scope/other")).toBe(specs[2])
  expect(findPlugin(specs, "missing")).toBeUndefined()
})

test("a plugin's version counts the commits its checkout is ahead of the release", async () => {
  await using tmp = await tmpdir()
  const plugin = path.join(tmp.path, "oh-my-openagent")
  const spec = pathToFileURL(plugin).href
  const git = (...args: string[]) =>
    $`git -c user.name=t -c user.email=t@example.invalid -c commit.gpgsign=false -C ${plugin} ${args}`.quiet().text()
  await Bun.write(path.join(plugin, "package.json"), JSON.stringify({ name: "oh-my-opencode", version: "5.1.90" }))
  expect(await pluginVersion(spec)).toBe("5.1.90")

  await git("init", "-q")
  await git("add", ".")
  await git("commit", "-qm", "release: v5.1.90")
  expect(await pluginVersion(spec)).toBe("5.1.90")
  const release = (await git("rev-parse", "HEAD")).slice(0, 7)
  await git("commit", "-q", "--allow-empty", "-m", "fix: one")
  await git("commit", "-q", "--allow-empty", "-m", "fix: two")
  expect(await pluginVersion(spec)).toBe(`5.1.90-vt-2-${release}`)

  // A plugin in a directory of a larger repository has its own version only.
  await Bun.write(path.join(plugin, "nested/package.json"), JSON.stringify({ version: "0.1.0" }))
  await Bun.write(path.join(plugin, "nested/index.ts"), "")
  expect(await pluginVersion(pathToFileURL(path.join(plugin, "nested/index.ts")).href)).toBe("0.1.0")

  expect(await pluginVersion("other@1.2.3")).toBe("1.2.3")
  expect(await pluginVersion(pathToFileURL(path.join(tmp.path, "gone")).href)).toBeUndefined()
})
