import fs from "fs/promises"
import { constants } from "fs"
import path from "path"
import { randomBytes } from "crypto"
import { Option, Schema } from "effect"
import { Global } from "@opencode-ai/core/global"

/** How long the content that an undo or redo took away can be brought back. */
export const recoverDays = 30

const Item = Schema.Struct({
  /** Below the worktree, with slashes. */
  path: Schema.String,
  /** The full mode, not only the executable bit. */
  mode: Schema.Number,
  mtime: Schema.Number,
  size: Schema.Number,
  /** The copy's name, or for a symlink its target in base64. */
  copy: Schema.optional(Schema.String),
  link: Schema.optional(Schema.String),
  /** What happened to it, when it was not removed: undo changed it back, or edits since the last undo were overwritten. */
  kind: Schema.optional(Schema.Literals(["changed", "overwritten"])),
})
export type Item = typeof Item.Type
/** A saved file, with its fingerprint from before the copy. */
export interface Saved {
  readonly print: string
  readonly item: Item
}
const Undo = Schema.Struct({
  id: Schema.String,
  time: Schema.Number,
  worktree: Schema.String,
  session: Schema.optional(Schema.Struct({ id: Schema.String, title: Schema.String })),
  files: Schema.Array(Item),
  /** Missing while the undo goes on, when it was broken off, and in records of older versions. */
  finished: Schema.optional(Schema.Boolean),
})
export type Undo = typeof Undo.Type
const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Undo))

const base = () => path.join(Global.Path.data, "undo")
const record = "undo.json"
const due = "expired"
const day = 24 * 60 * 60 * 1000
const concurrency = 16

/**
 * Keeps copies of the files one undo or redo is about to remove or overwrite, in a folder of its own. The snapshot store
 * cannot do that: it leaves out content that the project's own git has, which can go away there, and its cleanup drops a
 * second copy again. Nothing here goes through git, so filters and line endings do not change a file either.
 */
