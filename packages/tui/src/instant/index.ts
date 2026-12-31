export * as InstantPrompt from "."

import fs from "fs"
import os from "os"
import path from "path"
import { GlobalPath } from "@opencode-ai/core/global-path"
import { InstallationChannel, InstallationVersion } from "@opencode-ai/core/installation/version"
import { Clipboard } from "../clipboard"
import { TuiLayout } from "../layout"
import { InstantCache } from "./cache"
import { open, type Target } from "./checkpoint"
import { InstantConfig } from "./config"
import type { InstantKeys } from "./keys"
import { InstantSession } from "./session"
import { awaitsCommit, clock, transfer, watchStartupDraft, type Transfer } from "./startup-draft"
import type { Message, Reply } from "./worker"

export { InstantConfig }

// The instant startup prompt. `opencode` calls start() before it loads the
// rest of the CLI: the terminal goes into raw mode at once, so keys typed while
// the TUI loads are neither echoed by the tty nor turned into stray Enters,
// and the home screen with an editable prompt is painted from tui.json and the
// startup cache. A worker thread reads and paints keys while the main thread
// loads. Just before its renderer claims the terminal the TUI awaits
// handover(); from then on the renderer feeds keys, pastes and clicks back in
// and paints frame() until the home prompt mounts and claim()s the text,
// caret and selection. Anything else that runs instead (another command, an
// error) calls dismiss() to restore the terminal.
//
// Without the screen (`startup.instant_prompt: false`, or `--mini`) the same
// raw-mode capture runs invisibly when `startup.early_input` is on, and the
// text lands in the prompt once it exists.

declare global {
  const OPENCODE_INSTANT_WORKER_PATH: string
}

export type Handoff = {
  screen: boolean
  text: string
  caret: number
  selection?: { start: number; end: number }
  placeholder: number
  queued?: InstantSession.Queued
  notice?: Exclude<InstantSession.Notice, "commandFirst">
  draft?: InstantSession.AdoptedDraft
  revision: number
  cachedSelection?: InstantCache.Selection
  // The command a click or a leader key on the screen queued for the TUI to run.
  action?: string
  // The leader key was the last one pressed: the next one is for the prompt that takes over.
  leader?: InstantKeys.Key
  entry?: InstantCache.Directory
  homeBottomRows: number
  // No prompt claimed it in time, or it lands elsewhere than where it was typed for; an Enter queued on it is no longer
  // carried out. The session it was typed for: null is the home screen, undefined the latest session
  // (--continue) while that is not known; see continuedSession().
  expired?: { sessionID: string | null | undefined }
}

// What the TUI provides once its renderer owns the terminal: a repaint request,
// a way to quit through the renderer's own teardown, and a notice that the
// instant prompt is gone.
export type Host = { render(): void; exit(): void; ended(): void }

type Phase = "worker" | "main" | "gap"

type Session = {
  init: InstantSession.Init
  core: InstantSession.Session
  phase: Phase
  worker?: Worker
  flags: Int32Array
  checkpoint?: Target
  host?: Host
  closeDraft?: () => void
  backlog: boolean
  painted: boolean
  editableAt?: number
  onEditable?: (at: number) => void
  timers: { spinner?: ReturnType<typeof setInterval>; escape?: ReturnType<typeof setTimeout> }
  listeners: {
    data: (chunk: Buffer) => void
    resize: () => void
    exit: () => void
    signal: (signal: NodeJS.Signals) => void
  }
}

let session: Session | undefined
let startupDraft: Transfer | undefined
let unclaimed: Handoff | undefined
let continued: string | undefined
const unclaimedListeners = new Set<() => void>()
let startupProgress: boolean | undefined

// The session `--continue` opens on until the latest one is known.
export const ContinuePlaceholder = "dummy"

const SIGNALS = ["SIGTERM", "SIGHUP", "SIGINT"] as const

const VALUE_FLAGS = new Set([
  "-m",
  "--model",
  "-s",
  "--session",
  "--prompt",
  "--agent",
  "--port",
  "--hostname",
  "--log-level",
  "--mdns-domain",
  "--cors",
  "--replay-limit",
])
const SKIP_FLAGS = new Set(["-h", "--help", "-v", "--version", "--print-logs", "--fork", "--prompt"])

