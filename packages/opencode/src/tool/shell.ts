import { Cause, Deferred, Effect, Exit, Fiber, Latch, Option, Schedule, Semaphore, Stream } from "effect"
import os from "os"
import { createWriteStream } from "node:fs"
import * as Tool from "./tool"
import path from "path"
import { containsPath, type InstanceContext } from "../project/instance-context"
import { InstanceState } from "@/effect/instance-state"
import { lazy } from "@/util/lazy"
import { Language, type Node } from "web-tree-sitter"

import { FSUtil } from "@opencode-ai/core/fs-util"
import { fileURLToPath } from "url"
import { Config } from "@/config/config"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Shell } from "@opencode-ai/core/shell"
import { ShellID } from "./shell/id"

import * as Truncate from "./truncate"
import { Plugin } from "@/plugin"
import { ChildProcess } from "effect/unstable/process"
import { ChildProcessSpawner } from "effect/unstable/process/ChildProcessSpawner"
import { ShellPrompt, type Parameters } from "./shell/prompt"
import { BashArity } from "@/permission/arity"
import { OwnerQuiescence } from "@/owner/quiescence"
import { BackgroundJob } from "@/background/job"
import { EventV2Bridge } from "@/event-v2-bridge"
import { InstanceRef } from "@/effect/instance-ref"
import { Identifier } from "@opencode-ai/core/id/id"
import { ShellBackgroundEvent } from "@opencode-ai/schema/shell-background-event"
import { ShellHandoff } from "./shell/handoff"
import { ToolBackground } from "./background"
import { tail } from "./tail"
import { ShellBackgroundOutput } from "./shell/background-output"
import { ShellJobEnd } from "./shell/job-end"
import { ShellJobRecord } from "./shell/job-record"
import {
  cancelUnsettledForeground,
  FOREGROUND_RESULT_LIMIT_MS,
  FOREGROUND_TERM_GRACE_MS,
  ForegroundResultOwner,
  ForegroundShellError,
  spawnFailureDetail,
} from "./shell/foreground"
import { snapshotWorktree, snapshotWriters } from "@/snapshot/writers"
import { SessionAbort } from "@/session/abort"

export { Parameters } from "./shell/prompt"

const MAX_METADATA_LENGTH = 30_000
type Started = typeof ShellBackgroundEvent.Started.data.Type
/** A bare sleep is a wait, not work: at its timeout it is stopped, never moved to the background. */
const BARE_SLEEP = /^sleep\s+\S+$/
/** Background limit when `bash_background.timeout` is not set. */
const BACKGROUND_TIMEOUT_MS = 30 * 60 * 1000
const CWD = new Set(["cd", "chdir", "popd", "pushd", "push-location", "set-location"])
const FILES = new Set([
  ...CWD,
  "rm",
  "cp",
  "mv",
  "mkdir",
  "touch",
  "chmod",
  "chown",
  "cat",
  // Leave PowerShell aliases out for now. Common ones like cat/cp/mv/rm/mkdir
  // already hit the entries above, and alias normalization should happen in one
  // place later so we do not risk double-prompting.
  "get-content",
  "set-content",
  "add-content",
  "copy-item",
  "move-item",
  "remove-item",
  "new-item",
  "rename-item",
])
const CMD_FILES = new Set([
  "copy",
  "del",
  "dir",
  "erase",
  "md",
  "mkdir",
  "move",
  "rd",
  "ren",
  "rename",
  "rmdir",
  "type",
])
const FLAGS = new Set(["-destination", "-literalpath", "-path"])
const SWITCHES = new Set(["-confirm", "-debug", "-force", "-nonewline", "-recurse", "-verbose", "-whatif"])

type Part = {
  type: string
  text: string
}

type Scan = {
  dirs: Set<string>
  patterns: Set<string>
  always: Set<string>
}

type Chunk = {
  text: string
  size: number
}

type Metadata = {
  output: string
  exit: number | null
  truncated: boolean
  /** The command was stopped at its timeout, or the rest of its output was lost then. */
  timedOut?: boolean
  background?: boolean
  jobId?: string
  outputPath?: string
  readiness?: "ready" | "exited" | "timeout" | "aborted"
}

const resolveWasm = (asset: string) => {
  if (asset.startsWith("file://")) return fileURLToPath(asset)
  if (asset.startsWith("/") || /^[a-z]:/i.test(asset)) return asset
  const url = new URL(asset, import.meta.url)
  return fileURLToPath(url)
}

function parts(node: Node) {
  const out: Part[] = []
  for (let i = 0; i < node.childCount; i++) {
    const child = node.child(i)
    if (!child) continue
    if (child.type === "command_elements") {
      for (let j = 0; j < child.childCount; j++) {
        const item = child.child(j)
        if (!item || item.type === "command_argument_sep" || item.type === "redirection") continue
        out.push({ type: item.type, text: item.text })
      }
      continue
    }
    if (
      child.type !== "command_name" &&
      child.type !== "command_name_expr" &&
      child.type !== "word" &&
      child.type !== "string" &&
      child.type !== "raw_string" &&
      child.type !== "concatenation"
    ) {
      continue
    }
    out.push({ type: child.type, text: child.text })
  }
  return out
}

function source(node: Node) {
  return (node.parent?.type === "redirected_statement" ? node.parent.text : node.text).trim()
}

function commands(node: Node) {
  return node.descendantsOfType("command").filter((child): child is Node => Boolean(child))
}

function unquote(text: string) {
  if (text.length < 2) return text
  const first = text[0]
  const last = text[text.length - 1]
  if ((first === '"' || first === "'") && first === last) return text.slice(1, -1)
  return text
}

function home(text: string) {
  if (text === "~") return os.homedir()
  if (text.startsWith("~/") || text.startsWith("~\\")) return path.join(os.homedir(), text.slice(2))
  return text
}

function envValue(key: string) {
  if (process.platform !== "win32") return process.env[key]
  const name = Object.keys(process.env).find((item) => item.toLowerCase() === key.toLowerCase())
  return name ? process.env[name] : undefined
}

function auto(key: string, cwd: string, shell: string) {
  const name = key.toUpperCase()
  if (name === "HOME") return os.homedir()
  if (name === "PWD") return cwd
  if (name === "PSHOME") return path.dirname(shell)
}

