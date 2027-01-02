import {
  BoxRenderable,
  RGBA,
  TextareaRenderable,
  MouseEvent,
  PasteEvent,
  decodePasteBytes,
  CliRenderEvents,
  RenderableEvents,
  type KeyEvent,
  type InputRenderable,
  type Renderable,
} from "@opentui/core"
import type { CommandContext } from "@opentui/keymap"
import type {
  TuiComposerAdmissionRelease,
  TuiComposerAdmissionRequest,
  TuiComposerAdmissionVerdict,
  TuiComposerCaret,
  TuiPromptOptions,
  TuiSessionModelDefaultWrite,
  TuiSessionOptionRow,
  TuiSessionOptions,
} from "@opencode-ai/plugin/tui"
import { batch, createContext, createEffect, createMemo, createRoot, onMount, createSignal, onCleanup, on, untrack, useContext, Show, Switch, Match, For } from "solid-js"
import { registerOpencodeSpinner } from "../register-spinner"
import path from "path"
import { fileURLToPath } from "url"
import { useLocal, type SessionPick } from "../../context/local"
import { Flag } from "@opencode-ai/core/flag/flag"
import { selectedForeground, tint, useTheme } from "../../context/theme"
import { useTuiPaths, useTuiTerminalEnvironment } from "../../context/runtime"
import { useClipboard } from "../../context/clipboard"
import { Spinner } from "../spinner"
import { useSDK } from "../../context/sdk"
import { useRoute } from "../../context/route"
import { useProject } from "../../context/project"
import { useSync } from "../../context/sync"
import { useEvent } from "../../context/event"
import { editorSelectionKey, useEditorContext, type EditorSelection } from "../../context/editor"
import { normalizePromptContent, openEditor } from "../../editor"
import { useExit } from "../../context/exit"
import { promptOffsetWidth } from "../../prompt/display"
import { createStore, produce, unwrap } from "solid-js/store"
import { usePromptHistory, type PromptInfo } from "../../prompt/history"
import { computePromptTraits } from "../../prompt/traits"
import { expandPastedTextPlaceholders, expandTrackedPastedText, freePlaceholder, placeParts } from "../../prompt/part"
import { pasteLabel, pasteSummary } from "../../prompt/paste"
import { copyPromptParts, createPromptUndo, PromptUndoDepthDefault, type PromptUndoState } from "../../prompt/undo"
import { usePromptStash } from "../../prompt/stash"
import { serverAnswer, usePromptAdmission, type FailedRun, type Refusal, type ServerAnswer, type SubmittedProfile } from "../../prompt/admission"
import { withoutFences, type SubmitKey } from "../../prompt/human-submission"
import { mergeFailedPrompt, type FailedPromptPlace } from "../../prompt/merge"
import { Identifier } from "@opencode-ai/core/id/id"
import { DialogSessionTitleModel } from "../dialog-session-title-model"
import { DialogStash } from "../dialog-stash"
import { DialogPaste } from "../dialog-paste"
import { DialogPasteOptions, type PasteOrigin, type PasteResult } from "../dialog-paste-options"
import { PasteOptionsDefault, PasteOptionsKVKey, readPasteOptions } from "../../prompt/paste-options"
import { type AutocompleteRef, Autocomplete } from "./autocomplete"
import { useRenderer, useTerminalDimensions, type JSX } from "@opentui/solid"
import type {
  AgentPartInput,
  AssistantMessage,
  FilePart,
  FilePartInput,
  SubtaskPartInput,
  TextPartInput,
  UserMessage,
  SessionStatus,
} from "@opencode-ai/sdk/v2"
import { Locale } from "../../util/locale"
import * as Model from "../../util/model"
import { AgentDisplay } from "../../util/agent-display"
import { displayPath } from "../../runtime"
import { errorMessage } from "../../util/error"
import { formatDuration } from "../../util/format"
import { formatStage } from "../../prompt/stage"
import { secondTicker } from "../../util/ticker"
import { sessionOutcome } from "../../util/session"
import { usageColors } from "../../util/usage-color"
import { busyIndicator } from "../../ui/spinner"
import { useDialog } from "../../ui/dialog"
import { useSessionDialog } from "../../ui/session-dialog"
import { DialogProvider as DialogProviderConnect } from "../dialog-provider"
import { DialogConfirm } from "../../ui/dialog-confirm"
import { useToast } from "../../ui/toast"
import { useKV } from "../../context/kv"
import { createFadeIn } from "../../util/signal"
import { DialogSkill } from "../dialog-skill"
import { DialogWorkspaceUnavailable } from "../dialog-workspace-unavailable"
import { DialogSessionArchived } from "../dialog-session-archived"
import { DialogAdvancedOptions } from "../dialog-prompt-options"
import { DialogCybersecSession } from "../dialog-cybersec"
import { cybersecUsage, parseCybersecCommand, saveCybersec, type CybersecCommand } from "../cybersec-preservation"
import { archiveDetails, archiveError, archiveRecord } from "../../prompt/archive"
import { divergenceNotice, executionHomeDivergence, type ExecutionHomeDivergence } from "../../prompt/execution-home"
import type { SessionArchive } from "@opencode-ai/schema/session-archive"
import { useArgs } from "../../context/args"
import { OPENCODE_BASE_MODE, pressKey, SLASH_COMMAND, useBindings, useCommandShortcut, useCommandSlashes, useLeaderActive, useOpencodeKeymap } from "../../keymap"
import { useTuiConfig } from "../../config"
import { AdvancedLine } from "./advanced-line"
import { StatusButton, StatusMessage } from "./status-message"
import { createLeftRunning, escapesIn, leftRunningText, notEnded } from "./left-running"
import { usePromptWorkspace } from "./workspace"
import { usePromptMove } from "./move"
import { autoSwitchTransport, createAutoSwitch, movedEarly } from "./auto-switch"
import {
  DefaultPromptPriority,
  SpawnModelKey,
  changedPromptOptions,
  changedSessionOptions,
  promptOptionsRequest,
  readPromptOptions,
  savedOptionValues,
  showsOptionsSummary,
  withEngineSessionRows,
} from "./prompt-options"
import { createSubtaskModels, SubtaskModelKey } from "./subtask-models"
import { changedNextTurn, hasProfile, nextTurnFooter, type NextTurnProfile } from "./next-turn"
import { usePluginRuntime } from "../../plugin/runtime"
import { useComposerSeal } from "../../context/composer-seal"
import { readLocalAttachment } from "./local-attachment"
import { useLocation } from "../../context/location"
import { TuiLayout } from "../../layout"
import { isDerivedInput, isMachineInput, isShellInput, sameStamp } from "@opencode-ai/core/v1/derived-input"
import { AutomaticInput } from "../../routes/session/automatic-input"
import { PromptFrame } from "./frame"
import { createSessionTitle, SessionTitleField, type SessionTitleDraft } from "./session-title"
import { InstantPrompt } from "../../instant"
import { InstantCaret } from "../../instant/caret"
import type { InstantKeys } from "../../instant/keys"
import { InstantCache } from "../../instant/cache"
import { InstantRecord } from "../../instant/record"
import { awaitsCommit, sameDraft, watchStartupDraft, type StartupDraft, type Transfer } from "../../instant/startup-draft"
import { InstantSession } from "../../instant/session"
import { createPromptProfile } from "../../plugin/prompt-profile"
import { copyText, onClick } from "../../ui/click"
import { usePromptRef } from "../../context/prompt"
import { codePoints, createComposerTyping, type TypingBuffer } from "./typing"
import "./textarea"
import type { PromptTextareaRenderable } from "./textarea"
import { DEFAULT_INDENT_WIDTH } from "../../util/markdown-continuation"
import { discardLine } from "../../util/line-discard"

registerOpencodeSpinner()

const OPTIONS_READ_DELAY_MS = 150

/**
 * Rows the whole prompt may take on the screen that shows it; the text area never grows past what is left of them.
 * Offered to whatever stands in the prompt's place, because a plugin can draw its own there through `api.ui.Prompt`.
 */
export const PromptSpace = createContext<() => number | undefined>(() => undefined)

// A subagent's place among its parent's subagents, shown before its agent with the parent/previous/next keys. The
// session's screen provides it rather than passing it, so a plugin that puts a prompt of its own there has it too.
export const SubagentPlace = createContext<() => { index: number; total: number } | undefined>(() => undefined)

export type PromptProps = {
  sessionID?: string
  visible?: boolean
  disabled?: boolean
  focusSuspended?: boolean
  onSubmit?: () => void
  ref?: (ref: PromptRef | undefined) => void
  hint?: JSX.Element
  right?: JSX.Element
  showPlaceholder?: boolean
  placeholders?: {
    normal?: string[]
    shell?: string[]
  }
}

// Replace CRLF first, then any remaining CR.
function normalizeLineEndings(text: string) {
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n")
}

function pastedFilepath(value: string, platform: string) {
  const raw = value.replace(/^['"]+|['"]+$/g, "")
  if (raw.startsWith("file://")) {
    try {
      return fileURLToPath(raw)
    } catch {}
  }
  if (platform === "win32") return raw
  return raw.replace(/\\(.)/g, "$1")
}

/** Why an Enter on a text that nobody typed there is not taken at once. */
const heldEnter = {
  undo: "undo put this prompt back",
  start: "this is the text given with --prompt",
}

export type PromptRef = {
  readonly handoff?: {
    readonly revision: number
    readonly visible: boolean
    readonly disabled: boolean
    readonly ready: boolean
    /** Everything is loaded, but the autocomplete is open. */
    readonly popup?: boolean
    readonly busy?: boolean
    /** False when nothing was sent, because a newer text may still replace this one. */
    submit?(expected: { input: string; parts: number }, typed?: boolean): boolean | void
    readonly acceptsTitle?: boolean
    presetPromptOptions?(take: TakePromptOptions): void
    caret?(): TuiComposerCaret
    place?(caret: TuiComposerCaret): void
  }
  focused: boolean
  current: PromptInfo & { promptOptions?: TuiPromptOptions } & SessionTitleDraft
  /** With `holdEnter`, who put the text there, Enter does not send it until another key is pressed or the text changes. */
  set(prompt: PromptInfo & { promptOptions?: TuiPromptOptions } & SessionTitleDraft, options?: { holdEnter?: keyof typeof heldEnter }): void
  reset(): void
  blur(): void
  focus(): void
  holdSelection?(): (() => void) | undefined
  /** `startup`: send this text of the launch, if it is still what the prompt holds, whatever the popup makes of it. */
  submit(startup?: { readonly input: string; readonly title?: string }): void
}

type ExpectedPrompt = { readonly input: string; readonly parts: number }
type TakePromptOptions = () => TuiPromptOptions | undefined
type PromptSubmission = {
  readonly expected?: ExpectedPrompt
  readonly startupGuard?: () => boolean
  readonly unarchive?: boolean
  readonly initialSessionTitle?: string
  /** A local key gesture. Used for refusal presentation only, never sent to the server. */
  readonly typed?: true
  /** The independent composer duplicate guard does not apply to explicit handoffs and startup prompts. */
  readonly skipDuplicateGuard?: boolean
  /**
   * The one retry after "Send anyway": the session already created for it, the same message ID, and whether the
   * typing observer has already recorded that ID.
   */
  readonly retry?: { readonly sessionID: string; readonly messageID: string; readonly recorded: boolean }
  /**
   * What the Enter made of the text, when a dialog came between it and the send. It stays that: a command that has
   * loaded since does not take the text over.
   */
  readonly decided?: "text" | "command"
}

const money = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
})

const DRAFT_RETENTION_MIN_CHARS = 20
/** What a send carried, so an execution-home refusal can report it without turning a shell or command into a prompt. */
type SentKind = {
  readonly typed: boolean
  readonly messageID: string
  readonly kind: "prompt" | "command" | "shell"
  /** Exactly as sent, IDs included. */
  readonly parts: readonly (TextPartInput | FilePartInput | AgentPartInput | SubtaskPartInput)[]
  readonly sessionID: string
  readonly created: number
  readonly profile?: SubmittedProfile
}
/** Where a refused draft went, as the notice says it. */
const givenBack = {
  restored: "restored to the prompt",
  merged: "added above your new text",
  below: "added below the text in the prompt",
  present: "already in the prompt",
}
const ABORT_TIMEOUT_MS = 15_000

function randomIndex(count: number) {
  if (count <= 0) return 0
  return Math.floor(Math.random() * count)
}

function fadeColor(color: RGBA, alpha: number) {
  return RGBA.fromValues(color.r, color.g, color.b, color.a * alpha)
}

function hasEditorRangeSelection(selection: EditorSelection["ranges"][number]) {
  return (
    selection.selection.start.line !== selection.selection.end.line ||
    selection.selection.start.character !== selection.selection.end.character
  )
}

function getEditorRangeLabel(selection: EditorSelection["ranges"][number]) {
  if (!hasEditorRangeSelection(selection)) return
  if (selection.selection.start.line === selection.selection.end.line) return `#${selection.selection.start.line}`
  return `#${selection.selection.start.line}-${selection.selection.end.line}`
}

function formatEditorContext(selection: EditorSelection) {
  const selected = selection.ranges.filter(hasEditorRangeSelection)
  if (selected.length === 0)
    return `<system-reminder>Note: The user opened the file "${selection.filePath}". This may or may not be relevant to the current task.</system-reminder>\n`

  const ranges = selected.map((range, index) => {
    const prefix = selected.length > 1 ? `Selection ${index + 1}: ` : ""
    return `Note: The user selected ${prefix}${getEditorRangeLabel(range)} from "${selection.filePath}". \`\`\`${range.text}\`\`\`\n\n`
  })

  return `<system-reminder>${ranges.join("\n")} This may or may not be relevant to the current task.</system-reminder>\n`
}

// How long an Enter on slash text waits for the server's commands before the prompt says they did not load.
const STARTUP_COMMANDS_MS = 15_000
// How often a command that waits for Vibeterm's last word on a handed-over draft looks whether it has come.
const STARTUP_ANSWER_CHECK_MS = 200
// The same for an Enter in a loaded TUI, where a person is waiting for the command.
const TYPED_COMMANDS_MS = 5_000

type Stash = { prompt: PromptInfo; cursor: number; startup?: StashedStartup }
let stashed: Stash | undefined
// Stashes with startup text that a prompt mounted with text of its own passed over; empty prompts take them, in order.
const keptStartup: Stash[] = []
// What a prompt leaves with text typed before OpenCode had loaded: the session it was typed for (as in Handoff.expired),
// why it was not sent, the Enter it was taken over with, and the draft Vibeterm handed over.
type StashedStartup = {
  from: string | null | undefined
  notice?: StartupNotice
  taken?: InstantSession.Queued
  draft?: StartupDraft
  // Set while Vibeterm may still have a newer text than the draft: the next prompt does not send it either, and takes the
  // newer one if nobody has changed anything since the draft was handed over. `held` is the text it is about, also where
  // the next prompt cannot take it as that draft: in another session, or with an attachment added.
  transfer?: Transfer
  held?: HeldText
  untouched?: boolean
  // The agent, model and variant the draft was handed over on, once they were known.
  selection?: InstantCache.Selection
}
// Text of a handed-over draft in a prompt that cannot take it as that draft. `shown` is what the prompt says if the person
// changed nothing: the draft's text, or that with a prompt the server turned down put above it.
type HeldText = { draft: StartupDraft; draftID: string; shown: string }
type StartupNotice =
  | ({ type: "queued"; mountedEnter?: "early" | "settled" } & InstantSession.Queued)
  | { type: "changed" | "unseen" | "options" | "commands" | "unknown" | "elsewhere" | "unavailable" | "reading" | "unread" | "unconfirmed" | "elsewhereNewer" }
  // `final`: Vibeterm's last text came without its Enter; no Enter pressed here was given up.
  | { type: "interrupted"; final?: true }
let undoDepth = PromptUndoDepthDefault
// Shared by every prompt so that undo survives the remount after a route change, which is what
// lets undo after a submit bring back what was sent.
const promptUndo = createPromptUndo({ depth: () => undoDepth })
// What each placeholder from the paste dialog came from, by its text, so a click on it reopens the
// dialog with the same source and options. Shared for the same reason as the undo history.
const pasteOrigins = new Map<string, PasteOrigin>()
// The last paste from the paste dialog and the prompt text right after it: undo while the prompt is
// still that takes the paste back and reopens the dialog with it, without reading the clipboard.
let lastPaste: { input: string; origin: PasteOrigin } | undefined

