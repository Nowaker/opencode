export * as FileSystemSearch from "./search"

import { makeLocationNode } from "../effect/app-node"
import path from "path"
import { Clock, Context, Duration, Effect, Layer, Scope, Semaphore } from "effect"
import { Fff } from "#fff"
import fuzzysort from "fuzzysort"
import { Entry, Match } from "@opencode-ai/schema/filesystem"
import type { FileSystem } from "../filesystem"
import { FSUtil } from "../fs-util"
import { Location } from "../location"
import { Ripgrep } from "../ripgrep"
import { RelativePath } from "../schema"
import { Flag } from "../flag/flag"

export interface Interface {
  readonly find: (input: FileSystem.FindInput) => Effect.Effect<FileSystem.Entry[]>
  readonly glob: (input: FileSystem.GlobInput) => Effect.Effect<readonly FileSystem.Entry[]>
  readonly grep: (input: FileSystem.GrepInput) => Effect.Effect<readonly FileSystem.Match[]>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/v2/FileSystem/Search") {}

export const ripgrepLayer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const fs = yield* FSUtil.Service
    const location = yield* Location.Service
    const ripgrep = yield* Ripgrep.Service
    const scope = yield* Scope.Scope
    const state: { files: string[]; directories: string[] } = { files: [], directories: [] }
    const scan = (snapshot: typeof state) =>
      Effect.gen(function* () {
        const directories = new Set<string>()
        yield* ripgrep.find({
          cwd: location.directory,
          pattern: "*",
          limit: location.vcs ? Number.MAX_SAFE_INTEGER : 100_000,
          onEntry: (entry) =>
            Effect.sync(() => {
              snapshot.files.push(entry.path)
              const parts = entry.path.split("/")
              parts.slice(0, -1).forEach((_, index) => directories.add(parts.slice(0, index + 1).join("/") + path.sep))
              if (location.vcs) snapshot.directories = Array.from(directories)
            }),
        }).pipe(Effect.orDie)
        snapshot.directories = Array.from(directories)
        return snapshot
      })
    if (location.vcs) yield* scan(state).pipe(Effect.forkIn(scope))
    return Service.of({
      glob: (input) =>
        Effect.gen(function* () {
          const target = path.resolve(location.directory, input.path ?? ".")
          const info = yield* fs.stat(target).pipe(Effect.orDie)
          const cwd = info.type === "File" ? path.dirname(target) : target
          return yield* ripgrep
            .glob({
              cwd,
              pattern: input.pattern,
              limit: input.limit ?? Number.MAX_SAFE_INTEGER,
            })
            .pipe(
              Effect.map((result) =>
                result.map((entry) =>
                  Entry.make({
                    ...entry,
                    path: RelativePath.make(path.relative(location.directory, path.resolve(cwd, entry.path))),
                  }),
                ),
              ),
              Effect.orDie,
            )
        }),
      grep: (input) =>
        Effect.gen(function* () {
          const target = path.resolve(location.directory, input.path ?? ".")
          const info = yield* fs.stat(target).pipe(Effect.orDie)
          const cwd = info.type === "File" ? path.dirname(target) : target
          return yield* ripgrep
            .grep({
              cwd,
              pattern: input.pattern,
              file: info.type === "File" ? path.basename(target) : undefined,
              include: input.include,
              limit: input.limit ?? Number.MAX_SAFE_INTEGER,
            })
            .pipe(
              Effect.map((result) =>
                result.map((match) =>
                  Match.make({
                    ...match,
                    entry: Entry.make({
                      ...match.entry,
                      path: RelativePath.make(path.relative(location.directory, path.resolve(cwd, match.entry.path))),
                    }),
                  }),
                ),
              ),
              Effect.orDie,
            )
        }),
      find: (input) =>
        Effect.gen(function* () {
          const snapshot = location.vcs ? state : yield* scan({ files: [], directories: [] })
          const items =
            input.type === "file"
              ? snapshot.files
              : input.type === "directory"
                ? snapshot.directories
                : [...snapshot.files, ...snapshot.directories]
          const matches = fuzzysort.go(location.vcs ? input.query : input.query.trim(), items, {
            limit: input.limit ?? 50,
            all: !location.vcs,
          })
          return matches.map((item) => {
            const relative = item.target
            const type = relative.endsWith(path.sep) ? ("directory" as const) : ("file" as const)
            return Entry.make({
              path: RelativePath.make(relative),
              type,
            })
          })
        }),
    })
  }),
)

// fff's file watcher made every idle tab re-walk the tree and recompute git status after each change under it, about a
// tenth to a fifth of a core per tab in a repository other agents keep writing into. Without the watcher the index is
// rebuilt when a search finds that its last scan finished longer ago than this, so results are at most this old plus
// the time a scan takes, or up to twice this when no search saw that scan finish. The one exception is a scan that
// outlasts the wait for it: the next search takes its index at any age. Two seconds lets one rescan serve a burst of
// file-completion keystrokes: for 15,000 files the scan answers in about 50 ms, but with its git status and post-scan
// pass it uses about 1 s of CPU over the next 2 s.
export const indexMaxAge = Duration.seconds(2)

