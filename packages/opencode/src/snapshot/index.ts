import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Busy } from "@/busy"
import { Cause, Clock, Duration, Effect, Layer, Option, Random, Schedule, Schema, Context } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process"
import { formatPatch, structuredPatch } from "diff"
import { lstat } from "fs/promises"
import path from "path"
import { AppProcess } from "@opencode-ai/core/process"
import { InstanceState } from "@/effect/instance-state"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Hash } from "@opencode-ai/core/util/hash"
import { Config } from "@/config/config"
import { Global } from "@opencode-ai/core/global"
import { Info } from "@opencode-ai/schema/file-diff"
import { makeSnapshotStore, type CohortStats } from "./cohort"
import { expireRemoved, keepRemoved, parents, type Item, type Undo } from "./removed"
import { kind as kindOf, missingSnapshots, restoreFiles, revertFiles, type Earlier, type Kept, type Unfinished } from "./revert"
import { snapshotWriters } from "./writers"

export const Patch = Schema.Struct({
  hash: Schema.String,
  files: Schema.mutable(Schema.Array(Schema.String)),
})
export type Patch = typeof Patch.Type

export const FileDiff = Info
export type FileDiff = typeof FileDiff.Type

export class SnapshotDiffTimeout extends Schema.TaggedErrorClass<SnapshotDiffTimeout>()("SnapshotDiffTimeout", {
  from: Schema.String,
  to: Schema.String,
}) {}

const diffProcessOptions = { forceKillAfter: Duration.seconds(3) } as const
const prune = "7.days"
const limit = 2 * 1024 * 1024
const interval = Duration.toMillis(Duration.hours(1))
const backoffCap = Duration.toMillis(Duration.days(1))
const CleanupPlan = Schema.Struct({ failures: Schema.Number, next: Schema.Number })
const decodePlan = Schema.decodeUnknownOption(Schema.fromJsonString(CleanupPlan))
const oversize = 50 * 1024 * 1024
const contextLines = 3
const ignoreFile = ".gitignore"
const isIgnoreFile = (file: string) => path.posix.basename(file) === ignoreFile
/** Only the lines of a diff that name the files. In git's output every line of content starts with a sign or a space. */
function withoutContent(diff: string) {
  let content = false
  return diff
    .split("\n")
    .filter((line) => {
      if (line.startsWith("diff --git ")) content = false
      if (line.startsWith("@@")) content = true
      return !content
    })
    .map((line) => `${line}\n`)
    .join("")
}

/** The patches of one diffFull result take at most this many stored bytes. A user message stores them, and so does its event. */
export const maxPatchBytes = 1024 * 1024
/** The bytes a patch takes in stored JSON, which writes every newline, tab, quote and backslash as two. */
export const patchBytes = (patch: string) => Buffer.byteLength(JSON.stringify(patch)) - 2
// jsdiff works on this thread, and its time grows with the square of the changed lines: rewriting 1,000 lines took
// 0.3 s and 5,000 took 15 s. Git diffs a file with more changed lines than this, in a process the timeout can stop.
const maxLineDiff = 500
const topLimit = 10
const core = ["-c", "core.longpaths=true", "-c", "core.symlinks=true"]
const cfg = ["-c", "core.autocrlf=false", ...core]
const quote = [...cfg, "-c", "core.quotepath=false"]
const ignoreSubmodules = "--ignore-submodules=all"
interface Added {
  readonly files: number
  readonly bytes: number
  readonly sizes: ReadonlyArray<readonly [string, number]>
  readonly ignoredRemovals: readonly string[]
}

export interface StepEnd {
  readonly hash: string
  readonly patch?: Patch
}
interface GitResult {
  readonly code: ChildProcessSpawner.ExitCode
  readonly stdout: Uint8Array
  readonly text: string
  readonly stderr: string
}
type GitOptions = Pick<ChildProcess.CommandOptions, "cwd" | "env" | "forceKillAfter"> & {
  readonly stdin?: string | Uint8Array
}
// Waits for an index.lock held by another process: 8 retries, doubling from 25 ms up to 800 ms, each halved by
// jitter at most, about 1.6-3.2 s in total.
const lockRetries = 8
const lockDelay = 25
const lockDelayCap = 800
const heldIndexLock = (result: GitResult) =>
  result.code !== 0 && /index\.lock': File exists/.test(result.stderr)

type State = Omit<Interface, "init" | "track" | "stepEnd"> & {
  readonly track: (sessionID?: string, from?: string) => Effect.Effect<StepEnd | "" | undefined>
}

export interface Undone {
  readonly kept: Kept[]
  /** The saved files, by what happened to them. */
  readonly undo?: { readonly id: string; readonly removed: number; readonly changed: number; readonly overwritten: number }
  /** Set when not every file was put back as in the snapshot: by `restore`, or for `previous` by `revert`. */
  readonly unfinished?: Unfinished
}

