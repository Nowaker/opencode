import fs from "fs/promises"
import path from "path"
import { Effect } from "effect"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { fingerprint, parents, type Item, type Saved } from "./removed"

/** Why undo left a file as it is. */
export type KeptReason =
  | "outside"
  | "missing"
  | "symlink"
  | "repository"
  | "ignored"
  | "rules"
  | "hidden"
  | "indexed"
  | "older"
  | "folderOlder"
  | "large"
  | "folder"
  | "file"
  | "unreadable"
  | "unsaved"
  | "space"
  | "written"
  | "original"
  | "elsewhere"
  | "failed"
/**
 * Files that are not as they were, or not there: a failed restore removed or changed it, it was missing already, or a
 * later step had files in a folder of its name.
 */
export type Damage = "lost" | "changed" | "absent" | "replaced"
export interface Kept {
  readonly file: string
  readonly reason: KeptReason | Damage
}
export const keptReasons: Record<KeptReason, string> = {
  outside: "undo never touches paths outside the worktree",
  missing: "the snapshot store no longer has the earlier version",
  symlink: "a folder on the way is now a symlink",
  repository: "another repository or worktree is or was there",
  ignored: "git ignores such files",
  rules: "the earlier .gitignore could not be restored, so git might have ignored such files",
  hidden: "an earlier snapshot already has it, so the undone steps did not create it",
  indexed: "ignore rules were hidden or changed and git's index lists such files, so they may be older than the undone steps",
  older: "it is older than the undone steps",
  folderOlder: "its folder is older than the undone steps and no snapshot had it, so the file may be older too",
  large: "it was once too large for a snapshot, so the undone steps might not have created it",
  folder: "a folder with other files is in the way",
  file: "a file is in the place of a folder",
  unreadable: "the current state could not be read",
  unsaved: "a copy to bring it back later could not be made",
  space: "there is no room for a copy to bring it back later (opencode recover --delete makes room)",
  written: "it was changed during the undo",
  original: "it was moved here, and undo could not bring it back to its old place",
  elsewhere:
    "it was changed and lies outside the folder the session is in now (opencode recover has the undone version)",
  failed: "the change failed",
}

/** A step from before the undone part. */
export interface Step {
  readonly start: string
  /** The snapshot from its end, when it has one. */
  readonly end?: string
  /** The files its patch lists: changed, created and deleted ones alike. */
  readonly files: readonly string[]
}
/** What is known from before the undone part. */
export interface Earlier {
  /** The snapshot from before the undone part, the first patch's by default. Empty when there is none. */
  readonly first?: string
  /**
   * The snapshots from the start of each undone step, with the number of patches before it. A step that only hid files has
   * no patch. An empty hash stands for a state that no snapshot has.
   */
  readonly starts: readonly { readonly hash: string; readonly step: number }[]
  /** The session's older steps, the oldest first. */
  readonly steps: readonly Step[]
  /** When the undone part began, in milliseconds since 1970. */
  readonly since?: number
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
  readonly stdout: Uint8Array
  readonly stderr: string
}

interface Input {
  readonly worktree: string
  readonly patches: readonly { readonly hash: string; readonly files: readonly string[] }[]
  readonly earlier: Earlier
  /** Runs git on the snapshot store, with options that go before the subcommand. */
  readonly git: (options: string[], command: string[], stdin?: string) => Effect.Effect<Result>
  /** The files git ignores in the worktree now, or undefined when that cannot be read. */
  readonly ignored: (files: string[]) => Effect.Effect<Set<string> | undefined>
  /** All files in the index of the project's own git, or undefined when that cannot be read. */
  readonly indexed: () => Effect.Effect<string[] | undefined>
  /** The files that were ever too large for a snapshot, or undefined when that cannot be read. */
  readonly oversized: () => Effect.Effect<string[] | undefined>
  /** Whether git's own ignore files, which no snapshot has, may have changed since then. */
  readonly excludesChanged: (since: number) => Effect.Effect<boolean>
  /** Saves files so that they can be brought back, and returns those it saved. */
  readonly save: (files: string[], kind?: Item["kind"]) => Effect.Effect<ReadonlyMap<string, Saved>>
  /** The files that `save` left out so far for lack of space. */
  readonly refused: ReadonlySet<string>
}

const batch = 100
const treeBatch = 500
/** git stops at a damaged object. After this many, the rest counts as unreadable. */
const damageLimit = 20
// Names are names: not patterns, not quoted, and not converted between Unicode forms.
const literal = ["--literal-pathspecs", "-c", "core.precomposeunicode=false"]

/**
 * Puts files back to the version each patch names, the earliest patch first. It deletes a file only when the snapshot is
 * readable and has no such file. Whatever it removes or changes back is saved before. Whatever it cannot read, save or
 * tell apart stays as it is and is returned with the reason.
 */
