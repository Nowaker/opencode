import { afterEach, expect, test } from "bun:test"
import { existsSync } from "fs"
import fs from "fs/promises"
import path from "path"
import { Global } from "@opencode-ai/core/global"
import {
  copyLimit,
  deleteUndo,
  expireRemoved,
  keepRemoved,
  listRemoved,
  recoverDays,
  recoverRemoved,
  spaceLimit,
  usedSpace,
} from "../../src/snapshot/removed"
import { tmpdir } from "../fixture/fixture"

const store = path.join(Global.Path.data, "undo")
const day = 24 * 60 * 60 * 1000
const posix = process.platform === "win32" ? test.skip : test

afterEach(async () => {
  await fs.chmod(store, 0o700).catch(() => undefined)
  await fs.rm(store, { recursive: true, force: true })
})

async function removeFiles(dir: string, files: Record<string, string>) {
  for (const [name, content] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(dir, name)), { recursive: true })
    await fs.writeFile(path.join(dir, name), content)
  }
  const copies = keepRemoved({ worktree: dir })
  const names = Object.keys(files)
  const saved = await copies.save(names)
  expect([...saved.keys()].toSorted()).toEqual(names.toSorted())
  for (const name of names) await fs.rm(path.join(dir, name))
  await copies.finish(new Set([...saved.values()].map((copy) => copy.item)))
  return (await listRemoved()).find((undo) => undo.id === copies.id)!
}

test("a file whose place is taken comes back beside it, once", async () => {
  await using tmp = await tmpdir()
  const undo = await removeFiles(tmp.path, { "a/x.txt": "OLD", "a/.env": "OLD", "a/y.txt": "SAME" })
  await fs.writeFile(path.join(tmp.path, "a/x.txt"), "THE USER'S")
  await fs.writeFile(path.join(tmp.path, "a/x.recovered.txt"), "THE USER'S TOO")
  await fs.writeFile(path.join(tmp.path, "a/.env"), "NEW")
  await fs.writeFile(path.join(tmp.path, "a/y.txt"), "SAME")
  const targets = { "a/x.txt": "a/x.recovered-2.txt", "a/.env": "a/.env.recovered", "a/y.txt": "a/y.txt" }

  for (const beside of ["beside", "present"] as const) {
    const result = await recoverRemoved(undo, undo.files)
    for (const [name, target] of Object.entries(targets))
      expect(result.find((item) => item.path === name)).toEqual({
        path: name,
        target: path.join(tmp.path, target),
        result: name === "a/y.txt" ? "present" : beside,
      })
    expect(await fs.readdir(path.join(tmp.path, "a"))).toHaveLength(6)
  }
  expect(await fs.readFile(path.join(tmp.path, "a/x.txt"), "utf8")).toBe("THE USER'S")
  expect(await fs.readFile(path.join(tmp.path, "a/x.recovered.txt"), "utf8")).toBe("THE USER'S TOO")
  expect(await fs.readFile(path.join(tmp.path, "a/x.recovered-2.txt"), "utf8")).toBe("OLD")
  expect(await fs.readFile(path.join(tmp.path, "a/.env.recovered"), "utf8")).toBe("OLD")
})

test("two recoveries into the same place at once keep both files", async () => {
  await using tmp = await tmpdir()
  const names = Array.from({ length: 20 }, (_, index) => `${index}.txt`)
  const undos = [
    await removeFiles(tmp.path, Object.fromEntries(names.map((name) => [name, "ONE"]))),
    await removeFiles(tmp.path, Object.fromEntries(names.map((name) => [name, "TWO"]))),
  ]
  await Promise.all(undos.map((undo) => recoverRemoved(undo, undo.files)))
  for (const name of names) {
    const files = [name, name.replace(".txt", ".recovered.txt")].map((file) => path.join(tmp.path, file))
    expect((await Promise.all(files.map((file) => fs.readFile(file, "utf8")))).toSorted()).toEqual(["ONE", "TWO"])
  }
})

posix("a file never goes through a link that took its folder's place, but another folder can take it", async () => {
  await using tmp = await tmpdir()
  const dir = path.join(tmp.path, "project")
  const undo = await removeFiles(dir, { "a/x.txt": "OLD", "b.txt": "B" })
  await fs.rm(path.join(dir, "a"), { recursive: true })
  await fs.mkdir(path.join(tmp.path, "elsewhere"))
  await fs.symlink(path.join(tmp.path, "elsewhere"), path.join(dir, "a"))

  expect(await recoverRemoved(undo, undo.files)).toEqual([
    { path: "a/x.txt", result: "failed", error: "a is not a folder now" },
    { path: "b.txt", target: path.join(dir, "b.txt"), result: "restored" },
  ])
  expect(await fs.readdir(path.join(tmp.path, "elsewhere"))).toEqual([])
  const other = path.join(tmp.path, "other")
  expect((await recoverRemoved(undo, undo.files, other)).map((item) => item.result)).toEqual(["restored", "restored"])
  expect(await fs.readFile(path.join(other, "a/x.txt"), "utf8")).toBe("OLD")
})