// Which kind of startup this command line is, without yargs: the home screen
// (optionally with a project directory), an existing session (-s ID or -c),
// the minimal TUI, or anything else.
export function classify(argv: string[], cwd = process.env.PWD ?? process.cwd()) {
  const positionals: string[] = []
  let mini = false
  let resume = false
  let sessionID: string | undefined
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === "--") return
    const [flag, inline] = arg.split("=", 2)
    if (SKIP_FLAGS.has(flag)) return
    if (flag === "--mini") mini = true
    if (flag === "-c" || flag === "--continue") resume = true
    if (flag === "-s" || flag === "--session") {
      resume = true
      sessionID = inline ?? argv[index + 1]
    }
    if (VALUE_FLAGS.has(flag) && inline === undefined) index++
    if (!arg.startsWith("-")) positionals.push(arg)
  }
  if (positionals.length > 1) return
  const project = positionals[0] ? path.resolve(cwd, positionals[0]) : process.cwd()
  try {
    if (!fs.statSync(project).isDirectory()) return
    const mode = mini ? ("mini" as const) : resume ? ("session" as const) : ("tui" as const)
    return { mode, sessionID, directory: fs.realpathSync(project) }
  } catch {
    return
  }
}

// The TUI's kv.json in the state directory, a plain JSON file it writes on
// every change; the sidebar and tips settings come from there.
function readKv(): Record<string, unknown> {
  try {
    const kv = JSON.parse(fs.readFileSync(path.join(GlobalPath.paths.state, "kv.json"), "utf8"))
    return kv && typeof kv === "object" ? kv : {}
  } catch {
    return {}
  }
}

const write = (text: string) => {
  try {
    return fs.writeSync(1, text) > 0
  } catch {
    return false
  }
}

const size = () => ({ width: process.stdout.columns || 80, height: process.stdout.rows || 24 })

// On this thread the terminal is ours or the renderer's, and either way the
// TUI's own clipboard path (OSC 52 plus the system clipboard) can write to it.
const host = {
  copy: (text: string) => void Clipboard.write(text).catch(() => {}),
  awaitsCommit: () => awaitsCommit(startupDraft),
}

function workerPath() {
  if (typeof OPENCODE_INSTANT_WORKER_PATH !== "undefined") return OPENCODE_INSTANT_WORKER_PATH
  return new URL("./worker.ts", import.meta.url).href
}

export function start(kind: NonNullable<ReturnType<typeof classify>>, config: InstantConfig.Settings) {
  if (kind.mode !== "mini") startupProgress = config.startupProgress === true
  if (session || process.platform === "win32") return
  if (!process.stdin.isTTY || !process.stdout.isTTY || process.env.TERM === "dumb") return
  if (kind.mode === "tui" || (kind.mode === "session" && kind.sessionID))
    startupDraft = transfer(process.env.VIBETERM_STARTUP_DRAFT_DIR, kind.sessionID ?? null)
  const screen = kind.mode !== "mini" && config.instantPrompt
  if (!screen && !config.earlyInput) return

  const cache = screen ? InstantCache.read() : undefined
  const kv = screen ? readKv() : {}
  const modulePath = process.env.VIBETERM_INSTANT_DRAFT_CHECKPOINT_MODULE
  const checkpoint = modulePath && kind.sessionID && path.isAbsolute(modulePath)
    ? { modulePath, sessionId: kind.sessionID, directory: kind.directory } : undefined
  const init: InstantSession.Init = {
    screen,
    config,
    cache,
    entry: cache?.directories[kind.directory],
    session:
      kind.mode === "session"
        ? {
            id: kind.sessionID,
            entry: kind.sessionID ? cache?.sessions?.[kind.sessionID] : undefined,
            sidebar: kv.sidebar === "hide" ? "hide" : "auto",
            idLine: TuiLayout.sidebarShowsSessionId({
              kv: kv.sidebar_session_id,
              configured: config.sidebarSessionId,
              channel: InstallationChannel,
            }),
          }
        : undefined,
    tips: TuiLayout.homeTipsShown({ kv: kv.tips_hidden, configured: config.homeTips }),
    cwd: kind.directory,
    home: GlobalPath.paths.home,
    version: InstallationVersion,
    placeholder: Math.floor(Math.random() * TuiLayout.HomePlaceholders.normal.length),
  }
  const self: Session = {
    init,
    core: InstantSession.create(init, undefined, host),
    phase: "worker",
    flags: new Int32Array(new SharedArrayBuffer(8)),
    checkpoint,
    backlog: true,
    painted: false,
    timers: {},
    listeners: {
      data: (chunk) => read(self, chunk),
      resize: () => resize(self),
      exit: () => restore(self),
      // The terminal may already be gone (a closed pane sends SIGHUP), so
      // restoring it can fail; the process still exits as the signal asks.
      signal: (signal) => {
        try {
          restore(self)
        } finally {
          process.exit(128 + (os.constants.signals[signal] ?? 1))
        }
      },
    },
  }
  session = self

  process.stdin.setRawMode(true)
  process.on("exit", self.listeners.exit)
  for (const signal of SIGNALS) process.on(signal, self.listeners.signal)
  process.stdout.on("resize", self.listeners.resize)
  if (screen) self.painted = write(InstantSession.enter(init) + self.core.paint(size().width, size().height))

  try {
    const worker = new Worker(workerPath())
    worker.onmessage = (event: MessageEvent<Reply>) => {
      if (event.data.type === "quit") quit(self)
      if (event.data.type === "editable") markEditable(self, event.data.at)
    }
    worker.onerror = () => {
      startupDraft = undefined
      // The worker may already have persisted edits we never got back.
      self.checkpoint = undefined
      fallback(self)
    }
    worker.postMessage({
      type: "init",
      init,
      size: size(),
      flags: self.flags.buffer as SharedArrayBuffer,
      draft: startupDraft,
      checkpoint,
    } satisfies Message)
    self.worker = worker
  } catch {
    fallback(self)
  }
}