export const revertFiles = Effect.fnUntraced(function* (input: Input) {
  const kept: Kept[] = []
  const at = (rel: string) => path.join(input.worktree, rel)
  const keep = Effect.fnUntraced(function* (file: string, reason: Kept["reason"], detail?: Record<string, unknown>) {
    const wanted = reason === "missing" || reason === "hidden" || reason === "failed"
    const actual = wanted && (yield* kind(file)) === "missing" ? "absent" : reason
    yield* Effect.logWarning("revert did not undo a file", { file, reason: actual, ...detail })
    kept.push({ file, reason: actual })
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

  // git removes the current file before it finds that the earlier content is gone.
  const blobs = tracked.length
    ? yield* input.git([], ["cat-file", "--batch-check"], tracked.map((op) => op.id).join("\n") + "\n")
    : undefined
  const present = new Set(
    blobs?.code === 0 ? blobs.text.split("\n").flatMap((line) => /^([0-9a-f]+) blob /.exec(line)?.[1] ?? []) : [],
  )
  const restorable: typeof tracked = []
  for (const op of tracked) {
    if (present.has(op.id)) restorable.push(op)
    if (!present.has(op.id)) yield* keep(at(op.rel), "missing", { hash: op.hash })
  }

  // One step can hide a file from the snapshots, mostly by a new .gitignore, and a later one show it again. It then looks
  // created there, but a snapshot from before it was hidden has it. A snapshot from within the undone part that cannot be
  // read may have had it.
  const hidden = new Set<Op>()
  const first = input.earlier.first ?? input.patches[0]?.hash ?? ""
  const starts = [
    { hash: first, step: 0 },
    ...input.earlier.starts,
    ...input.patches.map((patch, step) => ({ hash: patch.hash, step })),
  ]
  const history = yield* older(input, starts, absent, fold)
  for (const op of absent) {
    const has = history.starts.file(op.rel)
    const unclear = history.starts.unreadable(op.rel)
    const found = has && has.at <= op.step ? has : unclear && unclear.at <= op.step ? unclear : undefined
    // A snapshot has another repository only as a link, without its files. Without its .git they look created. A
    // repository that the undone part made itself is not in these snapshots.
    const link = found ? undefined : (history.snapshot(first).link(op.rel) ?? history.steps.link(op.rel))
    if (!found && !link) continue
    hidden.add(op)
    yield* keep(at(op.rel), link ? "repository" : found === has ? "hidden" : "missing", { hash: (found ?? link)!.hash })
  }

  // The file can also have been hidden before the undone part, by an older step or by hand.
  const open = absent.filter((op) => !hidden.has(op))
  const listedBy = new Map<Step, Set<string>>()
  /** Whether an older step deleted the file for good. A patch alone does not tell a deletion from a change. */
  const deleted = Effect.fnUntraced(function* (op: Op, last: { step: Step; end: boolean }) {
    if (last.end || !last.step.end || history.snapshot(last.step.end).unreadable(op.rel)) return false
    const files = listedBy.get(last.step) ?? new Set<string>()
    if (!listedBy.has(last.step)) {
      listedBy.set(last.step, files)
      for (const file of last.step.files) {
        const rel = yield* locate(file)
        if (rel !== undefined) files.add(fold(rel))
      }
    }
    return files.has(fold(op.rel))
  })
  for (const op of open) {
    const place = history.steps.file(op.rel)
    if (!place) continue
    const last = { step: input.earlier.steps[place.at >> 1]!, end: place.at % 2 === 1 }
    if (yield* deleted(op, last)) continue
    hidden.add(op)
    yield* keep(at(op.rel), "hidden", { hash: place.hash })
  }

  // A new, copied or renamed file gets a new change time, so the undone part cannot have made a file with an older one. A
  // newer time says nothing: an edit, an undo or a redo sets it as well. The stored time is in whole milliseconds, so the
  // same one counts as older. Nothing has been changed so far here.
  const since = input.earlier.since
  const old = new Map<Op, number>()
  for (const op of since === undefined ? [] : open.filter((op) => !hidden.has(op))) {
    const stat = yield* attempt(() => fs.lstat(at(op.rel)))
    if (!(stat instanceof Error) && Math.floor(stat.ctimeMs) <= since!) old.set(op, stat.size)
  }
  // Only a file in a folder that was moved keeps its time. It is a copy when its original comes back.
  const moved = yield* movedFiles(input, old, restorable, history.snapshot, fold)
  const unseenFolders = new Set<string>()
  for (const op of old.keys()) {
    if (moved.has(op)) continue
    hidden.add(op)
    yield* keep(at(op.rel), "older", { hash: op.hash })
    const folder = parents(op.rel).find((folder) => !history.snapshot(first).folder(folder))
    if (folder !== undefined) unseenFolders.add(fold(folder))
  }
  // That folder was there unseen, like a repository without a commit, so its other files may have been as well.
  for (const op of open) {
    if (hidden.has(op) || moved.has(op) || !parents(op.rel).some((folder) => unseenFolders.has(fold(folder)))) continue
    hidden.add(op)
    yield* keep(at(op.rel), "folderOlder", { hash: op.hash })
  }

  // An older snapshot that is gone may have had the file as well. Snapshots are cleaned up after 7 days, so that alone
  // keeps nothing. It does when a .gitignore was hidden, as by one that ignores itself: then so were other files. The same
  // goes for a change to git's exclude file, which can have shown them again.
  const rest = open.filter((op) => !hidden.has(op))
  const index = rest.length ? yield* input.indexed() : []
  const listed = index && new Set(index.map(fold))
  const rules = new Set([...seen].filter(isRule))
  const excludes = rest.length && since !== undefined ? yield* input.excludesChanged(since) : false
  for (const [hash, list] of Map.groupBy(rest, (op) => op.hash)) {
    const above = new Map<string, Op>()
    for (const op of list)
      for (const folder of ["", ...parents(op.rel).map((item) => `${item}/`)]) {
        const rel = `${folder}.gitignore`
        if (rules.has(fold(rel)) || listed?.has(fold(rel))) above.set(folder, { step: op.step, hash, rel })
      }
    const found = above.size ? yield* find(hash, [...above.values()]) : new Map<Op, unknown>()
    const unseen = [...above].flatMap(([folder, rule]) => (found.has(rule) ? [] : [folder]))
    for (const op of list) {
      const suspect = excludes || unseen.some((folder) => fold(op.rel).startsWith(fold(folder)))
      const reason = !listed
        ? "unreadable"
        : suspect && history.steps.unreadable(op.rel)
          ? "missing"
          : suspect && listed.has(fold(op.rel))
            ? "indexed"
            : undefined
      if (!reason) continue
      hidden.add(op)
      yield* keep(at(op.rel), reason, { hash })
    }
  }
  const created = absent.filter((op) => !hidden.has(op))

  const restored = new Set<string>()
  const used = new Set<Item>()
  const restore = Effect.fnUntraced(function* (list: Op[]) {
    const current: string[] = []
    for (const op of list) if (["file", "symlink"].includes(yield* kind(at(op.rel)))) current.push(op.rel)
    const saved = current.length ? yield* input.save(current, "changed") : new Map<string, Saved>()
    const checkout = (chunk: Op[]) =>
      input.git(literal, ["checkout", chunk[0]!.hash, "--", ...chunk.map((op) => op.rel)])
    for (const run of runs(list)) {
      const ready: Op[] = []
      const before = new Map<Op, string>()
      for (const op of run) {
        const blocked = yield* restoreBlocked(input.worktree, op.rel, restored)
        const now = yield* Effect.promise(() => fingerprint(at(op.rel)))
        // What is there now and was not saved is an empty folder.
        const there = now !== "missing" && (yield* kind(at(op.rel))) !== "folder"
        const reason = blocked ?? (there && now !== saved.get(op.rel)?.print ? (saved.has(op.rel) ? "written" : unsaved(input, op.rel)) : undefined)
        if (reason) yield* keep(at(op.rel), reason, { hash: op.hash })
        if (reason) continue
        before.set(op, now)
        ready.push(op)
      }
      if (!ready.length) continue
      yield* Effect.logInfo("reverting", { hash: ready[0]!.hash, files: ready.length })
      const all = yield* checkout(ready)
      for (const op of ready) {
        const result = all.code === 0 || ready.length === 1 ? all : yield* checkout([op])
        const after = yield* Effect.promise(() => fingerprint(at(op.rel)))
        const copy = saved.get(op.rel)
        if (copy && after !== before.get(op)) used.add(copy.item)
        if (result.code === 0) {
          for (const folder of parents(op.rel))
            if (restored.delete(folder)) yield* keep(at(folder), "replaced", { by: op.rel })
          restored.add(op.rel)
          continue
        }
        // git removes the current file before it writes the earlier one, so a failure can leave neither.
        const reason = after === before.get(op) ? "failed" : after === "missing" ? "lost" : "changed"
        yield* keep(at(op.rel), reason, { hash: op.hash, stderr: result.stderr })
      }
    }
  })

  const createdPaths = new Set(created.map((op) => fold(op.rel)))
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
      if (blocked?.reason === "symlink" && createdPaths.has(fold(blocked.folder))) continue
      if (blocked) yield* keep(at(op.rel), blocked.reason, { hash: op.hash })
      if (!blocked) removable.push(op)
    }
    if (!removable.length) return
    const ignored = yield* input.ignored(removable.map((op) => op.rel))
    const oversized = yield* input.oversized()
    const large = new Set(oversized?.map(fold))
    const unwanted: Op[] = []
    for (const op of removable) {
      const reason =
        !ignored || !oversized
          ? "unreadable"
          : ignored.has(op.rel)
            ? "ignored"
            : large.has(fold(op.rel))
              ? "large"
              : undefined
      if (reason) yield* keep(at(op.rel), reason, { hash: op.hash })
      if (!reason) unwanted.push(op)
    }
    if (!unwanted.length) return
    const saved = yield* input.save(unwanted.map((op) => op.rel))
    for (const op of unwanted) {
      const now = yield* Effect.promise(() => fingerprint(at(op.rel)))
      if (now === "missing") continue
      const copy = saved.get(op.rel)
      if (now !== copy?.print) {
        yield* keep(at(op.rel), copy ? "written" : unsaved(input, op.rel), { hash: op.hash })
        continue
      }
      yield* Effect.logInfo("file did not exist in snapshot, deleting", { file: at(op.rel), hash: op.hash })
      const failed = yield* attempt(() => fs.unlink(at(op.rel)))
      if (copy && !(failed instanceof Error)) used.add(copy.item)
      if (failed instanceof Error && !gone(failed)) yield* keep(at(op.rel), "failed", { error: failed.message })
    }
  })

  // The earlier .gitignore files come first. A file they ignore was there unseen before the session listed it, so the
  // session need not have made it.
  yield* remove(created.filter((op) => isRule(op.rel) && !moved.has(op)))
  const ruleOps: Op[] = []
  for (const op of restorable.filter((op) => isRule(op.rel))) {
    if (!(yield* restoreBlocked(input.worktree, op.rel, restored))) ruleOps.push(op)
  }
  yield* restore(ruleOps)
  unruled.push(
    ...[
      ...kept
        .filter((item) => item.reason !== "outside")
        .map((item) => ({ rel: path.relative(input.worktree, item.file).split(path.sep).join("/") })),
      ...restorable.filter((op) => !ruleOps.includes(op)),
    ]
      .filter((item) => isRule(item.rel))
      .map((item) => path.posix.dirname(item.rel)),
  )
  yield* remove(created.filter((op) => !isRule(op.rel) && !moved.has(op)))
  yield* restore(restorable.filter((op) => !ruleOps.includes(op)))
  // A moved file goes only when its original is back.
  const copies: Op[] = []
  for (const [op, original] of moved) {
    if (restored.has(original.rel)) copies.push(op)
    else yield* keep(at(op.rel), "original", { hash: op.hash })
  }
  yield* remove(copies.filter((op) => isRule(op.rel)))
  yield* remove(copies.filter((op) => !isRule(op.rel)))
  return { kept, used }
})