export function Prompt(props: PromptProps) {
  const subagent = useContext(SubagentPlace)
  const offered = useContext(PromptSpace)
  let input: PromptTextareaRenderable
  let anchor: BoxRenderable
  const [inputTarget, setInputTarget] = createSignal<TextareaRenderable | undefined>()

  const leader = useLeaderActive()
  const local = useLocal()
  const args = useArgs()
  const paths = useTuiPaths()
  const location = useLocation()
  const terminalEnvironment = useTuiTerminalEnvironment()
  const clipboard = useClipboard()
  const sdk = useSDK()
  const editor = useEditorContext()
  const route = useRoute()
  const project = useProject()
  const sync = useSync()
  const tuiConfig = useTuiConfig()
  const dialog = useDialog()
  const sessionDialog = useSessionDialog()
  const toast = useToast()
  const status = createMemo((): SessionStatus => sync.session.reported(props.sessionID ?? "") ?? { type: "idle" })
  const paused = createMemo(() => status().paused)
  // A subagent under the very pause its parent is under. Sending would lift it here only, so Enter keeps the text until
  // either is unpaused. A pause of its own, or one its parent has left behind, ends with the next prompt as in any session.
  const pausedWithParent = createMemo(() => {
    const own = paused()
    const above = own?.root ? sync.session.reported(own.root)?.paused : undefined
    return own !== undefined && above?.at === own.at
  })
  // What the running turn is doing, beside the spinner; its clock ticks only while a stage is shown.
  const stage = createMemo(() => {
    const value = status()
    return value.type === "busy" ? value.stage : undefined
  })
  const [stageNow, setStageNow] = createSignal(Date.now())
  const [stageWidth, setStageWidth] = createSignal(0)
  createEffect(() => {
    if (!stage()) return
    setStageNow(Date.now())
    const timer = setInterval(() => setStageNow(Date.now()), 1000)
    onCleanup(() => clearInterval(timer))
  })
  const stageText = createMemo(() => formatStage(stage(), stageNow(), stageWidth()))
  const history = usePromptHistory()
  const stash = usePromptStash()
  const admission = usePromptAdmission()
  const keymap = useOpencodeKeymap()
  const agentShortcut = useCommandShortcut("agent.cycle")
  const paletteShortcut = useCommandShortcut("command.palette.show")
  const slashes = useCommandSlashes()
  const parentShortcut = useCommandShortcut("session.parent")
  const previousShortcut = useCommandShortcut("session.child.previous")
  const nextShortcut = useCommandShortcut("session.child.next")
  const renderer = useRenderer()
  const exit = useExit()
  const composerSeal = useComposerSeal()
  const promptRef = usePromptRef()
  const typingObservers = promptRef.typing
  const admissionGuard = promptRef.admissionGuard
  const executionHomeRefusals = promptRef.executionHomeRefusals
  const [recordingSubmit, setRecordingSubmit] = createSignal(false)
  const sealed = () => composerSeal?.sealed() === true
  const disabled = () => props.disabled === true || sealed() || recordingSubmit()
  const whileOpen = (work: () => void) => recordingSubmit() ? undefined : (composerSeal ? composerSeal.whileOpen(work) : work())
  // Async work that can still change the prompt once it resumes. A seal refuses while any runs.
  const whilePending = <T,>(work: () => Promise<T>) => (composerSeal ? composerSeal.track(work) : work())
  const dimensions = useTerminalDimensions()
  const { theme, syntax } = useTheme()
  const kv = useKV()
  const animationsEnabled = createMemo(() => kv.get("animations_enabled", true))
  const list = createMemo(() => props.placeholders?.normal ?? [])
  const shell = createMemo(() => props.placeholders?.shell ?? [])
  const fileContextEnabled = createMemo(() => kv.get("file_context_enabled", true))
  const [dismissedEditorSelectionKey, setDismissedEditorSelectionKey] = createSignal<string>()
  const editorContext = createMemo(() => {
    const selection = fileContextEnabled() ? editor.selection() : undefined
    if (!selection) return
    return editorSelectionKey(selection) === dismissedEditorSelectionKey() ? undefined : selection
  })
  const editorPath = createMemo(() => editorContext()?.filePath)
  const editorSelectionLabel = createMemo(() => {
    const ranges = editorContext()?.ranges
    if (!ranges) return
    const first = ranges.find(hasEditorRangeSelection) ?? ranges[0]
    if (!first) return
    return [getEditorRangeLabel(first), ranges.length > 1 ? `+${ranges.length - 1}` : undefined]
      .filter(Boolean)
      .join(" ")
  })
  const editorFileLabel = createMemo(() => {
    const value = editorPath()
    if (!value) return
    const filename = path.basename(value)
    const file = /^index\.[^./]+$/.test(filename)
      ? [path.basename(path.dirname(value)), filename].filter(Boolean).join("/")
      : filename
    return `${file.split(path.sep).join("/")}${editorSelectionLabel() ?? ""}`
  })
  const editorFileLabelDisplay = createMemo(() => {
    const file = editorFileLabel()
    if (!file) return
    return Locale.truncateMiddle(file, Math.max(12, Math.min(48, Math.floor(dimensions().width / 3))))
  })
  const editorContextLabelState = createMemo(() => editor.labelState())
  const [auto, setAuto] = createSignal<AutocompleteRef>()
  const workspace = usePromptWorkspace(props.sessionID)
  const move = usePromptMove({ projectID: project.project, sessionID: () => props.sessionID })
  const [cursorVersion, setCursorVersion] = createSignal(0)
  const currentModelID = createMemo(() => {
    const current = local.model.current()
    if (tuiConfig.model_label !== "id" || !current) return
    return `${current.providerID}/${current.modelID}`
  })
  const currentProviderLabel = createMemo(() => local.model.parsed().provider)
  const hasRightContent = createMemo(() => Boolean(props.right))
  const [rightWidth, setRightWidth] = createSignal(0)

  function promptModelWarning() {
    toast.show({
      variant: "warning",
      message: "Connect a provider to send prompts",
      duration: 3000,
    })
    if (sync.data.provider.length === 0) {
      dialog.replace(() => <DialogProviderConnect />)
    }
  }

  function dismissEditorContext() {
    setDismissedEditorSelectionKey(editorSelectionKey(editorContext()))
    editor.clearSelection()
  }
  const fileStyleId = syntax().getStyleId("extmark.file")!
  const agentStyleId = syntax().getStyleId("extmark.agent")!
  const pasteStyleId = syntax().getStyleId("extmark.paste")!
  let promptPartTypeId = 0
  const event = useEvent()

  const autoSwitch = createAutoSwitch({
    sessionID: () => props.sessionID,
    request: autoSwitchTransport(sdk),
    agentTitle: (agent) => local.agent.label(agent, "notices"),
    early: () => movedEarly(props.sessionID ? sync.session.get(props.sessionID)?.metadata : undefined),
  })
  event.on("session.updated", (evt) => {
    if (evt.properties.info.id === props.sessionID) autoSwitch.refresh()
  })
  // The owner settles whether a return is ready when the session goes idle, which changes no session row.
  event.on("session.status", (evt) => {
    if (evt.properties.sessionID === props.sessionID && evt.properties.status.type === "idle") autoSwitch.refresh()
  })
  const leftRunning = createLeftRunning({
    sessionID: () => props.sessionID,
    idle: () => status().type === "idle",
    read: (sessionID) =>
      sdk.client.experimental.session.running({ sessionID }, { throwOnError: true }).then((result) => result.data),
    stop: async (sessionID, calls) => {
      const { data } = await sdk.client.experimental.session.stopLeft({ sessionID, calls }, { throwOnError: true })
      const { commands, told } = notEnded(data)
      if (told) toast.show({ message: `Told to stop, but may still be finishing: ${told}`, variant: "info", duration: 5000 })
      if (commands) throw new Error(`Told to stop, but still running after 10 seconds: ${commands}`)
    },
    failed: (error) =>
      toast.show({ title: "Failed to stop background work", message: errorMessage(error), variant: "error" }),
  })
  for (const type of ["shell.background.started", "shell.background.exited"] as const)
    event.on(type, (evt) => {
      if (evt.properties.sessionID === props.sessionID) leftRunning.refresh()
    })
  // Before the keymap: a dialog, the find bar or a question takes an Escape without the prompt knowing.
  const hearEscape = (key: KeyEvent) => {
    const escapes = escapesIn(key)
    if (escapes) leftRunning.heard(escapes === "several")
  }
  renderer.keyInput.prependListener("keypress", hearEscape)
  onCleanup(() => renderer.keyInput.off("keypress", hearEscape))
  // Runs an auto-switch control, or says why it cannot run; it never touches the draft or sends a prompt.
  function autoSwitchAction(run: () => string | undefined) {
    const refusal = run()
    if (refusal) toast.show({ message: refusal, variant: "info", duration: 3000 })
  }

  // This prompt's own priority, auto-switch and auto-return. They go with the next submit and then reset.
  const [promptOptions, setPromptOptions] = createSignal<TuiPromptOptions>({})
  const defaultPriority = () => tuiConfig.prompt?.default_priority ?? DefaultPromptPriority
  const promptOptionsKey = useCommandShortcut("prompt.options")
  function choosePromptOption<K extends keyof TuiPromptOptions>(key: K, value: TuiPromptOptions[K]) {
    const next = { ...promptOptions(), [key]: key === "priority" && value === defaultPriority() ? undefined : value }
    setPromptOptions(readPromptOptions(next))
  }

  // Where a session started here would run, as the submit decides it; undefined while that worktree does not exist yet.
  const newSessionDirectory = () => (move.pendingNew() ? undefined : (move.directory() ?? location()?.directory ?? paths.cwd))
  // Both the route and the options source belong to the request. Hide the previous target's catalog
  // even before the effect has started the next read.
  const pluginRuntime = usePluginRuntime()
  const optionsTarget = createMemo(() => {
    const source = pluginRuntime.sessionOptions()
    if (props.sessionID) return { source, scope: { sessionID: props.sessionID } }
    const model = local.model.current()
    return {
      source,
      scope: {
        ...(source?.supportsHomeDirectory ? { directory: newSessionDirectory() } : {}),
        agent: local.agent.current()?.name,
        model: model ? `${model.providerID}/${model.modelID}` : undefined,
        variant: local.model.variant.current(),
      },
    }
  })
  type OptionsTarget = ReturnType<typeof optionsTarget>
  const [optionsResult, setOptionsResult] = createSignal<{ target: OptionsTarget; catalog: TuiSessionOptions }>()
  const sessionOptions = () => {
    const result = optionsResult()
    return result?.target === optionsTarget() ? result.catalog : undefined
  }
  let optionsEpoch = 0
  let optionsReadSource: OptionsTarget["source"]
  let optionsTimer: ReturnType<typeof setTimeout> | undefined
  // This prompt's own saves under way, by session. A read meanwhile could show what held before the save and drop its answer.
  const optionSaves = new Map<string, { running: number; held: boolean }>()
  onCleanup(() => {
    optionsEpoch++
    clearTimeout(optionsTimer)
    optionSaves.clear()
  })
  /** Holds the session's reads back until the returned function is called; one read then follows for all that waited. */
  function holdOptionReads(sessionID: string) {
    const saves = optionSaves.get(sessionID) ?? { running: 0, held: false }
    saves.running++
    optionSaves.set(sessionID, saves)
    return () => {
      if (--saves.running > 0 || optionSaves.get(sessionID) !== saves) return
      optionSaves.delete(sessionID)
      if (saves.held && props.sessionID === sessionID) readSessionOptions()
    }
  }
  function readSessionOptions() {
    const target = optionsTarget()
    const saves = target.scope.sessionID ? optionSaves.get(target.scope.sessionID) : undefined
    if (saves) {
      saves.held = true
      return
    }
    const epoch = ++optionsEpoch
    if (!target.source) return setOptionsResult(undefined)
    const current = () => target === optionsTarget() && epoch === optionsEpoch
    void target.source.read(target.scope).then(
      (catalog) => {
        if (!current()) return
        setOptionsResult(catalog && catalog.sessionID === (target.scope.sessionID ?? null) ? { target, catalog } : undefined)
        // Only the owner knows whether a saved model default is used, which the prompt line says. One that was not ready
        // is asked again with the next read.
        if (props.sessionID && catalog?.advanced?.customized[SpawnModelKey] &&
          !(modelDefaultsResult()?.target === target && modelDefaultsResult()?.value?.state.kind === "ready") &&
          !modelDefaultsReading()) refreshModelDefaults(target, props.sessionID)
        if (props.sessionID && catalog?.advanced?.customized[SubtaskModelKey] &&
          subtaskModels.value()?.state.kind !== "ready" && !subtaskModels.reading()) subtaskModels.refresh(target, props.sessionID)
      },
      () => {
        if (current()) setOptionsResult(undefined)
      },
    )
  }
  createEffect(
    on(optionsTarget, (target) => {
      clearTimeout(optionsTimer)
      if (props.sessionID || target.source !== optionsReadSource) {
        optionsReadSource = target.source
        return readSessionOptions()
      }
      // The home prompt's target changes with every agent, model or variant step, and each read starts a worker.
      optionsEpoch++
      optionsTimer = setTimeout(readSessionOptions, OPTIONS_READ_DELAY_MS)
    }),
  )
  // An open session's options follow what is saved on its row and its auto-switch. Both arrive anew with every model
  // step, mostly unchanged, and each read starts a worker (0.3 CPU-s, 2026-12-31): so their values are compared.
  const rowValues = createMemo(() => {
    const session = props.sessionID ? sync.session.get(props.sessionID) : undefined
    // A settings rule can match the title and the directory.
    return session && JSON.stringify([session.title, session.directory, savedOptionValues(session.metadata)])
  })
  const switchValues = createMemo<{ sessionID: string; values: string } | undefined>((last) => {
    const status = autoSwitch.state.status
    // No answer this time: the last one of this session still holds.
    if (!status) return last?.sessionID === props.sessionID ? last : undefined
    // Not the revision: it also rises when a turn moves to another route and back, which changes no choice.
    const values = [status.ownerEpoch, status.preference, status.enabled, status.returnPreference, status.returnEnabled]
    return { sessionID: status.sessionID, values: JSON.stringify(values) }
  })
  createEffect(
    on(
      () => ({ sessionID: props.sessionID, row: rowValues(), auto: switchValues()?.values, busy: status().type !== "idle" }),
      (now, before) => {
        // Another session is read for its own sake, above.
        if (!now.sessionID || now.sessionID !== before?.sessionID) return
        // One that was not known yet may be newer than the options read without it.
        const changed = (["row", "auto"] as const).some((key) => now[key] !== undefined && now[key] !== before[key])
        // Nothing tells of a changed setting, so the end of a turn reads what the comparison cannot see. It is only a
        // net: with a queued prompt that starts at once it comes a turn later, and one more after an error does no harm.
        if (changed || (before.busy && !now.busy)) readSessionOptions()
      },
    ),
  )
  onCleanup(event.on("server.connected", () => props.sessionID && readSessionOptions()))
  const subtaskModels = createSubtaskModels({
    target: optionsTarget,
    // The other catalog says whether anything is picked, and now differs too.
    onSaved: readSessionOptions,
    onFailure: (message) => toast.show({ message, variant: "error", duration: 5000 }),
  })
  type ModelDefaults = NonNullable<TuiSessionOptions["extensions"]>["modelDefaults"]
  const [modelDefaultsResult, setModelDefaultsResult] = createSignal<{ target: OptionsTarget; value: ModelDefaults }>()
  // The owner has not answered yet: the modal's model rows wait for it instead of opening read-only.
  const [modelDefaultsReading, setModelDefaultsReading] = createSignal(false)
  let modelDefaultsEpoch = 0
  onCleanup(() => {
    modelDefaultsEpoch++
    // A permission takes this prompt away while its modal stays open: the answer is dropped, so nothing waits for it.
    setModelDefaultsReading(false)
  })
  // The prompt line keeps the owner's last answer while it is asked again, so it does not flicker.
  const lastModelDefaults = createMemo<ReturnType<typeof modelDefaultsResult>>((last) => modelDefaultsResult() ?? last)
  function refreshModelDefaults(target: OptionsTarget, sessionID: string) {
    setModelDefaultsResult(undefined)
    const read = target.source?.readModelDefaults
    const epoch = ++modelDefaultsEpoch
    setModelDefaultsReading(Boolean(read))
    if (!read) return
    void read({ sessionID })
      .catch(() => undefined)
      .then((catalog) => {
        if (epoch !== modelDefaultsEpoch) return
        batch(() => {
          if (target === optionsTarget() && catalog?.sessionID === sessionID) {
            setModelDefaultsResult({ target, value: catalog.extensions?.modelDefaults })
          }
          setModelDefaultsReading(false)
        })
      })
  }
  async function writeModelDefault(target: OptionsTarget, input: TuiSessionModelDefaultWrite): Promise<boolean> {
    const write = target.source?.writeModelDefault
    if (!write || target !== optionsTarget()) return false
    const current = () => target === optionsTarget()
    const release = holdOptionReads(input.sessionID)
    ++modelDefaultsEpoch
    setModelDefaultsReading(false)
    try {
      const reply = await write(input)
      if (!current()) return false
      const catalog = reply.catalog
      if (catalog?.sessionID === input.sessionID) {
        setModelDefaultsResult({ target, value: catalog.extensions?.modelDefaults })
      } else {
        refreshModelDefaults(target, input.sessionID)
      }
      if (reply.kind === "ready") {
        // The other catalog says whether a default is saved, and now differs too.
        readSessionOptions()
        return catalog?.sessionID === input.sessionID
      }
      toast.show({ message: reply.error === "stale_revision" ? "Model defaults changed. Open this option again to edit it." : "The session moved. Open its current owner to edit model defaults.", variant: "error", duration: 5000 })
      return false
    } catch (error) {
      if (current()) {
        refreshModelDefaults(target, input.sessionID)
        toast.show({ message: errorMessage(error), variant: "error", duration: 5000 })
      }
      return false
    } finally {
      release()
    }
  }
  // The modal's session rows: the host's, completed with this engine's own auto-switch state.
  const modalOptions = createMemo(() => {
    const sessionID = props.sessionID
    if (!sessionID) {
      const options = sessionOptions()
      // Rules on its folder decide a new session's auto-switch, so nothing is said of it before that folder exists.
      return options && move.pendingNew() ? { ...options, rows: options.rows.filter((row) => row.key !== "prompt.autoSwitch") } : options
    }
    const view = autoSwitch.view()
    const catalog = withEngineSessionRows(sessionOptions(), {
      sessionID,
      autoSwitch: view,
      autoReturn: view.autoReturn,
      preference: autoSwitch.state.status?.preference,
      returnPreference: autoSwitch.state.status?.returnPreference,
    })
    return withSubtaskModels(withModelDefaults(catalog, modelDefaultsResult()))
  })
  function withSubtaskModels(catalog: TuiSessionOptions): TuiSessionOptions {
    const value = subtaskModels.value()
    return value ? { ...catalog, extensions: { ...catalog.extensions, subtaskModels: value } } : catalog
  }
  function withModelDefaults(catalog: TuiSessionOptions, defaults: ReturnType<typeof modelDefaultsResult>): TuiSessionOptions {
    return defaults?.target === optionsTarget() && defaults.value
      ? { ...catalog, extensions: { ...catalog.extensions, modelDefaults: defaults.value } }
      : catalog
  }
  // The session's next-turn override, as its owner reports it; an engine without one leaves all of this empty.
  createEffect(on(() => props.sessionID, (sessionID) => sessionID && sdk.nextTurn.watch(sessionID)))
  const nextTurnState = createMemo(() => (props.sessionID ? sdk.nextTurn.get(props.sessionID) : undefined))
  const nextTurnRow = createMemo(() => {
    const state = nextTurnState()
    if (!state) return
    const agent = state.pending?.agent
    return {
      footer: nextTurnFooter(state, Locale.titlecase),
      changed: hasProfile(state.pending),
      ...(agent ? { agent: { name: agent, title: Locale.titlecase(agent) } } : {}),
    }
  })
  const changedSession = () => {
    const options = modalOptions()
    if (!props.sessionID || !options) return []
    // The catalog is read more often than the owner is asked: a default it no longer lists was dropped elsewhere.
    const saved = options.advanced?.customized[SpawnModelKey]
    const named = withModelDefaults({ ...options, extensions: undefined }, saved ? lastModelDefaults() : undefined)
    return changedSessionOptions(options.advanced?.customized[SubtaskModelKey] ? withSubtaskModels(named) : named)
  }
  const changedOptions = createMemo(() => [
    ...changedPromptOptions(promptOptions(), defaultPriority()),
    ...changedNextTurn(nextTurnState(), (agent) => local.agent.label(agent, "notices") ?? "agent changed"),
    ...changedSession(),
  ])
  const showAdvanced = createMemo(() => showsOptionsSummary(tuiConfig.prompt?.options_summary, changedOptions()))
  // A save can be refused after another session was opened, so it then says whose it was.
  function refusal(sessionID: string, error: unknown) {
    const message = errorMessage(error)
    if (route.data.type === "session" && route.data.sessionID === sessionID) return message
    return `${sync.session.get(sessionID)?.title ?? sessionID}: ${message}`
  }
  function chooseSessionOption(row: TuiSessionOptionRow, value: string) {
    const sessionID = props.sessionID
    if (!sessionID) return
    if (row.key === "session.autoSwitch" || row.key === "session.autoReturn") {
      const preference = (["inherit", "on", "off"] as const).find((known) => known === value)
      if (preference) autoSwitchAction(() => autoSwitch.set(row.key === "session.autoSwitch" ? "switch" : "auto-return", preference))
      return
    }
    const target = optionsTarget()
    const write = target.source?.write
    if (!write) return
    const epoch = ++optionsEpoch
    const current = () => target === optionsTarget() && epoch === optionsEpoch
    const release = holdOptionReads(sessionID)
    void write({ sessionID, key: row.key, value }).then(
      (catalog) => {
        if (current() && catalog?.sessionID === sessionID) setOptionsResult({ target, catalog })
        // A host's option can change auto-switch too, in the session's row and without an event.
        if (sessionID === props.sessionID) autoSwitch.refresh()
      },
      (error) => toast.show({ message: refusal(sessionID, error), variant: "error", duration: 5000 }),
    ).finally(release)
  }
  function openAdvancedOptions() {
    const target = optionsTarget()
    readSessionOptions()
    const sessionID = props.sessionID
    if (sessionID) {
      sdk.nextTurn.refresh(sessionID)
      refreshModelDefaults(target, sessionID)
      subtaskModels.refresh(target, sessionID)
    }
    sessionDialog.replace(() => (
      <DialogAdvancedOptions
        options={promptOptions}
        defaultPriority={defaultPriority}
        session={Boolean(props.sessionID)}
        catalog={modalOptions}
        onChoose={(choice) => choosePromptOption(choice.key, choice.value)}
        onSession={(row, value) => {
          if (target === optionsTarget()) chooseSessionOption(row, value)
        }}
        writeModelDefault={sessionID && target.source?.writeModelDefault
          ? (input) => writeModelDefault(target, { ...input, sessionID })
          : undefined}
        modelDefaultsReading={modelDefaultsReading}
        writeSubtaskModels={sessionID && target.source?.writeSubtaskModels
          ? (choice) => subtaskModels.write(target, sessionID, choice).finally(holdOptionReads(sessionID))
          : undefined}
        subtaskModelsReading={subtaskModels.reading}
        nextTurn={
          sessionID
            ? {
                state: nextTurnState,
                row: nextTurnRow,
                write: (profile: NextTurnProfile | null) =>
                  sdk.nextTurn.write(sessionID, profile).catch((error: unknown) => {
                    throw new Error(refusal(sessionID, error))
                  }),
              }
            : undefined
        }
      />
    ))
  }

  event.on("tui.prompt.append", (evt, { workspace }) => {
    if (workspace !== project.workspace.current()) return
    whileOpen(() => {
      void whilePending(async () => {
        if (!input || input.isDestroyed) return
        input.insertText(evt.properties.text)
        await Bun.sleep(0)
        if (!input || input.isDestroyed) return
        input.getLayoutNode().markDirty()
        input.gotoBufferEnd()
        renderer.requestRender()
      })
    })
  })

  createEffect(() => {
    if (!input || input.isDestroyed) return
    if (disabled()) input.cursorColor = theme.backgroundElement
    if (!disabled()) input.cursorColor = theme.text
    if (tuiConfig.cursor) input.cursorStyle = tuiConfig.cursor
  })

  const lastUserMessage = createMemo(() => {
    if (!props.sessionID) return undefined
    const messages = sync.data.message[props.sessionID]
    if (!messages) return undefined
    return messages.findLast((m): m is UserMessage => {
      if (m.role !== "user") return false
      // The message event arrives before its parts; don't adopt a reader-only notice in that gap.
      return sync.data.part[m.id]?.some((part) => part.type !== "text" || !part.ignored) ?? false
    })
  })

  const usage = createMemo(() => {
    if (!props.sessionID) return
    const session = sync.session.get(props.sessionID)
    const msg = sync.data.message[props.sessionID] ?? []
    const last = msg.findLast((item): item is AssistantMessage => item.role === "assistant" && item.tokens.output > 0)
    if (!last) return

    const tokens =
      last.tokens.input + last.tokens.output + last.tokens.reasoning + last.tokens.cache.read + last.tokens.cache.write
    if (tokens <= 0) return

    const model = sync.data.provider.find((item) => item.id === last.providerID)?.models[last.modelID]
    const pct = model?.limit.context ? Math.round((tokens / model.limit.context) * 100) : null
    const cost = session?.cost ?? 0
    return {
      context: pct === null ? Locale.number(tokens) : `${Locale.number(tokens)} (${pct}%)`,
      cost: cost > 0 ? money.format(cost) : undefined,
      colors: usageColors(theme, tuiConfig.usage, pct, cost),
    }
  })

  // The server's total as of its reply, plus the time since while a turn runs.
  const [runtimeRead, setRuntimeRead] = createSignal<{ sessionID: string; ms: number; at: number }>()
  createEffect(
    on(
      () => [tuiConfig.prompt?.runtime && props.sessionID, status().type] as const,
      ([sessionID]) => {
        if (!sessionID) return setRuntimeRead(undefined)
        // A reply that arrives after a later status or session asked again is out of date.
        const asked = { stale: false }
        onCleanup(() => (asked.stale = true))
        void sdk.client.session.runtime({ sessionID }).then((result) => {
          if (asked.stale) return
          setRuntimeRead(result.data ? { sessionID, ms: result.data.ms, at: Date.now() } : undefined)
        })
      },
    ),
  )
  const runtime = createMemo(() => {
    const read = runtimeRead()
    if (!read || read.sessionID !== props.sessionID) return
    const running = status().type === "idle" ? 0 : Math.max(0, secondTicker.watch() - read.at)
    const text = formatDuration(Math.floor((read.ms + running) / 1000))
    return text ? `${text} total` : undefined
  })
  const [statusWidth, setStatusWidth] = createSignal(0)
  const pausedAbove = "Paused with its parent. /unpause to send."
  const usageWidth = createMemo(() =>
    Bun.stringWidth([runtime(), usage()?.context, usage()?.cost].filter(Boolean).join(" · ")),
  )
  // The keys after the usage. A subagent's and the runtime need more room than the row always has, so there
  // the keys that no longer fit are left out: the siblings' first, then commands, the parent's last.
  const statusKeys = createMemo(() => {
    const commands = { command: "command.palette.show", shortcut: paletteShortcut(), label: "commands" }
    if (!subagent() && !runtime()) return [commands]
    const parent = { command: "session.parent", shortcut: parentShortcut(), label: "parent" }
    const previous = { command: "session.child.previous", shortcut: previousShortcut(), label: "prev" }
    const next = { command: "session.child.next", shortcut: nextShortcut(), label: "next" }
    // Why Enter does not send goes before the keys.
    const state = pausedWithParent() ? Bun.stringWidth(`    /unpause   ${pausedAbove} `) : 0
    const room =
      statusWidth() - Math.max(TuiLayout.Prompt.stateMinWidth, state) - TuiLayout.Prompt.statusGap - usageWidth()
    const needed = (keys: (typeof commands)[]) =>
      keys.reduce((sum, key) => sum + TuiLayout.Prompt.statusGap + Bun.stringWidth(`${key.shortcut} ${key.label}`), 0)
    const choices = subagent() ? [[parent, previous, next, commands], [parent, commands], [parent]] : [[commands]]
    return choices.find((keys) => needed(keys) <= room) ?? []
  })
  const outcome = createMemo(() =>
    props.sessionID && tuiConfig.prompt?.state_badge
      ? sessionOutcome(sync.data.message[props.sessionID] ?? [])
      : undefined,
  )

  const [store, setStore] = createStore<{
    prompt: PromptInfo
    mode: "normal" | "shell"
    extmarkToPartIndex: Map<number, number>
    interrupt: number
    aborting?: string
    placeholder: number
  }>({
    placeholder: randomIndex(list().length),
    prompt: {
      input: "",
      parts: [],
    },
    mode: "normal",
    extmarkToPartIndex: new Map(),
    interrupt: 0,
  })

  // Rows the prompt takes around its text area, measured once it is laid out: the status row can
  // wrap. Sizes change one renderable at a time during a layout pass, so it reads them after it. The
  // text's rows wait as well: the editor counts them anew only once its own event is over.
  const [chrome, setChrome] = createSignal(TuiLayout.promptChromeRows(1))
  const measureChrome = () =>
    queueMicrotask(() => {
      if (!anchor || !input || anchor.isDestroyed || input.isDestroyed || props.visible === false) return
      setChrome(anchor.height - input.height)
      setTextLines(input.editorView.measureForDimensions(input.width, dimensions().height)?.lineCount ?? 1)
    })
  // The home prompt (no session) takes the home.prompt_* heights, falling back to prompt.*.
  const rows = createMemo(() => {
    const space = offered()
    return TuiLayout.promptRows({
      min: (props.sessionID ? undefined : tuiConfig.home?.prompt_min_height) ?? tuiConfig.prompt?.min_height,
      max: (props.sessionID ? undefined : tuiConfig.home?.prompt_max_height) ?? tuiConfig.prompt?.max_height,
      terminalHeight: dimensions().height,
      space: space === undefined ? undefined : space - chrome(),
      keep: props.sessionID ? TuiLayout.Session.transcriptMinRows : 0,
    })
  })

  // The title of the session this prompt will start, a field above it on the home screen.
  const sessionTitle = createSessionTitle({
    enabled: () => !props.sessionID && tuiConfig.home?.session_title === true,
    text: () => (store.prompt.input ? submittedText() : ""),
    directory: newSessionDirectory,
    closed: sealed,
  })
  const [titleField, setTitleField] = createSignal<InputRenderable>()
  // Which of the two the keyboard goes back to after a dialog.
  const [writingTitle, setWritingTitle] = createSignal(false)
  // Rows the text wraps to, which the text area is as tall as within its bounds. The height it is drawn with says
  // less: on a screen too short for the title and the prompt it is already squeezed.
  const [textLines, setTextLines] = createSignal(1)
  const titleShown = createMemo(() => {
    if (props.sessionID || !tuiConfig.home?.session_title) return false
    const text = Math.min(Math.max(textLines(), rows().min), rows().max)
    return TuiLayout.sessionTitleFits({ space: offered(), prompt: chrome() + text })
  })

  createEffect(() => {
    if (!titleShown()) setWritingTitle(false)
  })

  function typingBuffer(): TypingBuffer {
    const text = input.plainText
    const offset = (cell: number) => input.getTextRange(0, cell).length
    const selection = input.getSelection()
    return {
      text,
      spans: input.extmarks.getAllForTypeId(promptPartTypeId).flatMap((mark) => {
        const index = store.extmarkToPartIndex.get(mark.id)
        const part = index === undefined ? undefined : store.prompt.parts[index]
        return part ? [{ start: offset(mark.start), end: offset(mark.end), text: part.type === "text" ? part.text : "" }] : []
      }).sort((a, b) => a.start - b.start),
      ...(selection ? { selection: { start: offset(selection.start), end: offset(selection.end) } } : {}),
    }
  }
  const typing = createComposerTyping({ observers: typingObservers, sessionID: () => props.sessionID, buffer: typingBuffer })
  const typingFocus = () => typing.focus(!!input && !input.isDestroyed && input.focused && renderer.terminalFocused !== false && !disabled() && props.visible !== false && dialog.stack.length === 0)
  renderer.on(CliRenderEvents.FOCUS, typingFocus)
  renderer.on(CliRenderEvents.BLUR, typingFocus)
  onCleanup(() => {
    renderer.off(CliRenderEvents.FOCUS, typingFocus)
    renderer.off(CliRenderEvents.BLUR, typingFocus)
    typing.dispose()
  })

  createEffect(
    on(
      () => props.sessionID,
      () => {
        setStore("placeholder", randomIndex(list().length))
      },
      { defer: true },
    ),
  )

  // A session that waits to try its failed step again is idle, but a Stop ends that wait and its turn.
  const stoppable = createMemo(() => status().type !== "idle" || status().paused?.source.client === "step_failed")
  const aborting = createMemo(() => !!props.sessionID && store.aborting === props.sessionID)
  let abortTimeout: ReturnType<typeof setTimeout> | undefined
  createEffect(() => {
    if (status().type !== "idle" || store.aborting !== props.sessionID) return
    clearTimeout(abortTimeout)
    setStore("aborting", undefined)
  })
  onCleanup(() => clearTimeout(abortTimeout))

  // Show "aborting" before the request leaves, so the key press is acknowledged on the next frame rather than
  // whenever the server confirms. The session status going idle clears it; a failure or a stuck turn reports itself.
  function abort() {
    const sessionID = props.sessionID
    if (!sessionID) return
    if (!stoppable()) {
      // Several Escapes read at once arrive here too, as alt+escape.
      if (leftRunning.visible()) return leftRunning.quiet() ? leftRunning.stop() : undefined
      toast.show({ message: "Session is not running", variant: "info", duration: 2000 })
      return
    }
    setStore({ interrupt: 0, aborting: sessionID })
    clearTimeout(abortTimeout)
    abortTimeout = setTimeout(() => {
      if (store.aborting !== sessionID) return
      setStore("aborting", undefined)
      toast.show({
        message: `Session still running ${ABORT_TIMEOUT_MS / 1000}s after abort; press again to retry`,
        variant: "warning",
      })
    }, ABORT_TIMEOUT_MS)
    void sdk.client.session.abort({ sessionID, requester: "tui" }, { throwOnError: true }).catch((error) => {
      if (store.aborting !== sessionID) return
      clearTimeout(abortTimeout)
      setStore("aborting", undefined)
      toast.show({ title: "Failed to abort session", message: errorMessage(error), variant: "error" })
    })
  }

  // A key is proven between two fences, so the first is asked for before the key that may need it: while paused, and
  // from the slash on, as `/pause` comes before any pause.
  const mayPause = createMemo(() => !!paused() || (!!props.sessionID && store.prompt.input.startsWith("/")))
  createEffect(on(mayPause, (active) => void admission.watchSubmitKeys(active)))
  const approvedRunning = createMemo(
    () => !!props.sessionID && sdk.approvedAction?.get(props.sessionID)?.phase === "running",
  )
  const [archiveRefusal, setArchiveRefusal] = createSignal<SessionArchive.Details>()
  const archived = createMemo(() => {
    const session = props.sessionID ? sync.session.get(props.sessionID) : undefined
    return archiveDetails(session) ?? (archiveRefusal()?.sessionID === props.sessionID ? archiveRefusal() : undefined)
  })
  // What the pause waits for while the current step drains, and how many tool calls it holds once it stopped.
  const pauseTools = createMemo(() => {
    const messages = sync.data.message[props.sessionID ?? ""] ?? []
    const tools = messages.flatMap((message) =>
      (sync.data.part[message.id] ?? []).flatMap((part) => (part.type === "tool" ? [part] : [])),
    )
    return {
      running: tools.findLast((part) => part.state.status === "running")?.tool,
      deferred: tools.filter((part) => part.state.status === "pending" && part.state.metadata?.deferred).length,
    }
  })

  // `by` is the key or click that ran it, only from where a person runs it directly: the slash command and the button.
  function pauseAction(action: "pause" | "unpause" | "discard", by?: SubmitKey) {
    const sessionID = props.sessionID
    if (!sessionID) return
    const body = { sessionID, source: { kind: "tui" as const } }
    const agent = action === "unpause" ? local.agent.current() : undefined
    const model = action === "unpause" ? local.model.current() : undefined
    const selection =
      agent && model ? { agent: agent.name, model: { ...model, variant: local.model.variant.submitted() } } : undefined
    const options = admission.pauseOptions(sessionID, action, by)
    const request =
      action === "pause"
        ? sdk.client.session.pause(body, options).then((result) => {
            if (!result.data.changed) toast.show({ message: "Session is already paused", variant: "info", duration: 2000 })
          })
        : action === "unpause"
          ? sdk.client.session.unpause({ ...body, selection }, options).then((result) => {
              // The notice an unpause leaves names them too, but a session that was not paused itself gets none.
              if (result.data.skipped)
                toast.show({
                  message: `${result.data.skipped} subagent${result.data.skipped === 1 ? "" : "s"} could not be released: /unpause once more`,
                  variant: "warning",
                })
              else if (!result.data.changed)
                toast.show({ message: "Session is not paused", variant: "info", duration: 2000 })
            })
          : sdk.client.session.discard(body, options).then((result) => {
              toast.show({
                message: `${result.data.discarded} deferred tool call${result.data.discarded === 1 ? "" : "s"} discarded`,
                variant: "info",
                duration: 3000,
              })
            })
    void request.catch((error) =>
      toast.show({ title: `Failed to ${action} session`, message: errorMessage(error), variant: "error" }),
    )
  }

  // The pick follows the session's own agent and model, whichever client changed them: a submission here, a prompt
  // from Portal, a delivery whose ticket rewrote its row under the same ID, or a Vibeterm model bump, which changes
  // only the session row. Opening a session takes the row, which opencode keeps current on every submission, and
  // falls back to the newest user message. After that, whichever of the two changes moves the pick; a re-render never
  // does. While a dialog is open the move waits. A pick made by hand stays through all of that until a prompt is sent on
  // it, also while a permission or question has taken this prompt away.
  const sessionPick = createMemo(() => {
    const model = props.sessionID ? sync.session.get(props.sessionID)?.model : undefined
    if (!model) return
    const agent = sync.session.get(props.sessionID!)?.agent
    // The row says "default" whether somebody picked Default or nobody picked a variant, so it names none.
    const variant = model.variant === "default" ? undefined : model.variant || undefined
    return { agent, model: { providerID: model.providerID, modelID: model.id, variant } }
  })
  // The newest message that chose what the session runs on, by the engine's rules (`choseProfile` and `wroteRow` in
  // session/prompt.ts). A machine's message carries a copy of what its sender saw, so it chose something only where that
  // differs from the message before it.
  const lastSelectionMessage = createMemo(() => {
    const messages = props.sessionID ? sync.data.message[props.sessionID] : undefined
    if (!messages) return
    // Behind the gap of messages that are not loaded, the one before is unknown.
    const gap = sync.data.hidden[props.sessionID!]
    const first = gap?.count ? gap.head : 0
    let newest: UserMessage | undefined
    let copy: UserMessage | undefined
    for (let index = messages.length - 1; index >= first; index--) {
      const message = messages[index]
      if (message.role !== "user" || !namesChoice(message)) continue
      if (copy && !sameStamp(copy, message)) return copy
      if (!isMachineInput(sync.data.part[message.id] ?? [])) return message
      newest ??= message
      copy = message
    }
    // Nobody chose in what is loaded, so the row decides; a session without one goes on as its newest message.
    return sessionPick() ? undefined : newest
  })
  function namesChoice(message: UserMessage) {
    // A prompt that named its agent, model or variant for its own turn only (promptOptions) is not the session's choice.
    if (hasProfile(message.promptOptions)) return false
    // Compaction and the continuation after it repeat the choice of the turn they interrupt; nobody makes it there.
    const parts = sync.data.part[message.id] ?? []
    if (parts.some((part) => part.type === "compaction") || AutomaticInput.continuesCompaction(parts)) return false
    // An OMO notice repeats what the session ran on some time ago, and a `!command` runs on no model.
    if (isDerivedInput(parts) || isShellInput(parts)) return false
    return parts.some((part) => part.type !== "text" || !part.ignored)
  }
  const messagePick = createMemo(() => {
    const msg = lastSelectionMessage()
    if (!msg) return
    return { id: msg.id, at: msg.time.created, agent: msg.agent, model: { ...msg.model, variant: msg.model.variant || undefined } }
  })
  createEffect(() => {
    const sessionID = props.sessionID
    const row = sessionPick()
    const message = messagePick()
    untrack(() => local.enter(sessionID))
    // A session that names no choice yet, such as an empty fork, has nothing to follow.
    if (!sessionID || (!row && !message) || !sync.ready || !local.model.ready) return
    const adopted = local.adopted(sessionID)
    const identity = (pick?: SessionPick) =>
      pick && [pick.agent, pick.model?.providerID, pick.model?.modelID, pick.model?.variant].join("\0")
    const byHand = local.byHand(adopted)
    const switched = !adopted.known
    const choice = identity(message)
    const keys = {
      // What is not loaded, as after another screen was open, is no change.
      row: identity(row) ?? adopted.row,
      message: message ? [message.id, choice].join("\0") : adopted.message,
    }
    const changed = switched || keys.row !== adopted.row || keys.message !== adopted.message
    // Back on the choice from before a pick made by hand, the change that pick kept out is due.
    const due = !changed && !byHand ? adopted.missed : undefined
    const loaded = adopted.loaded || sync.data.hidden[sessionID] !== undefined
    if (!changed && !due) {
      adopted.loaded = loaded
      return
    }
    if (!switched && dialog.stack.length > 0) return
    const moved = switched || keys.row !== adopted.row
    // Applying a revert leaves an older message as the newest; that is not a choice made now.
    const older = !moved && message !== undefined && adopted.at !== undefined && message.at < adopted.at
    // A prompt that chooses something else changes the row first. While the row stays, a message that repeats the last
    // one's choice is a copy, as compaction makes of a queued prompt. History that loads after the row is older than
    // the row: a model bump since then is on the row alone. But it can tell what the row cannot, that Default was picked
    // for the agent and model the row names, and it stands in for an agent or a model of the row that is gone.
    const atDefault = row && row.model.variant === undefined ? { ...row, model: { ...row.model, variant: "default" } } : undefined
    // Until the history was read once, the messages known are old ones or part of it, not choices made now.
    const late = !moved && !adopted.loaded
    const usable = row !== undefined && untrack(() => listed(row.agent) && local.model.valid(row.model))
    const repeats = !moved && row !== undefined && message !== undefined && (choice === adopted.choice ||
      (late && usable && (atDefault === undefined || choice !== identity(atDefault))))
    // A row that moved says nothing about Default either. A message that came with it does; without one, as for a prompt
    // sent from here whose message is still on its way, the pick on screen holds.
    const told = message !== undefined && keys.message !== adopted.message
    const own = atDefault && identity(atDefault) === (told ? choice : untrack(currentPick)) ? atDefault : row
    const next = due ?? (own && (moved || late) ? untrack(() => fromRow(own, switched || late ? message : undefined)) : message)
    Object.assign(adopted, {
      known: true,
      loaded,
      ...keys,
      at: message?.at ?? adopted.at,
      choice: repeats ? (adopted.choice ?? choice) : (choice ?? adopted.choice),
    })
    if (!next || (!due && (older || repeats))) return
    untrack(() => {
      // Also in a session that names its first choice only now.
      if (byHand && identity(next) !== currentPick()) {
        adopted.missed = next
        return
      }
      const stored = switched ? (row ?? message)?.model : undefined
      // Changes nothing, but says that the model is missing.
      if (stored && !local.model.valid(stored)) local.model.set({ providerID: stored.providerID, modelID: stored.modelID })
      follow(next)
      adopted.pick = local.chosen()
      adopted.missed = undefined
    })
  })

  // What a session's row gives the prompt. Opening the session, an agent or a model this TUI does not have comes from the
  // newest prompt instead. The two are settled apart, so that a missing agent does not move the session to another model
  // or account, nor keep it off the one it was moved to. An agent that is there but cannot be picked, a subagent or a
  // hidden one, is different: somebody ran one prompt on it, so its model is not for the agent on the prompt either.
  function fromRow(row: SessionPick, message?: SessionPick): SessionPick {
    const picks = [row, message].filter((pick) => pick && (listed(pick.agent) || !local.agent.names().includes(pick.agent ?? "")))
    return {
      agent: picks.map((pick) => pick?.agent).find(listed),
      model: picks.map((pick) => pick?.model).find((model) => model && local.model.valid(model)),
    }
  }

  function listed(name: string | undefined) {
    return local.agent.list().some((agent) => agent.name === name)
  }

  function follow(next: SessionPick) {
    // Only a primary agent, not a subagent, and never over a command line --agent. Without one the agent stays.
    if (next.agent && !listed(next.agent)) return
    if (next.agent && !args.agent) local.agent.set(next.agent)
    const model = next.model
    // The model that stays keeps its own variant.
    if (!model || !local.model.valid(model)) return
    local.model.set({ providerID: model.providerID, modelID: model.modelID })
    // Default was picked for the message's agent; a command line --agent that stayed can be pinned to a variant.
    const variant = model.variant === "default" && local.agent.current()?.name !== next.agent ? undefined : model.variant
    // A submission from here names the variant it was made with; remembering it again would rewrite model.json each turn.
    local.model.variant.set(variant, { remember: variant !== local.model.variant.submitted() })
  }

  function currentPick() {
    const model = local.model.current()
    return [local.agent.current()?.name, model?.providerID, model?.modelID, local.model.variant.submitted()].join("\0")
  }

  const promptCommands = createMemo(() =>
    [
      {
        title: "Clear prompt",
        name: "prompt.clear",
        category: "Prompt",
        hidden: true,
        run: () => {
          clearPrompt()
          dialog.clear()
        },
      },
      {
        title: "Name the new session",
        desc: "Go to the title field above the prompt",
        name: "session.rename",
        category: "Session",
        enabled: titleShown(),
        run: () => {
          dialog.clear()
          setWritingTitle(true)
        },
      },
      {
        title: "Generate the new session's title",
        desc: "From the prompt's text so far",
        name: "session.title.generate",
        category: "Session",
        enabled: titleShown() && sessionTitle.configured() !== undefined && !sessionTitle.empty(),
        run: () => {
          sessionTitle.generate()
          dialog.clear()
        },
      },
      {
        title: "Model for the new session's title",
        name: "session.title.model",
        category: "Session",
        enabled: titleShown() && sessionTitle.configured() !== undefined,
        run: () => dialog.replace(() => <DialogSessionTitleModel state={sessionTitle} />),
      },
      {
        title: "Submit prompt",
        name: "prompt.submit",
        category: "Prompt",
        hidden: true,
        run: async (ctx: CommandContext<Renderable, KeyEvent>) => {
          if (!input.focused) return
          // HTTP TUI events and plugins can dispatch the command without a keyboard gesture.
          const handled = await (ctx.event.name === "command" ? submit() : submitTyped())
          if (!handled) return

          dialog.clear()
        },
      },
      {
        title: "Remove editor context",
        name: "prompt.editor_context.clear",
        category: "Prompt",
        enabled: Boolean(editorContext()),
        run: () => {
          dismissEditorContext()
          dialog.clear()
        },
      },
      {
        title: "Paste",
        name: "prompt.paste",
        category: "Prompt",
        hidden: true,
        run: async (ctx: CommandContext<Renderable, KeyEvent>) => {
          ctx.event.preventDefault()
          ctx.event.stopPropagation()
          await whilePending(async () => {
            const content = await clipboard.read?.()
            if (content?.mime.startsWith("image/")) {
              await pasteAttachment({
                filename: "clipboard",
                mime: content.mime,
                content: content.data,
              })
              return
            }
            if (content?.mime === "text/plain") {
              await pasteInputText(content.data)
            }
          })
        },
      },
      {
        title: "Paste without a placeholder",
        name: "prompt.paste.raw",
        category: "Prompt",
        run: () =>
          whilePending(async () => {
            const content = await clipboard.read?.()
            if (content?.mime.startsWith("image/")) {
              await pasteAttachment({
                filename: "clipboard",
                mime: content.mime,
                content: content.data,
              })
              return
            }
            if (content?.mime === "text/plain") insertPastedText(normalizeLineEndings(content.data))
          }),
      },
      {
        title: "Interrupt session",
        name: "session.interrupt",
        category: "Session",
        hidden: true,
        enabled: stoppable() || leftRunning.visible(),
        run: () => {
          if (auto()?.visible) return
          if (!input.focused) return
          // TODO: this should be its own command
          if (store.mode === "shell") {
            setStore("mode", "normal")
            return
          }
          if (!props.sessionID) return
          if (!stoppable()) return leftRunning.press()

          setStore("interrupt", store.interrupt + 1)

          setTimeout(() => {
            setStore("interrupt", 0)
          }, 5000)

          if (store.interrupt >= 2) abort()
          dialog.clear()
        },
      },
      {
        title: "Abort session",
        name: "session.abort",
        category: "Session",
        slashName: "abort",
        enabled: Boolean(props.sessionID),
        run: () => {
          abort()
          dialog.clear()
        },
      },
      {
        title: "Pause after this step",
        name: "session.pause",
        category: "Session",
        slashName: "pause",
        enabled: Boolean(props.sessionID),
        run: (ctx: CommandContext<Renderable, KeyEvent>) => {
          pauseAction("pause", ctx.payload === SLASH_COMMAND ? admission.submitKey() : undefined)
          dialog.clear()
        },
      },
      {
        title: "Unpause session",
        name: "session.unpause",
        category: "Session",
        slashName: "unpause",
        enabled: Boolean(props.sessionID),
        run: (ctx: CommandContext<Renderable, KeyEvent>) => {
          pauseAction("unpause", ctx.payload === SLASH_COMMAND ? admission.submitKey() : undefined)
          dialog.clear()
        },
      },
      {
        title: "Discard deferred tool calls",
        name: "session.discard",
        category: "Session",
        slashName: "discard",
        enabled: Boolean(props.sessionID),
        run: (ctx: CommandContext<Renderable, KeyEvent>) => {
          pauseAction("discard", ctx.payload === SLASH_COMMAND ? admission.submitKey() : undefined)
          dialog.clear()
        },
      },
      {
        title: "Toggle auto-switch",
        name: "session.auto_switch.toggle",
        category: "Session",
        slashName: "auto-switch",
        enabled: Boolean(props.sessionID),
        run: () => {
          autoSwitchAction(autoSwitch.toggle)
          dialog.clear()
        },
      },
      {
        title: "Return to preferred model",
        name: "session.auto_switch.return",
        category: "Session",
        slashName: "auto-switch-return",
        enabled: Boolean(props.sessionID),
        run: () => {
          autoSwitchAction(autoSwitch.returnToPreferred)
          dialog.clear()
        },
      },
      {
        title: "Auto-switch: follow the default",
        name: "session.auto_switch.default",
        category: "Session",
        slashName: "auto-switch-default",
        enabled: Boolean(props.sessionID),
        run: () => {
          autoSwitchAction(autoSwitch.useDefault)
          dialog.clear()
        },
      },
      {
        title: "Toggle auto-return",
        name: "session.auto_return.toggle",
        category: "Session",
        slashName: "auto-return",
        enabled: Boolean(props.sessionID),
        run: () => {
          autoSwitchAction(autoSwitch.toggleAutoReturn)
          dialog.clear()
        },
      },
      {
        title: "Auto-return: follow the default",
        name: "session.auto_return.default",
        category: "Session",
        slashName: "auto-return-default",
        enabled: Boolean(props.sessionID),
        run: () => {
          autoSwitchAction(autoSwitch.useAutoReturnDefault)
          dialog.clear()
        },
      },
      {
        title: "Advanced options",
        desc: "This prompt's priority, auto-switch and auto-return, the session's own options and its next-turn override",
        name: "prompt.options",
        category: "Prompt",
        slashName: "prompt-options",
        run: openAdvancedOptions,
      },
      {
        title: "Cybersec preservation",
        desc: "Keep this session's Claude quota off the CVP accounts, or not",
        name: "session.cybersec",
        category: "Session",
        slashName: "cybersec",
        enabled: Boolean(props.sessionID),
        run: () => {
          const sessionID = props.sessionID
          if (sessionID) dialog.replace(() => <DialogCybersecSession sessionID={sessionID} />)
        },
      },
      {
        title: "Open editor",
        category: "Session",
        name: "prompt.editor",
        slashName: "editor",
        run: () => whilePending(async () => {
          dialog.clear()

          // replace summarized text parts with the actual text
          const value = expandPastedTextPlaceholders(store.prompt.input, store.prompt.parts)
          const nonTextParts = store.prompt.parts.filter((p) => p.type !== "text")

          const content = await openEditor({
            renderer,
            value,
            cwd:
              (project.instance.path().worktree === "/" ? undefined : project.instance.path().worktree) ||
              project.instance.directory() ||
              paths.cwd,
          })
          if (!content) return
          const normalized = normalizePromptContent(content)

          input.setText(normalized)

          // The edit can have moved a file's or an agent's label, or removed it and the part with it.
          const updatedNonTextParts = placeParts(nonTextParts, normalized)

          setStore("prompt", {
            input: normalized,
            // keep only the non-text parts because the text parts were
            // already expanded inline
            parts: updatedNonTextParts,
          })
          restoreExtmarksFromParts(updatedNonTextParts)
          input.cursorOffset = promptOffsetWidth(normalized)
        }),
      },
      {
        title: "Skills",
        name: "prompt.skills",
        category: "Prompt",
        slashName: "skills",
        run: () => {
          dialog.replace(() => (
            <DialogSkill
              onSelect={(skill) => {
                input.setText(`/${skill} `)
                setStore("prompt", {
                  input: `/${skill} `,
                  parts: [],
                })
                input.gotoBufferEnd()
              }}
            />
          ))
        },
      },
      {
        title: "Warp",
        desc: "Change the workspace for the session",
        name: "workspace.set",
        category: "Session",
        enabled: Flag.OPENCODE_EXPERIMENTAL_WORKSPACES,
        slashName: "warp",
        run: () => {
          workspace.open()
        },
      },
      {
        title: "Move session",
        desc: "Move to another project dir",
        name: "session.move",
        category: "Session",
        slashName: "move",
        run: () => {
          move.open()
        },
      },
    ].map((entry) => ({
      namespace: "palette",
      ...entry,
    })),
  )

  useBindings(() => ({
    enabled: !sealed() && !recordingSubmit(),
    commands: promptCommands(),
  }))

  useBindings(() => ({
    mode: OPENCODE_BASE_MODE,
    bindings: tuiConfig.keybinds.gather("prompt.palette", [
      "prompt.submit",
      "prompt.editor",
      "prompt.editor_context.clear",
      "prompt.stash",
      "prompt.stash.pop",
      "prompt.stash.list",
      "prompt.skills",
      "session.interrupt",
      "session.pause",
      "workspace.set",
      "session.move",
      // The session's screen has its own command of this name for a session that exists.
      ...(props.sessionID ? [] : ["session.rename"]),
    ]),
  }))

  // Tab and shift+tab edit the prompt only where it has list or indent work for them; anywhere
  // else the command declines and the key falls through to agent cycling (agent_cycle).
  const indentLines = (outdent: boolean) =>
    store.mode === "normal" && !auto()?.visible && typing.capture(() => input.indentLines(outdent))
  useBindings(() => ({
    target: inputTarget,
    enabled: inputTarget() !== undefined && !disabled() && (tuiConfig.prompt?.lists ?? true),
    commands: [
      { name: "prompt.indent", title: "Indent list item or selected lines", category: "Prompt", hidden: true, run: () => indentLines(false) },
      { name: "prompt.outdent", title: "Unindent line or selected lines", category: "Prompt", hidden: true, run: () => indentLines(true) },
    ],
    bindings: tuiConfig.keybinds.gather("prompt.lists", ["prompt.indent", "prompt.outdent"]),
  }))

  // Only while there is something to stop, so a key shared with the input (ctrl+k deletes to line end) keeps working when idle.
  useBindings(() => ({
    mode: OPENCODE_BASE_MODE,
    enabled: stoppable(),
    priority: 1,
    bindings: tuiConfig.keybinds.get("session.abort"),
  }))

  // Reads every property the prompt holds, which is what a solid store
  // subscribes on - but WITHOUT serializing them. This computation reruns on
  // each keystroke, and a single pasted part can be megabytes, so
  // `JSON.stringify` escaped and copied the whole prompt per character typed.
  // The dependency set is identical because both traverse the same properties;
  // touching a megabyte string is one read rather than a megabyte of escaping.
  function trackPrompt(value: unknown): void {
    if (Array.isArray(value)) {
      for (const item of value) trackPrompt(item)
      return
    }
    if (typeof value === "object" && value !== null) {
      for (const key of Object.keys(value)) trackPrompt((value as Record<string, unknown>)[key])
    }
  }
  // A snapshot read inside the admission effect must see the revision of the
  // draft it just restored, even before the pending computations flush.
  const handoffRevision = createMemo<number>((previous) => {
    trackPrompt(store.prompt)
    store.mode
    sessionTitle.title()
    sessionTitle.chosen()
    return previous + 1
  }, 0)
  // The edit buffer counts its caret in terminal cells, so a wide glyph or a tab
  // is several offsets. Plugins hold `input` as a string, so the caret crosses
  // this boundary as the UTF-16 length of the text before it, and comes back as
  // the last cell whose preceding text is no longer than that.
  let caretRead: { revision: number; cells: string; caret: TuiComposerCaret } | undefined
  function readCaret(): TuiComposerCaret {
    if (!input || input.isDestroyed) return { offset: 0 }
    const selection = input.getSelection()
    const cells = JSON.stringify([input.cursorOffset, selection])
    const revision = untrack(handoffRevision)
    if (caretRead?.revision === revision && caretRead.cells === cells) return caretRead.caret
    const offset = (cell: number) => input.getTextRange(0, cell).length
    const caret = {
      offset: offset(input.cursorOffset),
      ...(selection ? { selection: { start: offset(selection.start), end: offset(selection.end) } } : {}),
    }
    caretRead = { revision, cells, caret }
    return caret
  }
  function placeCaret(caret: TuiComposerCaret) {
    if (!input || input.isDestroyed) return
    const cell = (offset: number) => input.cellAt(offset)
    input.cursorOffset = cell(caret.offset)
    if (caret.selection) input.setSelection(cell(caret.selection.start), cell(caret.selection.end))
  }
  // The choices belong to the prompt being written for this session, not to the next one shown.
  createEffect(on(() => props.sessionID, () => setPromptOptions({}), { defer: true }))
  const ref: PromptRef = {
    get handoff() {
      const loaded = !!input && !input.isDestroyed && sync.ready && local.model.ready
        && !workspace.creating() && !move.creating()
      return {
        revision: untrack(handoffRevision),
        visible: props.visible !== false,
        disabled: disabled(),
        ready: loaded && !auto()?.visible,
        popup: loaded && !!auto()?.visible,
        busy:
          composerSeal?.busy() === true ||
          submitting ||
          !!auto()?.visible ||
          workspace.creating() ||
          move.creating() ||
          admission.entries().some((entry) => entry.state !== "readback-exhausted") ||
          startupNotice()?.type === "queued",
        submit(expected: ExpectedPrompt, typed = false) {
          if (startupUnconfirmed()) return false
          auto()?.close()
          // A person's Enter handed over runs a command as if picked in the popup, once the server's commands are known,
          // and a name nothing has is not sent to the model: the same as for an Enter pressed while OpenCode loaded.
          if (typed && store.mode === "normal" && expected.input.startsWith("/")) {
            checkedCommand = { edits: edits() }
            return queueMountedEnter(startupSelection())
          }
          void submit({ expected, skipDuplicateGuard: true })
        },
        acceptsTitle: !props.sessionID && tuiConfig.home?.session_title === true,
        // A composer's preset fills the visible control, where later edits keep it and the person can change it.
        presetPromptOptions(take: TakePromptOptions) {
          const preset = take()
          if (preset) setPromptOptions(readPromptOptions(preset))
        },
        caret: readCaret,
        place: placeCaret,
      }
    },
    get focused() {
      return input.focused
    },
    get current() {
      const options = promptOptions()
      return {
        ...store.prompt,
        input: input.plainText,
        mode: store.mode,
        draftID: typing.draftID,
        ...(Object.keys(options).length > 0 && { promptOptions: options }),
        ...(!props.sessionID && sessionTitle.draft()),
      }
    },
    focus() {
      input.focus()
    },
    holdSelection() {
      return input?.holdSelection(() => input, () => untrack(handoffRevision))
    },
    blur() {
      input.blur()
    },
    set(prompt, options) {
      whileOpen(() => {
        typing.replace(prompt.draftID, prompt.draftID === typing.draftID ? undefined : "replaced")
        input.setText(prompt.input)
        const { promptOptions, title, titleModel, ...info } = prompt
        sessionTitle.restore({ title, titleModel })
        setStore("prompt", info)
        if (prompt.mode !== undefined) setStore("mode", prompt.mode)
        if (promptOptions !== undefined) setPromptOptions(readPromptOptions(promptOptions))
        restoreExtmarksFromParts(prompt.parts)
        input.gotoBufferEnd()
        putBack = options?.holdEnter && input.plainText ? { by: options.holdEnter, text: input.plainText } : undefined
      })
    },
    reset() {
      whileOpen(() => {
        typing.replace(undefined, "cleared")
        input.clear()
        input.extmarks.clear()
        setStore("prompt", {
          input: "",
          parts: [],
        })
        setStore("extmarkToPartIndex", new Map())
        setPromptOptions({})
        sessionTitle.clear()
      })
    },
    submit(startup) {
      whileOpen(() => {
        if (startup) auto()?.close()
        void submit(startup && {
          expected: { input: startup.input, parts: 0 },
          initialSessionTitle: startup.title,
          // A new session holds nothing to repeat. In an existing one the same command may have been run before.
          skipDuplicateGuard: !props.sessionID,
        })
      })
    },
  }

  onMount(() => queueMicrotask(settleUndo))

  onCleanup(() => {
    if (store.prompt.input) {
      stashed = { prompt: { ...unwrap(store.prompt), draftID: typing.draftID }, cursor: input.cursorOffset, startup: stashStartup() }
    }
    setInputTarget(undefined)
    props.ref?.(undefined)
  })

  createEffect(() => {
    if (!input || input.isDestroyed) return
    const field = writingTitle() ? titleField() : undefined
    if (props.visible === false || props.focusSuspended || dialog.stack.length > 0 || disabled()) {
      if (input.focused) input.blur()
      if (field?.focused) field.blur()
      typingFocus()
      return
    }
    if (field) {
      if (!field.focused) field.focus()
      typingFocus()
      return
    }

    // Slot/plugin updates can remount the background prompt while a dialog is open.
    // Keep focus with the dialog and let the prompt reclaim it after the dialog closes.
    if (!input.focused) input.focus()
    typingFocus()
  })

  createEffect(() => {
    if (!input || input.isDestroyed) return
    input.traits = {
      ...input.traits,
      ...computePromptTraits({
        mode: store.mode,
        autocompleteVisible: !!auto()?.visible,
      }),
    }
  })

  // Edits are recorded once the change that caused them has finished, so that text, parts and caret
  // that are updated one after another are seen together. The text and parts the prompt sets
  // itself while mounting, and on undo and redo, are not edits.
  let undoApplying = true
  let undoObserveQueued = false
  undoDepth = tuiConfig.prompt?.undo_depth ?? PromptUndoDepthDefault

  function undoState(): PromptUndoState {
    return {
      input: store.prompt.input,
      parts: copyPromptParts(unwrap(store.prompt.parts)),
      mode: store.mode,
      cursor: input.cursorOffset,
    }
  }

  function observeUndo() {
    if (undoObserveQueued) return
    undoObserveQueued = true
    queueMicrotask(() => {
      undoObserveQueued = false
      if (undoApplying || !input || input.isDestroyed) return
      promptUndo.observe(undoState())
    })
  }

  function settleUndo() {
    undoApplying = false
    if (!input || input.isDestroyed) return
    promptUndo.sync(undoState())
  }

  function stepUndo(direction: "undo" | "redo") {
    typing.capture(() => applyUndo(direction))
  }

  function applyUndo(direction: "undo" | "redo") {
    if (!input || input.isDestroyed) return
    if (!undoApplying) promptUndo.observe(undoState())
    const current = undoState()
    const target = direction === "undo" ? promptUndo.undo(current) : promptUndo.redo(current)
    if (!target) return
    undoApplying = true
    input.setText(target.input)
    setStore("prompt", { input: target.input, parts: copyPromptParts(target.parts) })
    setStore("mode", target.mode)
    restoreExtmarksFromParts(store.prompt.parts)
    input.cursorOffset = target.cursor
    queueMicrotask(settleUndo)
  }

  function restoreExtmarksFromParts(parts: PromptInfo["parts"]) {
    input.extmarks.clear()
    setStore("extmarkToPartIndex", new Map())

    parts.forEach((part, partIndex) => {
      let start = 0
      let end = 0
      let virtualText = ""
      let styleId: number | undefined

      if (part.type === "file" && part.source?.text) {
        start = part.source.text.start
        end = part.source.text.end
        virtualText = part.source.text.value
        styleId = fileStyleId
      } else if (part.type === "agent" && part.source) {
        start = part.source.start
        end = part.source.end
        virtualText = part.source.value
        styleId = agentStyleId
      } else if (part.type === "text" && part.source?.text) {
        start = part.source.text.start
        end = part.source.text.end
        virtualText = part.source.text.value
        styleId = pasteStyleId
      }

      if (virtualText) {
        const extmarkId = input.extmarks.create({
          start,
          end,
          virtual: true,
          styleId,
          typeId: promptPartTypeId,
        })
        setStore("extmarkToPartIndex", (map: Map<number, number>) => {
          const newMap = new Map(map)
          newMap.set(extmarkId, partIndex)
          return newMap
        })
      }
    })
  }

  function syncExtmarksWithPromptParts() {
    const allExtmarks = input.extmarks.getAllForTypeId(promptPartTypeId)
    setStore(
      produce((draft) => {
        const newMap = new Map<number, number>()
        const newParts: typeof draft.prompt.parts = []
        let orderChanged = false

        for (const extmark of allExtmarks) {
          const partIndex = draft.extmarkToPartIndex.get(extmark.id)
          if (partIndex !== undefined) {
            const part = draft.prompt.parts[partIndex]
            if (part) {
              if (part.type === "agent" && part.source) {
                part.source.start = extmark.start
                part.source.end = extmark.end
              } else if (part.type === "file" && part.source?.text) {
                part.source.text.start = extmark.start
                part.source.text.end = extmark.end
              } else if (part.type === "text" && part.source?.text) {
                part.source.text.start = extmark.start
                part.source.text.end = extmark.end
              }
              newMap.set(extmark.id, newParts.length)
              if (partIndex !== newParts.length) orderChanged = true
              newParts.push(part)
            }
          }
        }

        draft.extmarkToPartIndex = newMap
        // A delayed content event can be the editor acknowledging a replacement we already recorded.
        if (orderChanged || newParts.length !== draft.prompt.parts.length) draft.prompt.parts = newParts
      }),
    )
  }

  // A delivery is its sender's to retry or report, so it gets no notice here and is never given back.
  const admissions = createMemo(() =>
    props.sessionID ? admission.entries(props.sessionID).filter((entry) => !entry.delivery) : [],
  )
  const unconfirmed = createMemo(() => admissions().filter((entry) => entry.state === "unknown"))
  const [unsent, setUnsent] = createSignal<string>()
  const admissionBusy = createMemo(() => admissions().find((entry) => entry.state === "checking" || entry.state === "confirmed" || entry.slow))
  const admissionShown = createMemo(() => Boolean(unconfirmed()[0] || admissionBusy() || unsent()))
  // Shown on its own in the status row, or after the running turn's "esc interrupt", separated like the
  // footer's other items.
  const admissionNotice = () => (
    <Switch>
      <Match when={unconfirmed()[0]}>
        {(entry) => (
          <box flexDirection="row" gap={TuiLayout.Prompt.statusGap}>
            <StatusMessage
              title="Prompt delivery"
              text={
                entry().stored
                  ? `This message is already in the session: ${entry().error ?? "no response"}`
                  : `Prompt may not have been received: ${entry().error ?? "no response"}`
              }
              fg={theme.warning}
            />
            <Show when={entry().stored} fallback={<StatusButton label="Resend" onPress={resendUnconfirmed} />}>
              <StatusButton label="Restore text" onPress={restoreUnconfirmed} />
            </Show>
          </box>
        )}
      </Match>
      <Match when={admissionBusy()}>
        {(entry) => (
          <box flexDirection="row" gap={1}>
            <Spinner color={theme.accent} />
            <StatusMessage
              title="Prompt delivery"
              text={
                entry().state === "confirmed"
                  ? "Prompt accepted · syncing transcript"
                  : entry().state === "checking"
                    ? "Checking whether the prompt was received"
                    : "Submitting prompt"
              }
              fg={theme.accent}
            />
          </box>
        )}
      </Match>
      <Match when={unsent()}>
        {(notice) => <StatusMessage title="Prompt delivery" text={notice()} fg={theme.error} />}
      </Match>
    </Switch>
  )

  const isServerCommand = (text: string) =>
    text.startsWith("/") && sync.data.command.some((x) => x.name === text.split("\n")[0].split(" ")[0].slice(1))

  // A draft the server turned down comes back to the composer, in its own mode when the composer is empty. Text typed
  // there since stays, with the caret on the same character it was on, and Enter then sends both as a message.
  function giveBack(draft: PromptInfo, place: FailedPromptPlace = "above"): keyof typeof givenBack {
    // Not sent after all, so a pick made by hand holds again, unless a change was followed since.
    local.unsend(draft.draftID)
    if (!input.plainText && store.prompt.parts.length === 0) {
      typing.replace(draft.draftID)
      input.setText(draft.input)
      setStore("prompt", { input: draft.input, parts: draft.parts })
      setStore("mode", draft.mode ?? "normal")
      restoreExtmarksFromParts(draft.parts)
      input.gotoBufferEnd()
      return "restored"
    }
    syncExtmarksWithPromptParts()
    const merged = mergeFailedPrompt(draft, { ...store.prompt, input: input.plainText, mode: store.mode }, place, isServerCommand)
    if (!merged) return "present"
    const newerText = input.plainText
    const caret = readCaret()
    const held = heldStartup()
    typing.replace(undefined, "merged_rejected_draft")
    input.setText(merged.prompt.input)
    if (held) holdStartup({ ...held, shown: held.shown === newerText ? merged.prompt.input : held.shown })
    setStore("prompt", { input: merged.prompt.input, parts: merged.prompt.parts })
    setStore("mode", "normal")
    restoreExtmarksFromParts(merged.prompt.parts)
    placeCaret({
      offset: merged.caret(caret.offset),
      ...(caret.selection
        ? { selection: { start: merged.caret(caret.selection.start), end: merged.caret(caret.selection.end) } }
        : {}),
    })
    return place === "above" ? "merged" : "below"
  }

  // Several drafts at once come back in the order they were sent. A command or shell line goes below what the person
  // typed: above it, Enter would run it with that text as part of it.
  function giveBackAll(drafts: readonly { created: number; runs: boolean; give(place: FailedPromptPlace): void }[]) {
    const sent = drafts.toSorted((a, b) => a.created - b.created)
    if (!input.plainText && store.prompt.parts.length === 0) return sent.forEach((draft) => draft.give("below"))
    sent.filter((draft) => !draft.runs).toReversed().forEach((draft) => draft.give("above"))
    sent.filter((draft) => draft.runs).forEach((draft) => draft.give("below"))
  }

  // The toast and the note below the prompt go away; the chat keeps the reason.
  function keepRefusal(sent: Pick<SentKind, "messageID" | "sessionID" | "created" | "profile">, answer: ServerAnswer | undefined, returned: Refusal["returned"]) {
    if (answer) admission.refuse({ ...answer, messageID: sent.messageID, sessionID: sent.sessionID, created: sent.created, returned, ...(sent.profile && { profile: sent.profile }) })
  }

  // The engine refused the prompt because this copy is not the session's execution home. Only a person who typed it
  // is told where the session runs and how to move it here; anything else gets the engine's own message.
  // Plugins hear of a typed refusal only once its draft is back, so the composer they see already holds it.
  function refuseDivergence(refusal: ExecutionHomeDivergence, draft: PromptInfo, sent: SentKind, answer: ServerAnswer | undefined, place: FailedPromptPlace) {
    const restored = giveBack(draft, place)
    keepRefusal(sent, answer, restored)
    const where = givenBack[restored]
    const notice = sent.typed ? divergenceNotice(refusal, where) : `Not sent (${refusal.message}) - ${where}`
    setUnsent(notice)
    toast.show({ title: "Failed to send prompt", message: notice, variant: "error" })
    if (!sent.typed || !executionHomeRefusals.observed || input.isDestroyed || promptRef.current !== ref) return
    executionHomeRefusals.emit({
      refusal: structuredClone(refusal),
      messageID: sent.messageID,
      kind: sent.kind,
      parts: structuredClone(sent.parts),
      draft: structuredClone(draft),
      restored: restored === "below" ? "merged" : restored,
    })
  }

  function showArchived(details: SessionArchive.Details, send: () => void, refresh = false) {
    const [previous, setPrevious] = createSignal(archiveRecord(sync.session.get(details.sessionID))?.unarchived)
    if (refresh) void sdk.client.session.get({ sessionID: details.sessionID }).then((result) => {
      if (result.data) setPrevious(archiveRecord(result.data)?.unarchived)
    }).catch((error: unknown) => toast.show({ title: "Archive history unavailable", message: errorMessage(error), variant: "error" }))
    setArchiveRefusal(details)
    dialog.replace(() => <DialogSessionArchived archive={details} unarchived={previous()} onUnarchive={() => {
      setArchiveRefusal(undefined)
      send()
    }} />)
  }

  /** False, with the reason said, when an observer could not make it durable; the composer takes no keys meanwhile. */
  async function recordDispatch(sent: Pick<SentKind, "messageID" | "sessionID" | "kind">, draft: PromptInfo) {
    if (!typingObservers.gatesDispatch) return true
    const { messageID, sessionID, kind } = sent
    setRecordingSubmit(true)
    try {
      await typingObservers.beforeDispatch({
        draftID: draft.draftID ?? typing.draftID, sessionID, messageID, kind, timeMs: Date.now(), draft: Object.freeze(structuredClone(draft)),
      })
      return true
    } catch {
      toast.show({ message: "Could not record draft submission. It was not sent; your draft is unchanged.", variant: "error" })
      return false
    } finally {
      setRecordingSubmit(false)
    }
  }

  function recoverArchived(
    details: SessionArchive.Details,
    draft: PromptInfo,
    sent: Pick<SentKind, "messageID" | "sessionID" | "kind">,
    send: () => void,
    place: FailedPromptPlace,
  ) {
    const newer = structuredClone(unwrap({ ...store.prompt, input: input.plainText, mode: store.mode, draftID: typing.draftID }))
    const held = heldStartup()
    giveBack(draft, place)
    const restored = JSON.stringify({ input: input.plainText, parts: unwrap(store.prompt.parts) })
    showArchived(details, async () => {
      if (!(await recordDispatch(sent, draft))) return
      if (input.isDestroyed) return send()
      if (JSON.stringify({ input: input.plainText, parts: unwrap(store.prompt.parts) }) === restored) {
        typing.replace(newer.draftID)
        input.setText(newer.input)
        if (held) holdStartup(held)
        setStore("prompt", { input: newer.input, parts: newer.parts })
        setStore("mode", newer.mode)
        restoreExtmarksFromParts(newer.parts)
        input.gotoBufferEnd()
      }
      send()
    }, true)
  }

  // The failure goes to the prompt that shows the session by then, which need not be this one.
  function sendRun(send: (unarchive: boolean) => Promise<{ error?: unknown; response?: Response }>, unarchive: boolean, run: Omit<FailedRun, "error" | "status" | "unarchive">) {
    const fail = (error: unknown, status?: number) =>
      admission.failRun({ ...run, error, status, unarchive: () => sendRun(send, true, run) })
    void send(unarchive).then((result) => {
      if (result.error) fail(result.error, result.response?.status)
    }, fail)
  }

  function runFailed(run: FailedRun, place: FailedPromptPlace) {
    const answer = serverAnswer(run.error, run.status)
    const archive = answer && archiveError(run.error)
    if (archive) return recoverArchived(archive, run.draft, run, run.unarchive, place)
    const divergence = answer && executionHomeDivergence(run.error)
    if (divergence) return refuseDivergence(divergence, run.draft, run, answer, place)
    // The answer comes when the run is over, and no lookup follows it. So unless the server refused it beforehand it may
    // have run, and the text comes back without a word that it did not.
    if (!answer?.refused) {
      const notice = `It isn't known whether this was sent (${errorMessage(run.error)}) - ${givenBack[giveBack(run.draft, place)]}`
      setUnsent(notice)
      toast.show({ title: "Outcome unknown", message: notice, variant: "warning" })
      return
    }
    const returned = giveBack(run.draft, place)
    keepRefusal(run, answer, returned)
    const notice = `Not sent (${errorMessage(run.error)}) - ${givenBack[returned]}`
    setUnsent(notice)
    toast.show({ title: "Failed to send prompt", message: notice, variant: "error" })
  }

  // The guard gets a frozen copy; a throw, or an answer that is not a verdict (such as a Promise), is "unavailable".
  function askAdmissionGuard(step: "check" | "claim", request: TuiComposerAdmissionRequest): TuiComposerAdmissionVerdict & { threw?: true } {
    const guard = admissionGuard.current
    if (!guard) return { status: "allow" }
    const frozen = Object.freeze({ ...structuredClone(request), parts: Object.freeze(structuredClone(request.parts).map((part) => Object.freeze(part))) })
    try {
      const verdict: unknown = guard[step](frozen)
      if (verdict && typeof verdict === "object" && "status" in verdict && (verdict.status === "allow" || verdict.status === "duplicate" || verdict.status === "unavailable"))
        return verdict as TuiComposerAdmissionVerdict
      return { status: "unavailable", detail: "the duplicate check gave no answer" }
    } catch (error) {
      return { status: "unavailable", detail: errorMessage(error), threw: true }
    }
  }

  function releaseAdmission(event: TuiComposerAdmissionRelease) {
    try {
      admissionGuard.current?.release(event)
    } catch (error) {
      toast.show({ title: "Duplicate check", message: `Could not release the claim on an unsent prompt: ${errorMessage(error)}`, variant: "error" })
    }
  }

  // Nothing was recorded or sent. Only "duplicate" on a first attempt offers the one "Send anyway" retry.
  function refuseAdmission(verdict: Exclude<TuiComposerAdmissionVerdict, { status: "allow" }>, retryWith: PromptSubmission, again: boolean) {
    const unchanged = "Prompt was not sent; your draft is unchanged."
    if (verdict.status === "unavailable") {
      toast.show({ title: "Could not check for a duplicate", message: `${verdict.detail ? `${verdict.detail}. ` : ""}${unchanged}`, variant: "error" })
      return false
    }
    if (again) {
      toast.show({ title: "Still a duplicate", message: `${verdict.detail ? `${verdict.detail}. ` : ""}${unchanged}`, variant: "error" })
      return false
    }
    return showDuplicate(verdict.detail, retryWith)
  }

  function showDuplicate(detail: string | undefined, retryWith: PromptSubmission) {
    const expected = { input: store.prompt.input, parts: store.prompt.parts.length }
    let chosen = false
    dialog.replace(() => (
      <DialogConfirm
        title="Send this prompt again?"
        message={detail ?? "This exact prompt was already sent to this session."}
        confirmLabel="send anyway"
        initial="cancel"
        onConfirm={() => {
          if (chosen || !input || input.isDestroyed) return
          chosen = true
          // After the dialog closes, so the retry runs against the composer and not the dialog.
          queueMicrotask(() => void submit({ ...retryWith, expected }))
        }}
      />
    ))
    return false
  }

  function resendUnconfirmed() {
    unconfirmed().forEach((entry) => void admission.resend(entry.messageID))
  }

  function restoreUnconfirmed() {
    giveBackAll(unconfirmed().map((entry) => ({
      created: entry.time.created,
      runs: false,
      give(place) {
        const received = entry.stored ? "Message is already in the session" : "Prompt may already have been received"
        const draft = admission.release(entry.messageID)
        if (draft) setUnsent(`${received} - ${givenBack[giveBack(draft, place)]}`)
      },
    })))
  }

  const stashCommands = createMemo(() =>
    [
      {
        title: "Resend unconfirmed prompt",
        name: "prompt.unconfirmed.resend",
        category: "Prompt",
        enabled: unconfirmed().some((entry) => !entry.stored),
        run: () => {
          resendUnconfirmed()
          dialog.clear()
        },
      },
      {
        title: "Restore unconfirmed prompt",
        name: "prompt.unconfirmed.restore",
        category: "Prompt",
        enabled: unconfirmed().length > 0,
        run: () => {
          restoreUnconfirmed()
          dialog.clear()
        },
      },
      {
        title: "Stash prompt",
        name: "prompt.stash",
        category: "Prompt",
        enabled: !!store.prompt.input,
        run: () => {
          if (!store.prompt.input) return
          stash.push({
            draftID: typing.draftID,
            input: store.prompt.input,
            parts: store.prompt.parts,
          })
          typing.replace()
          input.extmarks.clear()
          input.clear()
          setStore("prompt", { input: "", parts: [] })
          setStore("extmarkToPartIndex", new Map())
          dialog.clear()
        },
      },
      {
        title: "Stash pop",
        name: "prompt.stash.pop",
        category: "Prompt",
        enabled: stash.list().length > 0,
        run: () => {
          const entry = stash.pop()
          if (entry) {
            typing.replace(entry.draftID, store.prompt.input ? "stash_pop_replaced" : undefined)
            input.setText(entry.input)
            setStore("prompt", { input: entry.input, parts: entry.parts })
            restoreExtmarksFromParts(entry.parts)
            input.gotoBufferEnd()
          }
          dialog.clear()
        },
      },
      {
        title: "Stash list",
        name: "prompt.stash.list",
        category: "Prompt",
        enabled: stash.list().length > 0,
        run: () => {
          dialog.replace(() => (
            <DialogStash
              onSelect={(entry) => {
                typing.replace(entry.draftID, store.prompt.input ? "stash_restore_replaced" : undefined)
                input.setText(entry.input)
                setStore("prompt", { input: entry.input, parts: entry.parts })
                restoreExtmarksFromParts(entry.parts)
                input.gotoBufferEnd()
              }}
            />
          ))
        },
      },
    ].map((entry) => ({
      namespace: "palette",
      ...entry,
    })),
  )

  useBindings(() => ({
    enabled: !sealed() && !recordingSubmit(),
    commands: stashCommands(),
  }))

  // Every layer that targets the textarea adds a "destroyed" listener to it, and past 10 Node prints
  // MaxListenersExceededWarning over the composer. Bindings that share a condition therefore share a layer.
  useBindings(() => {
    return {
      target: inputTarget,
      enabled: inputTarget() !== undefined && !disabled(),
      // Replaces the textarea's own undo and redo, which know nothing of the prompt's attachments and
      // pasted text, and lose everything on submit.
      commands: [
        {
          name: "input.delete.to.line.start",
          title: "Delete to line start",
          category: "Prompt",
          run: () => typing.capture(() => discardLine(input, tuiConfig.input?.line_discard)),
        },
        {
          name: "input.undo",
          title: "Undo in prompt",
          category: "Prompt",
          run: () => {
            const reopen = lastPaste?.input === store.prompt.input ? lastPaste.origin : undefined
            lastPaste = undefined
            stepUndo("undo")
            if (reopen) queueMicrotask(() => openPasteDialog(reopen))
          },
        },
        { name: "input.redo", title: "Redo in prompt", category: "Prompt", run: () => stepUndo("redo") },
      ],
      bindings: [
        ...tuiConfig.keybinds.get("prompt.paste"),
        ...tuiConfig.keybinds.get("prompt.paste.raw"),
        // Only while the prompt has focus: the model dialog binds the same key to cybersec preservation.
        ...tuiConfig.keybinds.gather("prompt.options", ["prompt.options"]),
      ],
    }
  })

  useBindings(() => {
    return {
      target: inputTarget,
      enabled: inputTarget() !== undefined && !disabled() && store.prompt.input !== "",
      bindings: tuiConfig.keybinds.get("prompt.clear"),
    }
  })

  useBindings(() => {
    return {
      target: inputTarget,
      enabled: (() => {
        cursorVersion()
        return (
          inputTarget() !== undefined &&
          !disabled() &&
          store.mode === "normal" &&
          !auto()?.visible &&
          input?.visualCursor.offset === 0
        )
      })(),
      bindings: [
        {
          key: "!",
          desc: "Shell mode",
          group: "Prompt",
          cmd: () => {
            setStore("placeholder", randomIndex(shell().length))
            setStore("mode", "shell")
          },
        },
      ],
    }
  })

  useBindings(() => {
    return {
      target: inputTarget,
      enabled: inputTarget() !== undefined && store.mode === "shell",
      bindings: [{ key: "escape", desc: "Exit shell mode", group: "Prompt", cmd: () => setStore("mode", "normal") }],
    }
  })

  useBindings(() => {
    return {
      target: inputTarget,
      enabled: (() => {
        cursorVersion()
        return inputTarget() !== undefined && store.mode === "shell" && input?.visualCursor.offset === 0
      })(),
      bindings: [{ key: "backspace", desc: "Exit shell mode", group: "Prompt", cmd: () => setStore("mode", "normal") }],
    }
  })

  useBindings(() => {
    return {
      target: inputTarget,
      enabled: (() => {
        cursorVersion()
        return inputTarget() !== undefined && !disabled() && !auto()?.visible && input !== undefined
      })(),
      commands: [
        {
          name: "prompt.history.previous",
          title: "Previous prompt history",
          category: "Prompt",
          run() {
            if (input.cursorOffset !== 0) {
              if (input.scrollY + input.visualCursor.visualRow === 0) input.cursorOffset = 0
              return false
            }

            const item = history.move(-1, input.plainText, props.sessionID)
            if (!item) return false
            typing.replace(undefined, store.prompt.input ? "history_recall" : undefined)
            input.setText(item.input)
            setStore("prompt", item)
            setStore("mode", item.mode ?? "normal")
            restoreExtmarksFromParts(item.parts)
            input.cursorOffset = 0
          },
        },
        {
          name: "prompt.history.next",
          title: "Next prompt history",
          category: "Prompt",
          run() {
            if (input.cursorOffset !== input.plainText.length) {
              if (
                input.scrollY + input.visualCursor.visualRow ===
                Math.max(0, input.editorView.getTotalVirtualLineCount() - 1)
              )
                input.cursorOffset = input.plainText.length
              return false
            }

            const item = history.move(1, input.plainText, props.sessionID)
            if (!item) return false
            typing.replace(undefined, store.prompt.input ? "history_recall" : undefined)
            input.setText(item.input)
            setStore("prompt", item)
            setStore("mode", item.mode ?? "normal")
            restoreExtmarksFromParts(item.parts)
            input.cursorOffset = input.plainText.length
          },
        },
      ],
      bindings: [
        ...tuiConfig.keybinds.get("prompt.history.previous"),
        ...tuiConfig.keybinds.get("prompt.history.next"),
      ],
    }
  })

  // opencode binds the parent and previous/next keys to plain arrows, for a screen without a prompt. Here an empty
  // prompt leaves the arrows to them, as the row below it says, and one with text keeps them for editing it.
  useBindings(() => ({
    target: inputTarget,
    priority: 1,
    enabled: inputTarget() !== undefined && !!subagent() && store.prompt.input === "",
    bindings: ["session.parent", "session.child.previous", "session.child.next"].flatMap((command) =>
      tuiConfig.keybinds.get(command),
    ),
  }))
  useBindings(() => ({
    target: inputTarget,
    enabled: inputTarget() !== undefined && !!subagent() && store.prompt.input !== "" && !auto()?.visible,
    bindings: ["input.move.left", "input.move.right", "input.move.up", "input.move.down"].flatMap((command) =>
      tuiConfig.keybinds.get(command),
    ),
  }))

  let submitting = false
  // The session made for a prompt on the home screen that then did not go out: the next one goes there, not into one more.
  let created: { asked: string; sessionID: string } | undefined
  // What the prompt held when a person pressed Enter while a submit was under way: that is what they want sent.
  let enteredMeanwhile: ExpectedPrompt | undefined
  // `key` is the key press this call handles, `shown` the agent and model on screen at that moment. They stay out of the
  // options, which a dialog's retry submits again.
  async function submit(options: PromptSubmission = {}, key?: SubmitKey, shown = local.capture()) {
    // Prevent overlapping invocations (e.g. a double-pressed Enter, or the
    // input's native onSubmit racing another dispatch). Without this guard,
    // a second call slips past the empty-input check before the first call
    // clears `store.prompt.input`, then awaits its own `session.create` and
    // ultimately reads the now-empty store — sending a phantom empty prompt
    // to a freshly created session.
    if (submitting) {
      if (options.typed) enteredMeanwhile = { input: input.plainText, parts: store.prompt.parts.length }
      return false
    }
    if (startupUnconfirmed()) return false
    submitting = true
    enteredMeanwhile = undefined
    const timeMs = Date.now()
    try {
      return await submitInner(options, timeMs, key, shown)
    } finally {
      submitting = false
    }
  }

  /** The prompt's text with every pasted block in place of its label. */
  function submittedText() {
    return expandTrackedPastedText(
      store.prompt.input,
      input.extmarks.getAllForTypeId(promptPartTypeId).flatMap((extmark) => {
        const partIndex = store.extmarkToPartIndex.get(extmark.id)
        const part = partIndex === undefined ? undefined : store.prompt.parts[partIndex]
        if (part?.type !== "text") return []
        return [{ start: extmark.start, end: extmark.end, text: part.text }]
      }),
    )
  }

  async function submitInner(options: PromptSubmission, timeMs: number, key: SubmitKey | undefined, shown: ReturnType<typeof local.capture>) {
    const { expected, unarchive = false, initialSessionTitle, retry, startupGuard, decided } = options
    if (startupGuard && !startupGuard()) return false
    workspace.clearNotice()
    const unread = startupNotice()?.type === "unread"
    if (startupNotice() && startupNotice()?.type !== "queued") setStartupNotice(undefined)

    // IME: double-defer may fire before onContentChange flushes the last
    // composed character (e.g. Korean hangul) to the store, so read
    // plainText directly and sync before any downstream reads.
    if (input && !input.isDestroyed && input.plainText !== store.prompt.input) {
      setStore("prompt", "input", input.plainText)
      syncExtmarksWithPromptParts()
    }
    if (expected && (store.prompt.input !== expected.input || store.prompt.parts.length !== expected.parts)) return false
    if (retry && (props.sessionID ?? retry.sessionID) !== retry.sessionID) return false
    if (disabled()) return false
    if (workspace.creating() || move.creating()) return false
    if (auto()?.visible) return false
    if (!store.prompt.input) return false
    // `/cybersec` is answered here: it changes the session's quota routing and is never sent as a prompt.
    const cybersecCommand = store.mode === "normal" ? parseCybersecCommand(store.prompt.input) : undefined
    const trimmed = store.prompt.input.trim()
    if (startupGuard &&
      (cybersecCommand || trimmed === "exit" || trimmed === "quit" || trimmed === ":q" ||
        (trimmed.startsWith("/") && sync.data.command.some((command) => command.name === trimmed.slice(1).split(/\s/, 1)[0]))) &&
      refuseStartupCommand()) return false
    if (cybersecCommand) return runCybersecCommand(cybersecCommand)
    // A command of the TUI left in the prompt with the popup closed, by a space after it or a paste, runs as if picked
    // there. Sent to the model it would start a turn and do nothing else. Only a person's Enter runs one: text that a
    // plugin, an HTTP event or `--prompt` submits is sent. Nothing was submitted, so a dialog it opened stays open.
    const typedAlone = options.typed && !decided && !store.prompt.parts.length
    if (typedAlone && !startupGuard && sync.data.command_status !== "ready" && !(await commandNamesKnown(unread))) return false
    const command = typedAlone ? ownCommand(startupGuard !== undefined) : undefined
    if (command) {
      if (startupGuard && refuseStartupCommand()) return false
      usePromptUp()
      command.onSelect()
      return false
    }
    if (!local.agent.current()) return false
    if (trimmed === "exit" || trimmed === "quit" || trimmed === ":q") {
      void exit()
      return true
    }
    if (pausedWithParent()) return false
    // Copied once: everything below, before and after what it waits for, uses this pick.
    const pick = shown ?? local.capture()
    if (!pick) {
      void promptModelWarning()
      return false
    }

    const workspaceSession = props.sessionID ? sync.session.get(props.sessionID) : undefined
    const archive = archived()
    if (archive && !unarchive) {
      const expected = { input: store.prompt.input, parts: store.prompt.parts.length }
      const decided = options.decided ?? (isServerCommand(submittedText()) ? "command" : "text")
      showArchived(archive, () => void submit({ ...options, expected, unarchive: true, decided }))
      return false
    }
    const workspaceID = workspaceSession?.workspaceID
    const workspaceStatus = workspaceID ? (project.workspace.status(workspaceID) ?? "error") : undefined
    if (props.sessionID && workspaceID && workspaceStatus !== "connected") {
      dialog.replace(() => (
        <DialogWorkspaceUnavailable
          onRestore={() => {
            workspace.open()
            return false
          }}
        />
      ))
      return false
    }

    let sessionID = props.sessionID ?? retry?.sessionID
    let finishMoveProgress = false
    if (sessionID == null) {
      const bindOwner =
        route.data.type === "home" && !args.sessionID && !args.continue ? sdk.bindSessionOwner : undefined
      const selectedWorkspace = workspace.selection()
      const workspaceID = selectedWorkspace?.type === "existing" ? selectedWorkspace.workspaceID : undefined

      const directory = await move.getDirectory(store.prompt.input)
      if (startupGuard && !startupGuard()) return false
      if (move.pending() && !directory) return false
      finishMoveProgress = Boolean(move.progress())

      // A title still being written is left to the engine, which writes one after the first prompt.
      sessionTitle.cancel()
      const named = sessionTitle.draft()
      const asked = JSON.stringify([directory, workspaceID, named.title ?? initialSessionTitle, named.titleModel])
      if (created?.asked === asked) sessionID = created.sessionID
      else {
        const res = await sdk.client.session.create({
          directory,
          workspace: workspaceID,
          title: named.title ?? initialSessionTitle,
          titleModel: named.titleModel,
          agent: pick.agent,
          model: {
            providerID: pick.model.providerID,
            id: pick.model.modelID,
            variant: pick.variant,
          },
        })

        if (res.error) {
          if (finishMoveProgress) move.finishSubmit()
          console.log("Creating a session failed:", res.error)

          toast.show({
            message: "Creating a session failed. Open console for more details.",
            variant: "error",
          })

          return true
        }

        sessionID = res.data.id
        created = { asked, sessionID }
        if (bindOwner) await bindOwner(sessionID).catch(toast.error)
      }
    }

    // Emptied since, there is nothing to send. Edited since, only what was asked for or a later Enter meant goes out.
    const holds = (wanted: ExpectedPrompt) => store.prompt.input === wanted.input && store.prompt.parts.length === wanted.parts
    if (!store.prompt.input || (expected && !holds(expected) && !(enteredMeanwhile && holds(enteredMeanwhile)))) {
      if (finishMoveProgress) move.finishSubmit()
      if (store.prompt.input && enteredMeanwhile)
        toast.show({ message: "Not sent: the text changed after Enter. Press Enter to send it.", variant: "warning" })
      return false
    }
    if (startupGuard && !startupGuard()) {
      if (finishMoveProgress) move.finishSubmit()
      return false
    }
    const inputText = submittedText()

    // Filter out text parts (pasted content) since they're now expanded inline
    const nonTextParts = store.prompt.parts.filter((part) => part.type !== "text")

    // Capture mode before it gets reset
    const currentMode = store.mode
    const draft = structuredClone(unwrap({ ...store.prompt, mode: currentMode, draftID: typing.draftID }))
    const editorSelection = editorContext()
    const editorParts =
      editorSelection && editor.labelState() === "pending"
        ? [
            {
              type: "text" as const,
              text: formatEditorContext(editorSelection),
              synthetic: true,
              metadata: {
                kind: "editor_context",
                source: editorSelection.source ?? "editor",
                filePath: editorSelection.filePath,
                ranges: editorSelection.ranges,
              },
            },
          ]
        : []

    const messageID = retry?.messageID ?? Identifier.ascending("message")
    const serverCommand = decided ? decided === "command" : isServerCommand(inputText)
    const admissionRequest: TuiComposerAdmissionRequest | undefined =
      !options.skipDuplicateGuard && currentMode === "normal" && !serverCommand && admissionGuard.current
        ? {
            sessionID,
            messageID,
            draftID: typing.draftID,
            parts: structuredClone([
              ...editorParts,
              { type: "text" as const, text: inputText },
              ...unwrap(store.prompt.parts).filter((part) => part.type !== "text"),
            ]),
            allowDuplicate: retry !== undefined,
          }
        : undefined
    if (admissionRequest && !retry?.recorded) {
      const verdict = askAdmissionGuard("check", admissionRequest)
      if (verdict.status !== "allow") {
        if (finishMoveProgress) move.finishSubmit()
        return refuseAdmission(verdict, { ...options, decided: "text", retry: { sessionID, messageID, recorded: false } }, retry !== undefined)
      }
    }
    if (currentMode !== "shell" && typingObservers.observed && !retry?.recorded) {
      typing.start(timeMs)
      const revision = untrack(handoffRevision)
      setRecordingSubmit(true)
      try {
        await typingObservers.beforeSubmit({ draftID: typing.draftID, sessionID, messageID, timeMs })
      } catch {
        toast.show({ message: "Could not record draft submission. Prompt was not sent; your draft is unchanged.", variant: "error" })
        if (finishMoveProgress) move.finishSubmit()
        return false
      } finally {
        setRecordingSubmit(false)
      }
      if (input.isDestroyed || untrack(handoffRevision) !== revision || (startupGuard && !startupGuard())) {
        toast.show({ message: "Draft changed while recording submission. Prompt was not sent.", variant: "error" })
        if (finishMoveProgress) move.finishSubmit()
        return false
      }
    }

    if (currentMode === "shell" && typingObservers.gatesDispatch) {
      const revision = untrack(handoffRevision)
      if (!(await recordDispatch({ messageID, sessionID, kind: "shell" }, draft))) {
        if (finishMoveProgress) move.finishSubmit()
        return false
      }
      if (input.isDestroyed || untrack(handoffRevision) !== revision || (startupGuard && !startupGuard())) {
        toast.show({ message: "Draft changed while recording submission. Command was not run.", variant: "error" })
        if (finishMoveProgress) move.finishSubmit()
        return false
      }
    }

    if (store.mode === "shell") {
      move.startSubmit()
      sendRun((unarchive) => sdk.client.session.shell({
        sessionID,
        messageID,
        agent: pick.agent,
        model: pick.model,
        command: inputText,
        unarchive,
      }), unarchive, { draft, typed: options.typed === true, messageID, sessionID, created: timeMs, kind: "shell", parts: [], profile: { agent: pick.agent, model: pick.model } })
      setStore("mode", "normal")
    } else if (serverCommand) {
      move.startSubmit()
      // Parse command from first line, preserve multi-line content in arguments
      const firstLineEnd = inputText.indexOf("\n")
      const firstLine = firstLineEnd === -1 ? inputText : inputText.slice(0, firstLineEnd)
      const [command, ...firstLineArgs] = firstLine.split(" ")
      const restOfInput = firstLineEnd === -1 ? "" : inputText.slice(firstLineEnd + 1)
      const args = firstLineArgs.join(" ") + (restOfInput ? "\n" + restOfInput : "")
      const fileParts = nonTextParts.filter((x) => x.type === "file")

      sendRun((unarchive) => sdk.client.session.command({
        sessionID,
        messageID,
        command: command.slice(1),
        arguments: args,
        agent: pick.agent,
        model: `${pick.model.providerID}/${pick.model.modelID}`,
        variant: pick.variant,
        parts: fileParts,
        unpause: true,
        unarchive,
      }), unarchive, { draft, typed: options.typed === true, messageID, sessionID, created: timeMs, kind: "command", parts: fileParts, profile: { agent: pick.agent, model: pick.model, variant: pick.variant } })
    } else {
      // The claim is the last step before admission, with no await between, so nothing it allowed is left unsent.
      if (admissionRequest) {
        const verdict = askAdmissionGuard("claim", admissionRequest)
        if (verdict.status !== "allow") {
          if (verdict.threw) releaseAdmission({ sessionID, messageID, reason: "not_dispatched" })
          if (finishMoveProgress) move.finishSubmit()
          return refuseAdmission(verdict, { ...options, decided: "text", retry: { sessionID, messageID, recorded: true } }, retry !== undefined)
        }
      }
      move.startSubmit()
      // IDs are generated here so a failed send can be looked up and resent without a duplicate. Only the leading
      // parts get one: the server gives the rest IDs later, which keeps the parts in the order they were sent.
      const leading = editorParts.map((part) => ({ ...part, id: Identifier.ascending("part") }))
      const textPartID = Identifier.ascending("part")
      const picked = pick.mark?.taken === false
      if (pick.mark) pick.mark.taken = true
      admission.submit({
        messageID,
        sessionID,
        textPartID,
        prompt: draft,
        body: {
          sessionID,
          messageID,
          ...pick.model,
          agent: pick.agent,
          model: pick.model,
          variant: pick.variant,
          parts: [
            ...leading,
            // Choosing the model a session already has shows nowhere else, and a host may treat it as a choice.
            { id: textPartID, type: "text", text: inputText, ...(picked && { metadata: { vibetermModelPicked: true } }) },
            ...nonTextParts,
          ],
          // A person typing to a paused session means to go on: the deferred calls run first, then this.
          unpause: true,
          unarchive,
          ...promptOptionsRequest({ ...startupTurnOptions(), ...promptOptions() }, defaultPriority()),
        },
        claim: admissionRequest,
        typed: options.typed,
      }, key)
      if (editorParts.length > 0) editor.markSelectionSent()
    }
    // Sent on, a pick made by hand is the session's choice, and what comes after can move it again. A `!command` and a
    // prompt with an agent, model or variant for its own turn leave the session's choice as it was.
    created = undefined
    if (!props.sessionID) local.start(sessionID, pick, typing.draftID)
    else if (currentMode !== "shell" && !hasProfile(startupTurnOptions()) && !hasProfile(nextTurnState()?.pending)) {
      local.sending(sessionID, pick, typing.draftID)
    }
    setUnsent(undefined)
    history.append(
      {
        ...store.prompt,
        mode: currentMode,
      },
      sessionID,
    )
    typing.replace(undefined, currentMode === "shell" ? "sent_to_shell" : undefined)
    input.extmarks.clear()
    setStore("prompt", {
      input: "",
      parts: [],
    })
    setStore("extmarkToPartIndex", new Map())
    setPromptOptions({})
    sessionTitle.clear()
    props.onSubmit?.()

    // temporary hack to make sure the message is sent
    if (!props.sessionID) {
      if (editorParts.length > 0) editor.preserveSelectionFromNewSession()
      setTimeout(() => {
        route.navigate({
          type: "session",
          sessionID,
        })
      }, 50)
    }
    input.clear()
    if (finishMoveProgress) move.finishSubmit()
    return true
  }

  function pasteText(text: string, virtualText: string, after = " ") {
    return typing.capture(() => pasteTextInner(text, virtualText, after), { pasteChars: codePoints(text), replaceSelection: true })
  }

  function pasteTextInner(text: string, virtualText: string, after: string) {
    const currentOffset = input.cursorOffset
    const extmarkStart = currentOffset
    const extmarkEnd = extmarkStart + promptOffsetWidth(virtualText)

    input.insertText(virtualText + after)

    const extmarkId = input.extmarks.create({
      start: extmarkStart,
      end: extmarkEnd,
      virtual: true,
      styleId: pasteStyleId,
      typeId: promptPartTypeId,
    })

    setStore(
      produce((draft) => {
        const partIndex = draft.prompt.parts.length
        draft.prompt.parts.push({
          type: "text" as const,
          text,
          source: {
            text: {
              start: extmarkStart,
              end: extmarkEnd,
              value: virtualText,
            },
          },
        })
        draft.extmarkToPartIndex.set(extmarkId, partIndex)
      }),
    )
  }

  async function pasteInputText(text: string) {
    const normalizedText = normalizeLineEndings(text)
    const pastedContent = normalizedText.trim()
    const filepath = pastedFilepath(pastedContent, terminalEnvironment.platform)
    const isUrl = /^(https?):\/\//.test(filepath)
    if (!isUrl) {
      const attachment = await readLocalAttachment(filepath)
      const filename = path.basename(filepath)
      if (attachment?.type === "text") {
        pasteText(attachment.content, `[SVG: ${filename ?? "image"}]`)
        return
      }
      if (attachment?.type === "binary") {
        await pasteAttachment({
          filename,
          filepath,
          mime: attachment.mime,
          content: Buffer.from(attachment.content).toString("base64"),
        })
        return
      }
    }

    if (tuiConfig.prompt?.paste_mode === "dialog") {
      openPasteDialog({ source: normalizedText, options: readPasteOptions(kv.get(PasteOptionsKVKey)) })
      return
    }

    const summary = pasteSummary(pastedContent, tuiConfig.prompt?.paste_summary)
    if (summary && kv.get("paste_summary_enabled", !sync.data.config.experimental?.disable_paste_summary)) {
      pasteText(pastedContent, summary)
      return
    }

    insertPastedText(normalizedText)
  }

  function insertPastedText(text: string) {
    typing.capture(() => input.insertText(text), { pasteChars: codePoints(text), replaceSelection: true })

    setTimeout(() => {
      if (!input || input.isDestroyed) return
      input.getLayoutNode().markDirty()
      renderer.requestRender()
    }, 0)
  }

  async function pasteAttachment(file: { filename?: string; filepath?: string; content: string; mime: string }) {
    const currentOffset = input.cursorOffset
    const extmarkStart = currentOffset
    const virtualText = freePlaceholder(input.plainText, file.mime)
    const extmarkEnd = extmarkStart + virtualText.length
    const textToInsert = virtualText + " "

    input.insertText(textToInsert)

    const extmarkId = input.extmarks.create({
      start: extmarkStart,
      end: extmarkEnd,
      virtual: true,
      styleId: pasteStyleId,
      typeId: promptPartTypeId,
    })

    const part: Omit<FilePart, "id" | "messageID" | "sessionID"> = {
      type: "file" as const,
      mime: file.mime,
      filename: file.filename,
      url: `data:${file.mime};base64,${file.content}`,
      source: {
        type: "file",
        path: file.filepath ?? file.filename ?? "",
        text: {
          start: extmarkStart,
          end: extmarkEnd,
          value: virtualText,
        },
      },
    }
    setStore(
      produce((draft) => {
        const partIndex = draft.prompt.parts.length
        draft.prompt.parts.push(part)
        draft.extmarkToPartIndex.set(extmarkId, partIndex)
      }),
    )
    return
  }

  // The paste placeholder the caret is on, as a click inside one leaves it.
  function pasteAtCaret() {
    const offset = input.cursorOffset
    return input.extmarks.getAllForTypeId(promptPartTypeId).find((extmark) => {
      if (offset < extmark.start || offset >= extmark.end) return false
      const partIndex = store.extmarkToPartIndex.get(extmark.id)
      return partIndex !== undefined && store.prompt.parts[partIndex]?.type === "text"
    })
  }

  function openPaste() {
    const extmark = pasteAtCaret()
    if (!extmark) return false
    const part = store.prompt.parts[store.extmarkToPartIndex.get(extmark.id)!]
    if (part?.type !== "text") return false
    input.cursorOffset = extmark.end
    if (tuiConfig.prompt?.paste_mode === "dialog") {
      openPasteDialog(
        pasteOrigins.get(part.text) ?? { source: part.text, options: { ...PasteOptionsDefault } },
        extmark.id,
      )
      return true
    }
    const original = part.text
    let text = original
    let inline = false
    dialog.replace(
      () => (
        <DialogPaste
          text={original}
          color={borderHighlight()}
          onChange={(value) => (text = value)}
          onInline={() => (inline = true)}
        />
      ),
      () => {
        if (inline || text !== original) replacePaste(extmark.id, text, inline)
      },
    )
    return true
  }

  // The paste dialog, for a new paste or for the placeholder `extmarkId`, which its result replaces.
  function openPasteDialog(origin: PasteOrigin, extmarkId?: number) {
    let result: PasteResult | undefined
    dialog.replace(
      () => <DialogPasteOptions origin={origin} color={borderHighlight()} onPaste={(value) => (result = value)} />,
      () => {
        if (result) placePaste(result, extmarkId)
      },
    )
  }

  function placePaste(result: PasteResult, extmarkId?: number) {
    if (!input || input.isDestroyed) return
    const text = normalizeLineEndings(result.text)
    if (!result.inline && text) pasteOrigins.set(text, result.origin)
    if (pasteOrigins.size > 100) pasteOrigins.delete(pasteOrigins.keys().next().value!)
    if (extmarkId !== undefined) return replacePaste(extmarkId, text, result.inline)
    if (!text) return
    if (!undoApplying) promptUndo.observe(undoState())
    promptUndo.split()
    if (result.inline) insertPastedText(text)
    else pasteText(text, pasteLabel(text, tuiConfig.prompt?.paste_summary))
    // After the prompt's own observer has recorded the paste, which it does in a microtask.
    queueMicrotask(() => {
      if (!input || input.isDestroyed) return
      if (!undoApplying) promptUndo.observe(undoState())
      promptUndo.split()
      lastPaste = { input: store.prompt.input, origin: result.origin }
    })
  }

  // Writes an edited paste back: its text, and its label when the text changed it. Inline, or an
  // emptied paste, replaces the placeholder with the text itself.
  function replacePaste(extmarkId: number, text: string, inline: boolean) {
    if (!input || input.isDestroyed) return
    const extmark = input.extmarks.get(extmarkId)
    const partIndex = store.extmarkToPartIndex.get(extmarkId)
    const part = partIndex === undefined ? undefined : store.prompt.parts[partIndex]
    if (!extmark || partIndex === undefined || part?.type !== "text" || !part.source) return
    const content = normalizeLineEndings(text)
    if (content !== part.text) typing.edit({ insertedChars: codePoints(content), deletedChars: codePoints(part.text), isPaste: false, pasteChars: 0 })
    const label = pasteLabel(content, tuiConfig.prompt?.paste_summary)
    if (!inline && content && label === part.source.text.value) {
      setStore(
        produce((draft) => {
          const target = draft.prompt.parts[partIndex]
          if (target?.type === "text") target.text = content
        }),
      )
      observeUndo()
      return
    }
    const start = input.editBuffer.offsetToPosition(extmark.start)
    const end = input.editBuffer.offsetToPosition(extmark.end)
    if (!start || !end) return
    input.editBuffer.deleteRange(start.row, start.col, end.row, end.col)
    input.cursorOffset = extmark.start
    if (inline || !content) input.insertText(content)
    else pasteTextInner(content, label, "")
  }

  async function runCybersecCommand(command: CybersecCommand) {
    const sessionID = props.sessionID
    if (!sessionID) {
      toast.show({ message: "Open a session to set cybersec preservation", variant: "info", duration: 3000 })
      return false
    }
    if (command.type === "usage") {
      toast.show({ message: cybersecUsage, variant: "warning", duration: 5000 })
      return false
    }
    if (command.type === "choose") {
      usePromptUp()
      dialog.replace(() => <DialogCybersecSession sessionID={sessionID} />)
      return false
    }
    const draft = store.prompt.input
    toast.show({ message: "Cybersec: saving...", variant: "info" })
    const result = await saveCybersec(sdk, sessionID, command.preference)
    toast.show({ message: result.message, variant: result.variant })
    // A failed save keeps the command to retry; a draft edited while it saved is the user's, not the command's.
    if (result.saved && store.prompt.input === draft) usePromptUp()
    return result.saved
  }

  /** A command took the prompt: the options chosen for it do not pass to the next one. */
  function usePromptUp() {
    clearPrompt()
    setPromptOptions({})
  }

  function clearPrompt() {
    typing.replace(undefined, "cleared")
    if (store.prompt.input.trim().length >= DRAFT_RETENTION_MIN_CHARS || store.prompt.parts.length > 0) {
      history.append(
        {
          ...store.prompt,
          mode: store.mode,
        },
        props.sessionID,
      )
    }
    input.clear()
    input.extmarks.clear()
    setStore("prompt", {
      input: "",
      parts: [],
    })
    setStore("extmarkToPartIndex", new Map())
  }

  const highlight = createMemo(() => {
    if (leader()) return theme.border
    if (store.mode === "shell") return theme.primary
    const agent = local.agent.current()
    if (!agent) return theme.border
    return local.agent.color(agent.name)
  })

  const shownVariant = createMemo(() => local.model.variant.shown())

  // Enter pressed on the instant startup prompt submits once the TUI has
  // resolved the agent, model and variant, and only if they are the ones the
  // instant prompt showed; otherwise the user is asked to press Enter again.
  const [startupNotice, setStartupNotice] = createSignal<StartupNotice>()
  const [startupDraft, setStartupDraft] = createSignal<StartupDraft>()
  const [edits, setEdits] = createSignal(0)
  // The command the instant screen queued, and the edit count of the text it came with.
  const [startupAction, setStartupAction] = createSignal<{ command: string; edits: number }>()
  // What the row under the prompt says of the start: why an Enter was not taken, or that a command still waits.
  const startupLine = (): StartupNotice | { type: "waiting" } | undefined =>
    startupNotice() ?? (startupAction() ? { type: "waiting" } : undefined)
  const [startupSubmission, setStartupSubmission] = createSignal<number>()
  // The Enter the text of this prompt was taken over with.
  let startupTaken: InstantSession.Queued | undefined
  // The edit count of slash text whose Enter waits for the server's commands. Until it is edited, a further Enter does
  // the same, so that none sends it to the model unchecked. For an Enter pressed in the popup, also the name typed there
  // and its best match at that moment.
  let checkedCommand: { edits: number; popup?: { name: string; first: string | undefined } } | undefined
  // The session the text was typed for, the edit count it was taken over at, and whether this prompt has loaded.
  let startupFrom: StashedStartup["from"]
  let startupEdits: number | undefined
  let startupLoaded = false
  let importingStartup = false
  let lastText = ""
  let closeStartup: (() => void) | undefined
  let startupTransfer: Transfer | undefined
  // Text of a handed-over draft that is here under another draft ID, or came from a prompt that is gone and is no longer
  // that draft here, and the edit count it was put in at.
  let moved: (HeldText & { edits: number }) | undefined
  // What the text came here with, for the prompt it goes to next if the person changes nothing here.
  let passing: { startup: StashedStartup; unchanged: () => boolean } | undefined
  // Whether the text, mode, options, agent and model are still those the draft was handed over with.
  let startupUntouched: (() => boolean) | undefined
  let startupOwner = 0
  const startupTarget = () => props.sessionID ?? null
  const ownsStartup = (sessionID: string | null) => props.visible !== false && startupTarget() === sessionID &&
    (sessionID === null ? route.data.type === "home" : route.data.type === "session" && route.data.sessionID === sessionID)
  const startupProfile = createPromptProfile(local, () => ({ ready: startupReady(), sessionID: startupTarget() }))
  // A history that failed to load counts as loaded: the session's own record still says which agent and model it is on.
  const startupReady = () => sync.ready && local.model.ready &&
    (!props.sessionID || sync.data.message[props.sessionID] !== undefined || sync.data.history_error[props.sessionID] !== undefined)
  const startupTurnOptions = () => {
    const request = startupDraft()
    if (!request?.promptOptions || request.draftID !== typing.draftID || request.sessionID !== startupTarget()) return
    const { agent, model, variant } = request.promptOptions
    return { agent, model, variant }
  }

  function loadStartup(request: StartupDraft, text: string, caret: number, selection?: TuiComposerCaret["selection"]) {
    importingStartup = true
    try {
      if (typing.draftID !== request.draftID) typing.replace(request.draftID)
      if (input.plainText !== text) input.setText(text)
      lastText = input.plainText
      setStore("prompt", { input: text, parts: [] })
      InstantCaret.place(input, caret, selection)
      setPromptOptions(readPromptOptions(request.promptOptions))
      if (!props.sessionID) sessionTitle.restore(request)
      setStartupDraft(request)
    } finally {
      importingStartup = false
    }
  }

  /** The text this prompt holds back from sending, because Vibeterm may still have a newer one. */
  function heldStartup(): HeldText | undefined {
    if (!awaitsCommit(startupTransfer)) return
    if (moved) return moved.draftID === typing.draftID ? moved : undefined
    const draft = startupDraft()
    if (draft?.draftID === typing.draftID) return { draft, draftID: draft.draftID, shown: draft.text }
  }

  /** Holds `held` on, now that the prompt has put it in under a draft ID of its own. */
  function holdStartup(held: HeldText) {
    // Counted now, not when the textarea tells of it, so that a later change is one of the person's.
    startupTextChanged(input.plainText)
    moved = { ...held, draftID: typing.draftID, edits: edits() }
  }

  function mountStartup() {
    const target = startupTarget()
    // A fork opens its session with the forked message already in the box; text kept from before waits for the next one.
    const occupied = !!store.prompt.input || store.prompt.parts.length > 0
    if (occupied && stashed?.startup) keptStartup.push(stashed)
    // --continue closes its placeholder's prompt at once, which would mark the text as typed for another session.
    const placeholder = target === InstantPrompt.ContinuePlaceholder
    const saved = occupied || placeholder ? undefined : (stashed ?? keptStartup.shift())
    if (!placeholder) stashed = undefined
    const instant = InstantPrompt.claim({ sessionID: target, occupied: occupied || placeholder || !!saved })
    startupTransfer = InstantPrompt.claimDraft(target) ?? saved?.startup?.transfer
    startupFrom = target
    const pristine = !saved?.prompt.input && !store.prompt.input && !store.prompt.parts.length && edits() === 0 &&
      !Object.keys(promptOptions()).length
    if (instant) {
      setStore("placeholder", instant.placeholder)
      // Given to the TUI's own keymap once this prompt is in place and before another key is read, so that that one counts.
      const { leader } = instant
      if (leader) queueMicrotask(() => {
        if (!renderer.isDestroyed) pressKey(renderer, leader)
      })
    }
    const offered = instant?.draft
    const restored = !!offered && pristine && ownsStartup(target) && store.mode === "normal"
    if (instant && (restored || (instant.text && !offered))) takeInstant(target, instant)
    else if (!store.prompt.input && saved?.prompt.input) {
      typing.replace(saved.prompt.draftID)
      input.setText(saved.prompt.input)
      setStore("prompt", saved.prompt)
      restoreExtmarksFromParts(saved.prompt.parts)
      input.cursorOffset = saved.cursor
      if (saved.startup) {
        lastText = input.plainText
        startupTaken = saved.startup.taken
        startupFrom = saved.startup.from
        if (saved.startup.draft?.sessionID === target) loadStartup(saved.startup.draft, input.plainText, readCaret().offset)
        else if (saved.startup.held) moved = { ...saved.startup.held, edits: edits() }
        const notice = landedNotice(target, saved.startup.notice)
        // An Enter would not send it yet, so the line must not ask for one.
        setStartupNotice(notice?.type === "interrupted" && heldStartup() ? { type: "unconfirmed" } : notice)
        startupEdits = edits()
      }
    }
    if (instant?.action) setStartupAction({ command: instant.action, edits: edits() })
    const initialID = typing.draftID
    let baseline = untrack(handoffRevision)
    let offeredAt = restored && offered.revision === instant.revision ? edits() : undefined
    let initialOptions = promptOptions()
    let offeredCaret = restored ? readCaret().offset : undefined
    // The draft comes back from a prompt that something else took the place of, such as a permission.
    const returned = saved?.startup?.untouched && startupDraft() ? saved.startup.transfer : undefined
    if (returned) {
      offeredAt = edits()
      offeredCaret = startupDraft()?.caret
    }
    // Not what the prompt shows now: that may have changed while the draft was in none.
    const returnedSelection = returned && !startupDraft()?.profile ? saved?.startup?.selection ?? untrack(startupSelection) : undefined
    if (saved?.startup && moved) {
      const { startup } = saved
      const caught = edits()
      passing = { startup, unchanged: () => edits() === caught && typing.draftID === moved?.draftID && store.mode === "normal" &&
        !store.prompt.parts.length && promptOptions() === initialOptions }
    }
    startupUntouched = () => {
      const current = startupDraft()
      return !!current && edits() === offeredAt && typing.draftID === current.draftID && input.plainText === current.text &&
        store.mode === "normal" && untrack(handoffRevision) === baseline && promptOptions() === initialOptions &&
        (resolvedProfile !== current || !appliedProfile || sameStartupSelection(appliedProfile, startupSelection())) &&
        (!returnedSelection || sameStartupSelection(returnedSelection, startupSelection()))
    }
    let mounting = true
    closeStartup = watchStartupDraft(startupTransfer, (request) => {
      if (!ownsStartup(target) || disabled() || input.isDestroyed || submitting || startupSubmission() !== undefined ||
          dialog.stack.length > 0) return "conflict"
      // The final text came while the draft was in no prompt: what took its place may have changed what the person wants.
      if (mounting && returned && request.phase === "commit") return "conflict"
      const current = startupDraft()
      if (request.phase === "commit" ? !startupUntouched?.()
        : !pristine || edits() !== 0 || !!input.plainText || typing.draftID !== initialID || store.mode !== "normal" ||
          untrack(handoffRevision) !== baseline || promptOptions() !== initialOptions) return "conflict"
      const caret = current && input.plainText === request.text ? readCaret() : undefined
      const moved = caret && (caret.offset !== offeredCaret || caret.selection)
      if (current && sameDraft(current, request) && resolvedProfile === current) resolvedProfile = request
      batch(() => loadStartup(request, request.text, moved && caret ? caret.offset : request.caret, moved ? caret?.selection : undefined))
      if (input.plainText !== request.text || typing.draftID !== request.draftID || !ownsStartup(target)) return "conflict"
      offeredAt = startupEdits = edits()
      baseline = untrack(handoffRevision)
      initialOptions = promptOptions()
      offeredCaret = readCaret().offset
      if (request.phase === "commit" && startupNotice()?.type !== "unavailable")
        setStartupNotice(request.text.trim() ? { type: "interrupted", final: true } : undefined)
      return "accepted"
    }, (request) => {
      if (request.phase === "commit" && request.submit && input.plainText.trim() && startupNotice()?.type !== "queued")
        setStartupNotice({ type: "queued", selection: instant?.cachedSelection, inherited: true })
    }, (refused) => {
      // Vibeterm gave up before its last word arrived, or that was refused: if an Enter was pressed there, it is not coming,
      // and what was typed there last is only in Vibeterm's Drafts.
      const draft = startupDraft()
      const current = moved ?? (draft && { draft, draftID: draft.draftID, shown: draft.text, edits: offeredAt })
      if (!current || !ownsStartup(target) || input.isDestroyed || submitting || startupSubmission() !== undefined ||
        edits() !== current.edits || typing.draftID !== current.draftID ||
        input.plainText !== current.shown || !current.shown.trim()) return
      const notice = startupNotice()?.type
      if (refused?.text === current.draft.text) {
        if (refused.submit && !notice) setStartupNotice({ type: "interrupted" })
        return
      }
      // That there may be newer text matters more than that this one was typed for another session or waits for an Enter.
      if (!notice || notice === "elsewhere" || notice === "interrupted") setStartupNotice(newerNotice())
    })
    mounting = false
    // Text a fork's own message kept out waits for the next empty prompt, also when a permission closed the fork's prompt in
    // between. Vibeterm need not: nothing here can take its final text, which then stays in Vibeterm's Drafts, and the waiting text says so.
    const kept = !startupTransfer ? keptStartup.find((stash) => stash.startup?.transfer)?.startup : undefined
    if (!kept) return
    closeStartup = watchStartupDraft(kept.transfer, () => "conflict", () => {}, (refused) => {
      if (refused?.text !== kept.held?.draft.text) kept.notice = { type: "unconfirmed" }
    })
  }

  function takeInstant(target: string | null, instant: InstantPrompt.Handoff) {
    if (instant.draft) {
      loadStartup(instant.draft.draft, instant.text, instant.caret, instant.selection)
      setEdits(instant.revision)
    }
    if (!instant.draft) {
      input.setText(instant.text)
      // Taken over, not edited: an edit would cancel the Enter queued with it.
      lastText = input.plainText
      startupTaken = instant.queued
      setStore("prompt", { input: instant.text, parts: [] })
      InstantCaret.place(input, instant.caret, instant.selection)
    }
    if (!instant.text) return
    if (instant.expired) startupFrom = instant.expired.sessionID
    const refused: StartupNotice | undefined =
      instant.notice === "interrupted" ? { type: instant.notice, final: true } : instant.notice && { type: instant.notice }
    setStartupNotice(instant.expired
      ? landedNotice(target, instant.queued ? { type: "interrupted" } : refused)
      : instant.queued ? { type: "queued", ...instant.queued } : refused)
    startupEdits = edits()
  }

  // The startup screen gave up while this prompt was already there, as home is once the session to open has failed.
  onCleanup(InstantPrompt.onUnclaimed(() => {
    const target = startupTarget()
    if (!ownsStartup(target) || target === InstantPrompt.ContinuePlaceholder || disabled() || store.mode !== "normal" ||
      !input || input.isDestroyed || store.prompt.input || store.prompt.parts.length) return
    const instant = InstantPrompt.claim({ sessionID: target })
    if (instant?.text) takeInstant(target, instant)
  }))

  onMount(() => {
    const target = startupTarget()
    if (!InstantPrompt.expectsStartupDraft(target)) {
      mountStartup()
      onCleanup(() => closeStartup?.())
      return
    }
    let mounted = false
    createEffect(() => {
      if (mounted || !ownsStartup(target) || !input || input.isDestroyed) return
      mounted = true
      untrack(mountStartup)
      onCleanup(() => {
        startupOwner++
        closeStartup?.()
        interruptStartup()
      })
    })
  })

  // This gives text back, so it comes after the mount above: that brings the text typed on another screen, and only
  // into an empty prompt.
  createEffect(() => {
    if (!props.sessionID || !input || input.isDestroyed) return
    const rejected = admissions().filter((entry) => entry.state === "rejected")
    const failed = admission.takeFailedRuns(props.sessionID)
    untrack(() =>
      giveBackAll([
        ...rejected.map((entry) => ({
          created: entry.time.created, runs: false, give: (place: FailedPromptPlace) => promptRejected(entry, place),
        })),
        ...failed.map((run) => ({ created: run.created, runs: true, give: (place: FailedPromptPlace) => runFailed(run, place) })),
      ]),
    )
  })

  function promptRejected(entry: ReturnType<typeof admissions>[number], place: FailedPromptPlace) {
    const error = entry.error ?? "unknown error"
    const archive = entry.archive
    const body = structuredClone(unwrap(entry.body))
    const claim = entry.claim ? structuredClone(unwrap(entry.claim)) : undefined
    // A store proxy cannot be structured-cloned, and the refusal reaches plugins as a clone.
    const divergence = entry.divergence && structuredClone(unwrap(entry.divergence))
    const { messageID, sessionID } = entry
    const created = entry.time.created
    const answer = entry.answer && structuredClone(unwrap(entry.answer))
    const draft = admission.release(entry.messageID)
    if (!draft) return
    if (claim) releaseAdmission({ sessionID: claim.sessionID, messageID: claim.messageID, reason: "rejected" })
    if (archive) return recoverArchived(archive, draft, { messageID, sessionID, kind: "prompt" }, () => {
      const verdict = claim ? askAdmissionGuard("claim", claim) : { status: "allow" as const }
      if (claim && verdict.status !== "allow") {
        if ("threw" in verdict) releaseAdmission({ sessionID: claim.sessionID, messageID: claim.messageID, reason: "not_dispatched" })
        const reason = verdict.status === "duplicate" ? "already sent" : (verdict.detail ?? "duplicate check unavailable")
        toast.show({ title: "Failed to send prompt", message: `Not sent (${reason}) - ${givenBack[giveBack(draft)]}`, variant: "error" })
        return
      }
      admission.submit({
        messageID: entry.messageID, sessionID: entry.sessionID, textPartID: entry.textPartID,
        prompt: draft, body: { ...body, unarchive: true }, claim, typed: entry.typed,
      })
    }, place)
    const { agent, model, variant } = body
    const profile = agent !== undefined || model !== undefined || variant !== undefined ? { agent, model, variant } : undefined
    if (divergence)
      return refuseDivergence(divergence, draft, {
        typed: entry.typed === true, messageID, sessionID, created, kind: "prompt", parts: body.parts ?? [], profile,
      }, answer, place)
    const returned = giveBack(draft, place)
    keepRefusal({ messageID, sessionID, created, profile }, answer, returned)
    const notice = `Not sent (${error}) - ${givenBack[returned]}`
    setUnsent(notice)
    toast.show({ title: "Failed to send prompt", message: notice, variant: "error" })
  }

  // An Enter still waiting when this prompt closes or stops owning the draft is not carried out later: what took the
  // prompt away, such as a permission, may have changed what the person wants to say. The text says it was not sent.
  function interruptStartup() {
    const waiting = startupNotice()?.type
    if (waiting === "queued" || waiting === "reading" || (startupSubmission() !== undefined && store.prompt.input))
      setStartupNotice({ type: "interrupted" })
  }

  const typedElsewhere = (target: string | null) =>
    (startupFrom === undefined ? InstantPrompt.continuedSession() : startupFrom) !== target

  // That there may be a newer text than this one, and that this one is for another session if it is.
  const newerNotice = (): StartupNotice => ({ type: typedElsewhere(startupTarget()) ? "elsewhereNewer" : "unconfirmed" })

  // What to say about text that comes from a prompt that is gone.
  function landedNotice(target: string | null, notice?: StartupNotice): StartupNotice | undefined {
    const newer = notice?.type === "unconfirmed" || notice?.type === "elsewhereNewer"
    if (typedElsewhere(target)) return { type: newer ? "elsewhereNewer" : "elsewhere" }
    if (newer) return { type: "unconfirmed" }
    return notice?.type === "elsewhere" ? { type: "interrupted" } : notice
  }

  createEffect(() => {
    if (startupReady() && ownsStartup(startupTarget())) startupLoaded = true
  })

  function stashStartup(): StashedStartup | undefined {
    interruptStartup()
    const notice = startupNotice()
    // Only passing through, it goes on as it came, so that back in its own session it is the draft it was.
    if (passing?.unchanged()) return { ...passing.startup, notice: notice?.type === "elsewhere" ? passing.startup.notice : notice }
    const request = startupDraft()
    // Once sent or replaced, or with an attachment added, the text is no longer that draft.
    const draft = request?.draftID === typing.draftID && !store.prompt.parts.length ? request : undefined
    const held = heldStartup()
    if (!notice && !draft && !held && startupLoaded && startupEdits !== edits()) return
    return {
      from: startupFrom,
      notice,
      taken: edits() === 0 ? startupTaken : undefined,
      draft: draft && {
        ...draft,
        // An agent or model already applied is the session's now, and may have been changed since. One refused without
        // the person knowing is tried, and refused, again.
        profile: resolvedProfile === draft && (profileConfirmed || refusalShown) ? undefined : draft.profile,
        promptOptions: { ...startupTurnOptions(), ...promptOptions() },
      },
      transfer: held && startupTransfer,
      held,
      untouched: startupUntouched?.(),
      selection: resolvedProfile === draft ? appliedProfile : undefined,
    }
  }

  // Whether the person changed the text, as opposed to this prompt taking over text typed before it mounted.
  function startupTextChanged(value: string) {
    if (lastText === value) return false
    lastText = value
    if (importingStartup) return false
    setEdits((revision) => revision + 1)
    // A refused choice stays announced until the prompt is sent: between two keys the notice could go unseen.
    if (startupNotice()?.type !== "unavailable") setStartupNotice(undefined)
    return true
  }

  // Every way of sending what the box holds asks this first: Vibeterm may still replace the text it handed over with what
  // was typed there last. A prompt that brings its own text has another draft ID.
  function startupUnconfirmed() {
    if (!heldStartup() || !input.plainText.trim()) return false
    // The textarea tells of the last key a moment after it, which would take the line away again.
    startupTextChanged(input.plainText)
    setStartupNotice(newerNotice())
    return true
  }

  function queueStartupEnter() {
    if (startupUnconfirmed()) return true
    const request = startupDraft()
    // Text the instant screen handed over with an Enter: until it is edited, every Enter is queued like the first while
    // OpenCode loads, so that none skips the agent and model check. Slash text never opened the popup, so there it holds
    // after loading too: submitting it from here would send a command of the TUI to the model.
    const slash = input.plainText.startsWith("/")
    if (store.mode === "normal" && ((slash && checkedCommand?.edits === edits()) || (!request && startupTaken && edits() === 0 &&
      (slash || !startupReady() || startupNotice()?.type === "queued" || startupSubmission() !== undefined)))) {
      if (startupSubmission() === undefined && startupNotice()?.type !== "queued")
        queueMountedEnter(startupSelection() ?? startupTaken?.selection)
      return true
    }
    if (!request || store.mode !== "normal" || request.draftID !== typing.draftID || !input.plainText.trim())
      return false
    if (startupSubmission() === edits() || startupNotice()?.type === "queued") return true
    queueMountedEnter(startupSelection())
    return true
  }

  // Enter in the popup on a name only the server can know, before it has listed its commands: the closest command of the
  // TUI would run instead. The popup closes and the Enter waits, like one pressed while OpenCode loaded.
  function holdCommand(name: string, first: string | undefined) {
    if (store.mode !== "normal" || sync.data.command.length || sync.data.command_status === "ready") return false
    if (startupUnconfirmed()) return true
    void whilePending(async () => {
      // The last keys reach the prompt a moment after they are typed, and would count as an edit.
      await Bun.sleep(0)
      await Bun.sleep(0)
      if (!input || input.isDestroyed || disabled() || !auto()?.visible || !input.plainText.startsWith("/")) return
      auto()?.close()
      checkedCommand = { edits: edits(), popup: { name, first } }
      queueStartupEnter()
    })
    return true
  }

  function queueMountedEnter(selection: InstantCache.Selection | undefined) {
    // A handed-over draft that was sent or replaced has no say in this text, and would take the Enter back.
    if (startupDraft() && startupDraft()?.draftID !== typing.draftID) setStartupDraft(undefined)
    // Asks for the commands again when the last answer was a failure or never came.
    if (input.plainText.startsWith("/") && (sync.data.command_status === "failed" || startupNotice()?.type === "commands"))
      void sync.loadCommands()
    // Early: pressed before the session had loaded or the draft's own agent, model and variant were applied, so the
    // prompt did not show yet what it would be sent on, or before it said that they were refused.
    const request = startupDraft()
    const early = !startupReady() ||
      (request?.profile && (resolvedProfile !== request || (!profileConfirmed && !refusalShown)))
    setStartupNotice({ type: "queued", mountedEnter: early ? "early" : "settled", selection })
  }

  // An undone prompt lands in the box right where the Enter that ran /undo was pressed, so one Enter too many would send
  // it again. Enter is held until another key shows the person is at the prompt.
  let putBack: { by: keyof typeof heldEnter; text: string } | undefined
  onCleanup(keymap.intercept("key", ({ event }) => {
    if (event.name !== "return" && event.name !== "kpenter") putBack = undefined
  }))
  function enterHeld() {
    if (!putBack || putBack.text !== input.plainText) return false
    toast.show({ message: `Not sent: ${heldEnter[putBack.by]}. Press any other key first, then Enter.`, variant: "info", duration: 4000 })
    return true
  }

  function submitTyped() {
    if (enterHeld()) return true
    setStartupAction(undefined)
    return queueStartupEnter() || submit({ typed: true }, admission.submitKey())
  }

  // As on the instant screen, Escape takes back an Enter that is still waiting, and a command.
  useBindings(() => ({
    mode: OPENCODE_BASE_MODE,
    enabled: (startupNotice()?.type === "queued" || startupNotice()?.type === "reading" || !!startupAction()) && !disabled(),
    priority: 2,
    bindings: [{ key: "escape", desc: "Cancel what waits", group: "Prompt", cmd: () => {
      const notice = startupNotice()?.type
      if (notice === "queued" || notice === "reading") setStartupNotice(undefined)
      setStartupAction(undefined)
    } }],
  }))

  // Options chosen for a handed-over draft go with a prompt; a command would drop them, so it is not run.
  function refuseStartupCommand() {
    if (!changedPromptOptions(promptOptions(), defaultPriority()).length &&
      !Object.values(startupTurnOptions() ?? {}).some((value) => value !== undefined)) return false
    setStartupNotice({ type: "options" })
    return true
  }

  // The TUI's command that is the whole prompt. A command of the server with that name comes first, because picking it
  // in the popup leaves exactly this text; an alias therefore counts only once the server's names are known. An Enter
  // pressed while OpenCode was loading never had the popup, so there the TUI's own name comes first.
  function ownCommand(startup: boolean) {
    const name = store.mode === "normal" ? store.prompt.input.trim() : ""
    const server = sync.data.command.some((item) => `/${item.name}` === name)
    if (server && !startup) return
    const own = slashes().find((item) => item.display === name)
    if (own || server || (!startup && sync.data.command_status !== "ready")) return own
    return slashes().find((item) => item.aliases?.includes(name))
  }
  // Until the server's commands are known, one of them may have the name of the TUI's command that is the whole prompt.
  // An Enter then waits for them, and does nothing once the text is edited or replaced, Escape takes it back or a dialog
  // comes up. `again`: the last one gave up, so a request that never answered is made anew, as a failed one always is.
  async function commandNamesKnown(again: boolean) {
    const name = store.mode === "normal" ? store.prompt.input.trim() : ""
    if (!slashes().some((item) => item.display === name || item.aliases?.includes(name))) return true
    const pressed = { draftID: typing.draftID, mode: store.mode, sessionID: props.sessionID }
    if (again || sync.data.command_status === "failed") void sync.loadCommands()
    setStartupNotice({ type: "reading" })
    // A root of its own: the prompt can unmount during the wait, which must still end.
    await new Promise<void>((resolve) => createRoot((dispose) => {
      const timer = setTimeout(() => setStartupNotice({ type: "unread" }), TYPED_COMMANDS_MS)
      createEffect(() => {
        // At once: what took the prompt away can be gone again before the commands arrive.
        if (startupNotice()?.type === "reading" && (dialog.stack.length > 0 || disabled())) interruptStartup()
        if (startupNotice()?.type === "reading" && sync.data.command_status === "loading") return
        clearTimeout(timer)
        resolve()
        queueMicrotask(dispose)
      })
    }))
    if (startupNotice()?.type !== "reading") return false
    if (sync.data.command_status !== "ready") {
      setStartupNotice({ type: "unread" })
      return false
    }
    if (input.isDestroyed || auto()?.visible || typing.draftID !== pressed.draftID || store.mode !== pressed.mode ||
      props.sessionID !== pressed.sessionID || store.prompt.parts.length > 0) {
      interruptStartup()
      return false
    }
    setStartupNotice(undefined)
    return true
  }
  // The server's commands arrive after the prompt mounts; until then `/init` would go to the model as text. A command
  // of the TUI is known at once, but only by its own name.
  const startupNeedsCommands = createMemo(() => startupNotice()?.type === "queued" && startupReady() &&
    store.prompt.input.startsWith("/") && !slashes().some((item) => item.display === store.prompt.input.trim()))
  const startupCommandsPending = createMemo(() => startupNeedsCommands() && !sync.data.command.length &&
    sync.data.command_status === "loading")
  createEffect(() => {
    if (!startupCommandsPending()) return
    const timer = setTimeout(() => setStartupNotice({ type: "commands" }), STARTUP_COMMANDS_MS)
    onCleanup(() => clearTimeout(timer))
  })

  const startupCalm = () => ["queued", "reading", "waiting"].includes(startupLine()?.type ?? "")
  const startupNoticeView = () => (
    <Show when={startupLine()}>
      {(notice) => (
        <Show
          when={notice().type === "queued" || notice().type === "reading"}
          fallback={
            <StatusMessage
              title="Startup"
              text={TuiLayout.StartupNotice[notice().type]}
              short={TuiLayout.startupNoticeShort(TuiLayout.StartupNotice[notice().type])}
              fg={notice().type === "waiting" ? theme.text : theme.error}
            />
          }
        >
          <box flexDirection="row" gap={1}>
            <Spinner color={theme.text} />
            <StatusMessage title="Startup" text={TuiLayout.StartupNotice[notice().type]} fg={theme.text} />
          </box>
        </Show>
      )}
    </Show>
  )
  const startupSelection = createMemo(() => {
    const agent = local.agent.current()
    const model = local.model.current()
    if (!agent || !model) return
    return {
      agent: agent.name,
      providerID: model.providerID,
      modelID: model.modelID,
      variant: local.model.variant.current(),
      defaultVariant: shownVariant()?.picked === false ? shownVariant()?.name : undefined,
    }
  })
  // What the instant screen named without a pick. A cache from before that was recorded named none.
  function sameDefaultVariant(cached: InstantCache.Selection, current: InstantCache.Selection) {
    return cached.defaultVariant === undefined || cached.defaultVariant === current.defaultVariant
  }
  function sameStartupSelection(expected: InstantCache.Selection, current: ReturnType<typeof startupSelection>) {
    return current !== undefined && current.agent === expected.agent && current.providerID === expected.providerID &&
      current.modelID === expected.modelID && current.variant === expected.variant
  }
  // Without messages only the session's record says what it runs on; without that too, the prompt shows a default.
  function startupPickUnknown() {
    if (!props.sessionID || sync.data.message[props.sessionID] !== undefined) return false
    const pick = sessionPick()
    return !pick || !local.agent.list().some((agent) => agent.name === pick.agent) || !local.model.valid(pick.model)
  }
  // That a choice is not available is news about one draft and the agent and model it got instead. It ends with another
  // text in the prompt, and once either is changed.
  let refusedFor: { draftID: string; pick: string } | undefined
  createEffect(() => {
    if (startupNotice()?.type !== "unavailable") return void (refusedFor = undefined)
    // Read for the effect: a draft's ID is no signal, but its text changes with it.
    const now = { draftID: store.prompt.input ? typing.draftID : "", pick: local.chosen() }
    refusedFor ??= now
    if (now.draftID !== refusedFor.draftID || now.pick !== refusedFor.pick) setStartupNotice(undefined)
  })
  let resolvedProfile: StartupDraft | undefined
  let appliedProfile: ReturnType<typeof startupSelection>
  let profileConfirmed = false
  // Whether the person was told that the choice in resolvedProfile was refused.
  let refusalShown = false
  function resolveStartupProfile(request: StartupDraft) {
    if (resolvedProfile === request) return profileConfirmed
    resolvedProfile = request
    refusalShown = false
    const profile = request.profile
    // A draft that chose nothing was handed over on what the prompt shows, and another choice since is the person's.
    if (!profile) {
      appliedProfile = untrack(startupSelection)
      return (profileConfirmed = true)
    }
    const result = untrack(() => startupProfile.setProfile({ sessionID: request.sessionID, ...profile }))
    appliedProfile = untrack(startupSelection)
    return (profileConfirmed = result.status === "applied" &&
      (profile.agent === undefined || profile.agent === result.profile.agent) &&
      (profile.model === undefined || (profile.model.providerID === result.profile.model?.providerID &&
        profile.model.modelID === result.profile.model.modelID)) &&
      (profile.variant === undefined || profile.variant === result.profile.variant))
  }

  createEffect(() => {
    const notice = startupNotice()
    const request = startupDraft()
    if (!request && notice?.type !== "queued") return
    const target = request ? request.sessionID : startupTarget()
    if (!startupReady() || !ownsStartup(target) || disabled() || dialog.stack.length > 0 ||
      workspace.creating() || move.creating() || auto()?.visible || !input || input.isDestroyed) return
    if (request && (request.draftID !== typing.draftID || store.mode !== "normal"))
      return notice?.type === "unconfirmed" || notice?.type === "elsewhereNewer" ? undefined : setStartupNotice(undefined)
    const applying = request !== undefined && resolvedProfile !== request
    const profileReady = !request || resolveStartupProfile(request)
    // A waiting Enter says "Not submitted" below; without one, nothing else tells that the choice was not taken.
    if (!profileReady && !refusalShown && (!notice || (notice.type === "interrupted" && notice.final))) {
      refusalShown = true
      return setStartupNotice({ type: "unavailable" })
    }
    // Without a profile the draft comes from a prompt that closed after it had said so: the notice still holds.
    if (applying && request.profile && profileReady && notice?.type === "unavailable") return setStartupNotice(undefined)
    if (notice?.type !== "queued" || startupSubmission() !== undefined) return
    if (startupCommandsPending()) return
    if (startupNeedsCommands() && sync.data.command_status === "failed") return setStartupNotice({ type: "commands" })
    const current = startupSelection()
    if (!current) return
    const matches = (selection: InstantCache.Selection) => sameStartupSelection(selection, current)
    const options = startupTurnOptions()
    const optionsReady = (!options?.agent || local.agent.list().some((agent) => agent.name === options.agent)) &&
      (!options?.model || local.model.valid(options.model)) && (!options?.variant ||
        local.model.variants(options.model ?? (options.agent ? local.model.forAgent(options.agent) : undefined) ?? current).includes(options.variant))
    const explicit = notice.inherited || notice.mountedEnter === "early" ? request?.profile : undefined
    const cached = notice.selection
    // Another agent or model brings a model or variant of its own; what was applied is compared with appliedProfile.
    const otherAgent = cached && explicit?.agent !== undefined && explicit.agent !== cached.agent
    const otherModel = otherAgent || (cached && explicit?.model !== undefined &&
      (explicit.model.providerID !== cached.providerID || explicit.model.modelID !== cached.modelID))
    const cachedMatches = cached ? (explicit?.agent !== undefined || current.agent === cached.agent) &&
      (otherModel || explicit?.model !== undefined || (current.providerID === cached.providerID && current.modelID === cached.modelID)) &&
      (otherModel || explicit?.variant !== undefined || (current.variant === cached.variant && sameDefaultVariant(cached, current))) : !!request
    const same = cachedMatches && (notice.mountedEnter === "settled" ||
      (!startupPickUnknown() && profileReady && (!request?.profile || (!!appliedProfile && matches(appliedProfile)))))
    if (!same || !optionsReady) {
      refusalShown = true
      // The first start in a directory has no agent or model to show while it loads, so none can have changed.
      return setStartupNotice({ type: !request && !cached ? "unseen" : "changed" })
    }
    const revision = edits()
    const draftID = typing.draftID
    const mode = store.mode
    const settings = promptOptions()
    const expected = { input: input.plainText, parts: store.prompt.parts.length }
    const draftRevision = untrack(handoffRevision)
    const owner = startupOwner
    const startupGuard = () => owner === startupOwner && ownsStartup(target) && startupReady() && !input.isDestroyed && !disabled() && dialog.stack.length === 0 &&
      !workspace.creating() && !move.creating() && !auto()?.visible && edits() === revision &&
      untrack(handoffRevision) === draftRevision && input.plainText === expected.input && typing.draftID === draftID &&
      store.mode === mode && promptOptions() === settings && startupDraft() === request && sameStartupSelection(current, startupSelection())
    setStartupSubmission(revision)
    setStartupNotice(undefined)
    void untrack(() => whilePending(async () => {
      let sent = false
      try {
        await Bun.sleep(0)
        await Bun.sleep(0)
        if (!startupGuard()) return
        // The popup carries out an Enter pressed in it: it runs a command of the TUI and fills in the name of a server's.
        const popup = checkedCommand?.edits === revision ? checkedCommand.popup : undefined
        if (popup) {
          if (!auto()?.take(popup.name, popup.first)) setStartupNotice({ type: "unknown" })
          return
        }
        // Enter on a lone `/name` belongs to the popup, which never opened for this one. Submitting runs a command of the
        // TUI as if picked there, and one of the server at once, where the popup would only fill in its name.
        // A name nothing has does not go to the model. It gets a message, not the popup: that also lists loose matches,
        // and the next impatient Enter would pick one. With a space after the name it is sent, as when typed here.
        if (mode === "normal" && /^\/\S+$/.test(expected.input) && !ownCommand(true) &&
          !sync.data.command.some((item) => `/${item.name}` === expected.input)) return setStartupNotice({ type: "unknown" })
        sent = await submit({ typed: true, expected, startupGuard })
      } finally {
        // In a session a command waiting for this Enter runs now, on the emptied prompt. The home screen gives way to the
        // new session, and text typed since is the person's.
        const clear = sent && !!props.sessionID && !input.isDestroyed && !input.plainText
        if (clear) startupTextChanged("")
        batch(() => {
          if (sent) setStartupAction((action) => (action && clear ? { ...action, edits: edits() } : undefined))
          setStartupSubmission(undefined)
        })
      }
    }))
  })
  // A click on the instant startup screen's agent, model, variant, hints or session title, and a leader key pressed there,
  // run their command once the TUI has what that command shows. An Enter that waits goes first. Whatever the person does
  // meanwhile takes the command back, since it would open over that.
  createEffect(() => {
    const action = startupAction()
    if (!action) return
    // A switch of what is shown waits for nothing: pressed again meanwhile, it would be undone by the first one later.
    const view = InstantSession.switchesView(action.command)
    const notice = startupNotice()?.type
    if (!view && (notice === "queued" || notice === "reading" || startupSubmission() !== undefined)) return
    const failed = props.sessionID && sync.data.history_error[props.sessionID] !== undefined
    if (failed || action.edits !== edits() || dialog.stack.length > 0 || disabled()) return void setStartupAction(undefined)
    if (!sync.ready || !local.model.ready) return
    if (!view && props.sessionID && !sync.data.message[props.sessionID]) return
    // An open dialog would refuse what was typed last in Vibeterm. Nothing tells when that has been answered.
    if (!view && awaitsCommit(startupTransfer)) {
      const timer = setTimeout(() => setStartupAction((current) => current && { ...current }), STARTUP_ANSWER_CHECK_MS)
      return onCleanup(() => clearTimeout(timer))
    }
    setStartupAction(undefined)
    keymap.dispatchCommand(action.command)
  })

  const titleModelLabel = () => {
    const model = sessionTitle.configured()
    return model && Model.label(sync.data.provider, model.providerID, model.modelID, tuiConfig.model_label)
  }
  createEffect(() => {
    const selection = startupSelection()
    const agent = local.agent.current()
    if (!selection || !agent || store.mode !== "normal") return
    const selected = {
      agent: {
        name: agent.name,
        label: Locale.titlecase(agent.name),
        // The startup screen picks between these by tui.json agent_display.prompt.
        short: Locale.titlecase(AgentDisplay.shortenAgentName(agent.name, local.agent.names())),
        color: InstantRecord.hex(local.agent.color(agent.name)),
      },
      model: {
        providerID: selection.providerID,
        modelID: selection.modelID,
        label: local.model.parsed().model,
        provider: currentProviderLabel(),
      },
      variant: selection.variant,
      defaultVariant: selection.defaultVariant,
      auto: local.permission.mode === "auto",
    }
    const session = props.sessionID ? sync.session.get(props.sessionID) : undefined
    const used = usage()
    InstantRecord.record({
      theme: {
        background: InstantRecord.hex(theme.background),
        backgroundPanel: InstantRecord.hex(theme.backgroundPanel),
        backgroundElement: InstantRecord.hex(theme.backgroundElement),
        text: InstantRecord.hex(theme.text),
        textMuted: InstantRecord.hex(theme.textMuted),
        border: InstantRecord.hex(theme.border),
        warning: InstantRecord.hex(theme.warning),
        error: InstantRecord.hex(theme.error),
        success: InstantRecord.hex(theme.success),
      },
      shortcuts: { agents: agentShortcut(), commands: paletteShortcut() },
      directory: paths.cwd,
      entry: props.sessionID
        ? { branch: sync.data.vcs?.branch }
        : {
            ...selected,
            branch: sync.data.vcs?.branch,
            // Until the engine has answered, the name from the last start stays.
            ...(sessionTitle.answered() !== undefined && { titleModel: titleModelLabel() }),
          },
      session:
        props.sessionID && session
          ? {
              id: props.sessionID,
              entry: {
                ...selected,
                title: session.title,
                child: !!session.parentID && !tuiConfig.subagent?.sidebar,
                usage: used ? [used.context, used.cost].filter(Boolean).join(" · ") : undefined,
              },
            }
          : undefined,
    })
  })

  const agentMetaAlpha = createFadeIn(() => !!local.agent.current(), animationsEnabled)
  // The agent in the row under the prompt as tui.json agent_display.prompt draws it: its square, its name, both or
  // nothing. Whatever is drawn opens the agent list on a click.
  const agentMeta = (name: string) => {
    if (store.mode === "shell") return "Shell"
    const square = local.agent.display("prompt").square ? AgentDisplay.SQUARE : undefined
    return [square, local.agent.label(name, "prompt")].filter(Boolean).join(" ")
  }
  const modelMetaAlpha = createFadeIn(() => !!local.agent.current() && store.mode === "normal", animationsEnabled)
  const variantMetaAlpha = createFadeIn(
    () => !!local.agent.current() && store.mode === "normal" && !!shownVariant(),
    animationsEnabled,
  )
  const borderHighlight = createMemo(() => tint(theme.border, highlight(), agentMetaAlpha()))

  const placeholderText = createMemo(() => {
    if (props.showPlaceholder === false) return undefined
    if (store.mode === "shell") {
      if (!shell().length) return undefined
      return TuiLayout.promptPlaceholder("shell", shell()[store.placeholder % shell().length])
    }
    if (!list().length) return undefined
    return TuiLayout.promptPlaceholder("normal", list()[store.placeholder % list().length])
  })

  const spinnerDef = createMemo(() => {
    const agent =
      status().type !== "idle"
        ? (local.agent.list().find((a) => a.name === lastUserMessage()?.agent) ?? local.agent.current())
        : local.agent.current()
    return busyIndicator(tuiConfig.busy_indicator, agent ? local.agent.color(agent.name) : theme.border)
  })
  // A click on a paste placeholder opens its text; the press has already put the caret there.
  const pasteClick = onClick(() => {
    if (!disabled()) openPaste()
  })
  const moveLabelWidth = createMemo(() => Math.max(12, Math.min(44, dimensions().width - 48)))

  return (
    <>
      {/* Hidden, not removed, where it does not fit: it keeps its place in the text and its undo. */}
      <Show when={!props.sessionID && tuiConfig.home?.session_title}>
        <SessionTitleField
          state={sessionTitle}
          visible={titleShown()}
          disabled={disabled()}
          suspended={dialog.stack.length > 0}
          onFocus={() => setWritingTitle(true)}
          onLeave={() => setWritingTitle(false)}
          ref={setTitleField}
        />
      </Show>
      <box
        ref={(r: BoxRenderable) => (anchor = r)}
        visible={props.visible !== false}
        width="100%"
        // Squeezed by the title above it, the prompt would measure too small to tell that the title has to go.
        flexShrink={titleShown() ? 0 : 1}
        onSizeChange={measureChrome}
      >
        <PromptFrame color={borderHighlight()}>
          <prompt_textarea
            width="100%"
            placeholder={placeholderText()}
            placeholderColor={theme.textMuted}
            textColor={leader() ? theme.textMuted : theme.text}
            focusedTextColor={leader() ? theme.textMuted : theme.text}
            minHeight={rows().min}
            maxHeight={rows().max}
            onSizeChange={measureChrome}
            onContentChange={() => {
              const value = input.plainText
              const edited = startupTextChanged(value)
              setStore("prompt", "input", value)
              // A popup would hold back the Enter queued with the text this prompt took over, or the one Vibeterm may
              // still send after its draft.
              if (edited || !(startupDraft() || startupTaken)) auto()?.onInput(value)
              syncExtmarksWithPromptParts()
              setCursorVersion((value) => value + 1)
              measureChrome()
              observeUndo()
            }}
            onCursorChange={() => {
              setCursorVersion((value) => value + 1)
              observeUndo()
            }}
            onKeyDown={(e: { preventDefault(): void }) => {
              if (disabled()) {
                e.preventDefault()
                return
              }
            }}
            onSubmit={() => {
              if (disabled()) return
              setStartupAction(undefined)
              if (queueStartupEnter()) return
              const key = admission.submitKey()
              // IME: double-defer so the last composed character (e.g. Korean
              // hangul) is flushed to plainText before we read it for submission.
              // The Enter is for the draft it was pressed on: one before it may have run a command that put another here.
              const draftID = typing.draftID
              // And for the agent and model shown: keys that waited with it, as Tab on a busy screen, are for the next prompt.
              const shown = local.capture()
              void whilePending(async () => {
                await Bun.sleep(0)
                await Bun.sleep(0)
                // Undo can fill an empty box during that wait.
                if (enterHeld()) return
                if (typing.draftID !== draftID) return
                await submit({ typed: true }, key, shown)
              })
            }}
            onPaste={async (event: PasteEvent) => {
              if (disabled()) {
                event.preventDefault()
                return
              }

              // Normalize line endings at the boundary
              // Windows ConPTY/Terminal often sends CR-only newlines in bracketed paste
              const normalizedText = normalizeLineEndings(decodePasteBytes(withoutFences(event.bytes)))
              const pastedContent = normalizedText.trim()
              // A terminal paste right after the leader key goes in as typed, the way the raw paste key
              // does with the clipboard: over ssh or tmux, the terminal's paste is the one that holds the
              // clipboard of the machine the user is sitting at.
              const raw = leader()
              if (raw) keymap.clearPendingSequence()

              // Windows Terminal <1.25 can surface image-only clipboard as an
              // empty bracketed paste. Windows Terminal 1.25+ does not.
              if (!pastedContent) {
                keymap.dispatchCommand("prompt.paste")
                return
              }

              // Once we cross an async boundary below, the terminal may perform its
              // default paste unless we suppress it first and handle insertion ourselves.
              event.preventDefault()

              if (raw) {
                insertPastedText(normalizedText)
                return
              }
              await whilePending(() => pasteInputText(normalizedText))
            }}
            ref={(r: PromptTextareaRenderable) => {
              input = r
              r.listEditing = tuiConfig.prompt?.lists ?? true
              r.indentWidth = tuiConfig.prompt?.indent_width ?? DEFAULT_INDENT_WIDTH
              const handleKeyPress = r.handleKeyPress.bind(r)
              r.handleKeyPress = (key) => {
                let changedSession: string | null | undefined
                const result = typing.capture(() => {
                  if (!promptRef.activity.observed) return handleKeyPress(key)
                  if (
                    promptRef.current !== ref ||
                    r.isDestroyed ||
                    !r.focused ||
                    renderer.terminalFocused === false ||
                    disabled() ||
                    props.visible === false ||
                    props.focusSuspended ||
                    dialog.stack.length > 0 ||
                    store.mode !== "normal"
                  ) return handleKeyPress(key)

                  // Measure only the synchronous textarea key path, not the separate paste or draft setters.
                  const sessionID = props.sessionID ?? null
                  const before = r.plainText
                  const handled = handleKeyPress(key)
                  if (!r.isDestroyed && before !== r.plainText) changedSession = sessionID
                  return handled
                }, {
                  replaceSelection: !key.ctrl && !key.meta && !key.super && !key.hyper && /^[^\u0000-\u001f\u007f-\u009f]+$/u.test(key.sequence),
                })
                if (changedSession !== undefined) promptRef.activity.emit("prompt-draft", changedSession)
                return result
              }
              for (const method of ["deleteChar", "deleteCharBackward", "deleteLine", "deleteToLineEnd", "deleteToLineStart", "deleteWordForward", "deleteWordBackward", "newLine"] as const) {
                const original = r[method].bind(r)
                r[method] = () => typing.capture(original)
              }
              r.on(RenderableEvents.FOCUSED, typingFocus)
              r.on(RenderableEvents.FOCUSED, () => setWritingTitle(false))
              r.on(RenderableEvents.BLURRED, typingFocus)
              Object.assign(r, {
                getClipboardText: (text: string) => expandPastedTextPlaceholders(text, store.prompt.parts),
              })
              setInputTarget(r)
              if (promptPartTypeId === 0) {
                promptPartTypeId = input.extmarks.registerType("prompt-part")
              }
              props.ref?.(ref)
              setTimeout(() => {
                // setTimeout is a workaround and needs to be addressed properly
                if (!input || input.isDestroyed) return
                input.cursorColor = theme.text
                if (tuiConfig.cursor) input.cursorStyle = tuiConfig.cursor
              }, 0)
            }}
            onMouseDown={(r: MouseEvent) => {
              if (props.focusSuspended) {
                r.preventDefault()
                return
              }
              r.target?.focus()
              pasteClick.onMouseDown(r)
            }}
            onMouseUp={pasteClick.onMouseUp}
            focusedBackgroundColor={theme.backgroundElement}
            cursorColor={disabled() ? theme.backgroundElement : theme.text}
            cursorStyle={tuiConfig.cursor}
            syntaxStyle={syntax()}
          />
          <box
            flexDirection="row"
            flexShrink={0}
            paddingTop={TuiLayout.Prompt.metaPaddingTop}
            gap={TuiLayout.Prompt.metaGap}
          >
            <box flexDirection="row" gap={1} flexGrow={1} flexShrink={1} minWidth={0} overflow="hidden">
              <Show when={local.agent.current()} fallback={<box height={1} />}>
                {(agent) => (
                  <>
                    <Show when={subagent()}>
                      {(place) => (
                        <>
                          <text fg={fadeColor(theme.text, agentMetaAlpha())}>
                            Subagent{" "}
                            <span style={{ fg: fadeColor(theme.textMuted, agentMetaAlpha()) }}>
                              {place().index} of {place().total}
                            </span>
                          </text>
                          <text fg={fadeColor(theme.textMuted, agentMetaAlpha())}>·</text>
                        </>
                      )}
                    </Show>
                    <Show when={agentMeta(agent().name)}>
                      {(text) => (
                        <text
                          wrapMode="none"
                          flexShrink={0}
                          fg={fadeColor(highlight(), agentMetaAlpha())}
                          {...onClick(() => keymap.dispatchCommand("agent.list"))}
                        >
                          {text()}
                        </text>
                      )}
                    </Show>
                    <Show when={store.mode === "normal" && local.permission.mode === "auto"}>
                      <text wrapMode="none" flexShrink={0} fg={fadeColor(theme.textMuted, agentMetaAlpha())}>auto</text>
                    </Show>
                    <Show when={store.mode === "normal"}>
                      <box flexDirection="row" gap={1}>
                        <Show when={agentMeta(agent().name) || local.permission.mode === "auto"}>
                          <text flexShrink={0} fg={fadeColor(theme.textMuted, modelMetaAlpha())}>·</text>
                        </Show>
                        <box flexDirection="row" gap={1} flexShrink={0} {...onClick(() => keymap.dispatchCommand("model.list"))}>
                          <text
                            wrapMode="none"
                            flexShrink={0}
                            fg={fadeColor(leader() ? theme.textMuted : theme.text, modelMetaAlpha())}
                          >
                            {currentModelID() ?? local.model.parsed().model}
                          </text>
                          <Show when={!currentModelID()}>
                            <text wrapMode="none" flexShrink={0} fg={fadeColor(theme.textMuted, modelMetaAlpha())}>{currentProviderLabel()}</text>
                          </Show>
                        </box>
                        <Show when={shownVariant()}>
                          {(variant) => (
                            <>
                              <text flexShrink={0} fg={fadeColor(theme.textMuted, variantMetaAlpha())}>·</text>
                              <text wrapMode="none" flexShrink={0} {...onClick(() => keymap.dispatchCommand("variant.list"))}>
                                <span
                                  style={{
                                    fg: fadeColor(variant().picked ? theme.warning : theme.textMuted, variantMetaAlpha()),
                                    bold: variant().picked,
                                  }}
                                >
                                  {variant().name}
                                </span>
                              </text>
                            </>
                          )}
                        </Show>
                        <Show when={props.sessionID ? autoSwitch.view().notice : undefined}>
                          {(notice) => (
                            <text fg={notice().kind === "stale" ? theme.warning : theme.error}>{notice().text}</text>
                          )}
                        </Show>
                      </box>
                    </Show>
                  </>
                )}
              </Show>
            </box>
            <Show when={archived()}>
              <text fg={theme.warning}>archived</text>
            </Show>
            <Show when={hasRightContent()}>
              <box
                flexDirection="row"
                gap={1}
                alignItems="center"
                // A plugin slot that draws nothing takes no gap either.
                marginLeft={rightWidth() ? 0 : -TuiLayout.Prompt.metaGap}
                onSizeChange={function () {
                  // `width` reads 1 for an empty box; the layout knows it is 0.
                  setRightWidth(this.getLayoutNode().getComputedLayout().width)
                }}
              >
                {props.right}
              </box>
            </Show>
            <Show when={store.mode === "normal" && showAdvanced()}>
              <AdvancedLine
                changed={changedOptions()}
                shortcut={promptOptionsKey()}
                fade={(color) => fadeColor(color, modelMetaAlpha())}
                onOpen={openAdvancedOptions}
              />
            </Show>
          </box>
          <Show when={props.sessionID && store.mode === "normal" ? autoSwitch.view().active : undefined}>
            {(active) => (
              <box flexDirection="column" flexShrink={0}>
                <box flexDirection="row" flexShrink={0} gap={2}>
                <Show
                  when={active().using}
                  fallback={
                    <text fg={theme.warning}>
                      Next: {active().next} (preferred: {active().preferred})
                    </text>
                  }
                >
                  {(using) => (
                    <text fg={theme.warning}>
                      Using {using()} (preferred: {active().preferred})
                      {active().next ? ` · next: ${active().next}` : ""}
                    </text>
                  )}
                </Show>
                <Show when={active().canReturn}>
                  <text fg={theme.primary} {...onClick(() => autoSwitchAction(autoSwitch.returnToPreferred))}>
                    Return to preferred
                  </text>
                </Show>
                <Show when={active().returning}>
                  <text fg={theme.textMuted}>returning at next step</text>
                </Show>
                </box>
                <Show when={active().context}>
                  {(context) => <text fg={theme.textMuted}>Next: {active().planned} · {context()}</text>}
                </Show>
              </box>
            )}
          </Show>
        </PromptFrame>
        <box
          width="100%"
          flexDirection="row"
          justifyContent="space-between"
          onSizeChange={function () {
            setStatusWidth(this.width)
          }}
        >
          <Switch>
            <Match when={sealed()}>
              <box paddingLeft={3} flexGrow={1} flexShrink={1}>
                <Spinner color={theme.accent}>
                  Input paused for restart - keys and pastes are not accepted
                </Spinner>
              </box>
            </Match>
            <Match when={status().type !== "idle"}>
              <box
                flexDirection="row"
                gap={1}
                flexGrow={1}
                justifyContent={status().type === "retry" ? "space-between" : "flex-start"}
              >
                <box flexShrink={status().type === "retry" ? 1 : 0} flexDirection="row" gap={1}>
                  <box marginLeft={1} flexShrink={0}>
                    <Show when={kv.get("animations_enabled", true)} fallback={<text fg={theme.textMuted}>[⋯]</text>}>
                      <spinner
                        color={spinnerDef().color}
                        frames={spinnerDef().frames}
                        interval={spinnerDef().interval}
                      />
                    </Show>
                  </box>
                  <box flexDirection="row" gap={1} flexShrink={1}>
                    {(() => {
                      const retry = createMemo(() => {
                        const s = status()
                        if (s.type !== "retry") return
                        return s
                      })
                      const [seconds, setSeconds] = createSignal(0)
                      onMount(() => {
                        const timer = setInterval(() => {
                          const next = retry()?.next
                          if (next) setSeconds(Math.round((next - Date.now()) / 1000))
                        }, 1000)

                        onCleanup(() => {
                          clearInterval(timer)
                        })
                      })
                      const due = () => {
                        const duration = formatDuration(seconds())
                        return duration ? `in ${duration} ` : ""
                      }

                      return (
                        <Show when={retry()}>
                          {(failed) => (
                            <>
                              <StatusMessage
                                title="Retry error"
                                text={
                                  failed().message.includes("exceeded your current quota") &&
                                  failed().message.includes("gemini")
                                    ? "gemini is way too hot right now"
                                    : failed().message
                                }
                                full={failed().message}
                                fg={theme.error}
                              />
                              <text fg={theme.error} flexShrink={0} wrapMode="none">
                                [retrying {due()}attempt #{failed().attempt}]
                              </text>
                            </>
                          )}
                        </Show>
                      )
                    })()}
                  </box>
                </box>
                <Show when={status().type === "busy"}>
                  <box
                    flexGrow={1}
                    flexShrink={1}
                    onSizeChange={function () {
                      setStageWidth(this.width)
                    }}
                  >
                    <Show
                      when={!pausedWithParent()}
                      fallback={<StatusMessage title="Session paused" text={pausedAbove} fg={theme.warning} />}
                    >
                      <text fg={theme.textMuted} wrapMode="none">
                        {stageText()}
                      </text>
                    </Show>
                  </box>
                </Show>
                {/* Only a notice gives way here; the interrupt hint stays whole beside a stage or a retry error. */}
                <box flexDirection="row" gap={TuiLayout.Prompt.statusGap} flexShrink={admissionShown() ? 1 : 0}>
                  <box flexShrink={0}>
                    <Show when={paused()?.state === "pending" && !aborting()}>
                      <text fg={theme.warning}>
                        pausing…{" "}
                        <span style={{ fg: theme.textMuted }}>
                          {pauseTools().running ? `waiting for ${pauseTools().running}` : "waiting for the response"}
                        </span>
                      </text>
                    </Show>
                    <Show when={!aborting()} fallback={<text fg={theme.warning}>aborting…</text>}>
                      <text
                        fg={store.interrupt > 0 ? theme.primary : theme.text}
                        {...onClick(() => keymap.dispatchCommand("session.interrupt"))}
                      >
                        esc{" "}
                        <span style={{ fg: store.interrupt > 0 ? theme.primary : theme.textMuted }}>
                          {store.interrupt > 0 ? "again to interrupt" : "interrupt"}
                        </span>
                      </text>
                    </Show>
                  </box>
                  <Show when={admissionShown()}>
                    <box flexDirection="row" flexShrink={1}>
                      {admissionNotice()}
                    </box>
                  </Show>
                </box>
              </box>
            </Match>
            <Match when={paused()}>
              <box flexDirection="row" gap={TuiLayout.Prompt.statusGap} paddingLeft={3} flexShrink={0}>
                <Show when={!pausedWithParent()}>
                  <text fg={theme.warning}>paused</text>
                </Show>
                <StatusButton label="/unpause" onPress={(event) => pauseAction("unpause", admission.submitClick(event))} />
              </box>
              {/* Only the message gives way, down to its ellipsis. /discard drops work, so it is named here but only typed. */}
              <box
                flexDirection="row"
                paddingLeft={TuiLayout.Prompt.statusGap}
                flexGrow={1}
                flexShrink={1}
                flexBasis={0}
                minWidth={TuiLayout.Prompt.statusGap + 1}
              >
                <StatusMessage
                  title="Session paused"
                  text={[
                    pausedWithParent() && pausedAbove,
                    pauseTools().deferred > 0 && `${pauseTools().deferred} deferred, /discard`,
                    paused()?.reason,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                  fg={paused()?.error ? theme.error : theme.textMuted}
                />
              </box>
            </Match>
            <Match when={leftRunning.visible()}>
              {/* Only the hint stops anything: a click on the text opens it whole. */}
              <box flexDirection="row" gap={TuiLayout.Prompt.statusGap} paddingLeft={3} flexGrow={1} flexShrink={1}>
                <StatusMessage
                  title="Still running in the background"
                  text={leftRunningText(leftRunning.calls())}
                  fg={theme.warning}
                />
                <Show
                  when={!leftRunning.stopping()}
                  fallback={
                    <text fg={theme.warning} flexShrink={0} wrapMode="none">
                      stopping…
                    </text>
                  }
                >
                  <text fg={theme.text} flexShrink={0} wrapMode="none" {...onClick(() => leftRunning.stop())}>
                    esc <span style={{ fg: theme.textMuted }}>once more stops {leftRunning.calls().length === 1 ? "it" : "them"}</span>
                  </text>
                </Show>
              </box>
            </Match>
            <Match when={approvedRunning()}>
              {/* No "esc interrupt": the model is idle, and this line only says the owner is running an action. */}
              <box flexDirection="row" paddingLeft={3} flexGrow={1} flexShrink={1}>
                <StatusMessage title="Approved action" text="approved action running" fg={theme.textMuted} />
              </box>
            </Match>
            <Match when={admissionShown()}>
              <box flexDirection="row" paddingLeft={3} flexGrow={1} flexShrink={1}>
                {admissionNotice()}
              </box>
            </Match>
            <Match when={!props.sessionID && startupLine()}>
              {/* A refused Enter keeps the cells its short form needs; the hints beside it give way. */}
              <box
                flexDirection="row"
                flexShrink={1}
                minWidth={startupCalm() ? undefined : TuiLayout.startupNoticeShort(TuiLayout.StartupNotice.interrupted).length}
                marginLeft={TuiLayout.Prompt.statusInset}
              >
                {startupNoticeView()}
              </box>
            </Match>
            <Match when={workspace.notice()}>
              {(notice) => (
                <box paddingLeft={3}>
                  <text fg={theme.accent}>{notice()}</text>
                </box>
              )}
            </Match>
            <Match when={workspace.label()}>
              {(label) => (
                <box paddingLeft={3} flexDirection="row" gap={1}>
                  <Show when={workspace.creating()}>
                    <Spinner color={theme.accent} />
                  </Show>
                  <text fg={workspace.creating() ? theme.accent : theme.text}>
                    {(() => {
                      const item = label()
                      if (item.type === "new") {
                        if (workspace.creating())
                          return `Creating ${item.workspaceType}${".".repeat(workspace.creatingDots())}`
                        return (
                          <>
                            Workspace <span style={{ fg: theme.textMuted }}>(new {item.workspaceType})</span>
                          </>
                        )
                      }
                      return (
                        <>
                          Workspace <span style={{ fg: theme.textMuted }}>{item.workspaceName}</span>
                        </>
                      )
                    })()}
                  </text>
                </box>
              )}
            </Match>
            <Match when={move.progress()}>
              {(progress) => (
                <box paddingLeft={3}>
                  <Spinner color={theme.accent}>
                    {progress()}
                    <span style={{ fg: theme.textMuted }}>{".".repeat(move.creatingDots())}</span>
                  </Spinner>
                </box>
              )}
            </Match>
            <Match when={move.pendingNew()}>
              <box paddingLeft={3}>
                <text fg={theme.accent}>(new working copy)</text>
              </box>
            </Match>
            <Match when={!props.hint && outcome()}>
              {(state) => {
                const color = () => (state() === "finished" ? theme.success : theme.textMuted)
                return (
                  <box marginLeft={TuiLayout.Prompt.statusInset}>
                    <text>
                      <span style={{ bg: color(), fg: selectedForeground(theme, color()), bold: true }}>
                        {state() === "finished" ? " FINISHED " : " IDLE "}
                      </span>
                    </text>
                  </box>
                )
              }}
            </Match>
            <Match when={true}>
              {props.hint ?? (
                <Show when={props.sessionID} fallback={<text />}>
                  <box marginLeft={TuiLayout.Prompt.statusInset}>
                    <text
                      fg={theme.textMuted}
                      {...onClick(() => copyText(clipboard, toast.show, location()?.directory ?? paths.cwd))}
                    >
                      {displayPath(location()?.directory ?? paths.cwd, paths.home, tuiConfig.path_display?.roots)}
                    </text>
                  </box>
                </Show>
              )}
            </Match>
          </Switch>
          <Show when={status().type !== "retry"}>
            {/* Only the left side gives way when the row is too narrow, and never the gap between the two. A startup
                notice too long for the row alone is cut at its width. */}
            <box
              gap={TuiLayout.Prompt.statusGap}
              paddingLeft={TuiLayout.Prompt.statusGap}
              flexDirection="row"
              flexShrink={0}
              maxWidth={props.sessionID && startupLine() ? "100%" : undefined}
            >
              <Show when={props.sessionID && startupLine()}>{startupNoticeView()}</Show>
              <Show
                when={
                  !(props.sessionID && startupLine()) && editorContextLabelState() !== "none"
                    ? editorFileLabelDisplay()
                    : undefined
                }
              >
                {(file) => (
                  <text fg={editorContextLabelState() === "pending" ? theme.secondary : theme.textMuted}>{file()}</text>
                )}
              </Show>
              <Switch>
                <Match when={props.sessionID && startupLine()}>{null}</Match>
                <Match when={store.mode === "normal"}>
                  <Switch>
                    <Match when={usage()}>
                      {(item) => (
                        <text
                          fg={theme.textMuted}
                          wrapMode="none"
                          {...onClick(() => keymap.dispatchCommand("opencode.status"))}
                        >
                          {runtime() ? `${runtime()} · ` : ""}
                          <span style={{ fg: item().colors.context }}>{item().context}</span>
                          {item().cost ? " · " : ""}
                          <span style={{ fg: item().colors.cost }}>{item().cost ?? ""}</span>
                        </text>
                      )}
                    </Match>
                    <Match when={true}>
                      <Show when={runtime()}>{(text) => <text fg={theme.textMuted}>{text()}</text>}</Show>
                      <text fg={theme.text} {...onClick(() => keymap.dispatchCommand("agent.cycle"))}>
                        {agentShortcut()} <span style={{ fg: theme.textMuted }}>agents</span>
                      </text>
                    </Match>
                  </Switch>
                  <For each={statusKeys()}>
                    {(key) => (
                      <text fg={theme.text} wrapMode="none" {...onClick(() => keymap.dispatchCommand(key.command))}>
                        {key.shortcut} <span style={{ fg: theme.textMuted }}>{key.label}</span>
                      </text>
                    )}
                  </For>
                </Match>
                <Match when={store.mode === "shell"}>
                  <text fg={theme.text}>
                    esc <span style={{ fg: theme.textMuted }}>exit shell mode</span>
                  </text>
                </Match>
              </Switch>
            </box>
          </Show>
        </box>
        {/* The retry error takes the whole row above, and what became of an Enter must not wait for it to end. */}
        <Show when={props.sessionID && startupLine() && status().type === "retry"}>
          <box flexDirection="row" flexShrink={0} marginLeft={TuiLayout.Prompt.statusInset}>
            {startupNoticeView()}
          </box>
        </Show>
      </box>
      <Autocomplete
        sessionID={props.sessionID}
        ref={(r) => {
          setAuto(() => r)
        }}
        anchor={() => anchor}
        input={() => input}
        setPrompt={(cb) => {
          setStore("prompt", produce(cb))
        }}
        setExtmark={(partIndex, extmarkId) => {
          setStore("extmarkToPartIndex", (map: Map<number, number>) => {
            const newMap = new Map(map)
            newMap.set(extmarkId, partIndex)
            return newMap
          })
        }}
        value={store.prompt.input}
        fileStyleId={fileStyleId}
        agentStyleId={agentStyleId}
        promptPartTypeId={() => promptPartTypeId}
        holdCommand={holdCommand}
        refusesCommand={startupUnconfirmed}
      />
    </>
  )
}
