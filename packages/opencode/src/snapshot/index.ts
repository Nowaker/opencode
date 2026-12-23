import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Busy } from "@/busy"
import { Cause, Clock, Duration, Effect, Layer, Option, Random, Schedule, Schema, Context } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process"
import { formatPatch, structuredPatch } from "diff"
import path from "path"
import { AppProcess } from "@opencode-ai/core/process"
import { InstanceState } from "@/effect/instance-state"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Hash } from "@opencode-ai/core/util/hash"
import { Config } from "@/config/config"
import { Global } from "@opencode-ai/core/global"
import { Info } from "@opencode-ai/schema/file-diff"
import { makeSnapshotStore, type CohortStats } from "./cohort"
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
/** The patches of one diffFull result take at most this many bytes. A user message stores them, and so does its event. */
export const maxPatchBytes = 1024 * 1024
const topLimit = 10
const core = ["-c", "core.longpaths=true", "-c", "core.symlinks=true"]
const cfg = ["-c", "core.autocrlf=false", ...core]
const quote = [...cfg, "-c", "core.quotepath=false"]
const ignoreSubmodules = "--ignore-submodules=all"
interface Added {
  readonly files: number
  readonly bytes: number
  readonly sizes: ReadonlyArray<readonly [string, number]>
}
const nothingAdded: Added = { files: 0, bytes: 0, sizes: [] }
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

type State = Omit<Interface, "init">

export interface Interface {
  readonly init: () => Effect.Effect<void>
  readonly cleanup: () => Effect.Effect<void>
  readonly track: (sessionID?: string) => Effect.Effect<string | undefined>
  readonly patch: (hash: string, sessionID?: string) => Effect.Effect<Patch>
  readonly restore: (snapshot: string) => Effect.Effect<void>
  /** Returns the files it left as they are because the snapshot store no longer has their earlier content. */
  readonly revert: (patches: Patch[]) => Effect.Effect<string[]>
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
    const stores = new Map<string, ReturnType<typeof makeSnapshotStore>>()