/**
 * Why a snapshot is not written back in full: `open` when another try can bring back more, `gone` when none can, because
 * the store no longer has it.
 */
export type Unfinished = "open" | "gone"

/** Those of `snapshots` that the store lacks or has only a part of. The content of files is not looked for. */
export const missingSnapshots = Effect.fnUntraced(function* (input: Pick<Input, "git">, snapshots: readonly string[]) {
  if (!snapshots.length) return []
  const roots = yield* input.git([], ["cat-file", "--batch-check"], snapshots.map((snapshot) => `${snapshot}\n`).join(""))
  if (roots.code !== 0) return roots.stderr.includes("not a git repository") ? [...snapshots] : []
  const lines = roots.text.split("\n")
  const missing = yield* Effect.forEach(
    snapshots,
    (snapshot, index) =>
      lines[index]?.endsWith(" missing")
        ? Effect.succeed(true)
        : input
            .git([], ["ls-tree", "-r", "-z", "--name-only", snapshot])
            .pipe(Effect.map((result) => result.code !== 0)),
    { concurrency: 8 },
  )
  return snapshots.filter((_, index) => missing[index])
})

/**
 * Writes a whole snapshot back, as redo does. Files that already are as in the snapshot are not touched. What `patches`,
 * the undone ones, say undo wrote itself is simply overwritten. Anything else was edited since and is saved before.
 *
 * The snapshots of a session cover only its folder. When that has changed since the undo, the undone files outside it are
 * put back too. But there the snapshot can be older than the undo, so edits are not overwritten.
 */