function expand(text: string, cwd: string, shell: string) {
  const out = unquote(text)
    .replace(/\$\{env:([^}]+)\}/gi, (_, key: string) => envValue(key) || "")
    .replace(/\$env:([A-Za-z_][A-Za-z0-9_]*)/gi, (_, key: string) => envValue(key) || "")
    .replace(/\$(HOME|PWD|PSHOME)(?=$|[\\/])/gi, (_, key: string) => auto(key, cwd, shell) || "")
  return home(out)
}

function provider(text: string) {
  const match = text.match(/^([A-Za-z]+)::(.*)$/)
  if (match) {
    if (match[1].toLowerCase() !== "filesystem") return
    return match[2]
  }
  const prefix = text.match(/^([A-Za-z]+):(.*)$/)
  if (!prefix) return text
  if (prefix[1].length === 1) return text
  return
}

function dynamic(text: string, ps: boolean) {
  if (text.startsWith("(") || text.startsWith("@(")) return true
  if (text.includes("$(") || text.includes("${") || text.includes("`")) return true
  if (ps) return /\$(?!env:)/i.test(text)
  return text.includes("$")
}

function prefix(text: string) {
  const match = /[?*[]/.exec(text)
  if (!match) return text
  if (match.index === 0) return
  return text.slice(0, match.index)
}

function pathArgs(list: Part[], ps: boolean, cmd = false) {
  if (!ps) {
    return list
      .slice(1)
      .filter(
        (item) =>
          !item.text.startsWith("-") &&
          !(cmd && item.text.startsWith("/")) &&
          !(list[0]?.text === "chmod" && item.text.startsWith("+")),
      )
      .map((item) => item.text)
  }

  const out: string[] = []
  let want = false
  for (const item of list.slice(1)) {
    if (want) {
      out.push(item.text)
      want = false
      continue
    }
    if (item.type === "command_parameter") {
      const flag = item.text.toLowerCase()
      if (SWITCHES.has(flag)) continue
      want = FLAGS.has(flag)
      continue
    }
    out.push(item.text)
  }
  return out
}

function exists(pid: number) {
  try {
    return process.kill(pid, 0)
  } catch (error) {
    return !(error instanceof Error && "code" in error && error.code === "ESRCH")
  }
}

function preview(text: string) {
  if (text.length <= MAX_METADATA_LENGTH) return text
  return "...\n\n" + text.slice(-MAX_METADATA_LENGTH)
}

const parse = Effect.fn("ShellTool.parse")(function* (command: string, ps: boolean) {
  const tree = yield* Effect.promise(() => parser().then((p) => (ps ? p.ps : p.bash).parse(command)))
  if (!tree) throw new Error("Failed to parse command")
  return tree
})

const ask = Effect.fn("ShellTool.ask")(function* (ctx: Tool.Context, scan: Scan, input: { command: string }) {
  if (scan.dirs.size > 0) {
    const directories = Array.from(scan.dirs)
    const globs = directories.map((dir) => {
      if (process.platform === "win32") return FSUtil.normalizePathPattern(path.join(dir, "*"))
      return path.join(dir, "*")
    })
    yield* ctx.ask({
      permission: "external_directory",
      patterns: globs,
      always: globs,
      metadata: {
        command: input.command,
        directories,
        patterns: globs,
      },
    })
  }

  if (scan.patterns.size === 0) return
  yield* ctx.ask({
    permission: ShellID.ToolID,
    patterns: Array.from(scan.patterns),
    always: Array.from(scan.always),
    metadata: {
      command: input.command,
    },
  })
})

function cmd(shell: string, command: string, cwd: string, env: NodeJS.ProcessEnv) {
  if (process.platform === "win32" && Shell.ps(shell)) {
    return ChildProcess.make(shell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command], {
      cwd,
      env,
      stdin: "ignore",
      detached: false,
      forceKillAfter: FOREGROUND_TERM_GRACE_MS,
    })
  }

  return ChildProcess.make(command, [], {
    shell,
    cwd,
    env,
    stdin: "ignore",
    detached: process.platform !== "win32",
    // Without it the end of the job waits for the process to close, and one that never does keeps its place for good.
    forceKillAfter: FOREGROUND_TERM_GRACE_MS,
  })
}
const parser = lazy(async () => {
  const { Parser } = await import("web-tree-sitter")
  const { default: treeWasm } = await import("web-tree-sitter/tree-sitter.wasm" as string, {
    with: { type: "wasm" },
  })
  const treePath = resolveWasm(treeWasm)
  await Parser.init({
    locateFile() {
      return treePath
    },
  })
  const { default: bashWasm } = await import("tree-sitter-bash/tree-sitter-bash.wasm" as string, {
    with: { type: "wasm" },
  })
  const { default: psWasm } = await import("tree-sitter-powershell/tree-sitter-powershell.wasm" as string, {
    with: { type: "wasm" },
  })
  const bashPath = resolveWasm(bashWasm)
  const psPath = resolveWasm(psWasm)
  const [bashLanguage, psLanguage] = await Promise.all([Language.load(bashPath), Language.load(psPath)])
  const bash = new Parser()
  bash.setLanguage(bashLanguage)
  const ps = new Parser()
  ps.setLanguage(psLanguage)
  return { bash, ps }
})