export interface Interface {
  readonly init: () => Effect.Effect<void>
  readonly cleanup: () => Effect.Effect<void>
  readonly track: (sessionID?: string) => Effect.Effect<string | undefined>
  readonly stepEnd: (from: string, sessionID?: string) => Effect.Effect<StepEnd | "" | undefined>
  readonly patch: (hash: string, sessionID?: string) => Effect.Effect<Patch>
  /** Those of `snapshots` that are not here, or only in part. */
  readonly missing: (snapshots: readonly string[]) => Effect.Effect<string[]>
  /** Writes a snapshot back. `patches` are those undone since, so that only later edits are saved as overwritten. */
  readonly restore: (snapshot: string, patches?: Patch[], session?: Undo["session"]) => Effect.Effect<Undone>
  /**
   * Returns the files it left as they are, each with the reason. `earlier` tells which files were there before these
   * patches; without it, only the patches' own snapshots do. `previous` is an undo that is still pending: its files are
   * put back first.
   */
  readonly revert: (
    patches: Patch[],
    earlier?: Earlier,
    session?: Undo["session"],
    previous?: { readonly snapshot: string; readonly patches: Patch[] },
  ) => Effect.Effect<Undone>
  readonly diff: (hash: string) => Effect.Effect<string>
  readonly diffFull: (from: string, to: string) => Effect.Effect<FileDiff[], SnapshotDiffTimeout>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/Snapshot") {}

const layer: Layer.Layer<Service, never, FSUtil.Service | AppProcess.Service | Config.Service> = Layer.effect(
  Service,
  Effect.gen(function* () {
    const fs = yield* FSUtil.Service
    const appProcess = yield* AppProcess.Service
    const config = yield* Config.Service
    const stores = new Map<string, ReturnType<typeof makeSnapshotStore<StepEnd | "">>>()

    const snapshotStore = (key: string) => {
      const hit = stores.get(key)
      if (hit) return hit

      const next = makeSnapshotStore<StepEnd | "">()
      stores.set(key, next)
      return next
    }

    const state = yield* InstanceState.make<State>(
      Effect.fn("Snapshot.state")(function* (ctx) {
        const state = {
          directory: ctx.directory,
          worktree: ctx.worktree,
          gitdir: path.join(Global.Path.data, "snapshot", ctx.project.id, Hash.fast(ctx.worktree)),
          vcs: ctx.project.vcs,
        }
        const scope = yield* Effect.scope
        const queue = snapshotStore(state.gitdir)

        const args = (cmd: string[]) => ["--git-dir", state.gitdir, "--work-tree", state.worktree, ...cmd]

        const encodeNulTerminatedPaths = (files: string[]) => files.join("\0") + "\0"
        const encodeTopLevelLiteralPathspecs = (files: string[]) =>
          encodeNulTerminatedPaths(files.map((file) => `:(top,literal)${file}`))

        const spawn = Effect.fnUntraced(
          function* (cmd: string[], opts?: GitOptions) {
            const result = yield* appProcess.run(
              ChildProcess.make("git", cmd, {
                cwd: opts?.cwd,
                env: opts?.env,
                extendEnv: true,
                forceKillAfter: opts?.forceKillAfter,
              }),
              { stdin: opts?.stdin },
            )
            return {
              code: ChildProcessSpawner.ExitCode(result.exitCode),
              stdout: result.stdout,
              get text() {
                return result.stdout.toString("utf8")
              },
              stderr: result.stderr.toString("utf8"),
            } satisfies GitResult
          },
          Effect.catch((err) =>
            Effect.succeed({
              code: ChildProcessSpawner.ExitCode(1),
              stdout: new Uint8Array(),
              text: "",
              stderr: err instanceof Error ? err.message : String(err),
            }),
          ),
        )

        // Another opencode process on the same worktree shares this store, and git fails at once when it finds
        // their index.lock. The lock is never removed here: it belongs to a live git of that process.
        const git = Effect.fnUntraced(function* (cmd: string[], opts?: GitOptions) {
          for (let attempt = 1; ; attempt++) {
            const result = yield* spawn(cmd, opts)
            if (!heldIndexLock(result)) return result
            if (attempt > lockRetries) {
              yield* Effect.logWarning("snapshot index.lock still held, giving up", {
                git: state.gitdir,
                attempts: attempt,
              })
              return result
            }
            const delay = Math.round(
              Math.min(lockDelay * 2 ** (attempt - 1), lockDelayCap) * (yield* Random.nextBetween(0.5, 1)),
            )
            yield* Effect.logWarning("snapshot index.lock held by another process, retrying", {
              git: state.gitdir,
              attempt,
              delay_ms: delay,
            })
            yield* Effect.sleep(Duration.millis(delay))
          }
        })

        // The files git ignores, by the ignore files in `folder`, or undefined when git cannot tell.
        const ignored = Effect.fnUntraced(function* (
          files: string[],
          opts?: Pick<GitOptions, "forceKillAfter">,
          folder = state.worktree,
        ) {
          if (!files.length) return new Set<string>()
          // check-ignore treats a leading colon as pathspec magic but accepts and echoes a protective ./ prefix.
          const checkIgnorePaths = files.map((item) => (item.startsWith(":") ? `./${item}` : item))
          const check = yield* git(
            [
              ...quote,
              "--git-dir",
              path.join(state.worktree, ".git"),
              "--work-tree",
              folder,
              "check-ignore",
              "--no-index",
              "--stdin",
              "-z",
            ],
            {
              cwd: folder,
              stdin: encodeNulTerminatedPaths(checkIgnorePaths),
              ...opts,
            },
          )
          if (check.code !== 0 && check.code !== 1) return
          return new Set(
            check.text
              .split("\0")
              .filter(Boolean)
              .map((item) => (item.startsWith("./:") ? item.slice(2) : item)),
          )
        })

        // Git refuses all names when one lies behind a link. This one tells about the others then. It is for what is shown,
        // not for what undo may delete.
        const ignoredShown = Effect.fnUntraced(function* (files: string[], opts?: Pick<GitOptions, "forceKillAfter">) {
          const all = yield* ignored(files, opts)
          if (all) return all
          const behind = new Set(yield* behindLinks(files))
          return behind.size ? yield* ignored(files.filter((file) => !behind.has(file)), opts) : undefined
        })

        /**
         * Those of the files that were ignored when the snapshot was taken, which has none of them. All of them when git
         * cannot tell. A snapshot has its own ignore files, but not git's `info/exclude`, so that is taken as it is now.
         */
        const ignoredThen = Effect.fnUntraced(function* (
          snapshot: string,
          files: string[],
          opts?: Pick<GitOptions, "forceKillAfter">,
        ) {
          if (!files.length) return new Set<string>()
          const root = { cwd: state.worktree, ...opts }
          const names = [ignoreFile, ...new Set(files.flatMap(parents).map((folder) => `${folder}/${ignoreFile}`))]
          return yield* Effect.gen(function* () {
            const folder = yield* fs.makeTempDirectoryScoped({ prefix: "opencode-ignore-" })
            for (let from = 0; from < names.length; from += 100) {
              // A folder's name can begin with a colon, which git otherwise takes for pathspec magic.
              const tree = yield* git(
                ["--literal-pathspecs", ...args(["ls-tree", "-z", snapshot, "--", ...names.slice(from, from + 100)])],
                root,
              )
              if (tree.code !== 0) return
              // Git follows no link in place of an ignore file.
              for (const [, id, name] of tree.text.matchAll(/100\d+ blob ([\da-f]+)\t([^\0]+)/g)) {
                const rules = yield* git(args(["cat-file", "blob", id]), root)
                if (rules.code !== 0) return
                yield* fs.writeWithDirs(path.join(folder, name), rules.stdout)
              }
            }
            return yield* ignored(files, opts, folder)
          }).pipe(
            Effect.scoped,
            Effect.catch((error) =>
              Effect.logWarning("failed to read the ignore files of a snapshot", { error }).pipe(Effect.as(undefined)),
            ),
            Effect.map((found) => found ?? new Set(files)),
          )
        })

        const indexed = () =>
          git(
            [
              ...quote,
              "--git-dir",
              path.join(state.worktree, ".git"),
              "--work-tree",
              state.worktree,
              "ls-files",
              "--cached",
              "-z",
            ],
            { cwd: state.worktree },
          ).pipe(Effect.map((result) => (result.code === 0 ? result.text.split("\0").filter(Boolean) : undefined)))

        // A deleted file renews its folder instead. That is not checked for core.excludesFile, whose folder is often the home.
        const excludesChanged = Effect.fnUntraced(function* (since: number) {
          const root = { cwd: state.worktree }
          const [local, configured] = yield* Effect.all([
            git(["rev-parse", "--path-format=absolute", "--git-path", "info/exclude"], root),
            git(["config", "--null", "--path", "--get", "core.excludesFile"], root),
          ])
          const file = local.text.trim()
          if (local.code !== 0 || !file) return true
          const changed = (target: string) =>
            Effect.promise(() =>
              lstat(target).then(
                (stat) => stat.ctimeMs >= since,
                (error) => (error?.code === "ENOENT" ? undefined : true),
              ),
            )
          if ((yield* changed(file)) ?? (yield* changed(path.dirname(file))) ?? false) return true
          const other = configured.text.replace(/\0$/, "")
          return !!other && ((yield* changed(path.resolve(state.worktree, other))) ?? false)
        })

        const ignore = (files: string[], opts?: Pick<GitOptions, "forceKillAfter">) =>
          ignoredShown(files, opts).pipe(Effect.map((result) => result ?? new Set<string>()))

        const stage = Effect.fnUntraced(function* (files: string[], excludeConfig: string[]) {
          if (!files.length) return true
          const result = yield* git(
            [
              ...cfg,
              ...excludeConfig,
              ...args(["add", "--all", "--sparse", "--pathspec-from-file=-", "--pathspec-file-nul"]),
            ],
            {
              cwd: state.worktree,
              stdin: encodeTopLevelLiteralPathspecs(files),
            },
          )
          if (result.code === 0) return true
          yield* Effect.logWarning("failed to add snapshot files", {
            exitCode: result.code,
            stderr: result.stderr,
          })
          return false
        })

        const exists = (file: string) => fs.exists(file).pipe(Effect.orDie)
        const read = (file: string) => fs.readFileString(file).pipe(Effect.catch(() => Effect.succeed("")))
        const remove = (file: string) => fs.remove(file).pipe(Effect.catch(() => Effect.void))
        const locked = queue.locked
        const writeLocked = <A, E, R>(
          work: Effect.Effect<A, E, R>,
          options?: { readonly unsafeOnInterrupt: boolean },
        ) => locked(snapshotWriters.hold(state.worktree, work, options))

        // A nested repository needs a readable HEAD to be staged as a gitlink. Otherwise git add can fail
        // the entire batch, even for paths outside that repository.
        const unreadableNested = Effect.fnUntraced(function* (dirs: string[]) {
          const found = yield* Effect.forEach(
            dirs,
            Effect.fnUntraced(function* (dir) {
              const nested = path.join(state.worktree, dir, ".git")
              if (!(yield* exists(nested))) return
              const head = yield* git(["--git-dir", nested, "rev-parse", "--verify", "--quiet", "HEAD"])
              if (head.code !== 0) return dir
            }),
            { concurrency: 8 },
          )
          return new Set(found.filter((dir): dir is string => dir !== undefined))
        })

        const enabled = Effect.fnUntraced(function* () {
          if (state.vcs !== "git") return false
          return (yield* config.get()).snapshot !== false
        })

        const sync = Effect.fnUntraced(function* (exclude: string, list: string[] = []) {
          const target = path.join(state.gitdir, "info", "exclude")
          const text = exclude && !exclude.endsWith("\n") ? `${exclude}\n` : exclude
          yield* fs.ensureDir(path.join(state.gitdir, "info")).pipe(Effect.orDie)
          yield* fs.writeFileString(target, text + list.map((item) => `/${item.replaceAll("\\", "/")}\n`).join("")).pipe(
            Effect.orDie,
          )
        })

        // Reuse the hashes for the git storage between the original repo and snapshot
        // on huge repos like chromium checkout the git add --all rebuilding the
        // hashes can take minutes. By doing this we eliminating this at all
        const seed = Effect.fnUntraced(function* () {
          if (state.vcs !== "git") return

          const commonDir = yield* git(["rev-parse", "--path-format=absolute", "--git-common-dir"], {
            cwd: state.worktree,
          })

          if (commonDir.code !== 0) return
          const source = commonDir.text.trim()
          if (!source || !(yield* exists(source))) return

          // Share the source object database (and the source's own alternates,
          // skipping any that no longer exist) so seeded blobs resolve.
          const sourceObjects = path.join(source, "objects")
          const chained = (yield* read(path.join(sourceObjects, "info", "alternates")))
            .split("\n")
            .map((line) => line.trim())
            .filter(Boolean)
          const alternates: string[] = []
          for (const candidate of [sourceObjects, ...chained]) {
            if (yield* exists(candidate)) alternates.push(candidate)
          }
          if (!alternates.length) return

          yield* fs.ensureDir(path.join(state.gitdir, "objects", "info")).pipe(Effect.orDie)
          yield* fs
            .writeFileString(path.join(state.gitdir, "objects", "info", "alternates"), alternates.join("\n") + "\n")
            .pipe(Effect.orDie)

          // Seed the index from the source repo so already-hashed entries are reused.
          // Best-effort: a missing/incompatible index just falls back to a full add.
          const sourceIndex = path.join(source, "index")
          if (yield* exists(sourceIndex)) {
            yield* fs.copyFile(sourceIndex, path.join(state.gitdir, "index")).pipe(Effect.catch(() => Effect.void))
          }
        })

        // Once such a file shrinks, a patch lists it as new, and only this list tells undo that it may be older.
        const oversizedFile = path.join(state.gitdir, "opencode-oversized")
        const oversized = () =>
          fs.readFileString(oversizedFile).pipe(
            Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed("")),
            Effect.map((text) => text.split("\0").filter(Boolean)),
            Effect.orElseSucceed(() => undefined),
          )
        const recordOversized = Effect.fnUntraced(function* (files: string[]) {
          const known = new Set(yield* oversized())
          const added = files.filter((file) => !known.has(file))
          if (!added.length) return
          yield* fs
            .writeFileString(oversizedFile, encodeNulTerminatedPaths(added), { flag: "a" })
            .pipe(Effect.catch((error) => Effect.logWarning("failed to record files too large for a snapshot", { error })))
        })

        const unlist = Effect.fnUntraced(function* (stdin: Uint8Array) {
          const dropped = yield* git([...cfg, ...args(["update-index", "--force-remove", "-z", "--stdin"])], {
            cwd: state.worktree,
            stdin,
          })
          if (dropped.code === 0) return true
          yield* Effect.logWarning("failed to remove stale snapshot entries", {
            exitCode: dropped.code,
            stderr: dropped.stderr,
          })
          return false
        })

        /** Those of the files that have a link in place of a folder above them. */
        const behindLinks = Effect.fnUntraced(function* (files: string[]) {
          const above = new Map(files.map((file) => [file, parents(file)] as const))
          const folders = Array.from(new Set(Array.from(above.values()).flat()))
          const states = yield* Effect.forEach(folders, (folder) => kindOf(path.join(state.worktree, folder)), {
            concurrency: 8,
          })
          const links = new Set(folders.filter((_, index) => states[index] === "symlink"))
          return links.size ? files.filter((file) => above.get(file)!.some((folder) => links.has(folder))) : []
        })

        const add = Effect.fnUntraced(function* () {
          const root = { cwd: state.worktree }
          const [excludePath, excludeFile] = yield* Effect.all(
            [
              git(["rev-parse", "--path-format=absolute", "--git-path", "info/exclude"], root),
              git(["config", "--null", "--path", "--get", "core.excludesFile"], root),
            ],
            { concurrency: 2 },
          )
          if (excludePath.code !== 0 || (excludeFile.code !== 0 && (excludeFile.code !== 1 || excludeFile.stderr))) {
            yield* Effect.logWarning("failed to read source snapshot excludes", {
              pathCode: excludePath.code,
              pathStderr: excludePath.stderr,
              configCode: excludeFile.code,
              configStderr: excludeFile.stderr,
            })
            return
          }
          const exclude = yield* fs.readFileString(excludePath.text.trim()).pipe(
            Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed("")),
            Effect.orDie,
          )
          const configured = excludeFile.text.replace(/\0$/, "")
          const excludeConfig = excludeFile.code === 0
            ? ["-c", `core.excludesFile=${configured && path.resolve(state.worktree, configured)}`]
            : []
          yield* sync(exclude)

          const [ignored, indexed] = yield* Effect.all(
            [
              git([...quote, ...excludeConfig, ...args(["ls-files", "-ci", "--exclude-standard", "-z"])], root),
              git([...quote, ...args(["ls-files", "--stage", "--full-name", "-z", "--", "."])], {
                cwd: state.directory,
              }),
            ],
            { concurrency: 2 },
          )
          if (ignored.code !== 0 || indexed.code !== 0) {
            yield* Effect.logWarning("failed to inspect snapshot index", {
              ignoredCode: ignored.code,
              ignoredStderr: ignored.stderr,
              indexCode: indexed.code,
              indexStderr: indexed.stderr,
            })
            return
          }
          // An indexed gitlink hides its ordinary replacement from both Git listings below.
          const gitlinks = Array.from(indexed.text.matchAll(/(?:^|(?<=\0))160000 [\da-f]+ 0\t([^\0]+)/g), (m) => m[1])
          const replaced = (yield* Effect.forEach(
            gitlinks,
            Effect.fnUntraced(function* (file) {
              const target = path.join(state.worktree, file)
              const kind = yield* fs.stat(target).pipe(
                Effect.map((info) => info.type),
                Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed("missing" as const)),
                Effect.orElseSucceed(() => "unknown" as const),
              )
              if (kind === "unknown") return
              if (
                kind === "Directory" && (yield* fs.exists(path.join(target, ".git")).pipe(Effect.orElseSucceed(() => true)))
              ) return
              return file
            }),
            { concurrency: 8 },
          )).filter((file) => file !== undefined)
          if (ignored.stdout.length || replaced.length) {
            const stale = replaced.length
              ? Buffer.concat([ignored.stdout, Buffer.from(encodeNulTerminatedPaths(replaced))])
              : ignored.stdout
            if (!(yield* unlist(stale))) return
            let count = 0
            for (const byte of ignored.stdout) if (byte === 0) count++
            yield* Effect.logInfo("removed stale snapshot entries", { ignored: count, replacedGitlinks: replaced.length })
          }

          const [diff, other] = yield* Effect.all(
            [
              git([...quote, ...args(["diff-files", ignoreSubmodules, "--name-only", "-z", "--", "."])], {
                cwd: state.directory,
              }),
              git(
                [
                  ...quote,
                  ...excludeConfig,
                  ...args(["ls-files", "--full-name", "--others", "--exclude-standard", "-z", "--", "."]),
                ],
                { cwd: state.directory },
              ),
            ],
            { concurrency: 2 },
          )
          if (diff.code !== 0 || other.code !== 0) {
            yield* Effect.logWarning("failed to list snapshot files", {
              diffCode: diff.code,
              diffStderr: diff.stderr,
              otherCode: other.code,
              otherStderr: other.stderr,
            })
            return
          }

          const changed = diff.text.split("\0").filter(Boolean)
          // git refuses to add a path behind a link, and with it all others. The link itself is among the untracked files.
          const behind = new Set(yield* behindLinks(changed))
          if (behind.size && !(yield* unlist(Buffer.from(encodeNulTerminatedPaths(Array.from(behind)))))) return
          const tracked = changed.filter((file) => !behind.has(file))
          const untracked = other.text.split("\0").filter(Boolean)
          const candidates = Array.from(new Set([...tracked, ...untracked]))
          const ignoredRemovals = ignored.text.split("\0").filter(Boolean)
          if (!candidates.length) return { files: 0, bytes: 0, sizes: [], ignoredRemovals } satisfies Added

          const stats = yield* Effect.all(
            candidates.map((item) =>
              fs
                .stat(path.join(state.worktree, item))
                .pipe(Effect.catch(() => Effect.void))
                .pipe(
                  Effect.map((stat) => {
                    if (!stat || stat.type !== "File") return [item, 0, stat?.type === "Directory"] as const
                    return [item, typeof stat.size === "bigint" ? Number(stat.size) : stat.size, false] as const
                  }),
                ),
            ),
            { concurrency: 8 },
          )
          const sizes = new Map(stats.map((item) => [item[0], item[1]] as const))
          const untrackedSet = new Set(untracked)
          const block = new Set(candidates.filter((item) => untrackedSet.has(item) && (sizes.get(item) ?? 0) > limit))
          if (block.size) {
            yield* sync(exclude, Array.from(block))
            yield* recordOversized(Array.from(block))
          }
          const skip = yield* unreadableNested(stats.filter((item) => item[2]).map((item) => item[0]))
          if (skip.size) {
            yield* Effect.logInfo("skipping nested repositories without a readable HEAD", { repos: Array.from(skip) })
          }
          // Stage only the allowed candidate paths so snapshot updates stay scoped.
          const staged = candidates.filter((item) => !block.has(item) && !skip.has(item))
          if (!(yield* stage(staged, excludeConfig))) return
          const stagedSizes = staged.map((item) => [item, sizes.get(item) ?? 0] as const)
          return {
            files: staged.length,
            bytes: stagedSizes.reduce((sum, item) => sum + item[1], 0),
            sizes: stagedSizes,
            ignoredRemovals,
          } satisfies Added
        })

        const pack = path.join(state.gitdir, "objects", "pack")
        const planFile = path.join(state.gitdir, "opencode-cleanup.json")
        const busy = (result: GitResult) => result.stderr.includes("gc is already running")

        const temporaries = () =>
          fs.readDirectory(pack).pipe(
            Effect.map((names) => names.filter((name) => name.startsWith("tmp_"))),
            Effect.catch(() => Effect.succeed<string[]>([])),
          )

        // Git leaves the partial pack of a failed or killed repack behind, often as large as the store itself.
        // Only files that appeared during this run are removed: while it ran, it held gc.pid, so no other git
        // was repacking this store.
        const discard = Effect.fnUntraced(function* (before: Set<string>) {
          const created = (yield* temporaries()).filter((name) => !before.has(name))
          if (!created.length) return
          yield* Effect.forEach(created, (name) => remove(path.join(pack, name)), { discard: true })
          yield* Effect.logWarning("removed temporary files of a failed cleanup", { files: created })
        })

        const gc = Effect.fnUntraced(function* () {
          const before = new Set(yield* temporaries())
          const result = yield* git(args(["gc", `--prune=${prune}`]), { cwd: state.directory }).pipe(
            Effect.onInterrupt(() => discard(before)),
          )
          if (result.code !== 0 && !busy(result)) yield* discard(before)
          return result
        })

        // The index is only a cache of the last staged state, so a damaged store gets a fresh copy of the source
        // repo's index rather than one that names objects the store cannot read.
        const reseed = Effect.fnUntraced(function* () {
          yield* remove(path.join(state.gitdir, "index"))
          yield* seed()
        })

        // An alternate whose repository was deleted or moved makes every gc fail: the index still names trees
        // that lived only there.
        const dropMissingAlternates = Effect.fnUntraced(function* () {
          const file = path.join(state.gitdir, "objects", "info", "alternates")
          const listed = (yield* read(file))
            .split("\n")
            .map((line) => line.trim())
            .filter(Boolean)
          const missing: string[] = []
          for (const item of listed) {
            if (!(yield* exists(item))) missing.push(item)
          }
          if (!missing.length) return
          const kept = listed.filter((item) => !missing.includes(item))
          yield* fs.writeFileString(file, kept.length ? `${kept.join("\n")}\n` : "").pipe(Effect.orDie)
          yield* reseed()
          yield* Effect.logWarning("dropped missing snapshot alternates", { missing })
        })

        // A zero-byte loose object (left by a crash or a full disk) makes gc fail, and git add never rewrites
        // it because the object looks present.
        const dropEmptyObjects = Effect.fnUntraced(function* () {
          const root = path.join(state.gitdir, "objects")
          const dirs = (yield* fs.readDirectory(root).pipe(Effect.catch(() => Effect.succeed<string[]>([])))).filter(
            (name) => /^[0-9a-f]{2}$/.test(name),
          )
          const files = (yield* Effect.forEach(
            dirs,
            (dir) =>
              fs.readDirectory(path.join(root, dir)).pipe(
                Effect.map((names) => names.map((name) => path.join(root, dir, name))),
                Effect.catch(() => Effect.succeed<string[]>([])),
              ),
            { concurrency: 8 },
          )).flat()
          const empty = (yield* Effect.forEach(
            files,
            (file) =>
              fs.stat(file).pipe(
                Effect.map((info) => (info.type === "File" && Number(info.size) === 0 ? file : undefined)),
                Effect.catch(() => Effect.void),
              ),
            { concurrency: 8 },
          )).filter((file): file is string => Boolean(file))
          if (!empty.length) return false
          yield* Effect.forEach(empty, remove, { discard: true })
          yield* reseed()
          yield* Effect.logWarning("removed empty snapshot objects", { count: empty.length })
          return true
        })

        // Every process that opens the project runs cleanup a minute after start, so the schedule lives in the
        // store: short-lived processes would otherwise repack the whole store on every launch and get killed
        // mid-repack. Failures back off by doubling the interval, up to a day.
        const collect = Effect.fnUntraced(function* () {
          const now = yield* Clock.currentTimeMillis
          const plan = Option.getOrElse(decodePlan(yield* read(planFile)), () => ({ failures: 0, next: 0 }))
          if (now < plan.next) return "scheduled" as const
          yield* dropMissingAlternates()
          const first = yield* gc()
          const result =
            first.code !== 0 && first.stderr.includes(" is empty") && (yield* dropEmptyObjects()) ? yield* gc() : first
          if (busy(result)) return "busy" as const
          if (result.code === 0) {
            yield* fs
              .writeFileString(planFile, JSON.stringify({ failures: 0, next: now + interval }))
              .pipe(Effect.ignore)
            yield* Effect.logInfo("cleanup", { prune })
            return "collected" as const
          }
          const failures = plan.failures + 1
          const delay = Math.min(interval * 2 ** failures, backoffCap)
          yield* fs.writeFileString(planFile, JSON.stringify({ failures, next: now + delay })).pipe(Effect.ignore)
          yield* Effect.logWarning("cleanup failed", {
            exitCode: result.code,
            stderr: result.stderr,
            failures,
            retryInMs: delay,
          })
          return "failed" as const
        })

        const store = path.relative(path.join(Global.Path.data, "snapshot"), state.gitdir).replaceAll("\\", "/")

        const timedLocked = <A, E, R>(
          input: {
            readonly op: "track" | "patch" | "cleanup"
            readonly sessionID?: string
            readonly track?: { readonly started: bigint; readonly stats: CohortStats }
          },
          fx: Effect.Effect<
            {
              readonly value: A
              readonly receipt?: { readonly added?: Added; readonly ok: boolean; readonly result?: string }
            },
            E,
            R
          >,
        ) =>
          Effect.gen(function* () {
            const started = input.track?.started ?? (yield* Clock.currentTimeNanos)
            const measure = Effect.gen(function* () {
              const acquired = yield* Clock.currentTimeNanos
              const outcome = yield* fx.pipe(Busy.track("snapshot.git", { detail: input.op }))
              const finished = yield* Clock.currentTimeNanos
              return { outcome, acquired, finished }
            })
            const timed = yield* (input.track ? measure : locked(measure))
            const receipt = timed.outcome.receipt
            if (receipt) {
              // Round both boundaries relative to the start so the two parts add to the legacy total.
              const elapsedMs = (time: bigint) => Math.round(Duration.toMillis(Duration.nanos(time - started)))
              const duration = elapsedMs(timed.finished)
              const wait = elapsedMs(timed.acquired)
              yield* Effect.logInfo("snapshot op", {
                op: input.op,
                ...(input.sessionID ? { sessionID: input.sessionID } : {}),
                duration_ms: duration,
                queue_wait_ms: wait,
                lock_hold_ms: duration - wait,
                ...input.track?.stats,
                files: receipt.added?.files ?? 0,
                added_bytes: receipt.added?.bytes ?? 0,
                store,
                ok: receipt.ok,
                ...(receipt.result ? { result: receipt.result } : {}),
              })
            }
            return timed.outcome.value
          })

        // Content is still recorded when it is oversized: skipping it would make undo and revert silently miss
        // those files, and the warning is enough for a person or agent to fix .gitignore.
        const guard = Effect.fnUntraced(function* (
          op: "track" | "patch",
          sessionID: string | undefined,
          added?: Added,
        ) {
          if (!added) return
          const threshold = (yield* config.get()).snapshot_oversize_bytes ?? oversize
          if (threshold === false || added.bytes <= threshold) return
          yield* Effect.logWarning("snapshot oversized", {
            op,
            ...(sessionID ? { sessionID } : {}),
            store,
            files: added.files,
            added_bytes: added.bytes,
            threshold_bytes: threshold,
            top: added.sizes
              .toSorted((a, b) => b[1] - a[1])
              .slice(0, topLimit)
              .map((item) => `${item[0]}:${item[1]}`)
              .join(","),
          })
        })

        const cleanup = Effect.fnUntraced(function* () {
          return yield* timedLocked(
            { op: "cleanup" },
            Effect.gen(function* () {
              if (!(yield* enabled())) return { value: undefined }
              if (!(yield* exists(state.gitdir))) return { value: undefined }
              const result = yield* collect()
              return { value: undefined, receipt: { ok: result !== "failed", result } }
            }),
          )
        })

        const capture = (input: { sessionID?: string; started: bigint; from?: string }, stats: CohortStats) =>
          timedLocked(
            { op: "track", sessionID: input.sessionID, track: { started: input.started, stats } },
            Effect.gen(function* () {
              const existed = yield* exists(state.gitdir)
              yield* fs.ensureDir(state.gitdir).pipe(Effect.orDie)
              if (!existed) {
                yield* git(["init"], {
                  env: { GIT_DIR: state.gitdir, GIT_WORK_TREE: state.worktree },
                })
                yield* git(["--git-dir", state.gitdir, "config", "core.autocrlf", "false"])
                yield* git(["--git-dir", state.gitdir, "config", "core.longpaths", "true"])
                yield* git(["--git-dir", state.gitdir, "config", "core.symlinks", "true"])
                yield* git(["--git-dir", state.gitdir, "config", "core.fsmonitor", "false"])
                // Tuning for very large worktrees so the first add stays bounded.
                yield* git(["--git-dir", state.gitdir, "config", "feature.manyFiles", "true"])
                yield* git(["--git-dir", state.gitdir, "config", "index.version", "4"])
                yield* git(["--git-dir", state.gitdir, "config", "index.threads", "true"])
                yield* git(["--git-dir", state.gitdir, "config", "core.untrackedCache", "true"])
                yield* seed()
                yield* Effect.logInfo("initialized")
              }
              const added = yield* add()
              if (!added) return { value: "", receipt: { ok: false } } satisfies { value: ""; receipt: { ok: boolean } }
              const result = yield* git(args(["write-tree"]), { cwd: state.directory })
              const hash = result.text.trim()
              const ok = result.code === 0 && hash !== ""
              yield* Effect.logInfo("tracking", { hash, cwd: state.directory, git: state.gitdir })
              yield* guard("track", input.sessionID, added)
              const patch = ok && input.from
                ? yield* patchFiles(input.from, hash, added.ignoredRemovals)
                : undefined
              return {
                value: ok ? { hash, patch } : "",
                receipt: { added, ok },
              } satisfies { value: StepEnd | ""; receipt: { added: Added; ok: boolean } }
            }),
          )

        const track = Effect.fnUntraced(function* (sessionID?: string, from?: string) {
          if (!(yield* enabled())) return
          const started = yield* Clock.currentTimeNanos
          return yield* queue.track({
            scope,
            directory: state.directory,
            worktree: state.worktree,
            from,
            capture: (stats) => capture({ sessionID, started, from }, stats),
          })
        })

        const rawDiffPaths = (text: string) => {
          const fields = text.split("\0")
          return fields.flatMap((header, index) => {
            const file = fields[index + 1]
            if (index % 2 !== 0 || !file) return []
            const [before, after] = header.slice(1).split(" ", 2)
            return [{ file, deleted: after === "000000", gitlink: before === "160000" || after === "160000" }]
          })
        }

        // Git's submodule ignore flag can still emit type changes where only one side is a gitlink.
        const gitlinkTypeChanges = Effect.fnUntraced(function* (revisions: string[], opts: GitOptions) {
          const result = yield* git(
            [
              ...quote,
              ...args([
                "diff", ...revisions, "--no-ext-diff", ignoreSubmodules, "--no-renames", "--raw", "--diff-filter=T",
                "-z", "--", ".",
              ]),
            ],
            opts,
          )
          if (result.code !== 0) {
            yield* Effect.logWarning("failed to identify snapshot gitlink type changes", {
              exitCode: result.code,
              stderr: result.stderr,
            })
            return
          }
          return rawDiffPaths(result.text)
            .filter((entry) => entry.gitlink)
            .map((entry) => entry.file)
        })

        const patchFiles = Effect.fnUntraced(function* (hash: string, end?: string, ignoredRemovals?: readonly string[]) {
          const result = yield* git(
            [
              ...quote,
              ...args([
                "diff",
                ...(end === undefined ? ["--cached"] : []),
                "--no-ext-diff",
                ignoreSubmodules,
                "--no-renames",
                "--raw",
                "-z",
                hash,
                ...(end === undefined ? [] : [end]),
                "--",
                ".",
              ]),
            ],
            { cwd: state.directory },
          )
          if (result.code !== 0) {
            yield* Effect.logWarning("failed to get diff", { hash, exitCode: result.code, stderr: result.stderr })
            return
          }
          // Include the capture's exclusions even if the worktree rules changed while the tree was written.
          const entries = rawDiffPaths(result.text).filter((entry) => !entry.gitlink)
          const removed = new Set(ignoredRemovals)
          const ignored = yield* ignore(entries.map((entry) => entry.file))
          const included = entries.filter(({ file }) => !removed.has(file) && !ignored.has(file))
          if (end !== undefined) {
            for (const { file, deleted } of included) {
              if (!deleted) continue
              const absent = yield* Effect.promise(() =>
                lstat(path.join(state.worktree, file)).then(
                  () => false,
                  (error) => error?.code === "ENOENT" || error?.code === "ENOTDIR",
                ),
              )
              if (!absent) return
            }
          }
          return {
            hash,
            files: included
              // Elsewhere than on Windows a backslash is part of the name.
              .map(({ file }) => path.join(state.worktree, file).replaceAll(path.sep, "/")),
          }
        })

        const patch = Effect.fnUntraced(function* (hash: string, sessionID?: string) {
          return yield* timedLocked(
            { op: "patch", sessionID },
            Effect.gen(function* () {
              const added = yield* add()
              yield* guard("patch", sessionID, added)
              const result = added ? yield* patchFiles(hash) : undefined
              return { value: result ?? { hash, files: [] }, receipt: { added, ok: result !== undefined } }
            }),
          )
        })

        const inStore = (options: string[], command: string[], stdin?: string) =>
          git([...options, ...core, ...args(command)], { cwd: state.worktree, stdin })
        const different = (scope: "folder" | "worktree") =>
          git([...core, ...args(["diff-files", "--name-only", "-z", ignoreSubmodules, "--", "."])], {
            cwd: scope === "folder" ? state.directory : state.worktree,
          })

        // When this fails, the record also names files that are still there, which does no harm.
        const undone = Effect.fnUntraced(function* (
          copies: ReturnType<typeof keepRemoved>,
          kept: Kept[],
          used: ReadonlySet<Item>,
        ) {
          yield* Effect.tryPromise(() => copies.finish(used)).pipe(
            Effect.catch((error) => Effect.logWarning("failed to tidy up an undo", { undo: copies.id, error })),
          )
          const count = (kind: Item["kind"]) => [...used].filter((item) => item.kind === kind).length
          return {
            kept,
            ...(used.size && {
              undo: {
                id: copies.id,
                removed: count(undefined),
                changed: count("changed"),
                overwritten: count("overwritten"),
              },
            }),
          }
        })

        const restore = Effect.fnUntraced(function* (
          snapshot: string,
          patches: Patch[] = [],
          session?: Undo["session"],
        ) {
          yield* Effect.logInfo("restore", { commit: snapshot })
          const copies = keepRemoved({ worktree: state.worktree, session })
          const { kept, used, unfinished } = yield* writeLocked(
            restoreFiles({
              worktree: state.worktree,
              directory: state.directory,
              snapshot,
              patches,
              git: inStore,
              different,
              save: (files, kind) => Effect.promise(() => copies.save(files, kind)),
              refused: copies.refused,
            }),
          )
          return { ...(yield* undone(copies, kept, used)), unfinished }
        })

        const revert = Effect.fnUntraced(function* (
          patches: Patch[],
          earlier: Earlier = { starts: [], steps: [] },
          session?: Undo["session"],
          previous?: { readonly snapshot: string; readonly patches: Patch[] },
        ) {
          const copies = keepRemoved({ worktree: state.worktree, session })
          const input = {
            worktree: state.worktree,
            directory: state.directory,
            patches,
            git: inStore,
            different,
            save: (files: string[], kind?: Item["kind"]) => Effect.promise(() => copies.save(files, kind)),
            refused: copies.refused,
          }
          const before = previous
            ? yield* writeLocked(restoreFiles({ ...input, ...previous }))
            : { kept: [], used: new Set<Item>(), unfinished: undefined }
          const { kept, used } = yield* writeLocked(
            revertFiles({ ...input, earlier, ignored, indexed, oversized, excludesChanged }),
            { unsafeOnInterrupt: true },
          )
          const files = new Set(kept.map((item) => item.file))
          return {
            ...(yield* undone(
              copies,
              [...before.kept.filter((item) => !files.has(item.file)), ...kept],
              new Set([...before.used, ...used]),
            )),
            unfinished: before.unfinished,
          }
        })

        const diff = Effect.fnUntraced(function* (hash: string) {
          return yield* locked(
            Effect.gen(function* () {
              if (!(yield* add())) return ""
              const opts = { cwd: state.worktree }
              const gitlinks = yield* gitlinkTypeChanges(["--cached", hash], opts)
              if (!gitlinks) return ""
              const excluded = gitlinks.map((file) => `:(top,exclude,literal)${file}`)
              const read = Effect.fnUntraced(function* (options: string[], files: string[]) {
                const result = yield* git(
                  [
                    ...quote,
                    ...args(["diff", "--cached", "--no-color", "--no-ext-diff", ignoreSubmodules, ...options, hash, "--", ...files]),
                  ],
                  opts,
                )
                if (result.code === 0) return result.text
                yield* Effect.logWarning("failed to get diff", {
                  hash,
                  exitCode: result.code,
                  stderr: result.stderr,
                })
              })
              const listed = yield* read(["--name-status", "--no-renames", "-z"], [".", ...excluded])
              if (!listed) return ""
              // Each status and each name ends in NUL.
              const entries = listed.split("\0")
              const files = entries.filter((_, index) => index % 2 === 1)
              // A file that git ignores by now, such as a kept .env, only looks deleted. Its content must not be shown.
              // Where git cannot tell, it could be such a file.
              const known = yield* ignoredShown(files)
              // One that was ignored in the snapshot only looks new, for example when an undo takes back the rule.
              const then = files.some(isIgnoreFile)
                ? yield* ignoredThen(hash, files.filter((_, index) => entries[2 * index] === "A"))
                : []
              const hidden = known ? new Set([...known, ...then, ...(yield* behindLinks(files))]) : new Set(files)
              if (!hidden.size) return ((yield* read([], [".", ...excluded])) ?? "").trim()
              const parts: string[] = []
              // The name of a file or link in place of a folder also stands for the files that were below it.
              const folders = new Set(files.flatMap(parents))
              for (const secret of [false, true])
                for (const replaced of [false, true]) {
                  const names = files.filter((file) => hidden.has(file) === secret && folders.has(file) === replaced)
                  for (let from = 0; from < names.length; from += 100) {
                    const chunk = names.slice(from, from + 100)
                    const part = yield* read([], [
                      ...chunk.map((file) => `:(top,literal)${file}`),
                      ...(replaced ? chunk.map((file) => `:(top,exclude,literal)${file}/`) : []),
                    ])
                    if (part === undefined) return ""
                    parts.push(secret ? withoutContent(part) : part)
                  }
                }
              return parts.join("").trim()
            }),
          )
        })

        const diffFull = Effect.fnUntraced(function* (from: string, to: string) {
          // Start the budget after taking the permit, and wait for scoped child cleanup before releasing it.
          return yield* locked(
            Effect.gen(function* () {
              type Row = {
                file: string
                status: "added" | "deleted" | "modified"
                binary: boolean
                additions: number
                deletions: number
              }

              type Ref = {
                file: string
                side: "before" | "after"
                ref: string
              }

              const show = Effect.fnUntraced(function* (row: Row) {
                if (row.binary) return ["", ""]
                if (row.status === "added") {
                  return [
                    "",
                    yield* git([...cfg, ...args(["show", `${to}:${row.file}`])], diffProcessOptions).pipe(
                      Effect.map((item) => item.text),
                    ),
                  ]
                }
                if (row.status === "deleted") {
                  return [
                    yield* git([...cfg, ...args(["show", `${from}:${row.file}`])], diffProcessOptions).pipe(
                      Effect.map((item) => item.text),
                    ),
                    "",
                  ]
                }
                return yield* Effect.all(
                  [
                    git([...cfg, ...args(["show", `${from}:${row.file}`])], diffProcessOptions).pipe(
                      Effect.map((item) => item.text),
                    ),
                    git([...cfg, ...args(["show", `${to}:${row.file}`])], diffProcessOptions).pipe(
                      Effect.map((item) => item.text),
                    ),
                  ],
                  { concurrency: 2 },
                )
              })

              const load = Effect.fnUntraced(
                function* (rows: Row[]) {
                  const refs = rows.flatMap((row) => {
                    if (row.binary) return []
                    if (row.status === "added")
                      return [{ file: row.file, side: "after", ref: `${to}:${row.file}` } satisfies Ref]
                    if (row.status === "deleted") {
                      return [{ file: row.file, side: "before", ref: `${from}:${row.file}` } satisfies Ref]
                    }
                    return [
                      { file: row.file, side: "before", ref: `${from}:${row.file}` } satisfies Ref,
                      { file: row.file, side: "after", ref: `${to}:${row.file}` } satisfies Ref,
                    ]
                  })
                  if (!refs.length) return new Map<string, { before: string; after: string }>()

                  const batch = yield* appProcess.run(
                    ChildProcess.make("git", [...cfg, ...args(["cat-file", "--batch"])], {
                      cwd: state.directory,
                      extendEnv: true,
                      ...diffProcessOptions,
                    }),
                    { stdin: refs.map((item) => item.ref).join("\n") + "\n" },
                  )
                  if (batch.exitCode !== 0) {
                    yield* Effect.logInfo(
                      "git cat-file --batch failed during snapshot diff, falling back to per-file git show",
                      {
                        stderr: batch.stderr.toString("utf8"),
                        refs: refs.length,
                      },
                    )
                    return
                  }
                  const out = batch.stdout

                  const fail = (msg: string, extra?: Record<string, string>) => {
                    return undefined
                  }

                  const map = new Map<string, { before: string; after: string }>()
                  const dec = new TextDecoder()
                  let i = 0
                  for (const ref of refs) {
                    let end = i
                    while (end < out.length && out[end] !== 10) end += 1
                    if (end >= out.length) {
                      return fail(
                        "git cat-file --batch returned a truncated header during snapshot diff, falling back to per-file git show",
                      )
                    }

                    const head = dec.decode(out.slice(i, end))
                    i = end + 1
                    const hit = map.get(ref.file) ?? { before: "", after: "" }
                    if (head.endsWith(" missing")) {
                      map.set(ref.file, hit)
                      continue
                    }

                    const match = head.match(/^[0-9a-f]+ blob (\d+)$/)
                    if (!match) {
                      return fail(
                        "git cat-file --batch returned an unexpected header during snapshot diff, falling back to per-file git show",
                        { head },
                      )
                    }

                    const size = Number(match[1])
                    if (!Number.isInteger(size) || size < 0 || i + size >= out.length || out[i + size] !== 10) {
                      return fail(
                        "git cat-file --batch returned truncated content during snapshot diff, falling back to per-file git show",
                        { head },
                      )
                    }

                    const text = dec.decode(out.slice(i, i + size))
                    if (ref.side === "before") hit.before = text
                    if (ref.side === "after") hit.after = text
                    map.set(ref.file, hit)
                    i += size + 1
                  }

                  if (i !== out.length) {
                    return fail(
                      "git cat-file --batch returned trailing data during snapshot diff, falling back to per-file git show",
                    )
                  }

                  return map
                },
                Effect.scoped,
                Effect.catch(() =>
                  Effect.succeed<Map<string, { before: string; after: string }> | undefined>(undefined),
                ),
              )

              const result: FileDiff[] = []
              const status = new Map<string, "added" | "deleted" | "modified">()
              const opts = { cwd: state.directory, ...diffProcessOptions }

              const statuses = yield* git(
                [
                  ...quote,
                  ...args([
                    "diff", "--no-ext-diff", ignoreSubmodules, "--name-status", "--no-renames", "-z", from, to, "--", ".",
                  ]),
                ],
                opts,
              )
              if (statuses.code !== 0) {
                yield* Effect.logWarning("failed to list snapshot diff statuses", {
                  exitCode: statuses.code,
                  stderr: statuses.stderr,
                })
                return []
              }

              // With -z git leaves names unquoted, and each status and each name ends in NUL.
              const entries = statuses.text.split("\0")
              for (let i = 0; i + 1 < entries.length; i += 2) {
                const code = entries[i]
                status.set(entries[i + 1], code === "A" ? "added" : code === "D" ? "deleted" : "modified")
              }

              const typeChanged = new Set(entries.filter((_, index) => index % 2 === 1 && entries[index - 1] === "T"))
              const gitlinks = typeChanged.size ? yield* gitlinkTypeChanges([from, to], opts) : []
              if (!gitlinks) return []
              const excluded = gitlinks.map((file) => `:(top,exclude,literal)${file}`)
              const numstat = yield* git(
                [
                  ...quote,
                  ...args([
                    "diff", "--no-ext-diff", ignoreSubmodules, "--no-renames", "--numstat", "-z", from, to, "--", ".", ...excluded,
                  ]),
                ],
                opts,
              )
              if (numstat.code !== 0) {
                yield* Effect.logWarning("failed to count snapshot diff lines", {
                  exitCode: numstat.code,
                  stderr: numstat.stderr,
                })
                return []
              }

              const rows = numstat.text
                .split("\0")
                .filter(Boolean)
                .flatMap((line) => {
                  const [adds, dels, ...name] = line.split("\t")
                  const file = name.join("\t")
                  if (!file) return []
                  const binary = adds === "-" && dels === "-"
                  const additions = binary ? 0 : parseInt(adds)
                  const deletions = binary ? 0 : parseInt(dels)
                  return [
                    {
                      file,
                      status: status.get(file) ?? "modified",
                      binary,
                      additions: Number.isFinite(additions) ? additions : 0,
                      deletions: Number.isFinite(deletions) ? deletions : 0,
                    } satisfies Row,
                  ]
                })

              // Hide ignored-file removals from the user-facing diff output.
              const ignored = yield* ignore(rows.map((r) => r.file), diffProcessOptions)
              if (ignored.size > 0) {
                const filtered = rows.filter((r) => !ignored.has(r.file))
                rows.length = 0
                rows.push(...filtered)
              }
              // Only named, like a binary one, is a file that was ignored on the side that lacks it, and one behind a link, as
              // git cannot tell whether it ignores that. With its counts, the web app would say that its diff is too large.
              const only = (kind: Row["status"]) => rows.filter((row) => row.status === kind).map((row) => row.file)
              const named = new Set([
                ...(yield* behindLinks(rows.map((row) => row.file))),
                ...([...status.keys()].some(isIgnoreFile)
                  ? [
                      ...(yield* ignoredThen(from, only("added"), diffProcessOptions)),
                      ...(yield* ignoredThen(to, only("deleted"), diffProcessOptions)),
                    ]
                  : []),
              ])
              for (const row of rows) if (named.has(row.file)) Object.assign(row, { binary: true, additions: 0, deletions: 0 })

              const step = 100
              let left = maxPatchBytes
              // A changed line takes at least three stored bytes: its sign and an escaped newline.
              const fits = (row: Row) => 3 * (row.additions + row.deletions) <= left
              // A file that became a symlink, or the reverse, comes from git as two diffs, which one patch cannot hold. With
              // one line on one side, jsdiff is fast.
              const diffedByGit = (row: Row) =>
                row.status === "modified" && !typeChanged.has(row.file) && row.additions + row.deletions > maxLineDiff
              const gitHunks = Effect.fnUntraced(function* (row: Row) {
                const diffed = yield* git(
                  [
                    ...quote,
                    ...args([
                      "diff", "--no-ext-diff", "--no-textconv", "--no-color", ignoreSubmodules, "--no-renames",
                      `--unified=${contextLines}`, "--inter-hunk-context=0", from, to, "--", `:(top,literal)${row.file}`,
                    ]),
                  ],
                  opts,
                )
                const start = diffed.text.indexOf("\n@@ ")
                if (diffed.code === 0 && start !== -1)
                  return diffed.text.slice(start + 1)
                yield* Effect.logWarning("failed to diff a snapshot file", {
                  file: row.file,
                  exitCode: diffed.code,
                  stderr: diffed.stderr,
                })
              })
              const patch = Effect.fnUntraced(function* (row: Row, text: Effect.Success<ReturnType<typeof load>>) {
                if (row.binary || !fits(row)) return ""
                // Let other work and the timeout run between files.
                yield* Effect.yieldNow
                // A control character would break the header's lines; patch readers take a quoted name.
                const name = /[\t\r\n]/.test(row.file) ? JSON.stringify(row.file) : row.file
                // An empty header writes a tab after the file name. The web app takes a patch with it for the whole
                // file, which only an added or deleted file's patch is.
                const header = row.status === "modified" ? undefined : ""
                const head = { oldFileName: name, newFileName: name, oldHeader: header, newHeader: header, hunks: [] }
                const result = yield* Effect.gen(function* () {
                  if (diffedByGit(row)) {
                    const hunks = yield* gitHunks(row)
                    return hunks && formatPatch(head) + hunks
                  }
                  const hit = text?.get(row.file) ?? { before: "", after: "" }
                  const [before, after] = text ? [hit.before, hit.after] : yield* show(row)
                  return formatPatch(
                    structuredPatch(name, name, before, after, header, header, { context: contextLines }),
                  )
                })
                // Its stored form is never smaller, and making that takes long for a huge line.
                if (!result || Buffer.byteLength(result) > left) return ""
                const bytes = patchBytes(result)
                if (bytes > left) return ""
                left -= bytes
                return result
              })

              for (let i = 0; i < rows.length; i += step) {
                const run = rows.slice(i, i + step)
                const text = yield* load(run.filter((row) => fits(row) && !diffedByGit(row)))

                for (const row of run) {
                  result.push({
                    file: row.file,
                    patch: yield* patch(row, text),
                    additions: row.additions,
                    deletions: row.deletions,
                    status: row.status,
                  })
                }
              }

              return result
            }).pipe(
              Effect.timeoutOrElse({
                duration: "30 seconds",
                orElse: () => Effect.fail(new SnapshotDiffTimeout({ from, to })),
              }),
            ),
          )
        })

        yield* Effect.tryPromise(() => expireRemoved()).pipe(
          Effect.catch((error) => Effect.logWarning("failed to expire undos", { error })),
          Effect.andThen(cleanup()),
          Effect.catchCause((cause) => Effect.logError("cleanup loop failed", { cause: Cause.pretty(cause) })),
          Effect.repeat(Schedule.spaced(Duration.hours(1))),
          Effect.delay(Duration.minutes(1)),
          Effect.forkScoped,
        )

        const missing = (snapshots: readonly string[]) => missingSnapshots({ git: inStore }, snapshots)

        return { cleanup, track, patch, missing, restore, revert, diff, diffFull }
      }),
    )