export const restoreFiles = Effect.fnUntraced(function* (
  input: Pick<Input, "worktree" | "patches" | "git" | "save" | "refused"> & {
    readonly snapshot: string
    /** The session's folder. */
    readonly directory: string
    /** The files below the session's folder, or in the whole worktree, that differ from the store's index. */
    readonly different: (scope: "folder" | "worktree") => Effect.Effect<Result>
  },
) {
  const kept: Kept[] = []
  const used = new Set<Item>()
  const at = (rel: string) => path.join(input.worktree, rel)
  const report = (step: string, result: Result) =>
    Effect.logError("failed to restore snapshot", {
      snapshot: input.snapshot,
      step,
      exitCode: result.code,
      stderr: result.stderr,
    })
  const failed = Effect.fnUntraced(function* (step: string, result: Result) {
    yield* report(step, result)
    const unfinished: Unfinished = (yield* missingSnapshots(input, [input.snapshot])).length ? "gone" : "open"
    return { kept, used, unfinished }
  })
  // What the store lacks, no other try brings back either, and an edit elsewhere is not to be overwritten.
  const final = (reason: Kept["reason"]) => reason === "missing" || reason === "elsewhere"
  const done = () => ({ kept, used, unfinished: kept.some((item) => !final(item.reason)) ? ("open" as const) : undefined })
  // This keeps what the index knows of files that are the same in the snapshot, so they need not be read or written.
  const read = yield* input.git([], ["read-tree", "--reset", input.snapshot])
  if (read.code !== 0) return yield* failed("read-tree", read)
  const fold = yield* folding(input.worktree)
  const elsewhere = yield* undoneElsewhere(input, fold)
  const different = Effect.fnUntraced(function* () {
    yield* input.git([], ["update-index", "-q", "--refresh"])
    const folder = yield* input.different("folder")
    if (folder.code !== 0) return { files: [], failure: folder }
    const files = folder.text.split("\0").filter(Boolean)
    if (!elsewhere.size) return { files }
    const all = yield* input.different("worktree")
    if (all.code !== 0) return { files, failure: all }
    return { files: [...files, ...all.text.split("\0").filter((rel) => elsewhere.has(fold(rel)))] }
  })
  const listed = yield* different()
  if (listed.failure) return yield* failed("diff-files", listed.failure)

  // What has to go for each file: its present version, a file in place of one of its folders, or a folder in its own.
  const targets = new Map<string, string[]>()
  const missing = yield* missingContent(input, input.snapshot, listed.files)
  for (const rel of listed.files) {
    // git removes the current file before it finds that the earlier content is gone.
    if (missing.has(rel)) {
      yield* Effect.logWarning("restore did not find the earlier version of a file", { file: at(rel) })
      kept.push({ file: at(rel), reason: "missing" })
      continue
    }
    const states = yield* Effect.all(parents(rel).map((folder) => kind(at(folder)).pipe(Effect.map((state) => ({ folder, state })))))
    const above = states.find((item) => item.state !== "folder")
    if (above) {
      targets.set(rel, above.state === "missing" ? [] : [above.folder])
      continue
    }
    const state = yield* kind(at(rel))
    if (state !== "folder") targets.set(rel, state === "missing" ? [] : [rel])
    if (state === "folder") targets.set(rel, yield* attempt(() => filesBelow(at(rel), rel)).pipe(Effect.map((list) => (list instanceof Error ? [rel] : list))))
  }
  const present = new Set([...targets.values()].flat())
  const own = yield* undoneVersions(input, present)
  const theirs = new Set([...targets].flatMap(([rel, list]) => (elsewhere.has(fold(rel)) ? list : [])))
  const others = [...present].filter((rel) => !own.has(rel))
  const edited = others.filter((rel) => !theirs.has(rel))
  const saved = edited.length ? yield* input.save(edited, "overwritten") : new Map<string, Saved>()

  const reasons = new Map<string, KeptReason>(others.filter((rel) => theirs.has(rel)).map((rel) => [rel, "elsewhere"]))
  for (const rel of edited) {
    const copy = saved.get(rel)
    if (!copy) reasons.set(rel, unsaved(input, rel))
    if (copy && copy.print !== (yield* Effect.promise(() => fingerprint(at(rel))))) reasons.set(rel, "written")
  }
  for (const [rel, reason] of reasons) {
    yield* Effect.logWarning("restore did not overwrite a file", { file: at(rel), reason })
    kept.push({ file: at(rel), reason })
  }
  const files = [...targets].filter(([, list]) => !list.some((rel) => reasons.has(rel)))
  if (!files.length) return done()
  const before = new Map<string, string>()
  for (const [rel] of files) before.set(rel, yield* Effect.promise(() => fingerprint(at(rel))))
  const checkout = yield* input.git(
    [],
    ["checkout-index", "-f", "-z", "--stdin"],
    files.map(([rel]) => `${rel}\0`).join(""),
  )
  for (const rel of files.flatMap(([, list]) => list)) {
    const copy = saved.get(rel)
    if (copy && copy.print !== (yield* Effect.promise(() => fingerprint(at(rel))))) used.add(copy.item)
  }
  if (checkout.code !== 0) {
    yield* report("checkout-index", checkout)
    const now = yield* different()
    const open = now.failure ? undefined : new Set(now.files)
    for (const [rel] of files) {
      if (open && !open.has(rel)) continue
      const after = yield* Effect.promise(() => fingerprint(at(rel)))
      const reason = after === before.get(rel) ? "failed" : after === "missing" ? "lost" : "changed"
      kept.push({ file: at(rel), reason })
    }
  }
  return done()
})

