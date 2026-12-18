import { expect, test } from "bun:test"
import { targetBuildFixture } from "./target-build"

// Exercise the stock Linux toolchain without involving the macOS signing step.
if (process.platform === "linux") {
  for (const outcome of ["success", "error", "TERM"] as const) {
    test(`explicit target installs foreign native packages without saving its inputs on ${outcome}`, async () => {
      await using fixture = await targetBuildFixture()
      await fixture.run({ args: ["--target=linux-x64"], outcome })

      expect(await fixture.embeddedPage()).toBe("<main>Fixture Web UI</main>\n")
      expect(await fixture.nativePayloads()).toEqual(["fixture core\n", "fixture watcher\n", "fixture finder\n"])
      expect(await fixture.manifests()).toEqual([...fixture.originalManifests])
      expect(await fixture.lockExists()).toBe(false)
    })
  }

  test("explicit target does not rewrite an existing workspace lockfile", async () => {
    await using fixture = await targetBuildFixture()
    await fixture.seedLock()
    const original = await fixture.lockState()

    await fixture.run({ args: ["--target=linux-x64"] })

    expect(await fixture.lockState()).toEqual(original)
  })

  for (const credentials of ["inherited", "dotenv"] as const) {
    test(`explicit target embeds the app without registering Sentry with ${credentials} credentials`, async () => {
      await using fixture = await targetBuildFixture()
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
    })
  }
}