test("files come back when the project folder is gone", async () => {
  await using tmp = await tmpdir()
  const dir = path.join(tmp.path, "project")
  const undo = await removeFiles(dir, { "a/x.txt": "OLD" })
  await fs.rm(dir, { recursive: true })

  expect((await recoverRemoved(undo, undo.files)).map((item) => item.result)).toEqual(["restored"])
  expect(await fs.readFile(path.join(dir, "a/x.txt"), "utf8")).toBe("OLD")
})

posix("a file that cannot be read does not make another one stay", async () => {
  await using tmp = await tmpdir()
  for (const name of ["a.txt", "locked.txt", "b.txt", "c.txt"]) await fs.writeFile(path.join(tmp.path, name), name)
  await fs.chmod(path.join(tmp.path, "locked.txt"), 0)
  const copies = keepRemoved({ worktree: tmp.path })
  expect([...(await copies.save(["locked.txt", "a.txt"])).keys()]).toEqual(["a.txt"])
  expect([...(await copies.save(["b.txt", "c.txt"])).keys()].toSorted()).toEqual(["b.txt", "c.txt"])
  await fs.chmod(path.join(tmp.path, "locked.txt"), 0o600)
})

test("a record cannot name files outside its folder or the project", async () => {
  await using tmp = await tmpdir()
  const dir = path.join(tmp.path, "project")
  const undo = await removeFiles(dir, { "x.txt": "OLD" })
  await fs.writeFile(path.join(tmp.path, "secret"), "OLD")
  const [file] = undo.files
  const bad = ["../out.txt", "a/../../out.txt", path.join(tmp.path, "out.txt"), "", ".", "a//b"].map((name) => ({ ...file!, path: name }))
  const result = await recoverRemoved(undo, [...bad, { ...file!, copy: "../../../secret" }])
  expect(result.map((item) => [item.result, item.error])).toEqual(
    result.map(() => ["failed", "the record names a file outside the project"]),
  )
  expect((await fs.readdir(tmp.path)).toSorted()).toEqual(["project", "secret"])
  expect(await fs.readdir(dir)).toEqual([])
})

test("copies take a tenth of a small disk's free space, and 2 GiB of a large one's", () => {
  const gib = 1024 ** 3
  expect(copyLimit(500 * gib, 0)).toBe(2 * gib)
  expect(copyLimit(5 * gib, 0)).toBe(gib / 2)
  // What the copies take already counts as free, or the limit would shrink with each of them.
  expect(copyLimit(4 * gib, gib)).toBe(gib / 2)
  expect(copyLimit(0, 0)).toBe(0)
})

test("a file that is too large for the copies stays, and others are still saved", async () => {
  await using tmp = await tmpdir()
  await fs.writeFile(path.join(tmp.path, "small.txt"), "SMALL")
  // Takes no space itself.
  await fs.writeFile(path.join(tmp.path, "huge.bin"), "")
  await fs.truncate(path.join(tmp.path, "huge.bin"), 3 * 1024 ** 3)
  const copies = keepRemoved({ worktree: tmp.path })

  expect([...(await copies.save(["huge.bin", "small.txt"])).keys()]).toEqual(["small.txt"])
  expect([...copies.refused]).toEqual(["huge.bin"])
  expect(await usedSpace()).toBe(5)
})

test("the copies of all undos count, and none of them goes to make room", async () => {
  await using tmp = await tmpdir()
  const undo = await removeFiles(tmp.path, { "x.txt": "OLD" })
  const other = path.join(store, "u-00000000")
  await fs.mkdir(other)
  await fs.writeFile(path.join(other, "0"), "")
  await fs.truncate(path.join(other, "0"), 2 * 1024 ** 3)
  await fs.writeFile(path.join(tmp.path, "y.txt"), "Y")
  const copies = keepRemoved({ worktree: tmp.path })

  expect((await copies.save(["y.txt"])).size).toBe(0)
  expect([...copies.refused]).toEqual(["y.txt"])
  await copies.finish(new Set())
  expect((await fs.readdir(store)).toSorted()).toEqual([undo.id, "u-00000000"].toSorted())
})

