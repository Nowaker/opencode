import { expect, test } from "bun:test"
import { createOnDemand } from "../../src/util/on-demand"

function rig() {
  const reads: PromiseWithResolvers<void>[] = []
  const list = createOnDemand(() => {
    const read = Promise.withResolvers<void>()
    reads.push(read)
    return read.promise
  })
  return { reads, list }
}

test("a list is read once for everybody who asks", async () => {
  const { reads, list } = rig()
  expect([list.status(), reads.length]).toEqual(["idle", 0])
  const askers = [list.load(), list.load()]
  expect([list.status(), reads.length]).toEqual(["loading", 1])
  reads[0].resolve()
  await Promise.all(askers)
  await list.load()
  expect([list.status(), reads.length]).toEqual(["ready", 1])
})

test("a change reads the list again only when somebody has asked for it", async () => {
  const { reads, list } = rig()
  await list.changed()
  expect([list.status(), reads.length]).toEqual(["idle", 0])
  const first = list.load()
  reads[0].resolve()
  await first
  const again = list.changed()
  // What was read before stays usable meanwhile.
  expect([list.status(), reads.length]).toEqual(["ready", 2])
  reads[1].resolve()
  await again
  expect(list.status()).toBe("ready")
})

test("a change during a read makes one more read, however many changes there were", async () => {
  const { reads, list } = rig()
  const loaded = list.load()
  void list.changed()
  void list.changed()
  reads[0].resolve()
  while (reads.length < 2) await Promise.resolve()
  expect(list.status()).toBe("loading")
  reads[1].resolve()
  await loaded
  expect([list.status(), reads.length]).toEqual(["ready", 2])
})

test("a read that fails after a change came in is made again at once", async () => {
  const { reads, list } = rig()
  const loaded = list.load()
  void list.changed()
  reads[0].reject(new Error("down"))
  while (reads.length < 2) await new Promise((resolve) => setImmediate(resolve))
  reads[1].resolve()
  await loaded
  expect([list.status(), reads.length]).toEqual(["ready", 2])
})

test("a failed read is tried again by the next one who asks", async () => {
  const { reads, list } = rig()
  const failed = list.load()
  reads[0].reject(new Error("down"))
  await expect(failed).rejects.toThrow("down")
  await list.changed()
  expect([list.status(), reads.length]).toEqual(["failed", 1])
  const loaded = list.load()
  reads[1].resolve()
  await loaded
  expect([list.status(), reads.length]).toEqual(["ready", 2])
})
