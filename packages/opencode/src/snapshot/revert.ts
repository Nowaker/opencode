import fs from "fs/promises"
import path from "path"
import { Effect } from "effect"
import { FSUtil } from "@opencode-ai/core/fs-util"

/** Why undo left a file as it is. */
export type KeptReason =
  | "outside"
  | "missing"
  | "symlink"
  | "repository"
  | "ignored"
  | "rules"
  | "hidden"
  | "folder"
  | "file"
  | "unreadable"
  | "failed"
/** What a failed restore did to a file, which is then not as it was. */
export type Damage = "lost" | "changed"
export interface Kept {
  readonly file: string
  readonly reason: KeptReason | Damage
}
export const keptReasons: Record<KeptReason, string> = {
  outside: "undo never touches paths outside the worktree",
  missing: "the snapshot store no longer has the earlier version",
  symlink: "a folder on the way is now a symlink",
  repository: "another repository or worktree is there",
  ignored: "git ignores such files",
  rules: "the earlier .gitignore could not be restored, so git might have ignored such files",
  hidden: "an earlier snapshot already has it, so the session did not create it",
  folder: "a folder with other files is in the way",
  file: "a file is in the place of a folder",
  unreadable: "the current state could not be read",
  failed: "the change failed",
}

interface Op {
  /** The place of its patch in the list. */
  readonly step: number
  readonly hash: string
  readonly rel: string
}
interface Entry {
  readonly type: string
  readonly id: string
}
interface Result {
  readonly code: number
  readonly text: string
  readonly stderr: string
}

const batch = 100
// Names are names: not patterns, not quoted, and not converted between Unicode forms.
const literal = ["--literal-pathspecs", "-c", "core.precomposeunicode=false"]

/**
 * Puts files back to the version each patch names, the earliest patch first. It deletes a file only when the snapshot is
 * readable and has no such file. Whatever it cannot read or tell apart stays as it is and is returned with the reason.
 */