/** Those of the files whose content in the snapshot is gone from the store. */
const missingContent = Effect.fnUntraced(function* (input: Pick<Input, "git">, snapshot: string, files: readonly string[]) {
  // Asked for by id, because a name can have a line break in it.
  const ids = new Map<string, string>()
  for (const chunk of chunks([...files]))
    for (const { rel, id } of yield* blobs(input, snapshot, chunk)) ids.set(rel, id)
  if (!ids.size) return new Set<string>()
  const result = yield* input.git([], ["cat-file", "--batch-check"], [...new Set(ids.values())].join("\n") + "\n")
  const gone = new Set(
    result.code === 0
      ? result.text.split("\n").flatMap((line) => (line.endsWith(" missing") ? [line.slice(0, -" missing".length)] : []))
      : [],
  )
  return new Set(files.filter((rel) => gone.has(ids.get(rel) ?? "")))
})

/** The files and links among the names in a snapshot. */
const blobs = Effect.fnUntraced(function* (input: Pick<Input, "git">, snapshot: string, names: string[]) {
  const tree = yield* input.git(literal, ["ls-tree", "-z", snapshot, "--", ...names])
  return tree.text.split("\0").flatMap((line) => {
    const match = /^(\d+) blob ([0-9a-f]+)\t([^]+)$/.exec(line)
    return match ? [{ rel: match[3]!, id: match[2]!, link: match[1] === "120000" }] : []
  })
})

/** The undone files outside the session's folder, which has changed since then. */
const undoneElsewhere = Effect.fnUntraced(function* (
  input: Pick<Input, "worktree" | "patches"> & { readonly directory: string },
  fold: Fold,
) {
  const result = new Set<string>()
  const locate = yield* locator(input.worktree)
  const folder = yield* locate(input.directory)
  if (folder === undefined) return result
  for (const file of new Set(input.patches.flatMap((patch) => patch.files))) {
    const rel = yield* locate(file)
    if (rel !== undefined && !fold(rel).startsWith(`${fold(folder)}/`)) result.add(fold(rel))
  }
  return result
})

