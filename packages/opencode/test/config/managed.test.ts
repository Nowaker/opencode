import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test"
import path from "path"
import { ConfigManaged } from "@/config/managed"
import { tmpdir } from "../fixture/fixture"

describe.skipIf(process.platform !== "darwin")("macOS managed preferences override", () => {
  let previous: string | undefined

  beforeEach(() => {
    previous = process.env.OPENCODE_TEST_MANAGED_PREFERENCES_PATH
  })

  afterEach(() => {
    if (previous === undefined) delete process.env.OPENCODE_TEST_MANAGED_PREFERENCES_PATH
    else process.env.OPENCODE_TEST_MANAGED_PREFERENCES_PATH = previous
  })

  test("loads a fixture plist and strips its MDM metadata", async () => {
    await using tmp = await tmpdir()
    const plist = path.join(tmp.path, "managed fixture.plist")
    await Bun.write(
      plist,
      `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
  <dict>
    <key>model</key><string>fixture/managed-model</string>
    <key>PayloadVersion</key><integer>1</integer>
  </dict>
</plist>`,
    )
    process.env.OPENCODE_TEST_MANAGED_PREFERENCES_PATH = plist

    const managed = await ConfigManaged.readManagedPreferences()

    expect(managed?.source).toBe(`mobileconfig:${plist}`)
    expect(JSON.parse(managed?.text ?? "{}")).toEqual({ model: "fixture/managed-model" })
  })

  test.each(["missing", "invalid"])("does not probe host paths when the override is %s", async (kind) => {
    await using tmp = await tmpdir()
    const plist = path.join(tmp.path, "managed.plist")
    if (kind === "invalid") await Bun.write(plist, "not a plist")
    process.env.OPENCODE_TEST_MANAGED_PREFERENCES_PATH = plist

    // Observe real filesystem checks even on hosts without managed preferences.
    const exists = spyOn(await import("fs"), "existsSync")
    try {
      const managed = await ConfigManaged.readManagedPreferences()

      expect(exists.mock.calls.filter(([file]) => String(file).startsWith("/Library/Managed Preferences/"))).toEqual([])
      expect(managed).toBeUndefined()
    } finally {
      exists.mockRestore()
    }
  })
})
