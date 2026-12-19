import { expect, test } from "bun:test"
import { targetBuildFixture } from "./target-build"

const darwin = ["@ff-labs/fff-bin-darwin-arm64", "@opentui/core-darwin-arm64", "@parcel/watcher-darwin-arm64"]
const linux = ["@ff-labs/fff-bin-linux-x64-gnu", "@opentui/core-linux-x64", "@parcel/watcher-linux-x64-glibc"]

// Exercise the stock Linux toolchain without involving the macOS signing step.
if (process.platform === "linux") {
  for (const [target, expected] of [
    ["darwin-arm64", darwin],
    ["linux-x64", linux],
  ] as const) {
    test(`exact ${target} fetches and installs only the target native artifacts`, async () => {
      await using fixture = await targetBuildFixture()
      await fixture.seedLock()
      await fixture.run({ args: [`--target=${target}`] })

      expect(fixture.nativeDownloads()).toEqual(expected)
      expect(await fixture.nativePayloads(fixture.consumers.cli)).toEqual(expected)
      expect(await fixture.nativePayloads(fixture.consumers.core)).toEqual(expected)
    })
  }

  test("exact target rejects same-version tarball bytes that disagree with the workspace lock", async () => {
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
    test(`explicit target leaves build inputs unsaved on ${outcome}`, async () => {
      await using fixture = await targetBuildFixture()
      await fixture.seedLock()
      const original = await fixture.lockState()
      await fixture.run({ args: ["--target=linux-x64"], outcome })

      expect(await fixture.embeddedPage()).toBe("<main>Fixture Web UI</main>\n")
      expect(await fixture.manifests()).toEqual([...fixture.originalManifests])
      expect(await fixture.lockState()).toEqual(original)
    })
  }

  test("cross-target preparation preserves the frozen host install and lockfile", async () => {
    await using fixture = await targetBuildFixture()
    await fixture.seedLock()
    await fixture.installHost()
    const original = await fixture.lockState()
    expect(await fixture.nativePayloads(fixture.consumers.hostTool)).toContain("fixture-host-tool-linux-x64")

    await fixture.run({ args: ["--target=darwin-arm64"] })

    expect(fixture.nativeDownloads()).toEqual(darwin)
    expect(await fixture.nativePayloads(fixture.consumers.hostTool)).toContain("fixture-host-tool-linux-x64")
    expect(await fixture.nativePayloads(fixture.consumers.core)).toEqual(expect.arrayContaining(darwin))
    expect(await fixture.nativePayloads(fixture.consumers.openTui)).toContain("@opentui/core-darwin-arm64")
    expect(await fixture.nativePayloads(fixture.consumers.fff)).toContain("@ff-labs/fff-bin-darwin-arm64")
    expect(await fixture.lockState()).toEqual(original)
    expect(await fixture.manifests()).toEqual([...fixture.originalManifests])
  })

  for (const credentials of ["inherited", "dotenv"] as const) {
    test(`explicit target embeds the app without registering Sentry with ${credentials} credentials`, async () => {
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
    test(`legacy ${mode} build saves the lockfile and registers Sentry with credentials from dotenv`, async () => {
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
}
