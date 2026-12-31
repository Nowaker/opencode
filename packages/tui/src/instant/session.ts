export * as InstantSession from "./session"

import { TuiLayout } from "../layout"
import { Definitions, LeaderTimeoutDefault } from "../config/keybind-definitions"
import { InstantCache } from "./cache"
import type { Save } from "./checkpoint"
import type { InstantConfig } from "./config"
import { InstantEditor } from "./editor"
import { InstantFrame } from "./frame"
import { InstantKeys } from "./keys"
import type { StartupDraft } from "./startup-draft"
import { drawShortcut } from "../util/shortcut-signs"

// The instant startup prompt's state and input handling, without any process
// I/O, so the same code runs in the worker thread that serves the prompt while
// the CLI loads and on the main thread once the TUI's renderer owns stdin.

export type Init = {
  screen: boolean
  config: InstantConfig.Settings
  cache?: InstantCache.Data
  entry?: InstantCache.Directory
  session?: InstantFrame.SessionView
  tips?: boolean
  cwd: string
  home: string
  version: string
  placeholder: number
}

// Set when Enter was pressed while loading: the agent, model and variant the
// screen showed then (undefined when it showed none).
export type Queued = { selection?: InstantCache.Selection; inherited?: true }
// Why an Enter on a handed-over draft was not taken; see TuiLayout.StartupNotice.
export type Notice = "unconfirmed" | "interrupted" | "commandFirst"
export type AdoptedDraft = { readonly draft: StartupDraft; readonly revision: number }

export type State = {
  text: string
  caret: number
  anchor?: number
  scroll: number
  spinner: number
  queued?: Queued
  notice?: Notice
  revision: number
  draft?: AdoptedDraft
  // Until when a key counts as one after the leader.
  leaderUntil?: number
  // The TUI command a click on the screen or a leader key asked for, run once the TUI loads.
  action?: string
}

export type Mouse = Extract<InstantKeys.Event, { type: "mouse" }>

const CURSOR_STYLES = { block: 2, underline: 4, line: 6 } as const
const MOUSE_ON = "\x1b[?1000h\x1b[?1002h\x1b[?1006h"
const MOUSE_OFF = "\x1b[?1006l\x1b[?1002l\x1b[?1000l"
const KEYS_ON = "\x1b[?2004h\x1b[>1u\x1b[>4;1m"
const KEYS_OFF = "\x1b[?2004l\x1b[<u\x1b[>4m"

// Terminal modes the screen turns on: the alternate screen, bracketed paste,
// kitty and xterm key disambiguation, SGR mouse reports, the cursor shape and
// color. modesOff() undoes all but the alternate screen, leave() all of it.
export function enter(init: Init) {
  const cursor = init.config.cursor ?? { style: "block", blinking: true }
  const shape = cursor.style === "default" ? "" : `\x1b[${CURSOR_STYLES[cursor.style] - (cursor.blinking ? 1 : 0)} q`
  const color = init.cache?.theme?.text ? `\x1b]12;${init.cache.theme.text.slice(0, 7)}\x07` : ""
  return "\x1b[?1049h" + KEYS_ON + (init.config.mouse ? MOUSE_ON : "") + shape + color
}

const samePoint = (a: InstantFrame.Point, b: InstantFrame.Point) => a.x === b.x && a.y === b.y

export const modesOff = () => MOUSE_OFF + KEYS_OFF
export const leave = () => MOUSE_OFF + KEYS_OFF + "\x1b[0 q\x1b]112\x07\x1b[?1049l\x1b[?25h"

// `copy` puts the text a drag selected on the clipboard; the caller owns the
// terminal and the clipboard tools, so it decides how. `awaitsCommit` says
// whether a newer text may still replace the handed-over one.
export type Host = { copy?: (text: string) => void; saveDraft?: Save; awaitsCommit?: () => boolean }