export function keepRemoved(input: Pick<Undo, "worktree" | "session">) {
  const undo = { ...input, id: `u-${randomBytes(4).toString("hex")}`, time: Date.now() }
  const folder = path.join(base(), undo.id)
  const items = new Set<Item>()
  const refused = new Set<string>()
  let next = 0
  let room = 0
  // The record appears whole or not at all, and only after the copies it names.
  const write = async (files: Item[], finished?: true) => {
    const file = path.join(folder, record)
    const sorted = files.toSorted((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    await writeSynced(`${file}.new`, JSON.stringify({ ...undo, files: sorted, finished }))
    await fs.rename(`${file}.new`, file)
    await syncFolder(folder)
  }
  const copy = async (rel: string, name: string, kind: Item["kind"]): Promise<Saved | undefined> => {
    const file = path.join(input.worktree, rel)
    const before = await fs.lstat(file, { bigint: true })
    const item = {
      path: rel,
      mode: Number(before.mode) & 0o7777,
      mtime: Number(before.mtimeMs),
      size: Number(before.size),
      ...(kind && { kind }),
    }
    if (before.isSymbolicLink()) {
      const link = (await fs.readlink(file, { encoding: "buffer" })).toString("base64")
      return { print: print(before), item: { ...item, link } }
    }
    if (!before.isFile()) return
    if (item.size > room) {
      refused.add(rel)
      return
    }
    room -= item.size
    const target = path.join(folder, name)
    await fs.copyFile(file, target, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
    await fs.chmod(target, 0o600)
    const handle = await fs.open(target, "r+")
    await handle.sync().finally(() => handle.close())
    return { print: print(before), item: { ...item, copy: name } }
  }
  return {
    id: undo.id,
    /** The files that were not saved because the copies would take too much space. */
    refused,
    /**
     * Returns the files it saved. When one has another fingerprint than its copy by now, the copy may be half old, half
     * new.
     */
    save: async (files: readonly string[], kind?: Item["kind"]) => {
      const result = new Map<string, Saved>()
      try {
        await fs.mkdir(folder, { recursive: true, mode: 0o700 })
        await syncFolder(base())
        room = (await spaceLimit()) - (await usedSpace())
        await each([...files], async (rel) => {
          const saved = await copy(rel, String(next++), kind).catch(() => undefined)
          if (!saved) return
          items.add(saved.item)
          result.set(rel, saved)
        })
        if (result.size) await write([...items])
        return result
      } catch {
        for (const saved of result.values()) items.delete(saved.item)
        return new Map<string, Saved>()
      }
    },
    /** Leaves only the files that were really taken away, and nothing when there are none. */
    finish: async (used: ReadonlySet<Item>) => {
      const files = [...items].filter((item) => used.has(item))
      if (!files.length) return remove(folder)
      await write(files, true)
      const names = new Set<string>([record, ...files.flatMap((item) => item.copy ?? [])])
      for (const name of await fs.readdir(folder)) if (!names.has(name)) await fs.rm(path.join(folder, name))
    },
  }
}

// The folder's name counts, not the id in the record: somebody may have copied the folder.
const read = async (id: string) =>
  Option.getOrUndefined(
    Option.map(decode(await fs.readFile(path.join(base(), id, record), "utf8").catch(() => "")), (undo) => ({ ...undo, id })),
  )

const folders = async () => (await fs.readdir(base()).catch(() => [])).filter((name) => /^u-[0-9a-f]+$/.test(name))

/**
 * An undo of 200 files took 10 MB, so 2 GiB hold the copies of hundreds. A disk that is nearly full gives less, because
 * undo also needs room for the files it brings back.
 */
export const copyLimit = (free: number, used: number) => Math.min(2 * 1024 ** 3, (free + used) / 10)

export const spaceLimit = async () => {
  const disk = await fs.statfs(await existing(base()))
  return copyLimit(disk.bavail * disk.bsize, await usedSpace())
}

/** What the copies of all undos take, also of those without a readable record. */
export async function usedSpace() {
  const sizes = await Promise.all((await folders()).map(folderSize))
  return sizes.reduce((sum, size) => sum + size, 0)
}

async function folderSize(id: string) {
  const undo = await read(id)
  if (undo) return undoSize(undo)
  const folder = path.join(base(), id)
  const names = await fs.readdir(folder).catch(() => [])
  const sizes = await Promise.all(names.map((name) => fs.stat(path.join(folder, name)).then((stat) => stat.size, () => 0)))
  return sizes.reduce((sum, size) => sum + size, 0)
}

export const undoSize = (undo: Undo) => undo.files.reduce((sum, item) => sum + (item.copy === undefined ? 0 : item.size), 0)

const existing = async (folder: string): Promise<string> =>
  (await lstat(folder)) || path.dirname(folder) === folder ? folder : existing(path.dirname(folder))

/** All undos that can still be brought back, the newest first. */
export async function listRemoved() {
  const undos = await Promise.all((await folders()).map(read))
  return undos.filter((undo) => undo !== undefined).toSorted((a, b) => b.time - a.time)
}

/**
 * Drops undos past their time, each with its record. One without a readable record goes by the age of its folder. The
 * first run past the time only marks the undo, and one at least a day later drops it: a clock that is far ahead for some
 * hours would otherwise take every copy at once.
 */
export async function expireRemoved(now = Date.now()) {
  for (const id of await folders()) {
    const folder = path.join(base(), id)
    const mark = path.join(folder, due)
    const marked = Number(await fs.readFile(mark, "utf8").catch(() => "0"))
    // The mark renews the folder's time, so it carries on from the first one.
    const time = (await read(id))?.time ?? (marked ? 0 : (await fs.stat(folder).catch(() => undefined))?.mtimeMs)
    if (time === undefined) continue
    if (time >= now - recoverDays * day) await fs.rm(mark, { force: true })
    else if (!marked || marked > now) await fs.writeFile(mark, String(now))
    else if (marked <= now - day) await remove(folder)
  }
}

/** Whether it may still be taking files away. One that was broken off never says that it finished. */
export const mayGoOn = (undo: Undo) => !undo.finished && undo.time > Date.now() - day

export const deleteUndo = (undo: Undo) => remove(path.join(base(), undo.id))

// Without the record first, an interrupted removal cannot leave an undo that names missing copies.
async function remove(folder: string) {
  await fs.rm(path.join(folder, record), { force: true })
  await fs.rm(folder, { recursive: true, force: true })
}

export interface Recovered {
  readonly path: string
  /** Where the file is now. */
  readonly target?: string
  readonly result: "restored" | "beside" | "present" | "failed"
  readonly error?: string
}

/**
 * Brings files back below `to`. It never overwrites anything: a file whose place is taken goes beside it. Overwritten
 * edits come first, so that they get the place when the same undo also removed a file there.
 */
export async function recoverRemoved(undo: Undo, files: readonly Item[], to = undo.worktree) {
  const result: Recovered[] = []
  const order = [...files.filter((item) => item.kind === "overwritten"), ...files.filter((item) => item.kind !== "overwritten")]
  for (const item of order)
    result.push(
      await bringBack(undo.id, item, to).catch((error) => ({
        path: item.path,
        result: "failed",
        error: error instanceof Error ? error.message : String(error),
      })),
    )
  return result
}

async function bringBack(id: string, item: Item, to: string): Promise<Recovered> {
  const steps = item.path.split(path.sep === "/" ? "/" : /[\\/]/)
  if (path.isAbsolute(item.path) || steps.some((step) => ["", ".", ".."].includes(step)) || !/^\d+$/.test(item.copy ?? "0"))
    throw new Error("the record names a file outside the project")
  const file = path.join(to, item.path)
  for (const folder of parents(item.path)) {
    const stat = await lstat(path.join(to, folder))
    if (!stat) break
    if (!stat.isDirectory()) throw new Error(`${folder} is not a folder now`)
  }
  await fs.mkdir(path.dirname(file), { recursive: true })
  const source = item.copy === undefined ? undefined : path.join(base(), id, item.copy)
  if (source && (await fs.stat(source)).size !== item.size) throw new Error("the saved copy is damaged")
  const { dir, name, ext } = path.parse(file)
  for (let index = 0; ; index++) {
    const target = index ? path.join(dir, `${name}.recovered${index > 1 ? `-${index}` : ""}${ext}`) : file
    if (await lstat(target)) {
      if (await same(target, item, source)) return { path: item.path, target, result: "present" }
      continue
    }
    const created = await create(target, item, source).catch((error) => {
      if (error.code === "EEXIST") return false
      throw error
    })
    if (created) return { path: item.path, target, result: index ? "beside" : "restored" }
  }
}

async function create(target: string, item: Item, source: string | undefined) {
  if (!source) {
    await fs.symlink(Buffer.from(item.link!, "base64"), target)
    return true
  }
  // Nobody else can read it before it has its own mode.
  const handle = await fs.open(target, "wx", 0o600)
  try {
    const from = await fs.open(source)
    try {
      const buffer = Buffer.alloc(1024 * 1024)
      for (;;) {
        const { bytesRead } = await from.read(buffer, 0, buffer.length)
        if (!bytesRead) break
        await handle.writeFile(buffer.subarray(0, bytesRead))
      }
    } finally {
      await from.close()
    }
    await handle.chmod(item.mode)
    await handle.utimes(item.mtime / 1000, item.mtime / 1000)
    return true
  } catch (error) {
    await fs.rm(target, { force: true })
    throw error
  } finally {
    await handle.close()
  }
}

async function same(target: string, item: Item, source: string | undefined) {
  const stat = await fs.lstat(target)
  if (!source) return stat.isSymbolicLink() && (await fs.readlink(target, { encoding: "buffer" })).toString("base64") === item.link
  if (!stat.isFile() || stat.size !== item.size) return false
  const [a, b] = [await fs.open(target), await fs.open(source)]
  try {
    const [x, y] = [Buffer.alloc(1024 * 1024), Buffer.alloc(1024 * 1024)]
    for (let at = 0; at < item.size; ) {
      const length = Math.min(x.length, item.size - at)
      const [one, two] = [await a.read(x, 0, length, at), await b.read(y, 0, length, at)]
      if (!one.bytesRead || one.bytesRead !== two.bytesRead) return false
      if (x.compare(y, 0, one.bytesRead, 0, one.bytesRead) !== 0) return false
      at += one.bytesRead
    }
    return true
  } finally {
    await a.close()
    await b.close()
  }
}

export const parents = (rel: string) =>
  rel
    .split("/")
    .slice(0, -1)
    .map((_, index, all) => all.slice(0, index + 1).join("/"))

const lstat = (file: string) =>
  fs.lstat(file).catch((error) => {
    if (error.code === "ENOENT") return
    throw error
  })

const print = (stat: { ino: bigint; mode: bigint; size: bigint; mtimeNs: bigint; ctimeNs: bigint }) =>
  [stat.ino, stat.mode, stat.size, stat.mtimeNs, stat.ctimeNs].join(":")

/** Differs when a file was replaced or written, and is "missing" when there is none. */
export const fingerprint = (file: string) =>
  fs
    .lstat(file, { bigint: true })
    .then(print, (error) => (error.code === "ENOENT" || error.code === "ENOTDIR" ? "missing" : "unreadable"))

async function writeSynced(file: string, text: string) {
  const handle = await fs.open(file, "w", 0o600)
  try {
    await handle.writeFile(text)
    await handle.sync()
  } finally {
    await handle.close()
  }
}

// Not every system can sync a folder.
const syncFolder = (folder: string) =>
  fs.open(folder).then(
    (handle) => handle.sync().catch(() => undefined).finally(() => handle.close()),
    () => undefined,
  )

async function each<T>(list: T[], work: (item: T) => Promise<void>) {
  const queue = list.values()
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      for (const item of queue) await work(item)
    }),
  )
}
