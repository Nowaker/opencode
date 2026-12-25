import { expect, test } from "bun:test"
import path from "path"
import { readSmallJsonSync } from "../../src/util/persistence"
import { tmpdir } from "../fixture/fixture"

test("a small file is read at once; one that could hold up the drawing thread is left for later", async () => {
  await using tmp = await tmpdir()
  const file = (name: string) => path.join(tmp.path, name)
  await Bun.write(file("small.json"), '{"variant":{"a/b":"high"}}')
  await Bun.write(file("damaged.json"), "{")
  await Bun.write(file("large.json"), JSON.stringify("x".repeat(1024 * 1024)))
  await Bun.$`mkfifo ${file("pipe.json")}`.quiet()
  expect(readSmallJsonSync(file("small.json"))).toEqual({ value: { variant: { "a/b": "high" } } })
  expect(readSmallJsonSync(file("damaged.json"))).toEqual({ value: undefined })
  expect(readSmallJsonSync(file("missing.json"))).toEqual({ value: undefined })
  for (const later of ["large.json", "pipe.json", "."]) expect(readSmallJsonSync(file(later))).toBeUndefined()
})