export function create(init: Init, state?: State, host: Host = {}) {
  let editor = InstantEditor.create(
    { text: state?.text, caret: state?.caret, anchor: state?.anchor },
    { lineDiscard: init.config.lineDiscard },
  )
  const bindings = InstantEditor.bindings(init.config.keybinds)
  const advancedKeys = InstantEditor.parseBinding(
    "prompt_options" in init.config.keybinds ? init.config.keybinds.prompt_options : Definitions.prompt_options.default,
  ).filter((key) => key.ctrl || key.alt || key.super)
  // As the loaded TUI, which knows only the first of several.
  const leaderKey = init.screen
    ? InstantEditor.parseBinding("leader" in init.config.keybinds ? init.config.keybinds.leader : Definitions.leader.default)[0]
    : undefined
  const leaderBindings = InstantEditor.leaderBindings(init.config.keybinds)
  // Until when a key counts as one after the leader.
  let leaderUntil = state?.leaderUntil
  // Until when the line says that a command was not run.
  let notRunUntil: number | undefined
  let parser = InstantKeys.createParser()
  let scroll = state?.scroll ?? 0
  let spinner = state?.spinner ?? 0
  let queued = state?.queued
  let notice = state?.notice
  let revision = state?.revision ?? 0
  let draft = state?.draft
  let clicked = state?.action
  let press: number | undefined
  let down: { x: number; y: number } | undefined
  let pressedCommand: string | undefined
  let dragged = false
  let mark: InstantFrame.Mark | undefined
  let frame: InstantFrame.Output | undefined
  let startupProgress: string | undefined

  // The session's own prompt when it is cached, else the directory's.
  const selected = () => (init.session?.entry?.agent ? init.session.entry : init.entry)
  const selection = () => InstantCache.selection(selected())

  // Drawn here too: the last run's cache can still hold the words.
  const shortcuts = () => {
    const { agents, commands } = init.cache?.shortcuts ?? configuredShortcuts()
    return { agents: drawShortcut(agents), commands: drawShortcut(commands) }
  }
  const configuredShortcuts = () => {
    const first = (name: string, fallback: string) => {
      const value = init.config.keybinds[name]
      return typeof value === "string" && value !== "none" ? value.split(",")[0].trim() : fallback
    }
    return { agents: first("agent_cycle", "tab"), commands: first("command_list", "ctrl+p") }
  }
  // Unset is the default ctrl+o; "none" unbinds it, and the summary then names no key, as the TUI's does.
  const optionsKey = () => {
    const value = init.config.keybinds.prompt_options
    if (value === "none") return undefined
    return drawShortcut(typeof value === "string" ? value.split(",")[0].trim() : "ctrl+o")
  }

  // The renderer asks for a frame on every spinner tick; the grid is rebuilt
  // only after an edit or a resize, otherwise just the spinner cells change.
  let dirty = true
  function compute(width: number, height: number): InstantFrame.Output {
    if (frame && !dirty && frame.grid.length === height && frame.grid[0]?.length === width) {
      const glyph = TuiLayout.Spinner.frames[spinner % TuiLayout.Spinner.frames.length]
      for (const at of frame.spinner) frame.grid[at.y][at.x].ch = glyph
      return frame
    }
    dirty = false
    const render = (waiting: boolean) => InstantFrame.render({
      width,
      height,
      config: init.config,
      theme: init.cache?.theme,
      entry: init.entry,
      session: init.session,
      tips: init.tips,
      shortcuts: shortcuts(),
      optionsKey: optionsKey(),
      cwd: init.cwd,
      home: init.home,
      version: init.version,
      editor,
      placeholder: init.session
        ? ""
        : TuiLayout.promptPlaceholder("normal", TuiLayout.HomePlaceholders.normal[init.placeholder]),
      title: draft?.draft.title,
      scroll,
      queued: !!queued,
      notice,
      notRun: notRunUntil !== undefined,
      waiting,
      action: clicked,
      mark: mark && !samePoint(mark.from, mark.to) ? mark : undefined,
      spinner,
      startupProgress,
    })
    const painted = render(false)
    // A command with nothing on the screen to highlight says in words that it was taken.
    const next = clicked && !painted.targets.some((target) => target.command === clicked) ? render(true) : painted
    const caretRow = next.cursor.y - next.text.y
    if (caretRow >= 0 && caretRow < next.text.rows) return (frame = next)
    scroll = Math.max(0, next.text.scroll + caretRow - (caretRow < 0 ? 0 : next.text.rows - 1))
    dirty = true
    return compute(width, height)
  }

  const cursorTo = (output: InstantFrame.Output) => `\x1b[${output.cursor.y + 1};${output.cursor.x + 1}H`

  // Whether a key counts as one after the leader; it is the only one that does.
  function takeLeader() {
    const pending = leaderPending()
    leaderUntil = undefined
    return pending
  }

  const leaderPending = () => leaderUntil !== undefined && Date.now() < leaderUntil

  function startsLeader(key: InstantKeys.Key) {
    if (!leaderKey || !InstantEditor.sameKey(leaderKey, key)) return false
    leaderUntil = Date.now() + (init.config.leaderTimeout ?? LeaderTimeoutDefault)
    return true
  }

  // Carries out a key pressed after the leader; undefined when it means nothing there and is a key like any other. Two
  // commands can share a key where only one of them can run: one of the session's screen and one that is not.
  function afterLeader(key: InstantKeys.Key): "quit" | "done" | undefined {
    const commands = leaderBindings.filter((binding) => InstantEditor.sameKey(binding.key, key)).map((binding) => binding.command)
    if (!commands.length) return
    if (commands.includes("app.exit") && !editor.text) return "quit"
    const command = commands.find((command) => command.startsWith("session.") === !!init.session) ?? commands[0]
    if ((WAITING_COMMANDS.has(command) || (init.session && SESSION_COMMANDS.has(command))) && !commands.includes("app.exit")) {
      clicked = command
      return "done"
    }
    notRunUntil = Date.now() + NOT_RUN_MS
    return "done"
  }

  // Letters read together arrive as one text, and any of them can be the leader or the key after it.
  function type(text: string): "quit" | undefined {
    if (!leaderKey || (leaderUntil === undefined && (leaderKey.ctrl || leaderKey.alt || leaderKey.super))) return void editor.insert(text)
    let typed = ""
    for (const { segment } of InstantEditor.graphemes(text)) {
      const key = InstantKeys.key(segment === " " ? "space" : segment.toLowerCase(), { shift: segment !== segment.toLowerCase() })
      if (takeLeader()) {
        editor.insert(typed)
        typed = ""
        const done = afterLeader(key)
        if (done === "quit") return "quit"
        if (done) continue
      } else if (startsLeader(key)) continue
      typed += segment
    }
    editor.insert(typed)
  }

  // Returns "quit" when the key asks to leave opencode.
  function handle(event: InstantKeys.Event, backlog: boolean): "quit" | undefined {
    dirty = true
    const width = frame?.text.width ?? 80
    if (event.type !== "mouse") mark = notRunUntil = undefined
    if (event.type === "text") return type(event.text)
    if (event.type === "paste") {
      leaderUntil = undefined
      return void editor.insert(event.text.replace(/\r\n?/g, "\n"))
    }
    if (event.type === "mouse") return void pointer(event)
    const key = event.key
    if (takeLeader()) {
      // They take the leader back, and do nothing else.
      if (key.name === "escape" || key.name === "backspace") return
      const done = afterLeader(key)
      if (done) return done === "quit" ? "quit" : undefined
    } else if (startsLeader(key)) return
    // The tty turns an Enter typed before raw mode into a line feed (ICRNL),
    // while raw mode delivers Enter as a carriage return. A line feed in the
    // first read is therefore that early Enter, and it is dropped rather than
    // read as a newline; a carriage return is a real Enter.
    if (backlog && key.name === "j" && key.ctrl) return
    if (key.name === "escape") {
      queued = undefined
      notice = undefined
      clicked = undefined
      return
    }
    if ((key.name === "c" || key.name === "d") && key.ctrl && !editor.text) return "quit"
    if (init.screen && advancedKeys.some((binding) => InstantEditor.sameKey(binding, key))) {
      clicked = "prompt.options"
      return
    }
    const action = InstantEditor.match(bindings, key)
    if (!action) return
    if (action === "submit") {
      if (!(init.screen || draft) || !editor.text.trim()) return
      if (draft && host.awaitsCommit?.()) return void (notice = "unconfirmed")
      // The command comes first and may change what the prompt is sent on, so an Enter after it is for the loaded prompt.
      if (clicked) return void (notice = "commandFirst")
      notice = undefined
      queued = { selection: selection() }
      return
    }
    if (action === "clear") return void editor.clear()
    editor.apply(action, width)
  }

  function inputEvent(event: InstantKeys.Event, backlog: boolean) {
    const before = editor.text
    const caret = editor.caret
    const anchor = editor.anchor
    const result = handle(event, backlog)
    if (editor.text !== before) {
      revision++
      queued = undefined
      notice = undefined
    }
    if (editor.text !== before || editor.caret !== caret || editor.anchor !== anchor) saveDraft()
    return result
  }

  function saveDraft() {
    host.saveDraft?.({ text: editor.text, caret: editor.caret, selection: editor.selection(), draftId: draft?.draft.draftID })
  }

  // A drag inside the prompt selects its text; a drag anywhere else marks the
  // screen's cells. Either way the release copies what was selected, as a drag
  // does once the TUI has loaded. A marked area stays shown until the next
  // press or key.
  function pointer(event: Mouse) {
    dirty = true
    const text = frame?.text
    if (!frame || !text || event.button !== 0) return
    const at = { x: event.x, y: event.y }
    if (event.action === "release") {
      // A press and release on the same cell of an agent, model, variant, hint
      // or session title queues the command the TUI runs for that click, the
      // way an early Enter queues the submit; the latest click wins.
      const moved = !!down && (dragged || !samePoint(down, at))
      const command = down && !moved ? InstantFrame.targetAt(frame, event.x, event.y) : undefined
      if (command && command === pressedCommand) clicked = command
      if (mark && moved) {
        mark.to = at
        copy(InstantFrame.markedText(frame.grid, mark))
      }
      if (!moved) mark = undefined
      const range = editor.selection()
      if (press !== undefined && moved && range) copy(editor.text.slice(range.start, range.end))
      press = undefined
      down = undefined
      pressedCommand = undefined
      return
    }
    if (event.action === "press") {
      down = at
      dragged = false
      pressedCommand = InstantFrame.targetAt(frame, event.x, event.y)
      mark = undefined
      press = undefined
    }
    // Keys earlier in the same read may have changed the text since the last
    // frame, so the click is mapped onto the text as it is now.
    const lines = InstantEditor.layout(editor.text, text.width)
    const row = event.y - text.y + text.scroll
    const col = Math.max(0, event.x - text.x)
    if (event.action === "press") {
      const pad = TuiLayout.Prompt.borderWidth + TuiLayout.Prompt.paddingX
      const inPrompt =
        event.y >= text.y &&
        event.y < text.y + text.rows &&
        event.x >= text.x - pad &&
        event.x < text.x + text.width + TuiLayout.Prompt.paddingX
      if (!inPrompt) return void (mark = { from: at, to: at })
      editor.click(lines, row, col)
      press = editor.caret
      return
    }
    if (event.action !== "drag") return
    if (down && !samePoint(down, at)) dragged = true
    if (press !== undefined) editor.select(press, InstantEditor.offsetAt(lines, row, col))
    if (mark) mark.to = at
  }

  function copy(text: string) {
    if (text.trim()) host.copy?.(text)
  }

  return {
    init,
    get editor() { return editor },
    get queued() {
      return queued
    },
    get notice() {
      return notice
    },
    get action() {
      return clicked
    },
    selection,
    get startupProgress() {
      return startupProgress
    },
    setStartupProgress(text: string | undefined) {
      if (startupProgress === text) return false
      startupProgress = text
      dirty = true
      return true
    },
    adopt(request: StartupDraft) {
      if (request.phase === "offer" ? revision !== 0 || !!editor.text : !draft || draft.revision !== revision)
        return "conflict" as const
      const current = editor.snapshot()
      editor = InstantEditor.create(
        draft && current.text === request.text && (current.caret !== draft.draft.caret || current.anchor !== undefined)
          ? current : { text: request.text, caret: request.caret },
        { lineDiscard: init.config.lineDiscard },
      )
      draft = { draft: request, revision }
      if (request.phase === "commit") notice = !request.text.trim() ? undefined : clicked ? "commandFirst" : "interrupted"
      dirty = true
      saveDraft()
      return "accepted" as const
    },
    acknowledge(request: StartupDraft) {
      // The final text without its Enter waits for one, and says so whether or not one was pressed here before.
      if (request.phase === "commit" && request.submit && editor.text.trim()) {
        notice = undefined
        queued ??= { selection: selection(), inherited: true }
      }
      dirty = true
    },
    // Feeds raw input; a lone Escape stays pending until flushEscape().
    input(bytes: Uint8Array, backlog = false) {
      for (const event of parser.feed(bytes)) if (inputEvent(event, backlog) === "quit") return "quit" as const
    },
    escapePending() {
      return parser.pending() === "\x1b"
    },
    flushEscape() {
      for (const event of parser.flush()) if (inputEvent(event, false) === "quit") return "quit" as const
    },
      // The leader key, while the next key still counts as one after it.
    get pendingLeader() {
      return leaderPending() ? leaderKey : undefined
    },
    // Input read but not yet turned into keys; the parser starts over.
    takePending() {
      const pending = parser.pending()
      parser = InstantKeys.createParser()
      return pending
    },
    paste(text: string) {
      inputEvent({ type: "paste", text }, false)
    },
    pointer(event: Mouse) {
      inputEvent(event, false)
    },
    compute,
    paint(width: number, height: number) {
      const output = compute(width, height)
      return "\x1b[?2026h\x1b[?25l" + InstantFrame.serialize(output.grid) + cursorTo(output) + "\x1b[?25h\x1b[?2026l"
    },
    tick() {
      spinner++
      if (!frame) return ""
      if (notRunUntil !== undefined && Date.now() >= notRunUntil) {
        notRunUntil = undefined
        dirty = true
        return this.paint(frame.grid[0].length, frame.grid.length)
      }
      return "\x1b[?2026h" + InstantFrame.spinnerFrame(frame, spinner) + cursorTo(frame) + "\x1b[?2026l"
    },
    state(): State {
      return { text: editor.text, caret: editor.caret, anchor: editor.anchor, scroll, spinner, queued, notice, revision, draft, leaderUntil, action: clicked }
    },
  }
}