export const revertFiles = Effect.fnUntraced(function* (input: {
  readonly worktree: string
  readonly patches: readonly { readonly hash: string; readonly files: readonly string[] }[]
  /** The snapshot from before the first step, empty when there is none. That step may have no patch of its own. */
  readonly first: string
  /** Runs git on the snapshot store, with options that go before the subcommand. */
  readonly git: (options: string[], command: string[], stdin?: string) => Effect.Effect<Result>
  /** The files git ignores in the worktree now, or undefined when that cannot be read. */
  readonly ignored: (files: string[]) => Effect.Effect<Set<string> | undefined>
}) {
  const kept: Kept[] = []
  const at = (rel: string) => path.join(input.worktree, rel)
  const keep = Effect.fnUntraced(function* (file: string, reason: Kept["reason"], detail?: Record<string, unknown>) {
    yield* Effect.logWarning("revert did not undo a file", { file, reason, ...detail })
    kept.push({ file, reason })
  })

  const fold = yield* folding(input.worktree)
  const locate = yield* locator(input.worktree)
  const ops: Op[] = []
  const seen = new Set<string>()
  for (const [step, patch] of input.patches.entries()) {
    for (const file of patch.files) {
      const rel = yield* locate(file)
      const key = rel === undefined ? file : fold(rel)
      if (seen.has(key)) continue
      seen.add(key)
      if (rel === undefined) yield* keep(file, "outside", { hash: patch.hash })
      if (rel !== undefined) ops.push({ step, hash: patch.hash, rel })
    }
  }

  const parse = (text: string) =>
    text.split("\0").flatMap((line) => {
      const match = /^\d+ (\w+) ([0-9a-f]+)\t([^]+)$/.exec(line)
      return match ? [{ rel: match[3]!, entry: { type: match[1]!, id: match[2]! } satisfies Entry }] : []
    })
  const listTree = Effect.fnUntraced(function* (hash: string, list: Op[]) {
    const result = yield* input.git(literal, ["ls-tree", "-z", hash, "--", ...list.map((op) => op.rel)])
    return result.code === 0 ? new Map(parse(result.text).map((item) => [item.rel, item.entry])) : undefined
  })
  // Where the disk takes two spellings for one file, a name the snapshot lacks can be a file it has. One listing is
  // held at a time, because it names every file of the snapshot.
  const listing: { hash?: string; files?: Map<string, { rel: string; entry: Entry }> } = {}
  const twin = Effect.fnUntraced(function* (hash: string, rel: string) {
    if (!fold.applies(rel)) return
    if (listing.hash !== hash) {
      listing.files = undefined
      const result = yield* input.git(literal, ["ls-tree", "-r", "-z", hash])
      listing.hash = hash
      listing.files =
        result.code === 0 ? new Map(parse(result.text).map((item) => [fold(item.rel), item])) : undefined
    }
    if (!listing.files) return { rel, entry: "unreadable" as const }
    return listing.files.get(fold(rel))
  })
  /** What a snapshot has under these paths. A path that was a folder then was not this file. */
  const find = Effect.fnUntraced(function* (hash: string, list: Op[]) {
    const result = new Map<Op, { rel: string; entry: Entry | "unreadable" }>()
    for (const chunk of chunks(list)) {
      const all = hash ? yield* listTree(hash, chunk) : undefined
      if (!all && !(hash && (yield* input.git([], ["cat-file", "-e", `${hash}^{tree}`])).code === 0)) {
        for (const op of chunk) result.set(op, { rel: op.rel, entry: "unreadable" })
        continue
      }
      for (const op of chunk) {
        // One damaged folder in the snapshot must not hide the rest.
        const names = all ?? (yield* listTree(hash, [op]))
        const direct = names?.get(op.rel)
        const found = !names
          ? { rel: op.rel, entry: "unreadable" as const }
          : direct
            ? { rel: op.rel, entry: direct }
            : yield* twin(hash, op.rel)
        if (found && (found.entry === "unreadable" || found.entry.type !== "tree")) result.set(op, found)
      }
    }
    return result
  })

  const isRule = (rel: string) => path.posix.basename(fold(rel)) === ".gitignore"
  const absent: Op[] = []
  const tracked: (Op & { readonly id: string })[] = []
  for (const [hash, list] of Map.groupBy(ops, (op) => op.hash)) {
    const found = yield* find(hash, list)
    for (const op of list) {
      const item = found.get(op)
      if (!item) {
        absent.push(op)
        continue
      }
      if (item.entry === "unreadable") {
        yield* keep(at(op.rel), "missing", { hash })
        continue
      }
      if (item.entry.type !== "blob") {
        yield* keep(at(op.rel), "repository", { hash })
        continue
      }
      tracked.push({ ...op, rel: item.rel, id: item.entry.id })
    }
  }
  // Steps restore in their own order.
  tracked.sort((a, b) => a.step - b.step)

  // One step can hide a file from the snapshots, mostly by a new .gitignore, and a later one show it again. It then looks
  // created there, but the snapshot from before it was hidden has it. The first snapshot has every file that was there
  // before all steps, and the others are for files made since. A snapshot that cannot be read may have had the file.
  const hidden = new Set<Op>()
  const looked = new Set<string>()
  const earlier = [
    { step: -1, hash: input.first },
    ...input.patches.flatMap((patch, step) =>
      patch.files.some((file) => isRule(file.replaceAll(path.sep, "/"))) ? [{ step, hash: patch.hash }] : [],
    ),
  ]
  for (const { step, hash } of earlier) {
    if (looked.has(hash)) continue
    looked.add(hash)
    const later = absent.filter((op) => op.step > step && op.hash !== hash && !hidden.has(op))
    for (const [op, item] of yield* find(hash, later)) {
      hidden.add(op)
      yield* keep(at(op.rel), item.entry === "unreadable" ? "missing" : "hidden", { hash })
    }
  }
  const created = absent.filter((op) => !hidden.has(op))

  // git removes the current file before it finds that the earlier content is gone.
  const blobs = tracked.length
    ? yield* input.git([], ["cat-file", "--batch-check"], tracked.map((op) => op.id).join("\n") + "\n")
    : undefined
  const present = new Set(
    blobs?.code === 0 ? blobs.text.split("\n").flatMap((line) => /^([0-9a-f]+) blob /.exec(line)?.[1] ?? []) : [],
  )
  const restorable: Op[] = []
  for (const op of tracked) {
    if (present.has(op.id)) restorable.push(op)
    if (!present.has(op.id)) yield* keep(at(op.rel), "missing", { hash: op.hash })
  }

  const restored = new Set<string>()
  const restore = Effect.fnUntraced(function* (list: Op[]) {
    const checkout = (chunk: Op[]) =>
      input.git(literal, ["checkout", chunk[0]!.hash, "--", ...chunk.map((op) => op.rel)])
    for (const run of runs(list)) {
      const ready: Op[] = []
      for (const op of run) {
        const blocked = yield* restoreBlocked(input.worktree, op.rel, restored)
        if (blocked) yield* keep(at(op.rel), blocked, { hash: op.hash })
        if (!blocked) ready.push(op)
      }
      if (!ready.length) continue
      yield* Effect.logInfo("reverting", { hash: ready[0]!.hash, files: ready.length })
      const before = new Map<Op, string>()
      for (const op of ready) before.set(op, yield* fingerprint(at(op.rel)))
      const all = yield* checkout(ready)
      for (const op of ready) {
        const result = all.code === 0 || ready.length === 1 ? all : yield* checkout([op])
        if (result.code === 0) {
          restored.add(op.rel)
          continue
        }
        // git removes the current file before it writes the earlier one, so a failure can leave neither.
        const after = yield* fingerprint(at(op.rel))
        const reason = after === before.get(op) ? "failed" : after === "missing" ? "lost" : "changed"
        yield* keep(at(op.rel), reason, { hash: op.hash, stderr: result.stderr })
      }
    }
  })

  const createdPaths = new Set(created.map((op) => op.rel))
  // Folders whose earlier ignore rules are unknown.
  const unruled: string[] = []
  const remove = Effect.fnUntraced(function* (list: Op[]) {
    const removable: Op[] = []
    for (const op of list) {
      const state = yield* kind(at(op.rel))
      // A folder here holds files of its own, which the patches list when the session made them.
      if (state === "missing" || state === "folder") continue
      if (state === "unreadable") {
        yield* keep(at(op.rel), state, { hash: op.hash })
        continue
      }
      if (unruled.some((folder) => folder === "." || fold(op.rel).startsWith(`${fold(folder)}/`))) {
        yield* keep(at(op.rel), "rules", { hash: op.hash })
        continue
      }
      const blocked = yield* removeBlocked(input.worktree, op.rel)
      // Removing the link takes this path away with it.
      if (blocked?.reason === "symlink" && createdPaths.has(blocked.folder)) continue
      if (blocked) yield* keep(at(op.rel), blocked.reason, { hash: op.hash })
      if (!blocked) removable.push(op)
    }
    if (!removable.length) return
    const ignored = yield* input.ignored(removable.map((op) => op.rel))
    for (const op of removable) {
      if (!ignored || ignored.has(op.rel)) {
        yield* keep(at(op.rel), ignored ? "ignored" : "unreadable", { hash: op.hash })
        continue
      }
      yield* Effect.logInfo("file did not exist in snapshot, deleting", { file: at(op.rel), hash: op.hash })
      const failed = yield* attempt(() => fs.unlink(at(op.rel)))
      if (failed instanceof Error && !gone(failed)) yield* keep(at(op.rel), "failed", { error: failed.message })
    }
  })

  // The earlier .gitignore files come first. A file they ignore was there unseen before the session listed it, so the
  // session need not have made it.
  yield* remove(created.filter((op) => isRule(op.rel)))
  const rules: Op[] = []
  for (const op of restorable.filter((op) => isRule(op.rel))) {
    if (!(yield* restoreBlocked(input.worktree, op.rel, restored))) rules.push(op)
  }
  yield* restore(rules)
  unruled.push(
    ...[
      ...kept
        .filter((item) => item.reason !== "outside")
        .map((item) => ({ rel: path.relative(input.worktree, item.file).split(path.sep).join("/") })),
      ...restorable.filter((op) => !rules.includes(op)),
    ]
      .filter((item) => isRule(item.rel))
      .map((item) => path.posix.dirname(item.rel)),
  )
  yield* remove(created.filter((op) => !isRule(op.rel)))
  yield* restore(restorable.filter((op) => !rules.includes(op)))
  return kept
})