// Without a worker the main thread reads keys itself, between the chunks of
// the CLI it is loading.
function fallback(self: Session) {
  if (self.phase !== "worker") return
  stopWorker(self)
  if (self.checkpoint) {
    const progress = self.core.startupProgress
    self.core = InstantSession.create(self.init, undefined, { ...host, saveDraft: open(self.checkpoint) })
    self.core.setStartupProgress(progress)
  }
  self.phase = "main"
  watchDraft(self)
  process.stdin.on("data", self.listeners.data)
  process.stdin.resume()
  if (self.init.screen) {
    if (self.init.config.startupProgress) {
      const painted = write(self.core.paint(size().width, size().height))
      self.painted ||= painted
      markEditable(self, performance.timeOrigin + performance.now())
    }
    self.timers.spinner = setInterval(() => write(self.core.tick()), TuiLayout.Spinner.interval)
  }
}

function watchDraft(self: Session) {
  self.closeDraft = watchStartupDraft(startupDraft, self.core.adopt, (request) => {
    self.core.acknowledge(request)
    paint(self)
  })
}

// Stops the worker's writes at once: whatever it was painting either finished
// before this returns or never reaches the terminal.
function silence(self: Session) {
  // A worker terminated mid-write never releases the lock; waiting is bounded.
  const until = Date.now() + 100
  while (Atomics.compareExchange(self.flags, 0, 0, 1) !== 0 && Date.now() < until) {}
  Atomics.store(self.flags, 1, 1)
  Atomics.store(self.flags, 0, 0)
}

function stopWorker(self: Session) {
  silence(self)
  self.worker?.terminate()
  self.worker = undefined
}

function resize(self: Session) {
  if (self.phase === "worker") return self.worker?.postMessage({ type: "resize", size: size() } satisfies Message)
  if (self.phase === "main" && self.init.screen) write(self.core.paint(size().width, size().height))
}

function paint(self: Session) {
  if (!self.init.screen) return
  if (self.host) return self.host.render()
  if (self.phase === "main") write(self.core.paint(size().width, size().height))
}

export function setStartupProgress(text: string | undefined) {
  const self = session
  if (!self?.init.screen || !self.init.config.startupProgress || !self.core.setStartupProgress(text)) return
  if (self.phase === "worker") self.worker?.postMessage({ type: "progress", text } satisfies Message)
  paint(self)
}

export function startupProgressEnabled() {
  return startupProgress
}

export function startupEditableAt() {
  return session?.editableAt
}

export function onStartupEditable(notify: (at: number) => void) {
  const self = session
  if (!self?.init.screen) return
  self.onEditable = notify
  return () => {
    self.onEditable = undefined
  }
}