// What may wait for the TUI after the leader: commands that open a list or change what is shown. One that sends, stops,
// undoes or copies something meant what was there when the key was pressed.
const WAITING_COMMANDS = new Set([
  "agent.list",
  "command.palette.show",
  "help.show",
  "mcp.list",
  "model.list",
  "opencode.status",
  "prompt.options",
  "prompt.skills",
  "prompt.stash.list",
  "session.list",
  "theme.switch",
  "tips.toggle",
  "variant.list",
])
// The same, of commands that only a session has.
const SESSION_COMMANDS = new Set([
  "background.activity",
  "session.queued_prompts",
  "session.sidebar.toggle",
  "session.timeline",
  "session.toggle.actions",
  "session.toggle.conceal",
  "session.toggle.generic_tool_output",
  "session.toggle.machine_messages",
  "session.toggle.provenance",
  "session.toggle.scrollbar",
  "session.toggle.thinking",
  "session.toggle.timestamps",
  "session.toggle.turn_duration",
  "session.toggle.turn_time",
  "session.transcript_filter",
])
// Those of them that switch what is shown, and open nothing.
export const switchesView = (command: string) => command.endsWith(".toggle") || command.startsWith("session.toggle.")
const NOT_RUN_MS = 3_000

export type Session = ReturnType<typeof create>