const unsaved = (input: Pick<Input, "refused">, rel: string) => (input.refused.has(rel) ? "space" : "unsaved")

/** Those of the files that are as undo left them: like in the snapshot of the first patch that lists them. */
const undoneVersions = Effect.fnUntraced(function* (
  input: Pick<Input, "worktree" | "patches" | "git">,
  files: ReadonlySet<string>,
) {
  const result = new Set<string>()
  if (!files.size) return result
  const fold = yield* folding(input.worktree)
  const locate = yield* locator(input.worktree)
  const names = new Map([...files].map((rel) => [fold(rel), rel]))
  const first = new Map<string, string>()
  for (const patch of input.patches)
    for (const file of patch.files) {
      const found = yield* locate(file)
      const rel = found === undefined ? undefined : names.get(fold(found))
      if (rel !== undefined && !first.has(rel)) first.set(rel, patch.hash)
    }
  for (const [hash, list] of Map.groupBy([...first.keys()], (rel) => first.get(rel)!))
    for (const chunk of chunks(list)) {
      const files = (yield* blobs(input, hash, chunk)).filter((item) => !item.link)
      const ids = new Map(files.map((item) => [item.rel, item.id]))
      const known = chunk.filter((rel) => ids.has(rel))
      if (!known.length) continue
      // If one cannot be read, all of the chunk count as edited.
      const hashes = Effect.fnUntraced(function* (...options: string[]) {
        const now = yield* input.git([], ["hash-object", ...options, "--", ...known])
        return now.code === 0 ? now.text.split("\n") : []
      })
      const plain = yield* hashes("--no-filters")
      const stored = yield* hashes()
      for (const [index, rel] of known.entries()) {
        if ((yield* kind(path.join(input.worktree, rel))) !== "file") continue
        // A filter can drop a part of the file, such as a notebook's output, and an edit to it as well. The file then
        // counts only when it is what git writes for the stored version.
        if (plain[index] === ids.get(rel) || (stored[index] === ids.get(rel) && (yield* asWritten(input, hash, rel))))
          result.add(rel)
      }
    }
  return result
})

const asWritten = Effect.fnUntraced(function* (input: Pick<Input, "worktree" | "git">, hash: string, rel: string) {
  const written = yield* input.git([], ["cat-file", "--filters", `${hash}:${rel}`])
  const now = yield* attempt(() => fs.readFile(path.join(input.worktree, rel)))
  return written.code === 0 && !(now instanceof Error) && now.equals(written.stdout)
})

/**
 * The files of folders that were moved within the worktree, each with the original at its old place. A moved folder is
 * one that its step's snapshot lacks, while exactly one folder that is gone from disk had all these files at the same
 * paths below it. Empty files alone prove nothing.
 */
const movedFiles = Effect.fnUntraced(function* (
  input: Pick<Input, "git" | "worktree">,
  old: ReadonlyMap<Op, number>,
  restorable: readonly (Op & { readonly id: string })[],
  snapshot: (hash: string) => {
    readonly folder: (rel: string) => boolean
    readonly unreadable: (rel: string) => Place | undefined
  },
  fold: Fold,
) {
  const result = new Map<Op, Op>()
  if (!old.size || !restorable.length) return result
  // These files have not changed since the undone part began, so the index has their content.
  const index = yield* input.git([], ["ls-files", "--stage", "-z"])
  if (index.code !== 0) return result
  const ids = new Map(
    index.text.split("\0").flatMap((line) => {
      const match = /^\d+ ([0-9a-f]+) 0\t([^]+)$/.exec(line)
      return match ? [[match[2]!, match[1]!] as const] : []
    }),
  )
  const originals = new Map(restorable.map((op) => [fold(op.rel), op]))
  const name = (rel: string, id: string | undefined) => `${id} ${path.posix.basename(fold(rel))}`
  const named = Map.groupBy(restorable, (op) => name(op.rel, op.id))
  const missing = new Map<string, boolean>()
  const gone = Effect.fnUntraced(function* (folder: string) {
    if (!missing.has(folder)) missing.set(folder, (yield* kind(path.join(input.worktree, folder))) === "missing")
    return missing.get(folder)!
  })

  let groups = [{ depth: 0, ops: [...old.keys()] }]
  while (groups.length) {
    const next: typeof groups = []
    for (const { depth, ops } of groups) {
      for (const [folder, list] of Map.groupBy(ops, (op) => parents(op.rel)[depth])) {
        if (folder === undefined) continue
        const sources = new Set<string>()
        const before = snapshot(list[0]!.hash)
        const clear = !list.some((op) => before.unreadable(op.rel))
        if (clear && list.some((op) => old.get(op)! > 0) && !before.folder(folder)) {
          const below = (op: Op) => op.rel.slice(folder.length)
          const candidates = (op: Op) => named.get(name(op.rel, ids.get(op.rel))) ?? []
          const probe = list.reduce((a, b) => (candidates(b).length < candidates(a).length ? b : a))
          for (const { rel } of candidates(probe)) {
            const source = rel.slice(0, -below(probe).length)
            if (!source || fold(source + below(probe)) !== fold(rel) || !(yield* gone(source))) continue
            if (list.every((op) => originals.get(fold(source + below(op)))?.id === ids.get(op.rel))) sources.add(source)
          }
        }
        if (sources.size === 1)
          for (const op of list) result.set(op, originals.get(fold([...sources][0] + op.rel.slice(folder.length)))!)
        if (!sources.size) next.push({ depth: depth + 1, ops: list })
      }
    }
    groups = next
  }
  return result
})