type Fold = ((rel: string) => string) & { readonly applies: (rel: string) => boolean }

/** One key for all spellings the worktree's disk takes for the same file. */
const folding = Effect.fnUntraced(function* (worktree: string) {
  const [lower, upper] = yield* Effect.all([".git", ".GIT"].map((name) => attempt(() => fs.lstat(path.join(worktree, name)))))
  const cases =
    !!lower && !!upper && !(lower instanceof Error) && !(upper instanceof Error) && lower.ino === upper.ino && lower.dev === upper.dev
  const unicode = process.platform === "darwin"
  const form = (rel: string) => (unicode ? rel.normalize("NFC") : rel)
  return Object.assign((rel: string) => (cases ? form(rel).toLowerCase() : form(rel)), {
    applies: (rel: string) => cases || (unicode && /[^\0-\x7f]/.test(rel)),
  }) satisfies Fold
})

/**
 * Finds a stored file's path within the worktree. A copied session, or one opened through a symlink, spells the way into
 * the worktree differently. Only that way is resolved: a link inside the worktree is a tracked file.
 */
const locator = Effect.fnUntraced(function* (worktree: string) {
  const real = yield* attempt(() => fs.realpath(worktree))
  const root = real instanceof Error ? worktree : real
  const entries = new Map<string, string | undefined>()
  const entry = Effect.fnUntraced(function* (folder: string) {
    if (entries.has(folder)) return entries.get(folder)
    const target = yield* attempt(() => fs.realpath(folder))
    const inside = !(target instanceof Error) && FSUtil.contains(root, target) ? path.relative(root, target) : undefined
    entries.set(folder, inside)
    return inside
  })
  const slash = (rel: string) => (path.sep === "\\" ? rel.replaceAll("\\", "/") : rel)
  return Effect.fnUntraced(function* (file: string) {
    const absolute = path.resolve(file)
    if (absolute === worktree) return
    if (FSUtil.contains(worktree, absolute)) return slash(path.relative(worktree, absolute))
    // On macOS a lookup below these folders can wait for the automounter.
    if (process.platform === "darwin" && /^(\/system\/volumes\/data)?\/(home|net)(\/|$)/i.test(absolute)) return
    const top = path.parse(absolute).root
    const folders = path.dirname(absolute).slice(top.length).split(path.sep)
    for (const index of folders.keys()) {
      const folder = path.join(top, ...folders.slice(0, index + 1))
      const inside = yield* entry(folder)
      if (inside !== undefined) return slash(path.join(inside, path.relative(folder, absolute)))
    }
  })
})

