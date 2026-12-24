import { Effect } from "effect"
import fs from "fs/promises"
import path from "path"
import {
  listRemoved,
  recoverDays,
  recoverRemoved,
  spaceLimit,
  undoSize,
  usedSpace,
  type Recovered,
  type Undo,
} from "@/snapshot/removed"
import { Locale } from "@/util/locale"
import { Process } from "@/util/process"
import { effectCmd, fail } from "../effect-cmd"

export const RecoverCommand = effectCmd({
  command: "recover [id] [paths..]",
  describe: "bring back files that an undo or redo took away",
  // It has to work when a project or its configuration does not load.
  instance: false,
  builder: (yargs) =>
    yargs
      .positional("id", { describe: "the undo, as the undo's message and the list name it", type: "string" })
      .positional("paths", {
        describe: "only these files or folders, by default all that were removed or overwritten",
        type: "string",
        array: true,
      })
      .option("all", { describe: "list the undos of all projects", type: "boolean", default: false })
      .option("list", { describe: "only list the files of the undo", type: "boolean", default: false })
      .option("changed", {
        describe: "also the newer versions of files that the undo changed back",
        type: "boolean",
        default: false,
      })
      .option("to", { describe: "restore below this folder instead of the project", type: "string" }),
  handler: Effect.fn("Cli.recover")(function* (args) {
    const undos = yield* Effect.promise(() => listRemoved())
    if (!args.id) {
      if (args.list || args.to !== undefined) return yield* fail(`missing required argument: id (needed by --${args.list ? "list" : "to"})`)
      const shown = args.all ? undos : yield* Effect.promise(() => ofProject(undos))
      for (const undo of shown) console.log(describe(undo, args.all))
      const used = yield* Effect.promise(() => usedSpace())
      const limit = yield* Effect.promise(() => spaceLimit())
      if (shown.length) {
        console.log(`All copies take ${size(used)}, at most ${size(limit)}.`)
        return
      }
      const other = undos.length ? ` There are ${undos.length} in other folders: opencode recover --all` : ""
      console.log(`No undo took files away here in the last ${recoverDays} days.${other}`)
      return
    }

    const undo = undos.find((item) => item.id === args.id)
    if (!undo) return yield* fail(`no undo ${args.id}. List them with: opencode recover --all`)
    const paths: string[] = args.paths ?? []
    const wanted = paths.map((name) => ({ name, files: select(undo, name) }))
    const unknown = wanted.find((item) => !item.files.length)
    if (unknown) return yield* fail(`${undo.id} has no file ${unknown.name}. List its files with: opencode recover ${undo.id} --list`)
    const named = paths.length ? undo.files.filter((file) => wanted.some((item) => item.files.includes(file))) : undo.files
    if (args.list) {
      for (const file of named) console.log(file.kind ? `${file.path}  (${kinds[file.kind]})` : file.path)
      return
    }
    // Their earlier version is what the undo was for, so they come back only on request.
    const files = paths.length || args.changed ? named : named.filter((file) => file.kind !== "changed")
    const result = yield* Effect.promise(() => recoverRemoved(undo, files, args.to === undefined ? undefined : path.resolve(args.to)))
    for (const item of result) console.log(outcome(item))
    const left = named.length - files.length
    if (left)
      console.log(
        `The undo also changed ${left === 1 ? "1 file" : `${left} files`} back. To put the newer versions beside them: opencode recover ${undo.id} --changed`,
      )
    const failed = result.filter((item) => item.result === "failed").length
    if (failed)
      return yield* fail(
        `${failed} of ${result.length} files could not be brought back. Try another folder: opencode recover ${undo.id} --to <folder>`,
      )
  }),
})

async function ofProject(undos: Undo[]) {
  const git = await Process.text(["git", "rev-parse", "--show-toplevel"], { nothrow: true })
  const real = (folder: string) => fs.realpath(folder).catch(() => folder)
  const project = await real(git.text.replace(/\r?\n$/, "") || process.cwd())
  const folders = await Promise.all(undos.map((undo) => real(undo.worktree)))
  return undos.filter((_, index) => folders[index] === project)
}

function size(bytes: number) {
  const units = ["B", "kB", "MB", "GB"]
  const index = Math.min(Math.floor(Math.log10(Math.max(bytes, 1)) / 3), units.length - 1)
  return `${index ? (bytes / 1000 ** index).toFixed(1) : Math.round(bytes)} ${units[index]}`
}

const kinds = { changed: "changed back", overwritten: "edits overwritten" }

function describe(undo: Undo, folder: boolean) {
  const changed = undo.files.filter((file) => file.kind === "changed").length
  const other = undo.files.length - changed
  const count = [
    ...(other ? [other === 1 ? "1 file" : `${other} files`] : []),
    ...(changed ? [`${changed} changed back`] : []),
  ].join(", ")
  const text = [undo.id, Locale.datetime(undo.time), count, size(undoSize(undo)), undo.session?.title ?? ""]
  return [...text, ...(folder ? [undo.worktree] : [])].join("  ")
}

/** A path as the list shows it, or as seen from the current folder. */
function select(undo: Undo, name: string) {
  const names = [name, path.relative(undo.worktree, path.resolve(name))].map((item) =>
    item.replaceAll(path.sep, "/").replace(/\/+$/, ""),
  )
  return undo.files.filter((file) => names.some((item) => file.path === item || file.path.startsWith(`${item}/`)))
}

function outcome(item: Recovered) {
  if (item.result === "failed") return `failed    ${item.path}: ${item.error}`
  if (item.result === "present") return `present   ${item.target}`
  if (item.result === "beside") return `beside    ${item.target} (${item.path} exists)`
  return `restored  ${item.target}`
}