export const ShellTool = Tool.define(
  ShellID.ToolID,
  Effect.gen(function* () {
    const config = yield* Config.Service
    const spawner = yield* ChildProcessSpawner
    const fs = yield* FSUtil.Service
    const trunc = yield* Truncate.Service
    const plugin = yield* Plugin.Service
    const flags = yield* RuntimeFlags.Service
    const background = yield* BackgroundJob.Service
    const events = yield* EventV2Bridge.Service
    const defaultTimeoutMs = flags.bashDefaultTimeoutMs ?? 2 * 60 * 1000

    const cygpath = Effect.fn("ShellTool.cygpath")(function* (shell: string, text: string) {
      const lines = yield* spawner
        .lines(ChildProcess.make(shell, ["-lc", 'cygpath -w -- "$1"', "_", text]))
        .pipe(Effect.catch(() => Effect.succeed([] as string[])))
      const file = lines[0]?.trim()
      if (!file) return
      return FSUtil.normalizePath(file)
    })

    const resolvePath = Effect.fn("ShellTool.resolvePath")(function* (text: string, root: string, shell: string) {
      if (process.platform === "win32") {
        if (Shell.posix(shell) && text.startsWith("/") && FSUtil.windowsPath(text) === text) {
          const file = yield* cygpath(shell, text)
          if (file) return file
        }
        return FSUtil.normalizePath(path.resolve(root, FSUtil.windowsPath(text)))
      }
      return path.resolve(root, text)
    })

    const argPath = Effect.fn("ShellTool.argPath")(function* (arg: string, cwd: string, ps: boolean, shell: string) {
      const text = ps ? expand(arg, cwd, shell) : home(unquote(arg))
      const file = text && prefix(text)
      if (!file || dynamic(file, ps)) return
      const next = ps ? provider(file) : file
      if (!next) return
      return yield* resolvePath(next, cwd, shell)
    })

    const collect = Effect.fn("ShellTool.collect")(function* (
      root: Node,
      cwd: string,
      ps: boolean,
      shell: string,
      instance: InstanceContext,
    ) {
      const scan: Scan = {
        dirs: new Set<string>(),
        patterns: new Set<string>(),
        always: new Set<string>(),
      }
      const shellKind = ShellID.toKind(Shell.name(shell))

      for (const node of commands(root)) {
        const command = parts(node)
        const tokens = command.map((item) => item.text)
        const cmd = ps || shellKind === "cmd" ? tokens[0]?.toLowerCase() : tokens[0]

        if (cmd && (FILES.has(cmd) || (shellKind === "cmd" && CMD_FILES.has(cmd)))) {
          for (const arg of pathArgs(command, ps, shellKind === "cmd")) {
            const resolved = yield* argPath(arg, cwd, ps, shell)
            yield* Effect.logInfo("resolved path", { arg, resolved })
            if (!resolved || containsPath(resolved, instance)) continue
            const dir = (yield* fs.isDir(resolved)) ? resolved : path.dirname(resolved)
            scan.dirs.add(dir)
          }
        }

        if (tokens.length && (!cmd || !CWD.has(cmd))) {
          scan.patterns.add(source(node))
          scan.always.add(BashArity.prefix(tokens).join(" ") + " *")
        }
      }

      return scan
    })

    const shellEnv = Effect.fn("ShellTool.shellEnv")(function* (ctx: Tool.Context, cwd: string) {
      const extra = yield* plugin.trigger(
        "shell.env",
        { cwd, sessionID: ctx.sessionID, messageID: ctx.messageID, callID: ctx.callID, source: "tool" },
        { env: {} },
      )
      return {
        ...process.env,
        ...extra.env,
      }
    })

    const run = Effect.fn("ShellTool.run")(function* (
      input: {
        shell: string
        command: string
        cwd: string
        env: NodeJS.ProcessEnv
        timeout: number
        runInBackground: boolean
        onTimeout: ShellPrompt.OnTimeout
        backgroundTimeoutMs: number | false
        observation: Effect.Success<ReturnType<typeof ShellBackgroundOutput.prepare>>
        notify: readonly string[]
        keepOnRestart: boolean
      },
      ctx: Tool.Context,
    ) {
      const limits = yield* trunc.limits()
      const keep = limits.maxBytes * 2
      const instance = yield* InstanceRef
      const id = Identifier.create("bash", "ascending")
      const startedAt = Date.now()
      const readinessStartedAt = performance.now()
      const handoff = !input.runInBackground && ctx.callID ? ShellHandoff.make(id, ctx.abort) : undefined
      const owner = yield* ForegroundResultOwner
      const resultOwner = !input.runInBackground && owner?.signal === ctx.abort ? owner : undefined
      let isBackground = input.runInBackground
      let foregroundExitChosen = false
      let timeoutPromotion: Deferred.Deferred<void> | undefined
      const observed = input.observation && ShellBackgroundOutput.observe(input.observation)
      const instanceDirectory = yield* InstanceState.directory
      // Only a command that may outlive this process has one. Without it, or when it cannot be written, the command ends
      // with this process.
      const record = yield* Effect.try({
        try: () =>
          input.keepOnRestart
            ? ShellJobRecord.create({
                id,
                sessionID: ctx.sessionID,
                messageID: ctx.messageID,
                callID: ctx.callID ?? "",
                command: input.command,
                directory: instanceDirectory,
                startedAt,
                timeoutMs: input.backgroundTimeoutMs === false ? null : input.backgroundTimeoutMs,
                notify: input.notify,
              })
            : undefined,
        catch: (error) => error,
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning("shell command could not be recorded", { id, error }).pipe(Effect.as(undefined)),
        ),
      )
      const spawned = Deferred.makeUnsafe<void>()
      const outputDrained = Deferred.makeUnsafe<void>()
      const finishDrain = Deferred.succeed(outputDrained, undefined)
      // `full`, `file` and `sink` change together while the reader appends; one lock keeps a chunk from landing in
      // `full` after it was written out to the file.
      const outputLock = Semaphore.makeUnsafe(1)
      let full = ""
      let last = ""
      const list: Chunk[] = []
      const bufferedOutput = () => list.map((item) => item.text).join("")
      let used = 0
      let outputBytes = 0
      let file = ""
      let sink: ReturnType<typeof createWriteStream> | undefined
      let sinkClosed = false
      let cut = false
      let outputIncomplete = false
      let readerFinished = false
      let outputWasCut = () => false
      let exitSignal = (): NodeJS.Signals | null => null
      const incompleteOutput = () => outputIncomplete || outputWasCut()
      let expired = false
      // The command had ended, but the rest of its output did not come within the call's limit.
      let outputLost = false
      let aborted = false
      let capped = false
      let isProcessRunning = Effect.succeed(false)
      let isExitUnnoticed = Effect.succeed(false)
      let spawnError: string | undefined
      // Undefined means the owned handle has not delivered its exit receipt.
      let exitReceipt: number | null | undefined
      // A loaded host can take many seconds to spawn, and the exit event can be published later still, so the reported
      // duration runs from the spawn to the exit rather than from the call to the publish.
      const exited: { code: number | null; spawnedAt?: number; at?: number } = { code: null }
      // Once the call leaves cleanup to the registry, its tool part no longer takes previews.
      let ownsJob = true
      const releaseJob = () => {
        ownsJob = false
      }
      // Released once Started is published, or when the call ends without announcing one. A command can exit while
      // its start is still being announced (moving the output to a file can take a while), and a listener that saw
      // Exited first would then record a job that never ends, so Exited waits for it.
      const announced = Deferred.makeUnsafe<void>()
      yield* Effect.addFinalizer(() => {
        handoff?.close()
        return Deferred.succeed(announced, undefined).pipe(
          Effect.andThen(handoff?.finish ?? Effect.void),
          Effect.andThen(() => (ownsJob ? background.cancel(id) : Effect.void)),
        )
      })

      const previewPending = Latch.makeUnsafe(true)
      const notifyPreview = Effect.sync(() => {
        if (ownsJob) previewPending.openUnsafe()
      })

      const closeSink = () =>
        outputLock.withPermits(1)(
          Effect.gen(function* () {
            sinkClosed = true
            const stream = sink
            if (!stream) return
            sink = undefined
            if (stream.destroyed || stream.closed) return
            yield* Effect.promise(
              () =>
                new Promise<void>((resolve) => {
                  let settled = false
                  const done = () => {
                    if (settled) return
                    settled = true
                    stream.off("close", done)
                    stream.off("error", done)
                    stream.off("finish", done)
                    resolve()
                  }
                  stream.once("close", done)
                  stream.once("error", done)
                  stream.once("finish", done)
                  stream.end(done)
                }),
            ).pipe(Effect.catch(() => Effect.void))
          }),
        )

      /** Moves the output to a file that keeps growing, so a background command's whole output can be read later. */
      const outputFile = () =>
        outputLock.withPermits(1)(
          Effect.gen(function* () {
            if (file) return file
            const next = yield* trunc.write(full)
            file = next
            if (!sinkClosed) sink = createWriteStream(next, { flags: "a" })
            full = ""
            return next
          }),
        )

      const onChunk = (chunk: string) =>
        outputLock
          .withPermits(1)(
            Effect.gen(function* () {
              const size = Buffer.byteLength(chunk, "utf-8")
              list.push({ text: chunk, size })
              used += size
              while (used > keep && list.length > 1) {
                const item = list.shift()
                if (!item) break
                used -= item.size
                cut = true
              }

              last = preview(last + chunk)
              observed?.append(chunk)
              outputBytes += size

              if (file) {
                sink?.write(chunk)
                return
              }
              full += chunk
              if (Buffer.byteLength(full, "utf-8") <= limits.maxBytes) return
              const next = yield* trunc.write(full)
              file = next
              cut = true
              sink = createWriteStream(next, { flags: "a" })
              full = ""
            }),
          )
          .pipe(Effect.andThen(notifyPreview))

      const backgroundCap = Effect.gen(function* () {
        yield* background.waitForPromotion(id)
        if (input.backgroundTimeoutMs === false) return yield* Effect.never
        const left = Math.max(0, input.backgroundTimeoutMs - (Date.now() - startedAt))
        yield* Effect.sleep(`${left} millis`)
      })

      /** Set when the command goes on without this job, so nobody is told that it is over. */
      let stillRuns = false
      /** The end of a command that may outlive this process, or only the end of this process. */
      const releaseKept = Effect.fnUntraced(function* (kept: ShellJobRecord.Record, interrupted: boolean) {
        // Asked before the registry, which is already gone when this process ends.
        // One that ended while this process was sealed to end too: the next one has the result, and tells it with its lines.
        if (kept.survives() && !capped && (interrupted || kept.result() === undefined)) {
          stillRuns = true
          ToolBackground.noteReleased(id)
          // The command runs on, and the next process to open its session follows it.
          kept.update({ owner: null })
          if (!interrupted) ShellJobRecord.released(id)
          return
        }
        yield* Effect.promise(() => ShellJobRecord.finishStop(kept))
        const result = kept.result()
        const info = kept.read()
        const job = yield* background.get(id)
        // It ended as this process did, and the registry is gone with that: the next one tells the end.
        if (!job && kept.survives()) {
          stillRuns = true
          ToolBackground.noteReleased(id)
          kept.update({ owner: null })
          return
        }
        // Something of it still runs, or its shell died before it could end it. The record goes once it ended.
        if (!result || !info) {
          stillRuns = true
          ToolBackground.noteReleased(id)
          return ShellJobRecord.stopLater(kept)
        }
        if (job?.metadata?.background !== true) return kept.remove()
        yield* Deferred.await(announced)
        const takenBack = ToolBackground.takenBack(id)
        const turnStopped = ToolBackground.noteEnded(id)
        const end = ShellJobRecord.ending(info, result)
        const told = end.status === "cancelled" && ((yield* takenBack) || job.cancelReportedBy === "background_cancel")
        kept.update({
          state: "ended",
          ended: {
            ...end,
            ...(told ? { reportedBy: "background_cancel" as const } : {}),
            ...(turnStopped && { turnStopped: true }),
            durationMs: Math.max(0, (exited.at ?? Date.now()) - (exited.spawnedAt ?? startedAt)),
            endedAt: exited.at ?? Date.now(),
          },
        })
        yield* ShellJobEnd.announce(events, kept, observed?.finish())
      })

      const publishExited = (exit: Exit.Exit<string, unknown>) =>
        Effect.gen(function* () {
          if (handoff?.accepted()) yield* handoff.decision
          const interrupted = Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)
          if (record?.handle()) return yield* releaseKept(record, exited.code === null && interrupted)
          const job = yield* background.get(id)
          // This process ends, and the registry with it. The session thinks that the command runs: the next opencode tells it.
          if (record && interrupted && !job && record.read()?.state === "background") return ShellJobRecord.lose(record)
          record?.remove()
          if (job?.metadata?.background !== true) return
          yield* Deferred.await(announced)
          const takenBack = ToolBackground.takenBack(id)
          const turnStopped = ToolBackground.noteEnded(id)
          const status = capped
            ? "timeout"
            : exited.code !== null
              ? exited.code === 0
                ? "completed"
                : "failed"
              : interrupted
                ? "cancelled"
                : "failed"
          const finalLines = observed?.finish()
          // The message with a command that was taken back is gone, so a notice of its end would speak of nothing.
          const told = status === "cancelled" && ((yield* takenBack) || job.cancelReportedBy === "background_cancel")
          yield* events.publish(ShellBackgroundEvent.Exited, {
            sessionID: ctx.sessionID,
            id,
            command: input.command,
            status,
            ...(told ? { reportedBy: "background_cancel" as const } : {}),
            ...(turnStopped && { turnStopped: true }),
            ...(exited.code === null ? {} : { exitCode: exited.code }),
            durationMs: Math.max(0, (exited.at ?? Date.now()) - (exited.spawnedAt ?? startedAt)),
            endedAt: exited.at ?? Date.now(),
            outputPath: file,
            output: ShellJobEnd.noticeTail(bufferedOutput()),
            ...(finalLines ? { finalLines } : {}),
          })
        }).pipe(
          Effect.provideService(InstanceRef, instance),
          Effect.catchCause((cause) => Effect.logError("shell background exit event failed", { id, cause })),
          // The process is gone even if nobody could be told, for instance because the project was closed.
          Effect.ensuring(Effect.sync(() => (stillRuns ? undefined : ToolBackground.noteEnded(id)))),
        )

      // The process runs inside a background job rather than the call's own scope, so a command can keep running
      // after the call returns. In the foreground the call waits for it and the job is invisible.
      const runProcess = Effect.scoped(
        Effect.gen(function* () {
          yield* Effect.addFinalizer(closeSink)
          // This policy belongs to the tool, regardless of the configured shell.
          const foregroundAtExit = Effect.gen(function* () {
            handoff?.close()
            if (handoff?.accepted()) yield* handoff.decision
            if (timeoutPromotion) yield* Deferred.await(timeoutPromotion)
            if (!isBackground) foregroundExitChosen = true
            return !isBackground
          })
          const handle = yield* spawner.spawn(
            cmd(input.shell, input.command, input.cwd, {
              ...input.env,
              ...(record ? { [ShellJobRecord.DIR_ENV]: record.dir } : {}),
            }),
          ).pipe(
            Effect.provideService(
              CrossSpawnSpawner.ExitBeforeStdioClose,
              input.runInBackground ? undefined : foregroundAtExit,
            ),
            Effect.tapError((error) =>
              Effect.sync(() => {
                spawnError = spawnFailureDetail(error)
              }),
            ),
          )
          outputWasCut = () => CrossSpawnSpawner.wasOutputCut(handle)
          exitSignal = () => CrossSpawnSpawner.exitSignal(handle)
          const kill = Effect.suspend(() =>
            // A shell that ends a command past its limit needs longer than one that only passes a signal on.
            handle.kill({ forceKillAfter: capped && record?.pendingStop() ? ShellJobRecord.STOP_MS : FOREGROUND_TERM_GRACE_MS }),
          )
          return yield* Effect.gen(function* () {
            const isRunning = handle.isRunning.pipe(Effect.orDie)
            // Without its exit event a process that is gone looks as if it still ran.
            isExitUnnoticed = Effect.map(isRunning, (running) => running && !exists(handle.pid))
            isProcessRunning = Effect.map(isRunning, (running) => running && exists(handle.pid))
            exited.spawnedAt = Date.now()
            if (!isBackground && !ctx.abort.aborted) resultOwner?.spawned()
            yield* Deferred.succeed(spawned, undefined)
            const reader = yield* Stream.runForEach(Stream.decodeText(handle.all), onChunk).pipe(
              Effect.tap(() => Effect.sync(() => {
                readerFinished = true
              })),
              Effect.exit,
              Effect.forkScoped,
            )
            if (observed && input.observation?.notify.length) {
              yield* Deferred.await(announced).pipe(
                Effect.andThen(
                  observed.drain((batch) =>
                    Effect.sync(() => record?.update({ lines: { sequence: batch.sequence, bytes: outputBytes } })).pipe(
                      Effect.andThen(events
                      .publish(ShellBackgroundEvent.Lines, {
                        sessionID: ctx.sessionID,
                        id,
                        outputPath: file,
                        ...batch,
                      }))).pipe(
                        Effect.asVoid,
                        Effect.catchCause((cause) =>
                          Effect.logError("shell background lines event failed", { id, cause }),
                        ),
                      ),
                  ),
                ),
                Effect.forkScoped,
              )
            }
            const over = Deferred.makeUnsafe<void>()
            const kept = record &&
              (yield* Deferred.await(announced).pipe(
                // On a busy machine the shell can take long to open the command's pane. This ends with the command.
                Effect.andThen(
                  Effect.sync(() => record.survives()).pipe(Effect.repeat({ schedule: Schedule.spaced("500 millis"), until: Boolean })),
                ),
                Effect.andThen(events.publish(ShellBackgroundEvent.Kept, { sessionID: ctx.sessionID, id })),
                Effect.as(true),
                Effect.catchCause((cause) =>
                  Effect.logError("shell background kept event failed", { id, cause }).pipe(Effect.as(false)),
                ),
                Effect.raceFirst(Deferred.await(over).pipe(Effect.as(false))),
                // From here on, waiting for it is no work that would be lost with this process, so it can be sealed meanwhile.
                Effect.andThen((survives) => (survives ? OwnerQuiescence.park(id, Deferred.await(over)) : Effect.void)),
                Effect.forkScoped,
              ))
            handoff?.open(isProcessRunning)
            if (handoff?.available()) yield* notifyPreview

            const ended = yield* Effect.raceFirst(
              handle.exitCode.pipe(
                Effect.onExit((exit) =>
                  Effect.sync(() => {
                    if (Exit.isSuccess(exit)) exitReceipt = exit.value
                    else if (Cause.hasFails(exit.cause)) exitReceipt = null
                  }),
                ),
                // It fails when a signal ended the command. That is an end like any other: its last output is still to be read.
                Effect.catch(() => Effect.succeed(null)),
                Effect.map((exitCode) => {
                  handoff?.close()
                  return { kind: "exit" as const, code: exitCode }
                }),
              ),
              backgroundCap.pipe(Effect.map(() => ({ kind: "capped" as const, code: null }))),
            )
            const endedAt = Date.now()
            yield* Deferred.succeed(over, undefined)
            // Waits for a seal to be lifted. When this process ends instead, the next one tells the end from the record.
            if (kept) yield* Fiber.join(kept)
            if (ended.kind === "capped") {
              capped = true
              record?.stopping("timeout")
              yield* kill.pipe(Effect.uninterruptible, Effect.orDie)
            }
            exited.code = ended.code
            exited.at = ended.kind === "capped" ? Date.now() : endedAt

            const join = Fiber.join(reader)
            if (isBackground) {
              outputIncomplete = Exit.isFailure(yield* join)
              return ""
            }
            const drained = yield* join.pipe(Effect.timeoutOption("1 second"))
            if (drained._tag === "Some") {
              outputIncomplete = Exit.isFailure(drained.value)
              return ""
            }
            if (!isBackground) {
              // Stop new pipe input, not the reader: the taps may still hold captured bytes.
              const stopOutput = CrossSpawnSpawner.stopOutput(handle)
              if (!stopOutput) {
                outputIncomplete = true
                yield* Fiber.interrupt(reader)
                return ""
              }
              outputIncomplete = yield* stopOutput
            }
            if (Exit.isFailure(yield* join)) outputIncomplete = true
            return ""
          }).pipe(
            Effect.onInterrupt(() => (capped ? Effect.void : kill.pipe(Effect.ignore))),
            Effect.onExit((exit) => Effect.sync(() => {
              if (Exit.isFailure(exit) && !readerFinished) outputIncomplete = true
            })),
          )
        }).pipe(Effect.ensuring(finishDrain)),
      ).pipe(
        (work) => snapshotWriters.hold(snapshotWorktree(instance), work),
        Effect.onExit((exit) => {
          handoff?.close()
          return publishExited(exit)
        }),
      )

      // Preview persistence is best-effort. On scope exit interrupt it without
      // joining: a blocked write must not delay the tool result or lose output.
      yield* Effect.acquireRelease(
        Effect.forever(
          previewPending.await.pipe(
            Effect.andThen(
              Effect.suspend(() => {
                previewPending.closeUnsafe()
                if (!ownsJob) return Effect.void
                return ctx.metadata({
                  metadata: { output: last, ...(handoff?.available() ? { foregroundJobID: id } : {}) },
                })
              }),
            ),
          ),
          { disableYield: true },
        ).pipe(Effect.forkDetach({ startImmediately: true })),
        (worker) => Effect.sync(() => worker.interruptUnsafe()),
      )

      const announce = Effect.fnUntraced(function* (reason: Started["reason"]) {
        const outputPath = yield* outputFile()
        releaseJob()
        record?.update({ ...(record.read()?.state === "stopping" ? {} : { state: "background" }), outputPath, reason })
        if (reason !== "requested" && reason !== "user")
          ToolBackground.noteMoved(id, ctx.sessionID, yield* SessionAbort.Current, {
            tool: ShellID.ToolID,
            command: input.command,
            changes: true,
          })
        // Stored before anything can cut the call off, or its end would read as if the command might have ended too.
        yield* ctx.metadata({ metadata: { background: true, jobId: id, outputPath } })
        yield* events.publish(ShellBackgroundEvent.Started, {
          sessionID: ctx.sessionID,
          messageID: ctx.messageID,
          callID: ctx.callID ?? "",
          id,
          command: input.command,
          outputPath,
          reason,
          timeoutMs: input.backgroundTimeoutMs === false ? null : input.backgroundTimeoutMs,
          cancelToolReceipt: 1,
          startedAt,
        })
        return outputPath
      })
      const started = (reason: Started["reason"]) =>
        announce(reason).pipe(
          Effect.ensuring(
            Effect.suspend(() => {
              resultOwner?.release()
              return Deferred.succeed(announced, undefined)
            }),
          ),
        )

      const notice = (outputPath: string) =>
        `Output is being written to: ${outputPath}. You will be notified when it exits; do not poll it or sleep waiting for it.`

      yield* background.start({
        id,
        type: ShellID.ToolID,
        title: input.command,
        metadata: {
          parentSessionId: ctx.sessionID,
          messageID: ctx.messageID,
          callID: ctx.callID,
          command: input.command,
          ...(input.runInBackground ? { background: true } : {}),
          ...(record ? { recorded: true } : {}),
        },
        foreground: handoff,
        onPromote: Effect.sync(() => {
          isBackground = true
        }),
        canReportCancellation: Effect.suspend(() =>
          capped || exited.at !== undefined ? Effect.succeed(false) : isProcessRunning,
        ),
        // A foreground command is ended by the shell that runs it, with this process.
        onCancel: Effect.sync(() => (isBackground ? record?.stopping("cancelled") : undefined)),
        run: OwnerQuiescence.shellJob(runProcess),
        // A running command is real work even while its session waits for an unpause, until it goes on without this process.
      }).pipe(OwnerQuiescence.subject(id))

      const abort = Effect.callback<void>((resume) => {
        if (ctx.abort.aborted) return resume(Effect.void)
        const handler = () => resume(Effect.void)
        ctx.abort.addEventListener("abort", handler, { once: true })
        return Effect.sync(() => ctx.abort.removeEventListener("abort", handler))
      })

      if (input.runInBackground) {
        const outputPath = yield* started("requested")
        const timeout = input.observation?.timeout
        const ready =
          observed && timeout !== undefined
            ? yield* Effect.raceAll([
                Deferred.await(spawned).pipe(Effect.andThen(observed.wait), Effect.as("ready" as const)),
                background.wait({ id }).pipe(Effect.as("exited" as const)),
                Effect.sleep(Math.max(0, timeout - (performance.now() - readinessStartedAt))).pipe(
                  Effect.as("timeout" as const),
                ),
                abort.pipe(Effect.as("aborted" as const)),
              ]).pipe(Effect.ensuring(Effect.sync(observed.stopWaiting)))
            : undefined
        const exitCode = ready === "exited" ? exited.code : null
        const truncated = ready === "exited" && (incompleteOutput() || !readerFinished)
        const outcome =
          ready === "exited"
            ? `Command exited before readiness${exitCode !== null ? ` (exit code ${exitCode})` : ""}; background ID: ${id}. ${truncated ? "Captured" : "Full"} output: ${outputPath}.`
            : `Command running in background with ID: ${id}.${ready === "ready" ? " Readiness matched." : ready === "timeout" ? ` Readiness was not reached within ${timeout} ms; the readiness timeout does not stop the job.` : ready === "aborted" ? " Stopped waiting for readiness; the job continues." : ""} ${notice(outputPath)}`
        return {
          title: input.command,
          metadata: {
            output: "",
            exit: exitCode,
            truncated,
            background: true,
            jobId: id,
            outputPath,
            ...(ready ? { readiness: ready } : {}),
          },
          output: outcome,
        }
      }

      const failForeground = (error: ForegroundShellError) =>
        Effect.logWarning("foreground shell failed", {
          reason: error.reason,
          id,
          sessionID: ctx.sessionID,
          messageID: ctx.messageID,
          callID: ctx.callID,
        }).pipe(Effect.andThen(Effect.fail(error)))

      const due = yield* ToolBackground.Due
      // With `on_timeout: "kill"` no command outlives its timeout, which one in the background would.
      if (handoff && due && input.onTimeout === "background") {
        yield* handoff.opened.pipe(
          // Nothing is gained from a `sleep` in the background, so only a message moves it.
          Effect.andThen(due({ onlyMessage: BARE_SLEEP.test(input.command.trim()) })),
          Effect.flatMap(handoff.move),
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.void
              : Effect.logWarning("shell could not tell when to move a command", { id, cause }),
          ),
          Effect.forkScoped,
        )
      }

      const deadline = performance.now() + input.timeout + 100
      // The limit ends the call and not only the wait for its command: whatever is left to do then gets this long.
      const withinGrace = <A, E, R>(work: Effect.Effect<A, E, R>) =>
        work.pipe(Effect.timeoutOption(Math.max(0, deadline + FOREGROUND_RESULT_LIMIT_MS - performance.now())))
      /** Saves output that is too long to be shown, if there is time. Otherwise only its end is kept. */
      const save = (text: string) => Effect.map(withinGrace(trunc.write(text)), Option.getOrUndefined)
      /** Fails the call with the output so far. What is left of its command is the registry's to clean up. */
      const failUnsettled = (reason: ForegroundShellError["reason"], message: string) =>
        Effect.gen(function* () {
          yield* cancelUnsettledForeground(background, id, releaseJob)
          const all = bufferedOutput()
          const end = tail(all, limits.maxLines, limits.maxBytes)
          const path = file || (end.cut ? yield* save(all) : undefined)
          return yield* failForeground(
            new ForegroundShellError({
              reason,
              message: `${message} It may already have taken effect: check before running it again.\n\n${
                end.text ? `Output so far${path ? `, captured in ${path}` : ""}:\n${end.text}` : "There was no output."
              }`,
            }),
          )
        })
      const wait = (control?: typeof handoff) =>
        Effect.raceAll([
          background.wait({ id }).pipe(Effect.map(({ info }) => ({ kind: "settled", info }) as const)),
          abort.pipe(Effect.as({ kind: "abort" } as const)),
          Effect.sleep(Math.max(0, deadline - performance.now())).pipe(
            Effect.map(() => {
              handoff?.close()
              return { kind: "timeout" } as const
            }),
          ),
          ...(control ? [control.wait.pipe(Effect.as({ kind: "user" } as const))] : []),
        ])

      const run = yield* SessionAbort.Current
      let outcome = yield* wait(handoff)
      handoff?.close()
      let movedTo: string | undefined
      if (handoff?.accepted()) {
        const reason = handoff.movedBy()
        movedTo = yield* Effect.uninterruptible(
          Effect.gen(function* () {
            // A cancel is recorded on the run before it reaches the call's signal. It ends a command that has not moved.
            if (reason && run?.metadata) return
            const prepared = yield* outputFile().pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("shell handoff could not open the output file", { id, cause }).pipe(
                  Effect.as(undefined),
                ),
              ),
            )
            if (!prepared) return
            if (!(yield* background.promote(id))) return
            const outputPath = yield* started(reason === undefined ? "user" : reason === "time" ? reason : "message")
            yield* handoff.confirm
            return outputPath
          }),
        )
        if (movedTo) outcome = { kind: "user" }
        else {
          yield* handoff.refuse
          outcome = yield* wait()
        }
      }
      if (outcome.kind === "abort") {
        aborted = true
        yield* background.cancel(id)
      }
      let receipt = outcome.kind === "settled" ? outcome.info : undefined
      const snapshotOutput = () => ({
        text: bufferedOutput(),
        preview: last,
        path: file,
        trimmed: cut,
        partial: outputLost || incompleteOutput() || ((receipt?.status === "cancelled" || aborted || expired) && !readerFinished),
      })
      let drainedSnapshot: ReturnType<typeof snapshotOutput> | undefined
      if (outcome.kind === "timeout") {
        const hasSpawned = yield* Deferred.isDone(spawned)
        const running = hasSpawned && exitReceipt === undefined && (yield* isProcessRunning)
        receipt = yield* background.get(id)
        if (receipt?.status === "running") {
          if (exitReceipt !== undefined) {
            // A real exit beats the deadline even if registry cleanup is still underway.
            exited.code = exitReceipt
            releaseJob()
            // Native teardown can hold outputLock; the in-memory snapshot does not need to join it.
            outputLost = Option.isNone(yield* withinGrace(Deferred.await(outputDrained)))
            if (outputLost) receipt = yield* cancelUnsettledForeground(background, id, releaseJob)
            drainedSnapshot = snapshotOutput()
          } else if (!hasSpawned) {
            receipt = yield* cancelUnsettledForeground(background, id, releaseJob)
            if (receipt?.status === "cancelled") {
              return yield* failForeground(
                new ForegroundShellError({
                  reason: "missing-spawn",
                  message: "Bash did not acknowledge startup before the deadline.",
                }),
              )
            }
          } else if (!running) {
            // Such an exit may only just have happened.
            const ended = (yield* isExitUnnoticed) ? yield* withinGrace(background.wait({ id })) : Option.none()
            if (Option.isNone(ended))
              return yield* failUnsettled("missing-exit", "Bash exited without a completion receipt.")
            receipt = ended.value.info
          } else if (input.onTimeout === "background" && !BARE_SLEEP.test(input.command.trim())) {
            const choice = yield* Effect.gen(function* () {
              // Reserve promotion before yielding to the registry. Once native exit chooses foreground,
              // its background cap race is over and the job must not be promoted.
              if (foregroundExitChosen) return "foreground"
              const decision = Deferred.makeUnsafe<void>()
              timeoutPromotion = decision
              const promoted = yield* background.promote(id).pipe(
                Effect.ensuring(
                  Effect.sync(() => {
                    timeoutPromotion = undefined
                    Deferred.doneUnsafe(decision, Effect.void)
                  }),
                ),
              )
              return promoted ? "background" : "settled"
            }).pipe(Effect.uninterruptible)
            if (choice === "background") movedTo = yield* started("timeout")
            if (choice === "foreground") {
              const ended = yield* withinGrace(background.wait({ id }))
              if (Option.isNone(ended) && exitReceipt === undefined)
                return yield* failUnsettled("missing-exit", "Bash exited without a completion receipt.")
              outputLost = Option.isNone(ended)
              if (exitReceipt !== undefined) exited.code = exitReceipt
              receipt = Option.isSome(ended)
                ? ended.value.info
                : yield* cancelUnsettledForeground(background, id, releaseJob)
            }
            if (choice === "settled") receipt = yield* background.get(id)
          } else {
            // The job counts as cancelled at once, but what stops its command may never return.
            const stopping = yield* background.cancel(id).pipe(Effect.forkDetach({ startImmediately: true }))
            const stopped = yield* withinGrace(Fiber.join(stopping))
            if (Option.isNone(stopped))
              return yield* failUnsettled(
                "unsettled",
                `Bash exceeded its timeout of ${input.timeout} ms and could not be stopped, so it may still be running.`,
              )
            if (stopped.value) expired = true
            else receipt = yield* background.get(id)
          }
        }
      }
      if (receipt?.status === "error" && !(yield* Deferred.isDone(spawned))) {
        return yield* failForeground(
          new ForegroundShellError({
            reason: "startup-failed",
            message: `Bash could not start: ${spawnError ?? "unknown startup error"}`,
          }),
        )
      }

      const meta: string[] = []
      if (expired) {
        meta.push(
          `shell tool terminated command after exceeding timeout ${input.timeout} ms. If this command is expected to take longer and is not waiting for interactive input, retry with a larger timeout value in milliseconds.`,
        )
      }
      if (outputLost) {
        meta.push(
          `The command ended ${exited.code === null ? "by a signal" : `with exit code ${exited.code}`}, but the rest of its output did not arrive within the timeout of ${input.timeout} ms and is lost. What the command did is done.`,
        )
      }
      if (aborted) {
        // A stream that breaks stops its calls too, and nobody asked for that.
        meta.push(run && !run.metadata
          ? "The connection to the model broke and stopped the command. It may have done part of its work: check before repeating it."
          : "User aborted the command")
      }
      const movedBy = outcome.kind === "user" ? handoff?.movedBy() : undefined
      if (movedTo) {
        meta.push(
          movedBy
            ? `${
                movedBy === "time"
                  ? `The command took too long to wait for, so it moved to the background as ${id}.`
                  : `A message is waiting for you, so the command moved to the background as ${id}: you can read the message as soon as this step ends. If the message asks you to stop it, cancel background job ${id}.`
              } The command is still running: do not start it again, and start nothing that depends on its result before you have it. ${notice(movedTo)}`
            : outcome.kind === "user"
              ? `The user moved the command to the background as ${id}. ${notice(movedTo)}`
              : `The command was still running after the timeout of ${input.timeout} ms, so it moved to the background as ${id} instead of being stopped. ${notice(movedTo)}`,
        )
      }
      const snapshot =
        drainedSnapshot ??
        Option.getOrElse(yield* withinGrace(outputLock.withPermits(1)(Effect.sync(snapshotOutput))), snapshotOutput)
      const end = tail(snapshot.text, limits.maxLines, limits.maxBytes)
      const truncated = snapshot.trimmed || end.cut || snapshot.partial
      const outputPath = snapshot.path || (end.cut ? yield* save(snapshot.text) : undefined)

      let output = end.text
      if (!output) output = "(no output)"

      if (truncated && outputPath && !movedTo) {
        output = `...output truncated...\n\n${snapshot.partial ? "Captured" : "Full"} output saved to: ${outputPath}\n\n` + output
      } else if (end.cut && !movedTo) output = `...output truncated, and there was no time to save all of it...\n\n` + output

      const metaBlock = (lines: string[]) =>
        lines.length > 0 ? "\n\n<shell_metadata>\n" + lines.join("\n") + "\n</shell_metadata>" : ""
      output += metaBlock(meta)
      // Only the model gets this line; `exit` has the code for everyone else. Any text above already says how it ended.
      const signal = exitSignal()
      const failure =
        meta.length > 0
          ? []
          : exited.code
            ? [`Exit code: ${exited.code}`]
            : exited.code === null && signal
              ? [`Ended by signal ${signal}`]
              : []
      return {
        title: input.command,
        metadata: {
          // What a screen shows. With nothing printed yet, the text for the model would stand there as if it were output.
          output: snapshot.preview || (movedTo ? "" : preview(output)),
          exit: movedTo ? null : exited.code,
          truncated,
          ...((expired || outputLost) && { timedOut: true }),
          ...(movedTo ? { background: true, jobId: id, outputPath: movedTo, ...(movedBy && { movedBy }) } : truncated && outputPath ? { outputPath } : {}),
        },
        output: output + metaBlock(failure),
      }
    })

    return () =>
      Effect.gen(function* () {
        const cfg = yield* config.get()
        const shell = Shell.acceptable(cfg.shell)
        const name = Shell.name(shell)
        const limits = yield* trunc.limits()
        const onTimeout = cfg.bash_background?.on_timeout ?? "background"
        const prompt = ShellPrompt.render(name, process.platform, limits, defaultTimeoutMs, onTimeout)
        yield* Effect.logInfo("shell tool using shell", { shell })

        return {
          description: prompt.description,
          parameters: prompt.parameters,
          callTimeout: (args) => (typeof args.timeout === "number" ? args.timeout : defaultTimeoutMs),
          execute: (params: Parameters, ctx: Tool.Context): Effect.Effect<Tool.ExecuteResult<Metadata>> =>
            Effect.gen(function* () {
              const instanceCtx = yield* InstanceState.context
              const cwd = params.workdir
                ? yield* resolvePath(params.workdir, instanceCtx.directory, shell)
                : instanceCtx.directory
              if (params.timeout !== undefined && params.timeout < 0) {
                throw new Error(`Invalid timeout value: ${params.timeout}. Timeout must be a positive number.`)
              }
              const timeout = params.timeout ?? defaultTimeoutMs
              const observation = yield* ShellBackgroundOutput.prepare(params).pipe(Effect.orDie)
              const ps = Shell.ps(shell)
              yield* Effect.scoped(
                Effect.gen(function* () {
                  const tree = yield* Effect.acquireRelease(parse(params.command, ps), (tree) =>
                    Effect.sync(() => tree.delete()),
                  )
                  const scan = yield* collect(tree.rootNode, cwd, ps, shell, instanceCtx)
                  if (!containsPath(cwd, instanceCtx)) scan.dirs.add(cwd)
                  yield* ask(ctx, scan, params)
                }),
              )

              return yield* Effect.scoped(
                run(
                  {
                    shell,
                    command: params.command,
                    cwd,
                    env: yield* shellEnv(ctx, cwd),
                    timeout,
                    runInBackground: params.run_in_background === true,
                    onTimeout,
                    backgroundTimeoutMs: cfg.bash_background?.timeout ?? BACKGROUND_TIMEOUT_MS,
                    observation,
                    notify: params.notify ?? [],
                    keepOnRestart: cfg.bash_background?.keep_on_restart === true && process.platform !== "win32",
                  },
                  ctx,
                ),
              ).pipe(Effect.orDie)
            }),
        }
      })
  }),
)