function markEditable(self: Session, at: number) {
  if (!self.painted || self.editableAt !== undefined) return
  self.editableAt = at
  self.onEditable?.(at)
}

function read(self: Session, chunk: Buffer) {
  const backlog = self.backlog
  self.backlog = false
  clearTimeout(self.timers.escape)
  if (self.core.input(chunk, backlog) === "quit") return quit(self)
  if (self.core.escapePending())
    self.timers.escape = setTimeout(() => {
      if (self.core.flushEscape() === "quit") return quit(self)
      paint(self)
    }, 30)
  paint(self)
}

function end(self: Session) {
  if (session === self) session = undefined
  self.closeDraft?.()
  clearInterval(self.timers.spinner)
  clearTimeout(self.timers.escape)
  stopWorker(self)
  process.stdin.off("data", self.listeners.data)
  process.stdout.off("resize", self.listeners.resize)
  process.off("exit", self.listeners.exit)
  for (const signal of SIGNALS) process.off(signal, self.listeners.signal)
  self.host?.ended()
}

// Gives the terminal back to the shell: the state the TUI never took over.
function restore(self: Session) {
  const owned = self.phase !== "gap"
  end(self)
  if (!owned) return
  if (self.init.screen) write(InstantSession.leave())
  try {
    process.stdin.setRawMode(false)
  } catch {}
  process.stdin.pause()
}

function quit(self: Session) {
  if (self.host) return self.host.exit()
  restore(self)
  process.exit(0)
}

export function active() {
  return !!session
}

// How long the TUI waits, once loaded, for a prompt to claim the instant
// prompt before dropping it: a session's prompt mounts only after the
// session has loaded.
export function claimGrace() {
  if (startupDraft?.deadline !== undefined) return Math.max(0, startupDraft.deadline - clock())
  return session?.init.session ? 10_000 : 1_000
}

export function textColor() {
  return session?.init.cache?.theme?.text
}

// Whether the TUI should keep painting the instant screen until its home
// prompt takes over.
export function screen() {
  return !!session?.init.screen
}

// Called just before the TUI's renderer claims the terminal. The worker stops
// and hands back the prompt's state with the bytes it has read but not yet
// turned into keys, which go back to the front of stdin so the renderer sees
// them first; the screen's own keyboard modes are switched off so the
// renderer's push and pop of them stay balanced. Editing continues through
// feed(), paste() and mouse() until claim().
export async function handover() {
  const self = session
  if (!self || self.phase === "gap") return
  const pending = self.phase === "worker" ? await fromWorker(self) : self.core.takePending()
  if (session !== self) return
  clearTimeout(self.timers.escape)
  process.stdin.off("data", self.listeners.data)
  self.phase = "gap"
  if (!self.closeDraft) watchDraft(self)
  if (pending) process.stdin.unshift(Buffer.from(pending, "latin1"))
  if (!self.init.screen) return
  write(InstantSession.modesOff())
  clearInterval(self.timers.spinner)
  self.timers.spinner = setInterval(() => {
    self.core.tick()
    self.host?.render()
  }, TuiLayout.Spinner.interval)
}

function fromWorker(self: Session) {
  const worker = self.worker
  if (!worker) return Promise.resolve("")
  silence(self)
  return new Promise<string>((resolve) => {
    const timeout = setTimeout(failed, 1000)
    function failed() {
      startupDraft = undefined
      finish("")
    }
    function finish(pending: string) {
      clearTimeout(timeout)
      stopWorker(self)
      resolve(pending)
    }
    worker.onmessage = (event: MessageEvent<Reply>) => {
      if (event.data.type === "editable") return markEditable(self, event.data.at)
      if (event.data.type === "quit") {
        finish("")
        return quit(self)
      }
      const progress = self.core.startupProgress
      self.core = InstantSession.create(self.init, event.data.state, { ...host, saveDraft: open(self.checkpoint) })
      self.core.setStartupProgress(progress)
      startupDraft = event.data.draft
      finish(event.data.pending)
    }
    worker.onerror = failed
    worker.postMessage({ type: "stop" } satisfies Message)
  })
}

export function attach(host: Host) {
  if (session) session.host = host
}