/** A snapshot and its place in a list of them. */
interface Place {
  readonly hash: string
  readonly at: number
}

/**
 * Looks files up in all snapshots of the undone and the older steps. A long session has thousands of them, mostly with
 * the same folders, so each folder is read once and one git process reads many.
 */
const older = Effect.fnUntraced(function* (
  input: Pick<Input, "git" | "earlier">,
  starts: Earlier["starts"],
  ops: Op[],
  fold: Fold,
) {
  const paths = ops.map((op) => fold(op.rel).split("/"))
  const names = new Set(paths.flat())
  const steps = input.earlier.steps.flatMap((step, index): Place[] => [
    { hash: step.start, at: index * 2 },
    ...(step.end ? [{ hash: step.end, at: index * 2 + 1 }] : []),
  ])
  const trees = new Map<string, Map<string, Entry[]> | undefined>()

  const read = Effect.fnUntraced(function* (ids: string[]) {
    let damaged = 0
    for (let from = 0; from < ids.length; ) {
      const chunk = ids.slice(from, from + treeBatch)
      const result = yield* input.git([], ["cat-file", "--batch"], chunk.join("\n") + "\n")
      const objects = parseObjects(result.stdout)
      for (const [offset, id] of chunk.entries()) {
        const object = objects[offset]
        if (object || result.code === 0) trees.set(id, object?.type === "tree" ? parseTree(object, fold, names) : undefined)
      }
      if (result.code === 0) {
        from += chunk.length
        continue
      }
      // The object after the last whole one is damaged. Whatever is not read stays unreadable.
      from += objects.length + 1
      damaged++
      if (damaged > damageLimit) return
    }
  })

  // One round per folder level.
  let level = paths.length
    ? [...new Set([...starts, ...steps].map((item) => item.hash))]
        .filter((hash) => /^[0-9a-f]+$/.test(hash))
        .map((id) => ({ id, prefix: "" }))
    : []
  for (let depth = 0; level.length; depth++) {
    yield* read([...new Set(level.map((item) => item.id))].filter((id) => !trees.has(id)))
    const next = new Map<string, { id: string; prefix: string }>()
    const wanted = new Map<string, Set<string>>()
    for (const parts of paths) {
      if (parts.length <= depth + 1) continue
      const prefix = parts.slice(0, depth).join("/")
      if (!wanted.has(prefix)) wanted.set(prefix, new Set())
      wanted.get(prefix)!.add(parts[depth]!)
    }
    for (const { id, prefix } of level)
      for (const name of wanted.get(prefix) ?? [])
        for (const entry of trees.get(id)?.get(name) ?? []) {
          const folder = prefix ? `${prefix}/${name}` : name
          if (entry.type === "tree") next.set(`${entry.id} ${folder}`, { id: entry.id, prefix: folder })
        }
    level = [...next.values()]
  }

  /** Lookups in these snapshots. Of several that match, they return the one that `prefer` picks. */
  const view = (places: readonly Place[], prefer: (a: number, b: number) => number) => {
    interface State extends Place {
      readonly trees: readonly string[]
      readonly broken: boolean
      readonly link: boolean
    }
    interface Folder {
      readonly states: Map<string, State>
      readonly files: Map<string, Place>
      broken?: Place
      link?: Place
    }
    const better = <A extends Place>(a: A, b: A | undefined) => (!b || prefer(a.at, b.at) === a.at ? a : b)
    const folders = new Map<string, Folder>()
    // Snapshots with the same folder are one state, so a folder that never changed is looked at once.
    const open = (key: string): Folder => {
      const known = folders.get(key)
      if (known) return known
      const result: Folder = { states: new Map(), files: new Map() }
      folders.set(key, result)
      const slash = key.lastIndexOf("/")
      const states = key
        ? [...open(key.slice(0, Math.max(slash, 0))).states.values()].map((state): State => {
            const entries = state.trees.flatMap((id) => trees.get(id)?.get(key.slice(slash + 1)) ?? [])
            return {
              ...state,
              trees: entries.flatMap((entry) => (entry.type === "tree" ? [entry.id] : [])),
              link: state.link || entries.some((entry) => entry.type === "commit"),
            }
          })
        : places.map((place): State => ({ ...place, trees: [place.hash], broken: false, link: false }))
      for (const item of states) {
        const state = { ...item, broken: item.broken || item.trees.some((id) => !trees.get(id)) }
        const id = [state.broken, state.link, ...state.trees].join(" ")
        result.states.set(id, better(state, result.states.get(id)))
      }
      for (const state of result.states.values()) {
        if (state.broken) result.broken = better<Place>(state, result.broken)
        if (state.link) result.link = better<Place>(state, result.link)
        for (const id of state.trees)
          for (const [name, entries] of trees.get(id) ?? [])
            if (entries.some((entry) => entry.type !== "tree"))
              result.files.set(name, better<Place>(state, result.files.get(name)))
      }
      return result
    }
    const above = (rel: string) => {
      const key = fold(rel)
      const slash = key.lastIndexOf("/")
      return { folder: open(key.slice(0, Math.max(slash, 0))), name: key.slice(slash + 1) }
    }
    return {
      /** The snapshot that has the file. */
      file: (rel: string) => {
        const { folder, name } = above(rel)
        return folder.files.get(name)
      },
      /** A snapshot that cannot tell. */
      unreadable: (rel: string) => above(rel).folder.broken,
      /** A snapshot with a link to another repository in place of a folder above the file. */
      link: (rel: string) => above(rel).folder.link,
      /** Whether there is such a folder above one of the files. */
      folder: (rel: string) => [...open(fold(rel)).states.values()].some((state) => state.trees.length > 0),
    }
  }
  const single = new Map<string, ReturnType<typeof view>>()
  return {
    /** The earliest undone step that matches. */
    starts: view(
      starts.map((item) => ({ hash: item.hash, at: item.step })),
      Math.min,
    ),
    /** The newest older snapshot that matches: twice the index of its step, plus one for the snapshot from its end. */
    steps: view(steps, Math.max),
    snapshot: (hash: string) => {
      const known = single.get(hash)
      if (known) return known
      const result = view([{ hash, at: 0 }], Math.min)
      single.set(hash, result)
      return result
    },
  }
})

