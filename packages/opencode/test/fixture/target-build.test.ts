import { describe, expect, test } from "bun:test"
import { mkdir, readlink, stat, symlink } from "node:fs/promises"
import path from "node:path"
import { targetBuildFixture } from "./target-build"

const darwin = ["@ff-labs/fff-bin-darwin-arm64", "@opentui/core-darwin-arm64", "@parcel/watcher-darwin-arm64"]
const linux = process.platform === "linux" && process.arch === "x64"
const linuxLeaves = ["@ff-labs/fff-bin-linux-x64-gnu", "@opentui/core-linux-x64", "@parcel/watcher-linux-x64-glibc"]
const linuxTest = test.skipIf(!linux)

describe(linux ? "target builds" : "target builds (requires Linux x64 host leaves; does not exercise macOS signing)", () => {
  for (const [target, expected] of [
    ["darwin-arm64", darwin],
    ["linux-x64", linuxLeaves],
  ] as const) {
    linuxTest(`exact ${target} fetches and installs only the target native artifacts`, async () => {
      await using fixture = await targetBuildFixture()
      await fixture.seedLock()
      await fixture.run({ args: [`--target=${target}`] })

      expect(fixture.nativeDownloads()).toEqual(expected)
      const compiled = await fixture.compiledNativePayloads()
      expect(compiled["."]).toEqual(expected)
      expect(compiled["../core"]).toEqual(expected)
    })
  }

  linuxTest("the same target builds twice without leaving native packages in the checkout", async () => {
    await using fixture = await targetBuildFixture()
    await fixture.seedLock()
    const args = ["--target=linux-x64"]

    await fixture.run({ args })
    const afterFirst = await fixture.nativePayloads(fixture.consumers.cli)
    await fixture.run({ args })

    expect(afterFirst).toEqual([])
    expect(await fixture.nativePayloads(fixture.consumers.cli)).toEqual([])
    await expect(stat(fixture.rootModules)).rejects.toMatchObject({ code: "ENOENT" })
  })

  for (const outcome of ["success", "error"] as const) {
    linuxTest(`same-platform build restores the original hoisted host leaves on ${outcome}`, async () => {
      await using fixture = await targetBuildFixture()
      await fixture.seedLock()
      await fixture.installHost("hoisted")
      const directories = linuxLeaves.map((leaf) => path.join(fixture.rootModules, leaf))
      for (const directory of directories) await Bun.write(path.join(directory, "payload.txt"), "host-only bytes\n")
      const state = () =>
        Promise.all(
          directories.map(async (directory) => ({
            inode: (await stat(directory)).ino,
            manifest: await Bun.file(path.join(directory, "package.json")).bytes(),
            payload: await Bun.file(path.join(directory, "payload.txt")).bytes(),
          })),
        )
      const original = await state()

      const output = await fixture.run({ args: ["--target=linux-x64"], outcome })

      if (outcome === "error") expect(output).toContain("fixture compile failure")
      expect(fixture.nativeDownloads()).toEqual(linuxLeaves)
      const compiled = (await fixture.compiledNativePayloads())["."]
      expect(compiled).toEqual(expect.arrayContaining(linuxLeaves))
      expect(compiled).not.toContain("host-only bytes")
      expect(await state()).toEqual(original)
    })
  }

  linuxTest("a later placement failure restores an earlier dangling host symlink", async () => {
    await using fixture = await targetBuildFixture()
    await fixture.seedLock()
    const original = path.join(fixture.rootModules, "@opentui/core-linux-x64")
    await mkdir(path.dirname(original), { recursive: true })
    await symlink("missing-host-package", original)
    await Bun.write(path.join(fixture.rootModules, "@parcel"), "not a directory\n")

    const output = await fixture.run({ args: ["--target=linux-x64"], outcome: "error" })

    expect(output).toMatch(/mkdir.*node_modules\/@parcel/)
    expect(await readlink(original)).toBe("missing-host-package")
  })

  linuxTest("exact target rejects same-version tarball bytes that disagree with the workspace lock", async () => {
    await using fixture = await targetBuildFixture()
    await fixture.seedLock()
    const original = await fixture.lockState()
    const changed = "@opentui/core-linux-x64"
    await fixture.replaceNativeTarball(changed)

    const output = await fixture.run({ args: ["--target=linux-x64"], outcome: "integrity-error" })

    expect(output).toMatch(/integrity check failed/i)
    expect(fixture.nativeDownloads()).toContain(changed)
    expect(await fixture.nativePayloads(fixture.consumers.cli)).toEqual([])
    expect(await fixture.lockState()).toEqual(original)
  })

  for (const outcome of ["success", "error", "TERM"] as const) {
    linuxTest(`explicit target leaves build inputs unsaved on ${outcome}`, async () => {
      await using fixture = await targetBuildFixture()
      await fixture.seedLock()
      const original = await fixture.lockState()
      await fixture.run({ args: ["--target=linux-x64"], outcome })

      expect(await fixture.embeddedPage()).toBe("<main>Fixture Web UI</main>\n")
      expect(await fixture.manifests()).toEqual([...fixture.originalManifests])
      expect(await fixture.lockState()).toEqual(original)
      expect(await fixture.nativePayloads(fixture.consumers.cli)).toEqual([])
      await expect(stat(fixture.targetStage)).rejects.toMatchObject({ code: "ENOENT" })
    })
  }

  linuxTest("a build killed mid-compile leaves its stage, and the next build refuses instead of adopting it", async () => {
    await using fixture = await targetBuildFixture()
    await fixture.seedLock()
    const args = ["--target=linux-x64"]
    await fixture.run({ args, outcome: "KILL" })
    const stranded = await fixture.nativePayloads(fixture.consumers.cli)
    expect(stranded).toEqual(expect.arrayContaining(linuxLeaves))

    const output = await fixture.run({ args, outcome: "error" })

    expect(output).toContain(`An interrupted or concurrent target build left ${fixture.targetStage}`)
    expect((await stat(fixture.targetStage)).isDirectory()).toBe(true)
    expect(await fixture.nativePayloads(fixture.consumers.cli)).toEqual(stranded)
  })

  linuxTest("cross-target preparation preserves the frozen host install and lockfile", async () => {
    await using fixture = await targetBuildFixture()
    await fixture.seedLock()
    await fixture.installHost()
    const original = await fixture.lockState()
    const hostPayloads = await fixture.nativePayloads(fixture.consumers.core)
    expect(await fixture.nativePayloads(fixture.consumers.hostTool)).toContain("fixture-host-tool-linux-x64")

    await fixture.run({ args: ["--target=darwin-arm64"] })

    expect(fixture.nativeDownloads()).toEqual(darwin)
    expect(await fixture.nativePayloads(fixture.consumers.hostTool)).toContain("fixture-host-tool-linux-x64")
    const compiled = await fixture.compiledNativePayloads()
    expect(compiled["../core"]).toEqual(expect.arrayContaining(darwin))
    expect(compiled["node_modules/@opentui/core"]).toContain("@opentui/core-darwin-arm64")
    expect(compiled["../core/node_modules/@ff-labs/fff-bun"]).toContain("@ff-labs/fff-bin-darwin-arm64")
    expect(await fixture.nativePayloads(fixture.consumers.core)).toEqual(hostPayloads)
    expect(await fixture.lockState()).toEqual(original)
    expect(await fixture.manifests()).toEqual([...fixture.originalManifests])
  })

  for (const credentials of ["inherited", "dotenv"] as const) {
    linuxTest(`explicit target embeds the app without registering Sentry with ${credentials} credentials`, async () => {
      await using fixture = await targetBuildFixture()
      await fixture.seedLock()
      await fixture.run({ args: ["--target=linux-x64"], credentials })

      expect(await fixture.embeddedPage()).toBe("<main>Fixture Web UI</main>\n")
      expect(await fixture.sentryRelease()).toBe(false)
    })
  }

  for (const [mode, args] of [
    ["single", ["--single"]],
    ["full", []],
  ] as const) {
    linuxTest(`legacy ${mode} build saves the lockfile and registers Sentry with credentials from dotenv`, async () => {
      await using fixture = await targetBuildFixture()
      await fixture.run({ args, credentials: "dotenv" })

      expect(await fixture.embeddedPage()).toBe("<main>Fixture Web UI</main>\n")
      expect(await fixture.lockExists()).toBe(true)
      expect(await fixture.sentryRelease()).toBe(true)
      expect(fixture.nativeDownloads()).toEqual(
        expect.arrayContaining(["@ff-labs/fff-bin-linux-x64-musl", "@opentui/core-darwin-x64", "@parcel/watcher-freebsd-x64"]),
      )
    })
  }
})