const attempt = <A>(run: () => Promise<A>) =>
  Effect.promise(() => run().catch((error) => (error instanceof Error ? error : new Error(String(error)))))

const gone = (error: Error) => "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR")

const kind = Effect.fnUntraced(function* (file: string) {
  const stat = yield* attempt(() => fs.lstat(file))
  if (stat instanceof Error) return gone(stat) ? "missing" : "unreadable"
  if (stat.isSymbolicLink()) return "symlink"
  return stat.isDirectory() ? "folder" : "file"
})

/** Differs when a file was replaced or written, and is "missing" when there is none. */
const fingerprint = Effect.fnUntraced(function* (file: string) {
  const stat = yield* attempt(() => fs.lstat(file, { bigint: true }))
  if (stat instanceof Error) return gone(stat) ? "missing" : "unreadable"
  return [stat.ino, stat.mode, stat.size, stat.mtimeNs].join(":")
})

const parents = (rel: string) =>
  rel
    .split("/")
    .slice(0, -1)
    .map((_, index, all) => all.slice(0, index + 1).join("/"))

/** git tracks nothing behind a symlink or in another repository, so a path there now names somebody else's file. */
const removeBlocked = Effect.fnUntraced(function* (worktree: string, rel: string) {
  for (const folder of parents(rel)) {
    const state = yield* kind(path.join(worktree, folder))
    if (state === "symlink" || state === "unreadable") return { reason: state, folder } as const
    const repository = yield* kind(path.join(worktree, folder, ".git"))
    if (repository !== "missing") return { reason: "repository", folder } as const
  }
})

/** git replaces whatever is in the way of a checkout, a folder with everything in it. */
const restoreBlocked = Effect.fnUntraced(function* (worktree: string, rel: string, restored: Set<string>) {
  for (const folder of parents(rel)) {
    const state = yield* kind(path.join(worktree, folder))
    if (state === "missing") break
    if (state === "unreadable") return state
    if (state === "file" && !restored.has(folder)) return state
  }
  const state = yield* kind(path.join(worktree, rel))
  if (state === "unreadable") return state
  if (state !== "folder") return
  const holds = yield* attempt(() => holdsFiles(path.join(worktree, rel)))
  if (holds instanceof Error) return "unreadable"
  return holds ? "folder" : undefined
})

async function holdsFiles(folder: string): Promise<boolean> {
  for (const item of await fs.readdir(folder, { withFileTypes: true })) {
    if (!item.isDirectory() || (await holdsFiles(path.join(folder, item.name)))) return true
  }
  return false
}

function chunks<T>(list: T[]) {
  return Array.from({ length: Math.ceil(list.length / batch) }, (_, index) => list.slice(index * batch, (index + 1) * batch))
}

/** Neighbours of one snapshot, restored together. */
function runs(list: Op[]) {
  return list
    .reduce<Op[][]>((all, op) => {
      const last = all.at(-1)
      if (last?.[0]?.hash === op.hash) last.push(op)
      else all.push([op])
      return all
    }, [])
    .flatMap(chunks)
}