// A renderer input handler: every key sequence goes to the instant editor
// while it is active, and nothing reaches the TUI's keymap.
export function feed(sequence: string) {
  const self = session
  if (!self || self.phase !== "gap") return false
  if (self.core.input(Buffer.from(sequence)) === "quit") {
    quit(self)
    return true
  }
  if (self.core.escapePending() && self.core.flushEscape() === "quit") quit(self)
  paint(self)
  return true
}

export function paste(text: string) {
  const self = session
  if (!self || self.phase !== "gap") return false
  self.core.paste(text)
  paint(self)
  return true
}

export function mouse(event: InstantSession.Mouse) {
  const self = session
  if (!self || self.phase !== "gap") return
  self.core.pointer(event)
  paint(self)
}

// The frame for a renderer of this size, for the TUI to draw while it loads.
export function frame(width: number, height: number) {
  const self = session
  if (!self?.init.screen) return
  return self.core.compute(width, height)
}

// The typed state, once, for the prompt that takes over; ends the session.
// Text left over from an expired screen goes to an empty prompt only; an occupied one leaves it for the next.
export function claim(target?: { sessionID: string | null; occupied?: boolean }): Handoff | undefined {
  const self = session
  if (!self) {
    const left = target && !target.occupied && unclaimed
    if (!left) return
    unclaimed = undefined
    return { ...left, draft: left.draft?.draft.sessionID === target.sessionID ? left.draft : undefined }
  }
  if (target && startupDraft && target.sessionID !== startupDraft.sessionID) return
  const from = typedFor(self)
  // --continue shows its placeholder first, and home once that fails. Until the latest session is known the text waits,
  // also when something else opens another session meanwhile.
  if (target && (from === undefined || target.sessionID === ContinuePlaceholder)) return
  const elsewhere = target !== undefined && from !== undefined && target.sessionID !== from
  if (self.phase !== "gap") {
    startupDraft = undefined
    restore(self)
    return
  }
  end(self)
  if (!target) startupDraft = undefined
  const state = self.core.state()
  return {
    screen: self.init.screen,
    text: state.text,
    caret: state.caret,
    selection: self.core.editor.selection(),
    placeholder: self.init.placeholder,
    queued: state.queued,
    // In the loaded prompt an Enter goes before a command that still waits.
    notice: state.notice === "commandFirst" ? "interrupted" : state.notice,
    draft: elsewhere ? undefined : state.draft,
    revision: state.revision,
    cachedSelection: self.core.selection(),
    action: elsewhere ? undefined : state.action,
    leader: elsewhere ? undefined : self.core.pendingLeader,
    expired: elsewhere ? { sessionID: from } : undefined,
    entry: self.init.entry,
    homeBottomRows: self.init.entry?.homeBottomRows ?? TuiLayout.defaultHomeBottomRows,
  }
}

const typedFor = (self: Session) => (self.init.session ? (self.init.session.id ?? continued) : null)

// The latest session, once --continue opens it: the only one an Enter typed on the startup screen is meant for.
export function continueIn(sessionID: string) {
  continued = sessionID
}

export function continuedSession() {
  return continued
}

// Ends the instant prompt when no prompt mounted in time, as while a permission is pending. Text typed on it waits for
// the first empty prompt that does mount, or goes to one that already has.
export function expireUnclaimed() {
  const self = session
  if (!self) return
  const draft = startupDraft
  if (draft?.deadline !== undefined && draft.deadline > clock()) return
  const state = draft && self.phase === "gap" ? self.core.state() : undefined
  const left = claim()
  if (left?.text) unclaimed = { ...left, action: undefined, leader: undefined, expired: { sessionID: typedFor(self) } }
  if (draft && state?.revision === 0 && !state.text && !state.draft && !draft.finished) startupDraft = draft
  if (unclaimed) for (const notify of unclaimedListeners) notify()
}

export function onUnclaimed(notify: () => void) {
  unclaimedListeners.add(notify)
  return () => void unclaimedListeners.delete(notify)
}

export function claimDraft(sessionID: string | null) {
  if (session || startupDraft?.sessionID !== sessionID) return
  const draft = startupDraft
  startupDraft = undefined
  return draft
}

export function expectsStartupDraft(sessionID: string | null) {
  return startupDraft?.sessionID === sessionID
}

// Restores the terminal for anything other than the TUI that runs instead:
// another command, help output or a startup error.
export function dismiss() {
  startupDraft = undefined
  if (session) restore(session)
}