export const fffLayer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const location = yield* Location.Service
    const scope = yield* Scope.Scope
    const rescan = yield* Semaphore.make(1)
    // When the last scan started, and when a search saw it finish: undefined until one has.
    const index: { startedAt: number; scannedAt?: number } = { startedAt: 0 }
    const acquire = yield* Effect.cached(
      Effect.acquireRelease(
        Effect.try({
          try: () =>
            Fff.create({
              basePath: location.directory,
              aiMode: true,
              disableMmapCache: true,
              disableContentIndexing: true,
              disableWatch: true,
            }),
          catch: (cause) => cause,
        }),
        (result) => (result.ok ? Effect.sync(() => result.value.destroy()).pipe(Effect.ignore) : Effect.void),
      ).pipe(
        Effect.provideService(Scope.Scope, scope),
        Effect.flatMap((result) => (result.ok ? Effect.succeed(result.value) : Effect.fail(result.error))),
        Effect.tap(() => Clock.currentTimeMillis.pipe(Effect.map((now) => (index.startedAt = now)))),
        Effect.catch((error) => Effect.logWarning("failed to initialize fff", { error }).pipe(Effect.as(undefined))),
      ),
    )
    const search = <A>(run: (finder: Fff.Picker) => A[]) =>
      Effect.gen(function* () {
        const finder = yield* acquire
        if (!finder) return []
        yield* rescan.withPermits(1)(
          Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis
            // A scan can finish with nobody waiting, once its search was aborted. Its index is then as old as the scan's
            // start says, however late the next search comes.
            const running = index.scannedAt === undefined && finder.isScanning()
            if (!running && now - (index.scannedAt ?? index.startedAt) >= Duration.toMillis(indexMaxAge)) {
              // reindex swaps in a new index already marked as scanning. scanFiles is no use here: while the last
              // scan's post-scan pass still runs, it defers the rescan without ever reporting it as scanning.
              const reindexed = finder.reindex(location.directory)
              if (reindexed.ok) {
                index.scannedAt = undefined
                index.startedAt = now
              } else yield* Effect.logWarning("failed to rescan fff", { error: reindexed.error })
            }
            if (index.scannedAt !== undefined) return
            // Native searches return a partial index while a scan is in flight. The wait gives up after 5 s; the scan
            // then stays unfinished here, so the next search waits for it again instead of restarting it.
            const scan = yield* Effect.promise(() => finder.waitForScan())
            if (scan.ok && scan.value) {
              index.scannedAt = yield* Clock.currentTimeMillis
              return
            }
            // Rescanning a tree that takes longer than the wait would only time out again, so the next search uses this
            // scan's index whatever its age.
            if (scan.ok) index.startedAt = Infinity
            yield* Effect.logWarning("gave up waiting for the fff scan, so this search can miss files", {
              directory: location.directory,
              error: scan.ok ? undefined : scan.error,
            })
          }),
        )
        return run(finder)
      })
    return Service.of({
      glob: (input) =>
        search((finder) => {
          const prefix = input.path?.replaceAll("\\", "/").replace(/\/$/, "")
          const found = finder.glob(prefix ? `${prefix}/${input.pattern}` : input.pattern, {
            pageIndex: 0,
            pageSize: input.limit,
          })
          if (!found.ok) throw found.error
          return found.value.items.map((item) =>
            Entry.make({
              path: RelativePath.make(item.relativePath.replaceAll("\\", "/")),
              type: "file",
            }),
          )
        }),
      grep: (input) =>
        search((finder) => {
          const prefix = input.path?.replaceAll("\\", "/").replace(/\/$/, "")
          const found = finder.grep(
            [prefix ? `${prefix}/**` : undefined, input.include, input.pattern]
              .filter((value) => value !== undefined)
              .join(" "),
            { mode: "regex", pageSize: input.limit, timeBudgetMs: 1_500 },
          )
          if (!found.ok) throw found.error
          return found.value.items.map((match) => {
            const bytes = Buffer.from(match.lineContent)
            return Match.make({
              entry: Entry.make({
                path: RelativePath.make(match.relativePath.replaceAll("\\", "/")),
                type: "file",
              }),
              line: match.lineNumber,
              offset: match.byteOffset,
              text: match.lineContent.length > 2_000 ? match.lineContent.slice(0, 2_000) + "..." : match.lineContent,
              submatches: match.matchRanges.map(([start, end]) => ({
                text: bytes.subarray(start, end).toString("utf8"),
                start,
                end,
              })),
            })
          })
        }),
      find: (input) =>
        search((finder) => {
          const options = { pageIndex: 0, pageSize: input.limit ?? 50 }
          const items = (() => {
            if (input.type === "file") {
              const found = finder.fileSearch(input.query.trim(), options)
              if (!found.ok) throw found.error
              return found.value.items.map((item, index) => ({
                path: item.relativePath,
                type: "file" as const,
                score: found.value.scores[index]?.total ?? 0,
              }))
            }
            if (input.type === "directory") {
              const found = finder.directorySearch(input.query.trim(), options)
              if (!found.ok) throw found.error
              return found.value.items.map((item, index) => ({
                path: item.relativePath,
                type: "directory" as const,
                score: found.value.scores[index]?.total ?? 0,
              }))
            }
            const found = finder.mixedSearch(input.query.trim(), options)
            if (!found.ok) throw found.error
            return found.value.items.map((item, index) => ({
              path: item.item.relativePath,
              type: item.type,
              score: found.value.scores[index]?.total ?? 0,
            }))
          })()
          return items
            .sort((a, b) => b.score - a.score || a.path.length - b.path.length)
            .map((item) => {
              const relative = item.path.replaceAll("\\", "/").replace(/\/$/, "")
              return Entry.make({
                path: RelativePath.make(relative + (item.type === "directory" ? path.sep : "")),
                type: item.type,
              })
            })
        }),
    })
  }),
)

const layer = Layer.unwrap(
  Effect.map(Location.Service, (location) =>
    !location.vcs || Flag.OPENCODE_DISABLE_FFF || !Fff.available() ? ripgrepLayer : fffLayer,
  ),
)

export const locationLayer = layer

export const node = makeLocationNode({ service: Service, layer, deps: [FSUtil.node, Location.node, Ripgrep.node] })