test("files saved together share the space that is left", async () => {
  await using tmp = await tmpdir()
  const other = path.join(store, "u-00000000")
  await fs.mkdir(other, { recursive: true })
  await fs.writeFile(path.join(other, "0"), "")
  const limit = await spaceLimit()
  await fs.truncate(path.join(other, "0"), 2 * 1024 ** 3 - 10)
  for (const name of ["a.txt", "b.txt"]) await fs.writeFile(path.join(tmp.path, name), "8 BYTES!")
  const copies = keepRemoved({ worktree: tmp.path })

  // On a disk with less than 20 GiB free there is no room for either.
  const fits = limit === 2 * 1024 ** 3 ? 1 : 0
  expect((await copies.save(["a.txt", "b.txt"])).size).toBe(fits)
  expect(copies.refused.size).toBe(2 - fits)
})

test("a damaged copy is reported and leaves nothing behind", async () => {
  await using tmp = await tmpdir()
  const undo = await removeFiles(tmp.path, { "x.txt": "OLD" })
  await fs.truncate(path.join(store, undo.id, undo.files[0]!.copy!), 1)

  expect(await recoverRemoved(undo, undo.files)).toEqual([
    { path: "x.txt", result: "failed", error: "the saved copy is damaged" },
  ])
  expect(existsSync(path.join(tmp.path, "x.txt"))).toBe(false)
})

test("copies go with their record a day after their time, and not before", async () => {
  await using tmp = await tmpdir()
  const undo = await removeFiles(tmp.path, { "x.txt": "OLD" })
  // Left by an undo that was killed before it wrote its record.
  const partial = path.join(store, "u-00000000")
  await fs.mkdir(partial)
  await fs.writeFile(path.join(partial, "0"), "PART")
  const end = undo.time + recoverDays * day
  const both = [undo.id, "u-00000000"].toSorted()

  await expireRemoved(end - day)
  await expireRemoved(end + day)
  await expireRemoved(end + 1.9 * day)
  expect((await fs.readdir(store)).toSorted()).toEqual(both)
  expect(await listRemoved()).toHaveLength(1)
  await expireRemoved(end + 2.1 * day)
  expect(await fs.readdir(store)).toEqual([])
  expect(await listRemoved()).toEqual([])
})

test("a clock that was far ahead for some hours costs no copies", async () => {
  await using tmp = await tmpdir()
  const undo = await removeFiles(tmp.path, { "x.txt": "OLD" })
  const ahead = undo.time + 400 * day

  await expireRemoved(ahead)
  await expireRemoved(ahead + day / 24)
  // Right again, and ahead once more the next day.
  await expireRemoved(undo.time + day / 2)
  await expireRemoved(ahead + 2 * day)
  expect((await listRemoved()).map((item) => item.id)).toEqual([undo.id])
  expect((await recoverRemoved(undo, undo.files)).map((item) => item.result)).toEqual(["restored"])
})

test("an undo that removed nothing leaves no copies, and one that removed a part keeps only that", async () => {
  await using tmp = await tmpdir()
  await fs.writeFile(path.join(tmp.path, "x.txt"), "X")
  await fs.writeFile(path.join(tmp.path, "y.txt"), "Y")
  const none = keepRemoved({ worktree: tmp.path })
  await none.save(["x.txt"])
  await none.finish(new Set())
  expect(await fs.readdir(store)).toEqual([])

  const part = keepRemoved({ worktree: tmp.path })
  await part.save(["x.txt"])
  const saved = await part.save(["y.txt"])
  // Before it is finished, a crash still leaves everything named.
  const [open] = await listRemoved()
  expect(open!.files.map((file) => file.path)).toEqual(["x.txt", "y.txt"])
  expect(open!.finished).toBeUndefined()
  await part.finish(new Set([saved.get("y.txt")!.item]))
  const [undo] = await listRemoved()
  expect(undo!.finished).toBe(true)
  expect(undo!.files.map((file) => file.path)).toEqual(["y.txt"])
  expect((await fs.readdir(path.join(store, part.id))).toSorted()).toEqual([undo!.files[0]!.copy!, "undo.json"])
})

test("deleting a copied undo folder leaves the original alone", async () => {
  await using tmp = await tmpdir()
  const undo = await removeFiles(tmp.path, { "x.txt": "X" })
  await fs.cp(path.join(store, undo.id), path.join(store, "u-c0b1ed"), { recursive: true })
  await deleteUndo((await listRemoved()).find((item) => item.id !== undo.id)!)
  expect(await fs.readdir(store)).toEqual([undo.id])
})

posix("nobody else can read the copies", async () => {
  await using tmp = await tmpdir()
  const undo = await removeFiles(tmp.path, { "x.txt": "SECRET" })
  const mode = async (file: string) => (await fs.stat(path.join(store, undo.id, file))).mode & 0o777
  expect(await mode(".")).toBe(0o700)
  expect(await mode("undo.json")).toBe(0o600)
  expect(await mode(undo.files[0]!.copy!)).toBe(0o600)
})
