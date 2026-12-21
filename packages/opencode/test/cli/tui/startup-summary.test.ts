import { expect, test } from "bun:test"
import { readdir } from "node:fs/promises"
import { join } from "node:path"
import { startupSummaryPublisher } from "../../../src/cli/tui/startup-summary"
import { tmpdir } from "../../fixture/fixture"

test("a staged summary replaces the previous line with bounded UTF-8 and clears on settle", async () => {
  await using dir = await tmpdir()
  const file = join(dir.path, "summary")
  const publish = startupSummaryPublisher(file)
  publish("previous")

  publish("Read\nconfig\u001b " + "界".repeat(600))
  const line = await Bun.file(file).text()
  expect(line).toMatch(/^Read config 界+\n$/u)
  expect(Buffer.byteLength(line)).toBe(511)
  expect(await readdir(dir.path)).toEqual(["summary"])

  publish(undefined)
  expect(await Bun.file(file).exists()).toBe(false)
})

test("a stage that has already cleaned up does not break startup or recreate its directory", async () => {
  await using dir = await tmpdir()
  const publish = startupSummaryPublisher(join(dir.path, "gone", "summary"))

  expect(() => publish("Read configuration")).not.toThrow()
  expect(await readdir(dir.path)).toEqual([])
})