    const snapshotStore = (key: string) => {
      const hit = stores.get(key)
      if (hit) return hit

      const next = makeSnapshotStore()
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

        const ignore = Effect.fnUntraced(function* (files: string[], opts?: Pick<GitOptions, "forceKillAfter">) {
          if (!files.length) return new Set<string>()
          // check-ignore treats a leading colon as pathspec magic but accepts and echoes a protective ./ prefix.
          const checkIgnorePaths = files.map((item) => (item.startsWith(":") ? `./${item}` : item))
          const check = yield* git(
            [
              ...quote,
              "--git-dir",
              path.join(state.worktree, ".git"),
              "--work-tree",
              state.worktree,
              "check-ignore",
              "--no-index",
              "--stdin",
              "-z",
            ],
            {
              cwd: state.worktree,
              stdin: encodeNulTerminatedPaths(checkIgnorePaths),
              ...opts,
            },
          )
          if (check.code !== 0 && check.code !== 1) return new Set<string>()
          return new Set(
            check.text
              .split("\0")
              .filter(Boolean)
              .map((item) => (item.startsWith("./:") ? item.slice(2) : item)),
          )
        })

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
            const dropped = yield* git([...cfg, ...args(["update-index", "--force-remove", "-z", "--stdin"])], {
              ...root,
              stdin: replaced.length
                ? Buffer.concat([ignored.stdout, Buffer.from(encodeNulTerminatedPaths(replaced))])
                : ignored.stdout,
            })
            if (dropped.code !== 0) {
              yield* Effect.logWarning("failed to remove stale snapshot entries", {
                exitCode: dropped.code,
                stderr: dropped.stderr,
              })
              return
            }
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

          const tracked = diff.text.split("\0").filter(Boolean)
          const untracked = other.text.split("\0").filter(Boolean)
          const candidates = Array.from(new Set([...tracked, ...untracked]))
          if (!candidates.length) return nothingAdded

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
          if (block.size) yield* sync(exclude, Array.from(block))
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

        const capture = (sessionID: string | undefined, started: bigint, stats: CohortStats) =>
          timedLocked(
            { op: "track", sessionID, track: { started, stats } },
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
              if (!added) return { value: "", receipt: { ok: false } }
              const result = yield* git(args(["write-tree"]), { cwd: state.directory })
              const hash = result.text.trim()
              const ok = result.code === 0 && hash !== ""
              yield* Effect.logInfo("tracking", { hash, cwd: state.directory, git: state.gitdir })
              yield* guard("track", sessionID, added)
              return { value: ok ? hash : "", receipt: { added, ok } }
            }),
          )

        const track = Effect.fnUntraced(function* (sessionID?: string) {
          if (!(yield* enabled())) return
          const started = yield* Clock.currentTimeNanos
          return yield* queue.track({
            scope,
            directory: state.directory,
            worktree: state.worktree,
            capture: (stats) => capture(sessionID, started, stats),
          })
        })

        const rawDiffPaths = (text: string) => {
          const fields = text.split("\0")
          return fields.flatMap((header, index) => {
            const file = fields[index + 1]
            if (index % 2 !== 0 || !file) return []
            const [before, after] = header.slice(1).split(" ", 2)
            return [{ file, gitlink: before === "160000" || after === "160000" }]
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

        const patch = Effect.fnUntraced(function* (hash: string, sessionID?: string) {
          return yield* timedLocked(
            { op: "patch", sessionID },
            Effect.gen(function* () {
              const added = yield* add()
              const empty = { value: { hash, files: [] }, receipt: { added, ok: false } }
              if (!added) return empty
              yield* guard("patch", sessionID, added)
              const result = yield* git(
                [
                  ...quote,
                  ...args([
                    "diff",
                    "--cached",
                    "--no-ext-diff",
                    ignoreSubmodules,
                    "--no-renames",
                    "--raw",
                    "-z",
                    hash,
                    "--",
                    ".",
                  ]),
                ],
                { cwd: state.directory },
              )
              if (result.code !== 0) {
                yield* Effect.logWarning("failed to get diff", { hash, exitCode: result.code, stderr: result.stderr })
                return empty
              }
              // Hide ignored-file removals from the user-facing patch output.
              const files = rawDiffPaths(result.text)
                .filter((entry) => !entry.gitlink)
                .map((entry) => entry.file)
              const ignored = yield* ignore(files)
              return {
                value: {
                  hash,
                  files: files
                    .filter((item) => !ignored.has(item))
                    .map((x) => path.join(state.worktree, x).replaceAll("\\", "/")),
                },
                receipt: { added, ok: true },
              }
            }),
          )
        })

        const restore = Effect.fnUntraced(function* (snapshot: string) {
          return yield* writeLocked(
            Effect.gen(function* () {
              yield* Effect.logInfo("restore", { commit: snapshot })
              const result = yield* git([...core, ...args(["read-tree", snapshot])], { cwd: state.worktree })
              if (result.code === 0) {
                const checkout = yield* git([...core, ...args(["checkout-index", "-a", "-f"])], {
                  cwd: state.worktree,
                })
                if (checkout.code === 0) return
                yield* Effect.logError("failed to restore snapshot", {
                  snapshot,
                  exitCode: checkout.code,
                  stderr: checkout.stderr,
                })
                return
              }
              yield* Effect.logError("failed to restore snapshot", {
                snapshot,
                exitCode: result.code,
                stderr: result.stderr,
              })
            }),
          )
        })

        // Finds a stored file's path within the worktree. A copied session, or one opened through a symlink, spells the
        // way into the worktree differently. Only that way is resolved: a link inside the worktree is a tracked file.
        const locator = Effect.fnUntraced(function* () {
          const root = yield* fs.realPath(state.worktree).pipe(Effect.orElseSucceed(() => state.worktree))
          const entries = new Map<string, string | undefined>()
          const entry = Effect.fnUntraced(function* (folder: string) {
            if (entries.has(folder)) return entries.get(folder)
            const real = yield* fs.realPath(folder).pipe(Effect.orElseSucceed(() => undefined))
            const inside = real !== undefined && FSUtil.contains(root, real) ? path.relative(root, real) : undefined
            entries.set(folder, inside)
            return inside
          })
          return Effect.fnUntraced(function* (file: string) {
            const absolute = path.resolve(file)
            if (absolute !== state.worktree && FSUtil.contains(state.worktree, absolute))
              return path.relative(state.worktree, absolute)
            // On macOS a lookup below these folders can wait for the automounter.
            if (process.platform === "darwin" && /^(\/system\/volumes\/data)?\/(home|net)(\/|$)/i.test(absolute)) return
            const { root: top } = path.parse(absolute)
            const folders = path.dirname(absolute).slice(top.length).split(path.sep)
            for (const index of folders.keys()) {
              const folder = path.join(top, ...folders.slice(0, index + 1))
              const inside = yield* entry(folder)
              if (inside !== undefined) return path.join(inside, path.relative(folder, absolute))
            }
          })
        })

        const revert = Effect.fnUntraced(function* (patches: Patch[]) {
          return yield* writeLocked(
            Effect.gen(function* () {
              const ops: { hash: string; file: string; rel: string }[] = []
              const kept: string[] = []
              const seen = new Set<string>()
              const locate = yield* locator()
              for (const item of patches) {
                for (const file of item.files) {
                  const located = yield* locate(file)
                  const key = located ?? file
                  if (seen.has(key)) continue
                  seen.add(key)
                  if (located === undefined) {
                    yield* Effect.logWarning("file is outside the worktree, keeping", { file, hash: item.hash })
                    kept.push(file)
                    continue
                  }
                  ops.push({
                    hash: item.hash,
                    file: path.join(state.worktree, located).replaceAll("\\", "/"),
                    rel: located.replaceAll("\\", "/"),
                  })
                }
              }

              // git tracks no file behind a symlinked folder, so where a folder has become one, the path now reaches
              // some other file.
              const removeCreated = Effect.fnUntraced(function* (op: (typeof ops)[number]) {
                const folders = op.rel.split("/").slice(0, -1)
                for (const index of folders.keys()) {
                  const folder = path.join(state.worktree, ...folders.slice(0, index + 1))
                  if (Option.isNone(yield* fs.readLink(folder).pipe(Effect.option))) continue
                  yield* Effect.logWarning("file is behind a symlinked folder, keeping", { file: op.file, folder })
                  kept.push(op.file)
                  return
                }
                yield* Effect.logInfo("file did not exist in snapshot, deleting", { file: op.file, hash: op.hash })
                yield* remove(op.file)
              })

              // A file is deleted only when the snapshot tree is readable and has no entry for it. A tree the
              // store no longer has (pruned by cleanup, or a store recreated for a moved worktree) makes ls-tree
              // fail, which says nothing about whether the file existed, so the file is left alone.
              const single = Effect.fnUntraced(function* (op: (typeof ops)[number]) {
                yield* Effect.logInfo("reverting", { file: op.file, hash: op.hash })
                const result = yield* git([...core, ...args(["checkout", op.hash, "--", op.file])], {
                  cwd: state.worktree,
                })
                if (result.code === 0) return
                const tree = yield* git([...core, ...args(["ls-tree", op.hash, "--", op.rel])], {
                  cwd: state.worktree,
                })
                if (tree.code !== 0 || tree.text.trim()) {
                  yield* Effect.logWarning("earlier content is not in the snapshot store, keeping", {
                    file: op.file,
                    hash: op.hash,
                    stderr: tree.code === 0 ? result.stderr : tree.stderr,
                  })
                  kept.push(op.file)
                  return
                }
                yield* removeCreated(op)
              })

              const clash = (a: string, b: string) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`)

              for (let i = 0; i < ops.length; ) {
                const first = ops[i]!
                const run = [first]
                let j = i + 1
                // Only batch adjacent files when their paths cannot affect each other.
                while (j < ops.length && run.length < 100) {
                  const next = ops[j]!
                  if (next.hash !== first.hash) break
                  if (run.some((item) => clash(item.rel, next.rel))) break
                  run.push(next)
                  j += 1
                }

                if (run.length === 1) {
                  yield* single(first)
                  i = j
                  continue
                }

                const tree = yield* git(
                  [...core, ...args(["ls-tree", "-z", "--name-only", first.hash, "--", ...run.map((item) => item.rel)])],
                  {
                    cwd: state.worktree,
                  },
                )

                if (tree.code !== 0) {
                  yield* Effect.logInfo("batched ls-tree failed, falling back to single-file revert", {
                    hash: first.hash,
                    files: run.length,
                  })
                  for (const op of run) {
                    yield* single(op)
                  }
                  i = j
                  continue
                }

                // Without -z git quotes a name with special characters, and a tracked file would look absent.
                const have = new Set(tree.text.split("\0").filter(Boolean))
                const list = run.filter((item) => have.has(item.rel))
                if (list.length) {
                  yield* Effect.logInfo("reverting", { hash: first.hash, files: list.length })
                  const result = yield* git(
                    [...core, ...args(["checkout", first.hash, "--", ...list.map((item) => item.file)])],
                    {
                      cwd: state.worktree,
                    },
                  )
                  if (result.code !== 0) {
                    yield* Effect.logInfo("batched checkout failed, falling back to single-file revert", {
                      hash: first.hash,
                      files: list.length,
                    })
                    for (const op of run) {
                      yield* single(op)
                    }
                    i = j
                    continue
                  }
                }

                for (const op of run) {
                  if (have.has(op.rel)) continue
                  yield* removeCreated(op)
                }

                i = j
              }
              return kept
            }),
            { unsafeOnInterrupt: true },
          )
        })

        const diff = Effect.fnUntraced(function* (hash: string) {
          return yield* locked(
            Effect.gen(function* () {
              if (!(yield* add())) return ""
              const opts = { cwd: state.worktree }
              const gitlinks = yield* gitlinkTypeChanges(["--cached", hash], opts)
              if (!gitlinks) return ""
              const excluded = gitlinks.map((file) => `:(top,exclude,literal)${file}`)
              const result = yield* git(
                [...quote, ...args(["diff", "--cached", "--no-ext-diff", ignoreSubmodules, hash, "--", ".", ...excluded])],
                opts,
              )
              if (result.code !== 0) {
                yield* Effect.logWarning("failed to get diff", {
                  hash,
                  exitCode: result.code,
                  stderr: result.stderr,
                })
                return ""
              }
              return result.text.trim()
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
                  ...args(["diff", "--no-ext-diff", ignoreSubmodules, "--name-status", "--no-renames", from, to, "--", "."]),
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

              for (const line of statuses.text.trim().split("\n")) {
                if (!line) continue
                const [code, file] = line.split("\t")
                if (!code || !file) continue
                status.set(file, code.startsWith("A") ? "added" : code.startsWith("D") ? "deleted" : "modified")
              }

              const gitlinks = /^T\t/m.test(statuses.text) ? yield* gitlinkTypeChanges([from, to], opts) : []
              if (!gitlinks) return []
              const excluded = gitlinks.map((file) => `:(top,exclude,literal)${file}`)
              const numstat = yield* git(
                [
                  ...quote,
                  ...args([
                    "diff", "--no-ext-diff", ignoreSubmodules, "--no-renames", "--numstat", from, to, "--", ".", ...excluded,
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
                .trim()
                .split("\n")
                .filter(Boolean)
                .flatMap((line) => {
                  const [adds, dels, file] = line.split("\t")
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

              const step = 100
              let left = maxPatchBytes
              const patch = (row: Row, before: string, after: string) => {
                // An empty header writes a tab after the file name. The web app takes a patch with it for the whole
                // file, which only an added or deleted file's patch is.
                const header = row.status === "modified" ? undefined : ""
                const text = formatPatch(
                  structuredPatch(row.file, row.file, before, after, header, header, { context: contextLines }),
                )
                const bytes = Buffer.byteLength(text)
                if (bytes > left) return ""
                left -= bytes
                return text
              }

              for (let i = 0; i < rows.length; i += step) {
                const run = rows.slice(i, i + step)
                const text = yield* load(run)

                for (const row of run) {
                  const hit = text?.get(row.file) ?? { before: "", after: "" }
                  const [before, after] = row.binary ? ["", ""] : text ? [hit.before, hit.after] : yield* show(row)
                  result.push({
                    file: row.file,
                    patch: row.binary ? "" : patch(row, before, after),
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

        yield* cleanup().pipe(
          Effect.catchCause((cause) => Effect.logError("cleanup loop failed", { cause: Cause.pretty(cause) })),
          Effect.repeat(Schedule.spaced(Duration.hours(1))),
          Effect.delay(Duration.minutes(1)),
          Effect.forkScoped,
        )

        return { cleanup, track, patch, restore, revert, diff, diffFull }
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
        return yield* InstanceState.useEffect(state, (s) => s.track(sessionID))
      }, (work, sessionID) => work.pipe(Busy.track("snapshot.track", { session: sessionID, background: true }))),
      patch: Effect.fn("Snapshot.patch")(function* (hash: string, sessionID?: string) {
        return yield* InstanceState.useEffect(state, (s) => s.patch(hash, sessionID))
      }, (work, _hash, sessionID) => work.pipe(Busy.track("snapshot.patch", { session: sessionID, background: true }))),
      restore: Effect.fn("Snapshot.restore")(function* (snapshot: string) {
        return yield* InstanceState.useEffect(state, (s) => s.restore(snapshot))
      }),
      revert: Effect.fn("Snapshot.revert")(function* (patches: Patch[]) {
        return yield* InstanceState.useEffect(state, (s) => s.revert(patches))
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