interface GitObject {
  readonly id: string
  readonly type: string
  readonly content: Buffer
}

/** The whole objects in the output of `git cat-file --batch`, in the order asked for. */
function parseObjects(output: Uint8Array) {
  const data = Buffer.from(output.buffer, output.byteOffset, output.byteLength)
  const result: GitObject[] = []
  for (let at = 0; at < data.length; ) {
    const line = data.indexOf(10, at)
    if (line < 0) break
    const [id = "", type = "", size] = data.toString("latin1", at, line).split(" ")
    const end = line + 1 + (size === undefined ? 0 : Number(size))
    if (size !== undefined && data[end] !== 10) break
    result.push({ id, type, content: data.subarray(line + 1, end) })
    at = size === undefined ? end : end + 1
  }
  return result
}

/** The entries of a folder with one of these names. */
function parseTree(object: GitObject, fold: Fold, names: Set<string>) {
  const result = new Map<string, Entry[]>()
  const idLength = object.id.length / 2
  for (let at = 0; at < object.content.length; ) {
    const space = object.content.indexOf(32, at)
    const zero = object.content.indexOf(0, space)
    if (space < 0 || zero < 0) return
    const name = fold(object.content.toString("utf8", space + 1, zero))
    const next = zero + 1 + idLength
    if (names.has(name)) {
      const mode = object.content.toString("latin1", at, space)
      const type = mode === "40000" ? "tree" : mode === "160000" ? "commit" : "blob"
      result.set(name, [...(result.get(name) ?? []), { type, id: object.content.toString("hex", zero + 1, next) }])
    }
    at = next
  }
  return result
}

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

export const kind = Effect.fnUntraced(function* (file: string) {
  const stat = yield* attempt(() => fs.lstat(file))
  if (stat instanceof Error) return gone(stat) ? "missing" : "unreadable"
  if (stat.isSymbolicLink()) return "symlink"
  return stat.isDirectory() ? "folder" : "file"
})

/** git tracks nothing behind a symlink or in another repository, so a path there now names somebody else's file. */
const removeBlocked = Effect.fnUntraced(function* (worktree: string, rel: string) {
  for (const folder of parents(rel)) {
    const state = yield* kind(path.join(worktree, folder))
    if (state === "symlink" || state === "unreadable") return { reason: state, folder } as const
    const repository = yield* kind(path.join(worktree, folder, ".git"))
    if (repository !== "missing") return { reason: "repository", folder } as const
  }
})

/** git replaces whatever is in the way of a checkout: a link, a file, or a folder with everything in it. */
const restoreBlocked = Effect.fnUntraced(function* (worktree: string, rel: string, restored: Set<string>) {
  for (const folder of parents(rel)) {
    const state = yield* kind(path.join(worktree, folder))
    if (state === "missing") break
    if (state === "unreadable") return state
    if ((state === "file" || state === "symlink") && !restored.has(folder)) return state
  }
  const state = yield* kind(path.join(worktree, rel))
  if (state === "unreadable") return state
  if (state !== "folder") return
  const holds = yield* attempt(() => holdsFiles(path.join(worktree, rel)))
  if (holds instanceof Error) return "unreadable"
  return holds ? "folder" : undefined
})

async function filesBelow(folder: string, rel: string): Promise<string[]> {
  const items = await fs.readdir(folder, { withFileTypes: true })
  const lists = await Promise.all(
    items.map((item) => {
      const below = `${rel}/${item.name}`
      return item.isDirectory() ? filesBelow(path.join(folder, item.name), below) : [below]
    }),
  )
  return lists.flat()
}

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