    return Service.of({
      init: Effect.fn("Snapshot.init")(function* () {
        yield* InstanceState.get(state)
      }),
      cleanup: Effect.fn("Snapshot.cleanup")(function* () {
        return yield* InstanceState.useEffect(state, (s) => s.cleanup())
      }),
      // Without a `snapshot.git` child the span is waiting for the store's queue or lock.
      track: Effect.fn("Snapshot.track")(function* (sessionID?: string) {
        const result = yield* InstanceState.useEffect(state, (s) => s.track(sessionID))
        return result ? result.hash : result
      }, (work, sessionID) => work.pipe(Busy.track("snapshot.track", { session: sessionID, background: true }))),
      stepEnd: Effect.fn("Snapshot.stepEnd")(function* (from: string, sessionID?: string) {
        return yield* InstanceState.useEffect(state, (s) => s.track(sessionID, from))
      }, (work, _from, sessionID) => work.pipe(Busy.track("snapshot.track", { session: sessionID, background: true }))),
      patch: Effect.fn("Snapshot.patch")(function* (hash: string, sessionID?: string) {
        return yield* InstanceState.useEffect(state, (s) => s.patch(hash, sessionID))
      }, (work, _hash, sessionID) => work.pipe(Busy.track("snapshot.patch", { session: sessionID, background: true }))),
      missing: Effect.fn("Snapshot.missing")(function* (snapshots: readonly string[]) {
        return yield* InstanceState.useEffect(state, (s) => s.missing(snapshots))
      }),
      restore: Effect.fn("Snapshot.restore")(function* (snapshot: string, patches?: Patch[], session?: Undo["session"]) {
        return yield* InstanceState.useEffect(state, (s) => s.restore(snapshot, patches, session))
      }),
      revert: Effect.fn("Snapshot.revert")(function* (...input: Parameters<Interface["revert"]>) {
        return yield* InstanceState.useEffect(state, (s) => s.revert(...input))
      }),
      diff: Effect.fn("Snapshot.diff")(function* (hash: string) {
        return yield* InstanceState.useEffect(state, (s) => s.diff(hash))
      }),
      diffFull: Effect.fn("Snapshot.diffFull")(function* (from: string, to: string) {
        return yield* InstanceState.useEffect(state, (s) => s.diffFull(from, to))
      }),
    })
  }),
)

export const node = LayerNode.make({
  service: Service,
  layer: layer,
  deps: [FSUtil.node, AppProcess.node, Config.node],
})

export * as Snapshot from "."
