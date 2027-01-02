import {
  batch,
  createContext,
  createComputed,
  createEffect,
  createMemo,
  createRenderEffect,
  createSignal,
  For,
  Index,
  Match,
  on,
  onCleanup,
  Show,
  Switch,
  untrack,
  useContext,
} from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import type { CommandContext } from "@opentui/keymap"
import path from "node:path"
import { mkdir, writeFile } from "node:fs/promises"
import { useRoute, useRouteData } from "../../context/route"
import { useProject } from "../../context/project"
import { compareMessage, useSync, type HiddenEdge } from "../../context/sync"
import { HiddenMessagesDivider, loadAllNote } from "./hidden-divider"
import { HistoryErrorRow } from "./history-error"
import {
  BackgroundCommandLine,
  BashBackgroundAction,
  BashBackgroundButton,
  backgroundCommand,
  backgroundCommandText,
  bashBackgroundWidth,
  useBashBackground,
  type BackgroundCommand,
  type BashBackground,
} from "./bash-background-action"
import { createBackgroundEnds } from "./background-ends"
import { backgroundHeight, BackgroundSection, DialogBackground } from "./background-section"
import type { ApprovedActionActivity } from "@opencode-ai/plugin"
import { activityShown, approvedPreviewLines, describeActivity, isReceipt } from "./approved-action"
import { useEvent } from "../../context/event"
import { SplitBorder } from "../../ui/border"
import { NextTurnNotice } from "./next-turn-notice"
import { hasProfile, overrideInputStep, type AppliedNextTurn } from "../../component/prompt/next-turn"
import { useTuiPaths, useTuiTerminalEnvironment } from "../../context/runtime"
import { Spinner } from "../../component/spinner"
import { createSyntaxStyleMemo, generateSubtleSyntax, selectedForeground, useTheme } from "../../context/theme"
import {
  BoxRenderable,
  CliRenderEvents,
  ScrollBoxRenderable,
  addDefaultParsers,
  TextAttributes,
  RGBA,
  MouseButton,
  type MouseEvent,
  type KeyEvent,
  Renderable,
  StyledText,
  CodeRenderable,
  MarkdownRenderable,
  TextRenderable,
  treeSitterToTextChunks,
  type SimpleHighlight,
  type SyntaxStyle,
  type TextChunk,
} from "@opentui/core"
import { Prompt, PromptSpace, SubagentPlace, type PromptRef } from "../../component/prompt"
import type {
  AssistantMessage,
  Part,
  Provider,
  ToolPart,
  UserMessage,
  TextPart,
  ReasoningPart,
  SessionStatus,
} from "@opencode-ai/sdk/v2"
import { useLocal } from "../../context/local"
import { Locale } from "../../util/locale"
import { messageMachine } from "../../util/message-machine"
import { useRenderer, useTerminalDimensions, type JSX } from "@opentui/solid"
import { useSDK } from "../../context/sdk"
import { useEditorContext } from "../../context/editor"
import { openEditor } from "../../editor"
import { useDialog } from "../../ui/dialog"
import { DialogAlert } from "../../ui/dialog-alert"
import { TodoItem, todoMark } from "../../component/todo-item"
import { DialogMessage } from "./dialog-message"
import { applyRevertSession, revertSession, unrevertSession } from "./revert"
import { queueRevert, revertQueued, revertRecovering } from "./revert-queue"
import { pressedTurn } from "./revert-turn"
import { createRevertComposer } from "./revert-composer"
import { AutomaticInput } from "./automatic-input"
import { mergeFailedPrompt } from "../../prompt/merge"
import type { PromptInfo } from "../../component/prompt/history"
import { DialogConfirm } from "../../ui/dialog-confirm"
import { DialogTimeline } from "./dialog-timeline"
import { ResubmittedMessage } from "./resubmitted-message"
import { DialogForkFromTimeline } from "./dialog-fork-from-timeline"
import { useBackgroundFork } from "./fork-background"
import { promptTarget, requirePromptHistory } from "./prompt-target"
import { takeDraft } from "../../component/prompt/draft-stash"
import { DialogSessionRename } from "../../component/dialog-session-rename"
import {
  Sidebar,
  sidebarShowsSessionID,
  sidebarTitlePinned,
  toggleSidebarSessionID,
  toggleSidebarTitlePin,
} from "./sidebar"
import { SubagentFooter } from "./subagent-footer.tsx"
import { subagentEntry, subagentOrder } from "./subagent"
import { detectFiletype, filetype } from "../../util/filetype"
import { highlightCached } from "../../util/highlight-cache"
import { forgivingMarkdown, TRANSCRIPT_MARKDOWN_LIMIT } from "../../util/user-markdown"
import { answerColor } from "../../theme/answer-color"
import { messageSegments, yamlSegments, type MessageSegment } from "../../util/message-blocks"
import { answerYaml, colorYaml } from "../../ui/yaml-text"
import {
  provenanceAll,
  toggleAllProvenance,
  machineDelivery,
  vibetermHead,
  VibetermSection,
} from "./provenance"
import {
  JSON_AS_YAML,
  outputLanguage,
  parseOutputJson,
  previewHighlights,
  toolOutputSetting,
} from "../../util/tool-output"
import {
  bashOutputModel,
  FILE_OUTPUT_CHUNKS,
  genericOutputModel,
  grepToolOutputModel,
  previewLines,
  readDisplay,
  readOutputModel,
  type FileOutputModel,
} from "../../util/file-output"
import { narrowBashHighlights } from "../../util/bash-highlight"
import { highlightHeredocs } from "../../util/heredoc"
import { toolInputColors } from "../../theme/tool-code"
import type { Theme } from "../../theme"
import {
  fitsInline,
  formatToolInput, nestedToolInput,
  hiddenRows,
  inlineToolInput,
  toolInputText,
  toolOutputReach,
  type ToolInputKind,
  type ToolInputRow,
} from "../../util/tool-input"
import parsers from "../../parsers-config"
import { errorMessage } from "../../util/error"
import { createTurnErrorCard, createTurnErrorTexts } from "../../plugin/turn-errors"
import { Toast, useToast } from "../../ui/toast"
import { useStartupPrompt } from "../../context/startup-prompt"
import { useArgs } from "../../context/args"
import { useKV } from "../../context/kv.tsx"
import stripAnsi from "strip-ansi"
import { usePromptRef } from "../../context/prompt"
import { useEpilogue } from "../../context/epilogue"
import { normalizePath } from "../../util/path"
import { PermissionPrompt } from "./permission"
import { QuestionPrompt } from "./question"
import { DialogExportOptions } from "../../ui/dialog-export-options"
import * as Model from "../../util/model"
import { formatTranscript } from "../../util/transcript"
import { sessionEpilogue } from "../../util/presentation"
import { setPreLayoutSiblingMargin } from "../../util/layout"
import { TuiConfig, useTuiConfig } from "../../config"
import { useClipboard } from "../../context/clipboard"
import { reasoningSummary } from "../../context/thinking"
import { getScrollAcceleration, keepScrollAnchor } from "../../util/scroll"
import {
  isLandmark,
  navigationTargets,
  pickNavigationTarget,
  recallScroll,
  rememberScroll,
  type NavigationScope,
  type ScrollReturn,
} from "./navigation"
import { collapseToolOutput, hiddenLines, toolOutputPreview } from "../../util/collapse-tool-output"
import { usePluginRuntime } from "../../plugin/runtime"
import { resetSidebarOrder, sidebarOrderChanged } from "../../plugin/slots"
import { DialogRetryAction } from "../../component/dialog-retry-action"
import { diffText, getRevertDiffFiles } from "../../util/revert-diff"
import { OPENCODE_BASE_MODE, useBindings, useCommandShortcut, useOpencodeKeymap } from "../../keymap"
import { formatPath, usePathFormatter } from "../../context/path-format"
import { LocationProvider } from "../../context/location"
import { TuiLayout } from "../../layout"
import { cellText, idUnder, markOwnIds } from "../../ui/id-click"
import { transcriptClick } from "../../ui/text-click"
import {
  describe as describeTime,
  localizeChunks,
  localizeTitle,
  record,
  timeUnder,
  type ShownTime,
} from "../../ui/in-text-time"
import { localizeMarkdown } from "../../ui/in-text-time-markdown"
import { LocalizedText } from "../../ui/localized-text"
import { genericOutputIsData } from "../../util/generic-output"
import type { TuiTextClickHandler } from "@opencode-ai/plugin/tui"
import { secondTicker } from "../../util/ticker"
import { RunningToolProgress } from "./tool-live-progress"
import { copyText, isClick, onClick } from "../../ui/click"
import { DialogModel } from "../../component/dialog-model"
import { TranscriptFilter } from "./transcript-filter"
import { toolOutputRowID, TranscriptDisclosure } from "./transcript-disclosure"
import { createFindFold } from "./find-fold"
import { COLLAPSE_HINT, markCollapsed, markPart, markTranscript } from "../../ui/collapsed-copy"
import {
  deliveryBadge,
  inboxWake,
  promptDeliveries,
  queueWait,
  transcriptOrder,
  turnWork,
  type PromptDelivery,
  type TurnWork,
} from "./prompt-delivery"
import {
  createFooterLayout,
  FooterDetails,
  overruledDetail,
  profileDetails,
  promptDetails,
  stepProfile,
  unlessOff,
  type PromptRead,
} from "./message-footer"
import { DialogTranscriptFilter } from "./dialog-transcript-filter"
import { ChatVisibilitySaveControls } from "./chat-visibility-save"
import { ChatVisibilityStrip } from "./chat-visibility-strip"
import { ChatFindBar, chatFindBarRows } from "./chat-find-bar"
import { useSessionFind } from "./find-session"
import { findBarStatus } from "./find-status"
import { findAffixedDisplay, type FindDisplay } from "./find-preview-render"
import { findBodyKey, findBodyOrdinal, indexLoadedFindBodies, projectOlderFindBody } from "./find-body-index"
import { savedContextRowID, userBodyKey, userBodySources } from "./find-projection"
import { shownOpenQuestions, splitOpenQuestions } from "../../util/open-questions"
import { openSavedContext, SAVED_CONTEXT, splitSavedContext } from "../../util/saved-context"
import { createQuestionMarks } from "./question-marks"
import { toolBodySources, type ToolBodySource } from "./find-tool-body"
import { toolCallText } from "./tool-call-text"
import type { createSessionChatVisibility } from "./session-chat-visibility"
import type { ThinkingMode } from "./transcript-visibility"
import { usePromptAdmission, type Refusal } from "../../prompt/admission"

addDefaultParsers(parsers.parsers)

const GO_UPSELL_FREE_TIER_LAST_SEEN_AT = "go_upsell_last_seen_at"
const GO_UPSELL_FREE_TIER_DONT_SHOW = "go_upsell_dont_show"
const GO_UPSELL_ACCOUNT_RATE_LIMIT_LAST_SEEN_AT = "go_upsell_account_rate_limit_last_seen_at"
const GO_UPSELL_ACCOUNT_RATE_LIMIT_DONT_SHOW = "go_upsell_account_rate_limit_dont_show"
const GO_UPSELL_WINDOW = 86_400_000 // 24 hrs
const GO_UPSELL_PROVIDERS = new Set(["opencode", "opencode-go"])

export const alwaysSeparate = new WeakSet<BoxRenderable>()

type RetryAction = Extract<SessionStatus, { type: "retry" }>["action"]

function goUpsellKeys(action: RetryAction) {
  if (!action) return
  if (!GO_UPSELL_PROVIDERS.has(action.provider)) return
  if (action.reason === "free_tier_limit") {
    return {
      lastSeenAt: GO_UPSELL_FREE_TIER_LAST_SEEN_AT,
      dontShow: GO_UPSELL_FREE_TIER_DONT_SHOW,
    }
  }
  if (action.reason === "account_rate_limit") {
    return {
      lastSeenAt: GO_UPSELL_ACCOUNT_RATE_LIMIT_LAST_SEEN_AT,
      dontShow: GO_UPSELL_ACCOUNT_RATE_LIMIT_DONT_SHOW,
    }
  }
}

const sessionBindingCommands = [
  "session.rename",
  "session.timeline",
  "session.fork",
  "session.compact",
  "session.undo",
  "session.undo.messages",
  "session.undo.files",
  "session.redo",
  "session.sidebar.toggle",
  "session.sidebar.pin_title",
  "session.sidebar.session_id",
  "session.toggle.conceal",
  "session.toggle.timestamps",
  "session.toggle.turn_time",
  "session.toggle.turn_duration",
  "session.toggle.thinking",
  "session.toggle.provenance",
  "session.toggle.actions",
  "session.toggle.machine_messages",
  "session.toggle.scrollbar",
  "session.toggle.generic_tool_output",
  "background.activity",
  "session.transcript_filter",
  "session.first",
  "session.last",
  "session.messages_last_user",
  "session.hidden.above",
  "session.hidden.above.100",
  "session.hidden.below",
  "session.hidden.below.100",
  "session.hidden.all",
  "session.message.next",
  "session.message.previous",
  "session.block.next",
  "session.block.previous",
  "session.landmark.next",
  "session.landmark.previous",
  "messages.copy",
  "session.copy",
  "session.export",
  "session.child.first",
  "session.parent",
  "session.child.next",
  "session.child.previous",
] as const

const sessionGlobalBindingCommands = [
  "session.page.up",
  "session.page.down",
  "session.line.up",
  "session.line.down",
  "session.half.page.up",
  "session.half.page.down",
] as const

const sessionGlobalUnfocusedBindingCommands = ["session.first", "session.last"] as const

// keep_scroll_on_submit set in tui.json decides on every start and /keep-scroll then lasts until
// opencode exits, across sessions; unset, /keep-scroll is remembered in kv.json.
const [keepScrollToggled, setKeepScrollToggled] = createSignal<boolean>()
// Footer toggles over elements tui.json decides, by "element.type"; they last until opencode exits.
const [footerOverrides, setFooterOverrides] = createSignal<Record<string, boolean>>({})

const context = createContext<{
  find: ReturnType<typeof useSessionFind>
  questionMarks: ReturnType<typeof createQuestionMarks>
  width: number
  sessionID: string
  textClick: (event: MouseEvent) => boolean
  conceal: () => boolean
  thinkingMode: () => ThinkingMode
  filter: () => TranscriptFilter.Selection
  toolEligible: (part: ToolPart) => boolean
  /** Whether a call stored as unfinished can still be running. Only then does it spin or count on. */
  live: (part: ToolPart) => boolean
  hydrateTaskHistory: (sessionID: string) => void
  footer: (element: TuiConfig.FooterElement, type: TuiConfig.TimestampType, id: string, partID?: string) => boolean
  showGenericToolOutput: (tool?: string) => boolean
  diffWrapMode: () => "word" | "none"
  providers: () => ReadonlyMap<string, Provider>
  sync: ReturnType<typeof useSync>
  tui: ReturnType<typeof useTuiConfig>
  messageActions: (messageID: string, partID?: string) => void
  /** How the background command with this ID ended, once the session was told. */
  backgroundEnd: ReturnType<typeof createBackgroundEnds>
}>()

function use() {
  const ctx = useContext(context)
  if (!ctx) throw new Error("useContext must be used within a Session component")
  return ctx
}

function findUserTimes(_message: UserMessage, parts: readonly Part[]) {
  const head = vibetermHead([...parts])
  return TranscriptFilter.userKind(parts) === "notices" || parts.some(isReceipt) || !!head && machineDelivery(head)
}

function findTextRef(messageID: string, anchorID: string, key: string, ordinal: number, eligible?: () => boolean) {
  const ctx = use()
  return (target: TextRenderable) => ctx.find.bindText(target, {
    id: findBodyKey(messageID, { key }, "root"), messageID, anchorID, ordinal,
  }, eligible)
}

function findAffixedRef(leaf: { messageID: string; anchorID: string; key: string; ordinal: number }, source: () => string, prefix: () => string) {
  const ctx = use()
  return (target: TextRenderable) => ctx.find.bindPreview(target, {
    id: findBodyKey(leaf.messageID, { key: leaf.key }, "root"), ...leaf,
  }, () => findAffixedDisplay(target, source(), prefix()))
}

function findRichRef(messageID: string, anchorID: string, key: string, ordinal: number, times?: ReturnType<typeof localizeMarkdown>, eligible?: () => boolean) {
  const ctx = use()
  return (target: Renderable) => {
    times?.ref(target)
    if (!(target instanceof MarkdownRenderable || target instanceof CodeRenderable)) return
    ctx.find.bindRich(target, (subKey, leaf) => ({
      id: findBodyKey(messageID, { key }, subKey), messageID, anchorID, ordinal: ordinal + leaf,
    }), eligible)
  }
}

export function Session(props: {
  textClicks: { readonly active: boolean; readonly run: TuiTextClickHandler }
  chatVisibility: ReturnType<typeof createSessionChatVisibility>
  onStartupFailure?: (sessionID: string) => void
}) {
  const setEpilogue = useEpilogue()
  const clipboard = useClipboard()
  const writeExport = async (file: string, content: string) => {
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, content)
  }
  const pluginRuntime = usePluginRuntime()
  const route = useRouteData("session")
  const { navigate } = useRoute()
  const sync = useSync()
  const event = useEvent()
  const project = useProject()
  const paths = useTuiPaths()
  const backgroundFork = useBackgroundFork()
  const tuiConfig = useTuiConfig()
  const kv = useKV()
  const { theme, syntax } = useTheme()
  const promptRef = usePromptRef()
  const args = useArgs()
  const activity = promptRef.activity
  const session = createMemo(() => sync.session.get(route.sessionID))
  const location = createMemo(() => {
    const current = session()
    return current ? { directory: current.directory, workspaceID: current.workspaceID } : undefined
  })

  createEffect(() => {
    const title = localizeTitle(session()?.title ?? "", 50, tuiConfig.datetime_format)
    setEpilogue(sessionEpilogue({ ...title, sessionID: session()?.id }))
  })
  onCleanup(() => setEpilogue())
  const children = createMemo(() => {
    const parentID = session()?.parentID ?? session()?.id
    return sync.data.session
      .filter((x) => x.parentID === parentID || x.id === parentID)
      .toSorted((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  })
  const subagentOrdering = () => tuiConfig.subagent?.order ?? "created"
  const subagents = createMemo(() =>
    subagentOrder(sync.data.session, session()?.parentID ?? route.sessionID, sync.data.session_status, subagentOrdering()),
  )
  const subagentPosition = createMemo(() => ({
    index: subagents().findIndex((x) => x.id === route.sessionID) + 1,
    total: subagents().length,
  }))
  const subagentPrompt = () => tuiConfig.subagent?.prompt ?? false
  const messages = createMemo(() => sync.data.message[route.sessionID] ?? [])
  const messagesBeforeRevert = () => {
    const messageID = session()?.revert?.messageID
    if (!messageID) return messages()
    const index = messages().findIndex((message) => message.id === messageID)
    return index === -1 ? messages() : messages().slice(0, index)
  }
  const foregroundTasks = createMemo(() =>
    sync.data.capabilities.experimentalBackgroundSubagents
      ? messages().flatMap((message) =>
          (sync.data.part[message.id] ?? []).filter(
            (part): part is ToolPart =>
              part.type === "tool" &&
              part.tool === "task" &&
              part.state.status === "running" &&
              part.state.metadata?.background !== true,
          ),
        )
      : [],
  )
  const permissions = createMemo(() => {
    if (session()?.parentID) return []
    return children().flatMap((x) => sync.data.permission[x.id] ?? [])
  })
  const questions = createMemo(() => {
    if (session()?.parentID) return []
    return children().flatMap((x) => sync.data.question[x.id] ?? [])
  })
  const visible = createMemo(
    () => (!session()?.parentID || subagentPrompt()) && permissions().length === 0 && questions().length === 0,
  )
  const [columnHeight, setColumnHeight] = createSignal<number>()
  const showBackground = () => tuiConfig.background_activity?.show ?? true
  createEffect(() => {
    if (showBackground()) onCleanup(sdk.background.watch(route.sessionID))
  })
  const promptSpace = createMemo(() => {
    const height = columnHeight()
    if (height === undefined) return
    const background = showBackground()
      ? backgroundHeight(sdk.background.items().length, tuiConfig.background_activity?.max_rows)
      : 0
    return TuiLayout.sessionPromptSpace(height, find.find.isOpen() ? chatFindBarRows(contentWidth()) : undefined) - background
  })
  const disabled = createMemo(() => permissions().length > 0 || questions().length > 0)

  const hidden = createMemo(() => {
    const value = sync.session.hidden(route.sessionID)
    return value && value.count > 0 ? value : undefined
  })

  const deliveries = createMemo(() => {
    const status = sync.data.session_status?.[route.sessionID]
    return promptDeliveries(messagesBeforeRevert(), {
      gap: hidden()?.head,
      busy: (status?.type ?? "idle") !== "idle",
      paused: status?.paused !== undefined,
      inbox: (messageID) => inboxWake(sync.data.part[messageID] ?? []),
    })
  })

  // The only step whose calls can still run: the newest one of a session that is not idle. A call that an OpenCode killed
  // in the middle left as running, never does.
  const liveStep = createMemo(() =>
    (sync.data.session_status?.[route.sessionID]?.type ?? "idle") === "idle"
      ? undefined
      : messagesBeforeRevert().findLast((message) => message.role === "assistant")?.id,
  )

  // Looked up only while a prompt is queued, which is the only place that names it.
  const queuedBehind = createMemo(() =>
    [...deliveries().values()].some((delivery) => delivery.state === "queued")
      ? turnWork(messagesBeforeRevert(), (messageID) => sync.data.part[messageID] ?? [])
      : [],
  )

  const appliedStep = (applied: AppliedNextTurn) => {
    if (!applied.inputID) return
    const read = deliveries().get(applied.inputID)
    return overrideInputStep(read && "step" in read ? read.step : undefined, sync.data.part[applied.inputID] ?? [])
  }

  // The messages as drawn: a prompt stays at the bottom until a step reads it, then sits just before that step. What a
  // revert took keeps its stored order at the end, so an index from the revert on is the same in `messages()`.
  const transcript = createMemo(() => {
    const kept = messagesBeforeRevert()
    const ordered = transcriptOrder(kept, {
      gap: hidden()?.head,
      waits: (messageID) => {
        const parts = sync.data.part[messageID] ?? []
        return (
          TranscriptFilter.userKind(parts) === "prompts" &&
          parts.some((part) => part.type === "file" || (part.type === "text" && !part.synthetic))
        )
      },
    })
    return ordered === kept ? messages() : [...ordered, ...messages().slice(kept.length)]
  })

  const admission = usePromptAdmission()
  const submitting = createMemo(() => {
    const entries = admission.entries(route.sessionID).filter((entry) => !entry.delivery && entry.state !== "rejected")
    const positions = new Map<string | undefined, SubmittingEntry[]>()
    const pending = new Set(entries.map((entry) => entry.messageID))
    if (!entries.length) return { positions, pending }
    const byID = new Map(messages().map((message) => [message.id, message]))
    const position = (entry: SubmittingEntry) => byID.get(entry.messageID) ?? { id: entry.messageID, time: entry.time }
    const visible = messagesBeforeRevert()
    const drawn = transcript().slice(0, visible.length)
    for (const entry of entries) {
      const message = byID.get(entry.messageID)
      if (message && !visible.includes(message)) continue
      const key = position(entry)
      // No step has read it yet, so only a newer prompt goes below it.
      const before = message ?? drawn.find((item) => item.role === "user" && compareMessage(key, item) < 0)
      const group = positions.get(before?.id)
      if (group) group.push(entry)
      if (!group) positions.set(before?.id, [entry])
    }
    for (const group of positions.values()) group.sort((a, b) => compareMessage(position(a), position(b)))
    return { positions, pending }
  })

  const backgroundEnd = createBackgroundEnds(messagesBeforeRevert, (messageID) => sync.data.part[messageID] ?? [])

  // A refused prompt stands where it would have been stored: before the first message that came after it was sent.
  const refused = createMemo(() => {
    const positions = new Map<string | undefined, Refusal[]>()
    const refusals = admission.refusals(route.sessionID)
    if (!refusals.length) return positions
    const drawn = transcript().slice(0, messagesBeforeRevert().length)
    for (const refusal of refusals) {
      const before = drawn.find((item) => item.time.created > refusal.time.created)?.id
      positions.set(before, [...(positions.get(before) ?? []), refusal])
    }
    return positions
  })

  const lastAssistant = createMemo(() => {
    return messages().findLast((x) => x.role === "assistant")
  })

  const dimensions = useTerminalDimensions()
  const [sidebar, setSidebar] = kv.signal<"auto" | "hide">("sidebar", "auto")
  const [sidebarOpen, setSidebarOpen] = createSignal(false)
  const [conceal, setConceal] = createSignal(true)
  const chat = () => props.chatVisibility.session(route.sessionID)
  const thinkingMode = () => chat().thinkingMode()
  const [filterStore, setFilterStore] = createStore(chat().selection())
  createEffect(() => setFilterStore(reconcile(chat().selection())))
  const filter = (): TranscriptFilter.Selection => filterStore
  const exportDefaults = createMemo(() => TranscriptFilter.resolve(tuiConfig, kv))
  const cycleThinking = () => {
    const mode = thinkingMode()
    chat().patch({ thinking: mode === "stream" ? "header" : mode === "header" ? "compact" : "stream" })
  }
  const cycleTools = () => {
    const mode = chat().toolsMode()
    chat().patch({ tools_mode: mode === "all" ? "important" : mode === "important" ? "compact" : "all" })
  }
  const toggleMachineMessages = () => chat().toggleKind("machine_prompts")
  let chatVisibilityOpen = false
  createEffect(
    on(disabled, (blocked) => {
      if (blocked && chatVisibilityOpen) dialog.clear({ restoreFocus: false })
    }),
  )
  const openChatVisibility = () => {
    if (disabled()) return
    const sessionID = route.sessionID
    const current = props.chatVisibility.session(sessionID)
    const save = props.chatVisibility.save
    const content = () => (
      <DialogTranscriptFilter
        sessionID={sessionID}
        controls={{
          selection: current.selection,
          thinking: current.thinkingMode,
          toolsMode: current.toolsMode,
          toggleKind: current.toggleKind,
          toggleName(kind, name, pin = []) {
            if (kind === "tools") {
              if (name !== undefined) return current.toggleName({ kind, name })
              return current.toggleOther({ kind, pin })
            }
            const action = TranscriptFilter.FileActions.find((item) => item.key === name)
            if (action) current.toggleName({ kind, name: action.key })
          },
          source(field) {
            if (Object.hasOwn(current.snapshot().fields, field)) return
            const settings = props.chatVisibility.read(sessionID)
            if (settings?.status === "ok") return settings.fields[field]?.source
          },
          cycleThinking,
          cycleTools,
        }}
        save={<ChatVisibilitySaveControls controller={save} />}
        saveActions={save.actions()}
      />
    )
    dialog.replace(content, () => {
      chatVisibilityOpen = false
    })
    chatVisibilityOpen = true
  }
  const [showScrollbar, setShowScrollbar] = kv.signal("scrollbar_visible", false)
  const [diffWrapMode] = kv.signal<"word" | "none">("diff_wrap_mode", "word")
  const [_animationsEnabled, _setAnimationsEnabled] = kv.signal("animations_enabled", true)
  const showGenericToolOutput = (tool?: string) =>
    TuiConfig.genericToolOutputShown({
      config: tuiConfig.tool_output,
      tool,
      saved: kv.get("generic_tool_output_visibility", false),
      toggled: chat().genericOutputOverride(),
    })

  const wide = createMemo(() => dimensions().width > TuiLayout.Session.wideWidth)
  const sidebarVisible = createMemo(() =>
    TuiLayout.sessionSidebarVisible({
      width: dimensions().width,
      sidebar: sidebar(),
      open: sidebarOpen(),
      child: !!session()?.parentID && !tuiConfig.subagent?.sidebar,
    }),
  )
  // Read without kv.signal: its in-memory default would be persisted by the next
  // unrelated kv.set and then shadow later tui.json edits.
  const keepScrollOnSubmit = createMemo<boolean>(
    () => keepScrollToggled() ?? tuiConfig.keep_scroll_on_submit ?? kv.get("keep_scroll_on_submit", false),
  )
  // An element set in tui.json (`footer`, the legacy `timestamps` list for time, or legacy `turn_timing`
  // for turns) decides on every
  // start and its toggle lasts until exit: kv.json usually already holds a "timestamps" value, persisted
  // alongside any other kv write, which would mask the config. Unset, the toggles persist in kv.
  const footerSelections = createMemo(() =>
    TuiConfig.footerSelections(tuiConfig, {
      timestamps: kv.get("timestamps", "hide") === "show",
      turnTime: kv.get("turn_timing_time"),
      turnDuration: kv.get("turn_timing_duration"),
    }),
  )
  const footerToggled = (element: TuiConfig.FooterElement, type: TuiConfig.TimestampType) =>
    footerOverrides()[`${element}.${type}`] ?? TuiConfig.footerSelects(footerSelections()[element], type)
  const toggleFooter = (
    element: TuiConfig.FooterElement,
    type: TuiConfig.TimestampType,
    persist: (show: boolean) => void,
  ) => {
    const show = !footerToggled(element, type)
    if (!TuiConfig.footerConfigured(tuiConfig, element, type)) return persist(show)
    // Toggling back to what tui.json selects restores it exactly, 'important' included.
    const configured = TuiConfig.footerSelects(footerSelections()[element], type)
    setFooterOverrides((overrides) => {
      const next = { ...overrides, [`${element}.${type}`]: show }
      if (show === configured) delete next[`${element}.${type}`]
      return next
    })
    if (show !== configured)
      toast.show({
        message: `${show ? "Showing" : "Hiding"} ${type === "user" ? "prompt" : "turn"} ${element === "time" ? "times" : "durations"} until opencode exits: tui.json decides them`,
        variant: "info",
      })
  }
  const landmarks = createMemo(() =>
    Object.values(footerSelections()).some((selection) => selection.important)
      ? navigationTargets(transcript(), (messageID) => sync.data.part[messageID] ?? [], "landmark")
      : undefined,
  )
  const footer = (element: TuiConfig.FooterElement, type: TuiConfig.TimestampType, id: string, partID?: string) =>
    footerOverrides()[`${element}.${type}`] ??
    TuiConfig.footerShows(footerSelections()[element], type, () =>
      // A prompt still on its way is one before the transcript has it.
      submitting().pending.has(id) || isLandmark(landmarks() ?? new Set(), sync.data.part[id] ?? [], id, partID),
    )
  const [sidebarRows, setSidebarRows] = createSignal<number>()
  const [bottomRows, setBottomRows] = createSignal(0)
  // With sidebar.float, a sidebar short enough to end above an empty prompt lies over the transcript, which then has
  // the whole width. A longer prompt or a question takes rows from the sidebar, which scrolls, and never docks it:
  // docking changes the width of everything.
  const sidebarFloats = createMemo(() => {
    const rows = sidebarRows()
    if (!tuiConfig.sidebar?.float || !wide() || rows === undefined) return false
    return rows <= dimensions().height - TuiLayout.sessionPromptMinRows({
      min: tuiConfig.prompt?.min_height,
      max: tuiConfig.prompt?.max_height,
      height: dimensions().height,
    })
  })
  const contentWidth = createMemo(() =>
    TuiLayout.sessionContentWidth(dimensions().width, sidebarVisible() && !sidebarFloats()),
  )
  const providers = createMemo(() => Model.index(sync.data.provider))

  const scrollAcceleration = createMemo(() => getScrollAcceleration(tuiConfig))
  const toast = useToast()
  // Disclosure may remount a Task renderer, but it must not retry child history in the same view.
  const requestedTaskHistory = new Set<string>()
  const boundHistory = tuiConfig.transcript.bound_offscreen_history
  const routeTaskHistory = createMemo(on(() => route.sessionID, () => new Set<string>()))
  const hydrateTaskHistory = (sessionID: string) => {
    const requested = boundHistory ? routeTaskHistory() : requestedTaskHistory
    if (boundHistory ? sync.session.resident(sessionID) : sync.data.message[sessionID] !== undefined) return
    if (requested.has(sessionID)) return
    requested.add(sessionID)
    void sync.session
      .sync(sessionID)
      .then(() => {
        if (boundHistory) requested.delete(sessionID)
      })
      .catch((error: unknown) =>
        toast.show({ message: `Subagent ${sessionID} not loaded: ${errorMessage(error)}`, variant: "error" }),
      )
  }
  const sdk = useSDK()
  const editor = useEditorContext()

  createComputed(on(() => route.sessionID, (id) => onCleanup(sync.session.hold(id))))
  createEffect(() => {
    const sessionID = route.sessionID
    let disposed = false
    onCleanup(() => { disposed = true })
    const stale = () => boundHistory && (disposed || route.sessionID !== sessionID)
    void (async () => {
      const previousWorkspace = untrack(() => project.workspace.current())
      const result = await sdk.client.session.get({ sessionID }, { throwOnError: true })
      if (stale()) return
      if (!result.data) {
        if (route.sessionID === sessionID) props.onStartupFailure?.(sessionID)
        toast.show({
          message: `Session not found: ${sessionID}`,
          variant: "error",
          duration: 5000,
        })
        navigate({ type: "home" })
        return
      }

      if (result.data.workspaceID !== previousWorkspace) {
        project.workspace.set(result.data.workspaceID)

        // Sync all the data for this workspace. Note that this
        // workspace may not exist anymore which is why this is not
        // fatal. If it doesn't we still want to show the session
        // (which will be non-interactive)
        try {
          await sync.bootstrap({ fatal: false })
        } catch {}
        if (stale()) return
      }
      editor.reconnect(result.data.directory)
      await sync.session.sync(sessionID)
      if (!stale() && route.sessionID === sessionID && scroll) scroll.scrollBy(100_000)
    })().catch((error) => {
      if (stale() || route.sessionID !== sessionID) return
      props.onStartupFailure?.(sessionID)
      toast.show({
        message: errorMessage(error),
        variant: "error",
        duration: 5000,
      })
      navigate({ type: "home" })
    })
  })

  let lastSwitch: string | undefined = undefined
  event.on("message.part.updated", (evt) => {
    const part = evt.properties.part
    if (part.type !== "tool") return
    if (part.sessionID !== route.sessionID) return
    if (part.state.status !== "completed") return
    // Pruning publishes an old tool call again; nobody leaves plan mode then.
    if (part.state.time.compacted) return
    if (part.id === lastSwitch) return

    const name = part.tool === "plan_exit" ? "build" : part.tool === "plan_enter" ? "plan" : undefined
    if (!name) return
    lastSwitch = part.id
    // Not picked by hand: the message the tool writes, before or after this, can still bring its model.
    batch(() => {
      const before = local.chosen()
      local.agent.set(name)
      if (local.chosen() !== before) local.adopted().pick = local.chosen()
    })
  })

  let seeded = false
  let scroll: ScrollBoxRenderable
  let prompt: PromptRef | undefined
  const [composer, setComposer] = createSignal<PromptRef>()

  // Applying a pending revert per session: while it runs, undo, redo and a second apply wait. A failure
  // is kept for the revert it was about, so the card offers a retry until the revert changes.
  const [revertApply, setRevertApply] = createStore<
    Record<string, { status: "applying" | "failed"; messageID: string } | undefined>
  >({})
  const applyingRevert = () => revertApply[route.sessionID]?.status === "applying"
  const revertApplyFailed = () => {
    const entry = revertApply[route.sessionID]
    return entry?.status === "failed" && entry.messageID === session()?.revert?.messageID
  }
  const sessionIdle = () => (sync.data.session_status?.[route.sessionID]?.type ?? "idle") === "idle"
  const canApplyRevert = () => revertRecovering(sync, route.sessionID) ||
    (!!session()?.revert?.messageID && sessionIdle() && !applyingRevert())
  // Makes the pending revert permanent. It never touches the composer draft and starts no turn.
  const applyRevert = () => {
    const sessionID = route.sessionID
    if (revertRecovering(sync, sessionID)) {
      void queueRevert({ sync, toast, sessionID }, async () => false)
      return
    }
    const cut = session()?.revert
    if (!cut || !canApplyRevert()) return
    const { messageID, partID } = cut
    setRevertApply(sessionID, { status: "applying", messageID })
    void queueRevert({ sync, toast, sessionID }, async (lifetime) => {
      const current = sync.session.get(sessionID)?.revert
      if (current?.messageID !== messageID || current.partID !== partID) {
        toast.show({ variant: "warning", message: "The undo changed. Review it before applying it." })
        return false
      }
      return applyRevertSession({ sync, sdk, toast, sessionID, lifetime, confirmed: revertComposer.applied })
    }).then((applied) => setRevertApply(sessionID, applied ? undefined : { status: "failed", messageID }))
  }

  let revertViewOpen = true
  onCleanup(() => { revertViewOpen = false })
  const revertComposer = createRevertComposer({ sync, sessionID: route.sessionID, prompt: () => prompt })
  const undo = (files: boolean) => {
    const sessionID = route.sessionID
    const current = () => revertViewOpen && route.sessionID === sessionID
    const press = revertComposer.press()
    const turn = pressedTurn({ sync, event, sessionID })
    dialog.clear()
    void queueRevert({ sync, toast, sessionID }, async (lifetime) => {
      const select = () => {
        if (!requirePromptHistory(sync, toast, sessionID)) return
        const target = promptTarget(
          sync.data.message[sessionID] ?? [],
          { cut: sync.session.get(sessionID)?.revert?.messageID, gap: sync.session.hidden(sessionID) },
          (item) => item.role === "user",
        )
        if (typeof target !== "string") return target
        toast.show({ variant: "warning", message: target === "hidden"
          ? "Load all hidden messages before undoing another message."
          : "The reverted message is missing." })
      }
      const beforeAbort = select()
      if (!beforeAbort) return false
      const stopping = turn.state() === "pressed"
      if (stopping) {
        const answer = await lifetime.wait(
          sdk.client.session.abort({ sessionID, requester: "tui-revert" }).catch((error: unknown) => ({ error })),
        )
        if (!answer.error) turn.stopped()
        if (!current()) return false
      }
      if (turn.state() === "another") {
        toast.show({ variant: "warning", message: "Not undone: another turn is running now. Press again to stop it and undo." })
        return false
      }
      const message = stopping ? select() : beforeAbort
      if (!message) return false
      const result = await revertSession({
        sync,
        sdk,
        toast,
        sessionID,
        lifetime,
        messageID: message.id,
        files,
        confirmed: () => press.undone(message),
      })
      if (current()) toBottom()
      return result
    }).finally(press.release)
  }

  // An unqueued prompt goes back to the composer above anything typed there since, as a prompt that failed to
  // send does.
  const restorePrompt = (draft: PromptInfo, options?: Parameters<PromptRef["set"]>[1]) => {
    const current = prompt?.current
    if (!prompt || !current) return
    if (!current.input && current.parts.length === 0) return prompt.set(draft, options)
    const merged = mergeFailedPrompt(draft, current)
    if (merged) prompt.set(merged.prompt)
  }
  onCleanup(promptRef.hold(() => (disabled() ? { disabled: applyingRevert() } : undefined)))
  const bind = (r: PromptRef | undefined) => {
    prompt = r
    setComposer(r)
    promptRef.set(r)
    // The text it held before is put back in it after this.
    if (r) queueMicrotask(revertComposer.mounted)
    if (seeded || !r) return
    seeded = true
    if (route.prompt) return r.set(route.prompt)
    // A background fork from the last prompt leaves that prompt here for whichever TUI opens the session first.
    void takeDraft(paths.state, route.sessionID).then((draft) => draft && restorePrompt(draft.prompt))
  }
  const keymap = useOpencodeKeymap()
  const dialog = useDialog()
  const renderer = useRenderer()
  const textClick = transcriptClick({
    renderer,
    sessionID: route.sessionID,
    enabled: () => props.textClicks.active && dialog.stack.length === 0,
    run: props.textClicks.run,
    time: (event) => {
      if (dialog.stack.length > 0 || idUnder(renderer.currentRenderBuffer, event)) return false
      const time = timeUnder(event, true)
      if (!time) return false
      void DialogAlert.show(dialog, "Time", describeTime(time, Date.now(), tuiConfig.datetime_format))
      return true
    },
  })

  event.on("session.status", (evt) => {
    if (evt.properties.sessionID !== route.sessionID) return
    if (evt.properties.status.type !== "retry") return
    if (!evt.properties.status.action) return
    if (dialog.stack.length > 0) return

    const keys = goUpsellKeys(evt.properties.status.action)
    if (!keys) return

    const seen = kv.get(keys.lastSeenAt)
    if (typeof seen === "number" && Date.now() - seen < GO_UPSELL_WINDOW) return

    if (kv.get(keys.dontShow)) return

    void DialogRetryAction.show(dialog, evt.properties.status.action).then((dontShowAgain) => {
      if (dontShowAgain) kv.set(keys.dontShow, true)
      kv.set(keys.lastSeenAt, Date.now())
    })
  })

  // Where messages_last left a scrolled-up reader, for messages_first to
  // return to. Any other navigation command or wheel scroll drops it.
  let scrollReturn: ScrollReturn<Renderable> | undefined
  const observeTranscriptScroll = (view: ScrollBoxRenderable, move: () => void) => {
    if (!activity.observed || view.isDestroyed || !view.parent || !view.visible || find.olderView()) {
      move()
      return
    }
    const sessionID = route.sessionID
    const top = view.scrollTop
    move()
    if (route.sessionID === sessionID && view.scrollTop !== top) activity.emit("transcript-scroll", sessionID)
  }

  // Runs a command that moves the transcript. Only a key press counts as the person's own move; a dispatched command
  // has no raw input.
  const moveTranscript = (move: () => void) => (ctx: CommandContext<Renderable, KeyEvent>) => {
    if (ctx.event.name !== "command" && ctx.event.raw) observeTranscriptScroll(scroll, move)
    else move()
  }
  const scrollTranscript = (distance: () => number) =>
    moveTranscript(() => {
      scrollReturn = undefined
      scroll.scrollBy(distance())
      dialog.clear()
    })
  const viewAtBottom = () => scroll.scrollTop >= scroll.scrollHeight - scroll.viewport.height - 1
  const viewTop = () => {
    const child = scroll.getChildren().find((child) => child.y + child.height > scroll.viewport.y)
    return child && { anchor: child, offset: child.y - scroll.viewport.y }
  }

  // Brings the next or previous block to the top of the viewport, one row
  // below its edge. Past the last block the view returns to the bottom and
  // follows new output again; before the first it goes to the top.
  const scrollToBlock = (scope: NavigationScope, direction: "next" | "prev") => moveTranscript(() => {
    dialog.clear()
    scrollReturn = undefined
    const targets = navigationTargets(transcript(), (messageID) => sync.data.part[messageID] ?? [], scope)
    const anchor = scroll.y + 1
    const target = pickNavigationTarget(
      scroll.getChildren().filter((child) => child.visible && targets.has(child.id)),
      anchor,
      direction,
    )
    if (target) return scroll.scrollBy(target.y - anchor)
    scroll.scrollTo(direction === "next" ? scroll.scrollHeight : 0)
  })

  const historyError = () => sync.data.history_error[route.sessionID]
  const [retryingHistory, setRetryingHistory] = createSignal(false)
  function retryHistory() {
    if (retryingHistory()) return
    setRetryingHistory(true)
    void sync.session
      .sync(route.sessionID)
      .catch((error: unknown) => toast.show({ message: errorMessage(error), variant: "error", duration: 5000 }))
      .finally(() => setRetryingHistory(false))
  }

  // Loading into the gap above the viewport would slide the transcript under a
  // fixed scrollTop, so the first visible block is put back on the row it was
  // on. The scroll position is set, not adjusted, so another layout listener
  // correcting the same change cannot make it move twice.
  async function loadHidden(edge: HiddenEdge, size?: number) {
    dialog.clear()
    if (!hidden()) return
    const atBottom = scroll.scrollTop >= scroll.scrollHeight - scroll.viewport.height - 1
    const anchor = atBottom
      ? undefined
      : scroll.getChildren().find((child) => child.y + child.height > scroll.viewport.y)
    const row = anchor ? anchor.y - scroll.viewport.y : 0
    const before = messages().length
    await sync.session.load(route.sessionID, edge, size)
    if (!anchor || messages().length === before) return
    renderer.root.once("layout-changed", () => {
      if (scroll.isDestroyed || anchor.isDestroyed) return
      scroll.scrollTo(anchor.getLayoutNode().getComputedLayout().top - row)
    })
  }

  function moveToMessage(messageID: string, view: ScrollBoxRenderable | undefined = scroll) {
    const target = view?.getChildren().find((child) => child.visible && child.id === messageID)
    if (!target || !view) return false
    scrollReturn = undefined
    view.scrollBy(target.y - view.y - 1)
    return true
  }

  let bottomSnap: ReturnType<typeof setTimeout> | undefined
  let originalJump: AbortController | undefined
  createEffect(on(() => route.sessionID, () => originalJump?.abort(), { defer: true }))
  onCleanup(() => {
    clearTimeout(bottomSnap)
    originalJump?.abort()
  })

  async function jumpToOriginal(messageID: string) {
    if (originalJump && !originalJump.signal.aborted) return
    clearTimeout(bottomSnap)
    if (find.olderView() ? olderScroll && moveToMessage(messageID, olderScroll) : moveToMessage(messageID)) return

    const sessionID = route.sessionID
    const attempt = new AbortController()
    const signal = AbortSignal.any([attempt.signal, AbortSignal.timeout(30_000)])
    const current = () => !attempt.signal.aborted && route.sessionID === sessionID && !scroll.isDestroyed
    const known = () => messages().some((message) => message.id === messageID)
    const showError = (message: string) => {
      if (current()) toast.show({ message, variant: "warning" })
    }
    originalJump = attempt
    try {
      while (current() && !known() && hidden()) {
        if (hidden()?.loading) return showError("History is already loading. Try again when it finishes.")
        const before = messages().length
        await sync.session.load(sessionID, "below", undefined, signal)
        if (!known() && hidden() && messages().length === before)
          return showError("Could not load older history. Try again.")
      }
      if (!current()) return
      if (!known()) return showError("The original message is no longer available in this session.")

      if (find.olderView()) find.focus.close()
      // The page is in sync now, but its rows and the scroll anchor settle on the next frame.
      renderer.once(CliRenderEvents.FRAME, () => {
        if (current() && !moveToMessage(messageID)) showError("The original message is not visible in this transcript.")
      })
      renderer.requestRender()
    } catch (error) {
      showError(`Could not load the original message: ${errorMessage(error)}`)
    } finally {
      if (originalJump === attempt) originalJump = undefined
    }
  }

  function toBottom() {
    clearTimeout(bottomSnap)
    bottomSnap = setTimeout(() => {
      if (!scroll || scroll.isDestroyed) return
      scroll.scrollTo(scroll.scrollHeight)
    }, 50)
  }

  function onPromptSubmit() {
    keepStartupPrompt()
    if (keepScrollOnSubmit()) return
    toBottom()
  }

  const local = useLocal()

  // `--prompt` of a TUI started on this session goes out once, when the session has loaded and its prompt takes it. It
  // never replaces what is in the box, and is not sent any more after another prompt or once the session was left. Then
  // it is put into a prompt for the person to send: this one, or the home screen's once this one is gone.
  const startup = useStartupPrompt()
  // Kept: when this screen is taken down, the route already names the next one.
  const shown = route.sessionID
  const waitsForSession = () => !!args.prompt && !startup.done && startup.sessionID === shown
  function keepStartupPrompt() {
    if (!args.prompt || !waitsForSession()) return
    const text = args.prompt
    startup.done = true
    // The prompt that has just sent something else empties itself after it has said so.
    queueMicrotask(() => {
      if (!composer()) return startup.giveBack()
      sayStartupUnsent("It is in the prompt.")
      restorePrompt({ input: text, parts: [] }, { holdEnter: "start" })
    })
  }
  // Below an error that is still shown, such as why this session could not be opened.
  function sayStartupUnsent(where: string) {
    const message = `The text given with --prompt was not sent. ${where}`
    const error = toast.currentToast?.variant === "error" ? toast.currentToast : undefined
    toast.show(error ? { ...error, message: `${error.message}\n${message}` } : { message, variant: "warning" })
  }
  function leaveStartupPrompt() {
    if (!waitsForSession()) return
    startup.giveBack()
    sayStartupUnsent("The home screen's prompt shows it once that is empty.")
  }
  onCleanup(leaveStartupPrompt)
  // A subagent's screen has no prompt that could send it.
  createEffect(() => {
    if (session()?.parentID && !subagentPrompt()) leaveStartupPrompt()
  })
  createEffect(() => {
    const target = composer()
    if (!target || !args.prompt || !waitsForSession()) return
    if (!sync.ready || !local.model.ready || !local.agent.current()) return
    if (sync.data.message[shown] === undefined && sync.data.history_error[shown] === undefined) return
    const handoff = target.handoff
    if (handoff && (handoff.disabled || !(handoff.ready || handoff.popup))) return
    const text = args.prompt
    untrack(() => {
      if (target.current.input || target.current.parts.length > 0) return keepStartupPrompt()
      startup.done = true
      target.set({ input: text, parts: [], mode: "normal" })
      // As the prompt holds it: it has line endings of its own.
      target.submit({ input: target.current.input })
    })
  })

  function enterChild(sessionID: string) {
    navigate({
      type: "session",
      sessionID,
    })
    const status = sync.data.session_status[sessionID]
    if (status?.type === "retry") void DialogAlert.show(dialog, "Retry Error", status.message)
  }

  function moveFirstChild() {
    const next = subagentEntry(subagents(), sync.data.session_status, subagentOrdering())
    if (next) enterChild(next.id)
  }

  function moveChild(direction: number) {
    const sessions = subagents()
    if (sessions.length === 0) return
    const next = sessions.findIndex((x) => x.id === session()?.id) + direction
    const target = sessions.at(next >= sessions.length ? 0 : next < 0 ? -1 : next)
    if (target) enterChild(target.id)
  }

  function childSessionHandler(func: () => void) {
    return () => {
      if (!session()?.parentID || dialog.stack.length > 0) return
      func()
    }
  }

  const sessionCommandList = createMemo(() => [
    {
      title: "Rename session",
      value: "session.rename",
      category: "Session",
      slash: {
        name: "rename",
      },
      run: () => {
        dialog.replace(() => <DialogSessionRename session={route.sessionID} />)
      },
    },
    {
      title: "Jump to message",
      value: "session.timeline",
      category: "Session",
      slash: {
        name: "timeline",
      },
      run: () => {
        const sessionID = route.sessionID
        dialog.replace(() => (
          <DialogTimeline
            onMove={moveToMessage}
            onOriginal={jumpToOriginal}
            sessionID={boundHistory ? sessionID : route.sessionID}
            revertComposer={revertComposer}
          />
        ))
      },
    },
    {
      title: "Fork session",
      value: "session.fork",
      category: "Session",
      slash: {
        name: "fork",
      },
      run: () => {
        const sessionID = route.sessionID
        dialog.replace(() => (
          <DialogForkFromTimeline
            onMove={(messageID) => {
              if (!messageID) return
              const child = scroll.getChildren().find((child) => {
                return child.id === messageID
              })
              if (child) scroll.scrollBy(child.y - scroll.y - 1)
            }}
            sessionID={boundHistory ? sessionID : route.sessionID}
          />
        ))
      },
    },
    ...(
      [
        ["message", "this message"],
        ["last-message", "last message"],
        ["last-prompt", "last prompt"],
      ] as const
    ).map(([point, name]) => ({
      title: `Fork in background from ${name}`,
      value: `session.fork.background.${point}`,
      category: "Session",
      slash: {
        name: `fork-in-background-from-${name.replace(" ", "-")}`,
      },
      run: () => void backgroundFork(route.sessionID, point),
    })),
    {
      title: "Compact session",
      value: "session.compact",
      category: "Session",
      slash: {
        name: "compact",
        aliases: ["summarize"],
      },
      run: () => {
        const selectedModel = local.model.current()
        if (!selectedModel) {
          toast.show({
            variant: "warning",
            message: "Connect a provider to summarize this session",
            duration: 3000,
          })
          return
        }
        void sdk.client.session
          .summarize(
            {
              sessionID: route.sessionID,
              modelID: selectedModel.modelID,
              providerID: selectedModel.providerID,
            },
            { throwOnError: true },
          )
          .catch((error: unknown) => {
            toast.show({ title: "Failed to summarize session", message: errorMessage(error), variant: "error" })
          })
        dialog.clear()
      },
    },
    {
      title: "Undo previous message",
      value: "session.undo",
      category: "Session",
      slash: {
        name: "undo",
      },
      run: () => undo(TuiConfig.revertFiles(tuiConfig.revert)),
    },
    {
      title: "Undo previous message, keep file changes",
      value: "session.undo.messages",
      category: "Session",
      slash: {
        name: "undo-messages",
      },
      run: () => undo(false),
    },
    {
      title: "Undo previous message and its file changes",
      value: "session.undo.files",
      category: "Session",
      slash: {
        name: "undo-files",
      },
      run: () => undo(true),
    },
    {
      title: "Apply revert",
      value: "session.revert.apply",
      category: "Session",
      enabled: canApplyRevert(),
      run: () => {
        dialog.clear()
        applyRevert()
      },
    },
    {
      title: "Redo",
      value: "session.redo",
      category: "Session",
      enabled: !!session()?.revert || revertQueued(sync, route.sessionID),
      slash: {
        name: "redo",
      },
      run: () => {
        dialog.clear()
        const sessionID = route.sessionID
        const press = revertComposer.press()
        void queueRevert({ sync, toast, sessionID }, async (lifetime) => {
          await sync.session.sync(sessionID, { wait: lifetime.wait })
          if (!requirePromptHistory(sync, toast, sessionID)) return false
          const revert = sync.session.get(sessionID)?.revert
          if (!revert) return false
          const history = sync.data.message[sessionID] ?? []
          const at = history.findIndex((item) => item.id === revert.messageID)
          const gap = sync.session.hidden(sessionID)
          if (gap && gap.count > 0 && (at < 0 || at < gap.head)) {
            toast.show({ variant: "warning", message: "Load the hidden messages before redoing this undo." })
            return false
          }
          if (at < 0) {
            toast.show({ variant: "warning", message: "Cannot redo: the reverted message is missing." })
            return false
          }
          const message = history.slice(at + 1).find(
            (item): item is UserMessage => item.role === "user" && !revert.kept?.includes(item.id),
          )
          const confirmed = () => press.redone(message)
          if (!message) return unrevertSession({ sync, sdk, toast, sessionID, lifetime, confirmed })
          return revertSession({ sync, sdk, toast, sessionID, lifetime, messageID: message.id, files: !!revert.snapshot, confirmed })
        }).finally(press.release)
      },
    },
    {
      title: sidebarVisible() ? "Hide sidebar" : "Show sidebar",
      value: "session.sidebar.toggle",
      category: "Session",
      run: () => {
        batch(() => {
          const isVisible = sidebarVisible()
          setSidebar(() => (isVisible ? "hide" : "auto"))
          setSidebarOpen(!isVisible)
        })
        dialog.clear()
      },
    },
    {
      title: sidebarTitlePinned(tuiConfig, kv) ? "Unpin sidebar title" : "Pin sidebar title",
      value: "session.sidebar.pin_title",
      category: "Session",
      slash: {
        name: "pin-title",
      },
      run: () => {
        const message = toggleSidebarTitlePin(tuiConfig, kv)
        if (message) toast.show({ message, variant: "info" })
        dialog.clear()
      },
    },
    {
      title: sidebarShowsSessionID(tuiConfig, kv) ? "Hide session ID in sidebar" : "Show session ID in sidebar",
      value: "session.sidebar.session_id",
      category: "Session",
      slash: {
        name: "session-id",
      },
      run: () => {
        const message = toggleSidebarSessionID(tuiConfig, kv)
        if (message) toast.show({ message, variant: "info" })
        dialog.clear()
      },
    },
    {
      title: "Reset sidebar order",
      value: "session.sidebar.reset_order",
      category: "Session",
      enabled: sidebarOrderChanged(kv),
      run: () => {
        resetSidebarOrder(kv)
        dialog.clear()
      },
    },
    {
      title: conceal() ? "Disable code concealment" : "Enable code concealment",
      value: "session.toggle.conceal",
      category: "Session",
      run: () => {
        setConceal((prev) => !prev)
        dialog.clear()
      },
    },
    {
      title: footerToggled("time", "user") ? "Hide timestamps" : "Show timestamps",
      value: "session.toggle.timestamps",
      category: "Session",
      slash: {
        name: "timestamps",
        aliases: ["toggle-timestamps"],
      },
      run: () => {
        toggleFooter("time", "user", (show) => kv.set("timestamps", show ? "show" : "hide"))
        dialog.clear()
      },
    },
    {
      title: keepScrollOnSubmit() ? "Scroll to bottom on submit" : "Keep scroll position on submit",
      value: "session.toggle.keep_scroll_on_submit",
      category: "Session",
      slash: {
        name: "keep-scroll",
      },
      run: () => {
        dialog.clear()
        const next = !keepScrollOnSubmit()
        const configured = tuiConfig.keep_scroll_on_submit
        if (configured === undefined) return kv.set("keep_scroll_on_submit", next)
        setKeepScrollToggled(next === configured ? undefined : next)
        if (next !== configured)
          toast.show({
            message: `${next ? "Keeping" : "Not keeping"} the scroll position on submit until opencode exits: tui.json sets keep_scroll_on_submit`,
            variant: "info",
          })
      },
    },
    {
      title: footerToggled("time", "assistant") ? "Hide turn times" : "Show turn times",
      value: "session.toggle.turn_time",
      category: "Session",
      slash: {
        name: "turn-times",
      },
      run: () => {
        toggleFooter("time", "assistant", (show) => kv.set("turn_timing_time", show))
        dialog.clear()
      },
    },
    {
      title: footerToggled("duration", "assistant") ? "Hide turn durations" : "Show turn durations",
      value: "session.toggle.turn_duration",
      category: "Session",
      slash: {
        name: "turn-durations",
      },
      run: () => {
        toggleFooter("duration", "assistant", (show) => kv.set("turn_timing_duration", show))
        dialog.clear()
      },
    },
    {
      title: `Cycle thinking (${thinkingMode()})`,
      value: "session.toggle.thinking",
      category: "Session",
      slash: {
        name: "thinking",
        aliases: ["toggle-thinking"],
      },
      run: () => {
        cycleThinking()
        dialog.clear()
      },
    },
    {
      title: provenanceAll() ? "Collapse delivery provenance" : "Expand delivery provenance",
      value: "session.toggle.provenance",
      category: "Session",
      slash: {
        name: "provenance",
      },
      run: () => {
        batch(toggleAllProvenance)
        dialog.clear()
      },
    },
    {
      title: AutomaticInput.expandedAll() ? "Collapse automatic input" : "Expand automatic input",
      value: "session.toggle.automatic_input",
      category: "Session",
      slash: {
        name: "automatic",
      },
      run: () => {
        batch(AutomaticInput.toggleAll)
        dialog.clear()
      },
    },
    {
      title: `Cycle tool visibility (${chat().toolsMode()})`,
      value: "session.toggle.actions",
      category: "Session",
      run: () => {
        cycleTools()
        dialog.clear()
      },
    },
    {
      title: filter().machine_prompts.shown ? "Compact machine messages" : "Show machine messages",
      value: "session.toggle.machine_messages",
      category: "Session",
      run: () => {
        toggleMachineMessages()
        dialog.clear()
      },
    },
    {
      title: "Background activity",
      value: "background.activity",
      category: "Session",
      enabled: showBackground(),
      slash: {
        name: "background",
      },
      run: () => dialog.replace(() => <DialogBackground sessionID={route.sessionID} />),
    },
    {
      title: "Chat visibility",
      value: "session.transcript_filter",
      category: "Session",
      enabled: !disabled(),
      slash: {
        name: "filter",
      },
      run: openChatVisibility,
    },
    {
      title: "Toggle session scrollbar",
      value: "session.toggle.scrollbar",
      category: "Session",
      run: () => {
        setShowScrollbar((prev) => !prev)
        dialog.clear()
      },
    },
    {
      title: showGenericToolOutput() ? "Hide generic tool output" : "Show generic tool output",
      value: "session.toggle.generic_tool_output",
      category: "Session",
      run: () => {
        dialog.clear()
        chat().setGenericOutputOverride(!showGenericToolOutput())
      },
    },
    {
      title: "Page up",
      value: "session.page.up",
      category: "Session",
      hidden: true,
      run: scrollTranscript(() => -scroll.height / 2),
    },
    {
      title: "Page down",
      value: "session.page.down",
      category: "Session",
      hidden: true,
      run: scrollTranscript(() => scroll.height / 2),
    },
    {
      title: "Line up",
      value: "session.line.up",
      category: "Session",
      hidden: true,
      run: scrollTranscript(() => -1),
    },
    {
      title: "Line down",
      value: "session.line.down",
      category: "Session",
      hidden: true,
      run: scrollTranscript(() => 1),
    },
    {
      title: "Half page up",
      value: "session.half.page.up",
      category: "Session",
      hidden: true,
      run: scrollTranscript(() => -scroll.height / 4),
    },
    {
      title: "Half page down",
      value: "session.half.page.down",
      category: "Session",
      hidden: true,
      run: scrollTranscript(() => scroll.height / 4),
    },
    {
      title: "First message",
      value: "session.first",
      category: "Session",
      hidden: true,
      run: moveTranscript(() => {
        dialog.clear()
        const mark = recallScroll(scrollReturn, { sessionID: route.sessionID, atBottom: viewAtBottom() })
        scrollReturn = undefined
        if (mark && !mark.anchor.isDestroyed && mark.anchor.parent === scroll.content)
          return scroll.scrollBy(mark.anchor.y - scroll.viewport.y - mark.offset)
        scroll.scrollTo(0)
      }),
    },
    {
      title: "Last message",
      value: "session.last",
      category: "Session",
      hidden: true,
      run: moveTranscript(() => {
        scrollReturn = rememberScroll(scrollReturn, {
          sessionID: route.sessionID,
          atBottom: viewAtBottom(),
          top: viewTop(),
        })
        scroll.scrollTo(scroll.scrollHeight)
        dialog.clear()
      }),
    },
    {
      title: "Jump to last user message",
      value: "session.messages_last_user",
      category: "Session",
      hidden: true,
      run: moveTranscript(() => {
        scrollReturn = undefined
        const messages = sync.data.message[route.sessionID]
        if (!messages || !messages.length) return

        // Find the most recent user message with non-ignored, non-synthetic text parts
        for (let i = messages.length - 1; i >= 0; i--) {
          const message = messages[i]
          if (!message || message.role !== "user") continue

          const parts = sync.data.part[message.id]
          if (!parts || !Array.isArray(parts)) continue

          const hasValidTextPart = parts.some(
            (part) => part && part.type === "text" && !part.synthetic && !part.ignored,
          )

          if (hasValidTextPart) {
            const child = scroll.getChildren().find((child) => {
              return child.id === message.id
            })
            if (child) scroll.scrollBy(child.y - scroll.y - 1)
            break
          }
        }
      }),
    },
    {
      title: "Load 50 hidden messages above the divider",
      value: "session.hidden.above",
      category: "Session",
      enabled: (hidden()?.count ?? 0) > 50,
      run: () => void loadHidden("above", 50),
    },
    {
      title: "Load 100 hidden messages above the divider",
      value: "session.hidden.above.100",
      category: "Session",
      enabled: (hidden()?.count ?? 0) > 100,
      run: () => void loadHidden("above", 100),
    },
    {
      title: "Load 50 hidden messages below the divider",
      value: "session.hidden.below",
      category: "Session",
      enabled: (hidden()?.count ?? 0) > 50,
      run: () => void loadHidden("below", 50),
    },
    {
      title: "Load 100 hidden messages below the divider",
      value: "session.hidden.below.100",
      category: "Session",
      enabled: (hidden()?.count ?? 0) > 100,
      run: () => void loadHidden("below", 100),
    },
    {
      title: `Load all hidden messages${loadAllNote(hidden()?.count ?? 0)}`,
      value: "session.hidden.all",
      category: "Session",
      enabled: hidden() !== undefined,
      slash: {
        name: "load-hidden",
      },
      run: () => void loadHidden("all"),
    },
    {
      title: "Retry loading the session history",
      value: "session.history.retry",
      category: "Session",
      enabled: historyError() !== undefined,
      run: retryHistory,
    },
    {
      title: "Next message",
      value: "session.message.next",
      category: "Session",
      hidden: true,
      run: scrollToBlock("prompt", "next"),
    },
    {
      title: "Previous message",
      value: "session.message.previous",
      category: "Session",
      hidden: true,
      run: scrollToBlock("prompt", "prev"),
    },
    {
      title: "Next block",
      value: "session.block.next",
      category: "Session",
      hidden: true,
      run: scrollToBlock("block", "next"),
    },
    {
      title: "Previous block",
      value: "session.block.previous",
      category: "Session",
      hidden: true,
      run: scrollToBlock("block", "prev"),
    },
    {
      title: "Next landmark",
      value: "session.landmark.next",
      category: "Session",
      hidden: true,
      run: scrollToBlock("landmark", "next"),
    },
    {
      title: "Previous landmark",
      value: "session.landmark.previous",
      category: "Session",
      hidden: true,
      run: scrollToBlock("landmark", "prev"),
    },
    {
      title: "Copy last assistant message",
      value: "messages.copy",
      category: "Session",
      run: () => {
        const lastAssistantMessage = messagesBeforeRevert().findLast((message) => message.role === "assistant")
        if (!lastAssistantMessage) {
          toast.show({ message: "No assistant messages found", variant: "error" })
          dialog.clear()
          return
        }

        const parts = sync.data.part[lastAssistantMessage.id] ?? []
        const textParts = parts.filter((part) => part.type === "text")
        if (textParts.length === 0) {
          toast.show({ message: "No text parts found in last assistant message", variant: "error" })
          dialog.clear()
          return
        }

        const text = textParts
          .map((part) => shownOpenQuestions(part.text))
          .join("\n")
          .trim()
        if (!text) {
          toast.show({
            message: "No text content found in last assistant message",
            variant: "error",
          })
          dialog.clear()
          return
        }

        clipboard
          .write?.(text)
          .then(() => toast.show({ message: "Message copied to clipboard!", variant: "success" }))
          .catch(() => toast.show({ message: "Failed to copy to clipboard", variant: "error" }))
        dialog.clear()
      },
    },
    {
      title: "Copy session transcript",
      value: "session.copy",
      category: "Session",
      slash: {
        name: "copy",
      },
      run: async () => {
        try {
          const sessionData = session()
          if (!sessionData) return
          const sessionMessages = messages()
          const transcript = formatTranscript(
            sessionData,
            sessionMessages.map((msg) => ({ info: msg, parts: sync.data.part[msg.id] ?? [] })),
            {
              thinking: exportDefaults().thinking.shown,
              toolDetails: exportDefaults().tools.shown,
              assistantMetadata: exportDefaults().footers.shown,
              providers: sync.data.provider,
            },
          )
          await clipboard.write?.(transcript)
          toast.show({ message: "Session transcript copied to clipboard!", variant: "success" })
        } catch {
          toast.show({ message: "Failed to copy session transcript", variant: "error" })
        }
        dialog.clear()
      },
    },
    {
      title: "Export session transcript",
      value: "session.export",
      category: "Session",
      slash: {
        name: "export",
      },
      run: async () => {
        let release: (() => void) | undefined
        try {
          const sessionData = session()
          if (!sessionData) return
          release = sync.session.hold(sessionData.id)
          const sessionMessages = messages()

          const defaultFilename = `session-${sessionData.id.slice(0, 8)}.md`

          const options = await DialogExportOptions.show(
            dialog,
            defaultFilename,
            exportDefaults().thinking.shown,
            exportDefaults().tools.shown,
            exportDefaults().footers.shown,
            false,
          )

          if (options === null) return

          const transcript = formatTranscript(
            sessionData,
            sessionMessages.map((msg) => ({ info: msg, parts: sync.data.part[msg.id] ?? [] })),
            {
              thinking: options.thinking,
              toolDetails: options.toolDetails,
              assistantMetadata: options.assistantMetadata,
              providers: sync.data.provider,
            },
          )
          release()
          release = undefined

          if (options.openWithoutSaving) {
            // Just open in editor without saving
            await openEditor({
              renderer,
              value: transcript,
              cwd:
                (project.instance.path().worktree === "/" ? undefined : project.instance.path().worktree) ||
                project.instance.directory() ||
                paths.cwd,
            })
          } else {
            const exportDir = paths.cwd
            const filename = options.filename.trim()
            const filepath = path.join(exportDir, filename)

            await writeExport(filepath, transcript)

            // Open with EDITOR if available
            const result = await openEditor({
              renderer,
              value: transcript,
              cwd:
                (project.instance.path().worktree === "/" ? undefined : project.instance.path().worktree) ||
                project.instance.directory() ||
                paths.cwd,
            })
            if (result !== undefined) {
              await writeExport(filepath, result)
            }

            toast.show({ message: `Session exported to ${filename}`, variant: "success" })
          }
        } catch {
          toast.show({ message: "Failed to export session", variant: "error" })
        } finally {
          release?.()
        }
        dialog.clear()
      },
    },
    {
      title: "Background subagents",
      value: "session.background",
      category: "Session",
      hidden: true,
      enabled: foregroundTasks().length > 0,
      run: () => {
        void sdk.client.experimental.session.background({
          sessionID: route.sessionID,
          workspace: project.workspace.current(),
        })
        dialog.clear()
      },
    },
    {
      title: "Go to child session",
      value: "session.child.first",
      category: "Session",
      hidden: true,
      run: () => {
        dialog.clear()
        moveFirstChild()
      },
    },
    {
      title: "Go to parent session",
      value: "session.parent",
      category: "Session",
      hidden: true,
      enabled: !!session()?.parentID,
      run: childSessionHandler(() => {
        const parentID = session()?.parentID
        if (parentID) {
          navigate({
            type: "session",
            sessionID: parentID,
          })
        }
        dialog.clear()
      }),
    },
    {
      title: "Next child session",
      value: "session.child.next",
      category: "Session",
      hidden: true,
      enabled: !!session()?.parentID,
      run: childSessionHandler(() => {
        dialog.clear()
        moveChild(1)
      }),
    },
    {
      title: "Previous child session",
      value: "session.child.previous",
      category: "Session",
      hidden: true,
      enabled: !!session()?.parentID,
      run: childSessionHandler(() => {
        dialog.clear()
        moveChild(-1)
      }),
    },
  ])

  const sessionCommands = createMemo(() =>
    sessionCommandList().map((command) => ({
      namespace: "palette",
      name: command.value,
      desc: "description" in command ? command.description : undefined,
      slashName: "slash" in command ? command.slash?.name : undefined,
      slashAliases: "slash" in command ? command.slash?.aliases : undefined,
      ...command,
    })),
  )

  useBindings(() => ({
    commands: sessionCommands(),
  }))

  useBindings(() => ({
    bindings: tuiConfig.keybinds.gather("session.global", sessionGlobalBindingCommands),
  }))

  useBindings(() => ({
    enabled: () => renderer.currentFocusedEditor === null,
    bindings: tuiConfig.keybinds.gather("session.global.unfocused", sessionGlobalUnfocusedBindingCommands),
  }))

  useBindings(() => ({
    mode: OPENCODE_BASE_MODE,
    bindings: tuiConfig.keybinds.gather("session", sessionBindingCommands),
  }))

  useBindings(() => ({
    mode: OPENCODE_BASE_MODE,
    enabled: foregroundTasks().length > 0,
    priority: 1,
    bindings: tuiConfig.keybinds.get("session.background"),
  }))

  const revertInfo = createMemo(() => session()?.revert)
  const revertMessageID = createMemo(() => revertInfo()?.messageID)
  const revertMessageIndex = createMemo(() => {
    const messageID = revertMessageID()
    if (!messageID) return -1
    return messages().findIndex((message) => message.id === messageID)
  })

  // The owner admits an approved action only for the session on screen, so the view follows the route.
  createEffect(
    on(
      () => route.sessionID,
      (sessionID) => {
        sdk.approvedAction?.view(sessionID)
        sdk.approvedAction?.refresh(sessionID)
      },
    ),
  )
  onCleanup(() => sdk.approvedAction?.view())
  // The next-turn override while it waits: the owner's state, drawn below everything until a turn uses it.
  createEffect(on(() => route.sessionID, (sessionID) => sdk.nextTurn.watch(sessionID)))
  const nextTurnPending = createMemo(() => {
    const pending = sdk.nextTurn.get(route.sessionID)?.pending
    return hasProfile(pending) ? pending : undefined
  })
  const approvedActivity = createMemo(() => {
    const activity = sdk.approvedAction?.get(route.sessionID)
    if (!activity) return
    const state = deliveries().get(activity.messageID)?.state
    const receipt = { parts: sync.data.part[activity.messageID], held: state === "queued" || state === "paused" }
    if (activityShown(activity, receipt)) return activity
  })
  // The row goes just before the first prompt a person is still waiting on, so it reads as running ahead of them.
  const approvedAnchor = createMemo(() => {
    if (!approvedActivity()) return -1
    const revertIndex = revertMessageIndex()
    return transcript().findIndex((message, index) => {
      const state = deliveries().get(message.id)?.state
      const parts = sync.data.part[message.id] ?? []
      return (
        (state === "queued" || state === "paused") &&
        (revertIndex === -1 || index < revertIndex) &&
        filter().prompts.shown &&
        TranscriptFilter.userKind(parts) === "prompts" &&
        !parts.some(isReceipt) &&
        parts.some((part) => part.type === "file" || (part.type === "text" && !part.synthetic && part.text.trim()))
      )
    })
  })

  const revertDiffFiles = createMemo(() => getRevertDiffFiles(revertInfo()?.diff ?? ""))

  // A revert that starts at a step can leave every prompt in place, so it counts the steps it took instead.
  const revertedLabel = () => {
    const prompts = revertRevertedMessages().length
    if (prompts) return Locale.pluralize(prompts, "{} message reverted", "{} messages reverted")
    const steps = messages().slice(revertMessageIndex()).filter((message) => !revertInfo()?.kept?.includes(message.id)).length
    return Locale.pluralize(steps, "{} step reverted", "{} steps reverted")
  }

  // What was stored beside the undo, without notices, which the model never sees.
  const keptLabel = () => {
    const ids = revertInfo()?.kept
    const kept = ids && messages().filter(({ id }) =>
      ids.includes(id) && sync.data.part[id]?.some((part) => part.type !== "text" || !part.ignored)).length
    return kept ? Locale.pluralize(kept, "{} message below", "{} messages below") + ", not read by the model yet" : undefined
  }

  const revertRevertedMessages = createMemo(() => {
    const messageID = revertMessageID()
    if (!messageID) return []
    const index = revertMessageIndex()
    if (index === -1) return []
    return messages()
      .slice(index)
      .filter((message) => message.role === "user" && !revertInfo()?.kept?.includes(message.id))
  })

  const revert = createMemo(() => {
    const info = revertInfo()
    if (!info) return
    if (!info.messageID) return
    return {
      messageID: info.messageID,
      reverted: revertRevertedMessages(),
      diff: info.diff,
      diffFiles: revertDiffFiles(),
    }
  })

  const everythingHidden = createMemo(
    () =>
      TranscriptFilter.filtering(filter()) &&
      messages().length > 0 &&
      !messagesBeforeRevert().some((message) => {
        const parts = sync.data.part[message.id] ?? []
        if (message.role === "user") {
          return (
            Boolean(message.resubmittedFrom) ||
            parts.some(
              (part) =>
                part.type === "file" ||
                part.type === "compaction" ||
                (part.type === "text" && !part.synthetic && part.text),
            ) || parts.some(AutomaticInput.isAutomatic)
          )
        }
        if (message.id === lastAssistant()?.id || TranscriptFilter.finalAnswer(message) || message.error) return true
        if (
          message.time.completed &&
          (["time", "duration", "message_id"] as const).some((kind) => footer(kind, "assistant", message.id))
        )
          return true
        return parts.some(
          (part) =>
            part.type === "tool" ||
            (part.type === "text" && part.text.trim()) ||
            (part.type === "reasoning" && (part.text.trim() || part.metadata)),
        )
      }),
  )

  const [findCoverage, setFindCoverage] = createSignal<"empty" | "working" | "complete" | "partial">("empty")
  let olderScroll: ScrollBoxRenderable | undefined
  const findReceipt = (info: { id: string; role: string }, parts: readonly Part[]) =>
    info.role === "user" && sdk.nextTurn.applied({ sessionID: route.sessionID, messageID: info.id, parts })
  const bodyMessages = createMemo(() => messagesBeforeRevert().flatMap((info) => {
    if (submitting().pending.has(info.id)) return []
    const parts = sync.data.part[info.id] ?? []
    if (findReceipt(info, parts)) return []
    return [{ info, parts }]
  }))
  const findOrder = createMemo(() => {
    const drawn = new Map(transcript().map((message, index) => [message.id, index]))
    // A message only Find has read lies in the gap of unloaded history, in time order.
    const place = (messageID: string) => drawn.get(messageID) ?? (hidden()?.head ?? 0) - 0.5
    return (a: { messageID: string; ordinal: number; messageTime?: number }, b: typeof a) =>
      place(a.messageID) - place(b.messageID) ||
      compareMessage(
        { id: a.messageID, time: { created: a.messageTime ?? 0 } },
        { id: b.messageID, time: { created: b.messageTime ?? 0 } },
      ) ||
      a.ordinal - b.ordinal
  })
  const subtleSyntax = createSyntaxStyleMemo(() => generateSubtleSyntax(theme))
  const linkColor = (address: string) => answerColor(address, theme, tuiConfig.syntax?.answer_colors === true)
  const findPreparation = createMemo(() => ({ renderer, syntax: syntax(), subtleSyntax: subtleSyntax(), conceal: conceal(), linkColor, format: tuiConfig.datetime_format }))
  const findTool = (part: ToolPart): ToolBodySource[] => {
    if (part.state.status === "pending" && part.state.metadata?.deferred) return []
    const summary = toolCallText(part, (path) => formatPath(path, location()?.directory || paths.cwd, paths.home))
    const title: ToolBodySource[] = summary ? [{ key: `${part.id}:summary`, kind: "tool-input", ordinal: 0, leaf: -1, text: summary }] : []
    const result = toolResultText(part)
    if (result) title.push({ key: `${part.id}:output.result`, kind: "tool-output", ordinal: 1, leaf: -1, text: result })
    const display = toolDisplay(part.tool)
    if (display === "bash") return [...title, ...toolBodySources(part, { kind: "shell", output: true })]
    if (display === "write") return [...title, ...toolBodySources(part, { kind: "write" })]
    if (display === "read" || display === "grep") return [...title, ...toolBodySources(part, { kind: display, output: tuiConfig.syntax?.file_output === true || !filter().tool_outputs.shown })]
    if (display === "question" && part.state.status === "completed" && !part.state.time.compacted) {
      return [
        ...parseQuestions(part.state.input.questions).map((row, leaf) => ({ key: `${part.id}:input.${leaf}`, kind: "tool-input", ordinal: 0, leaf, text: row.question }) as const),
        ...(TranscriptFilter.questionAnswers(part) ?? []).flatMap((answer, leaf) => answer.length ? [{
          key: `${part.id}:output.${leaf}`, kind: "tool-output", ordinal: 1, leaf, text: answer.join(", "),
        } as const] : []),
      ]
    }
    if (display === "todowrite" && part.state.status !== "pending") {
      return writtenTodos(part.state.input, part.state.metadata).map((row, leaf) => ({ key: `${part.id}:input.${leaf}`, kind: "tool-input", ordinal: 0, leaf, text: todoText(row) }))
    }
    if (display === "task" && part.state.status !== "pending" && stringValue(part.state.input.description)) {
      return [{ key: `${part.id}:input`, kind: "tool-input", ordinal: 0, text: String(part.state.input.description) }]
    }
    if (display !== "generic") return title
    const setting = TuiConfig.toolInputSetting(tuiConfig.tool_input, part.tool, "generic")
    const yaml = setting !== undefined || tuiConfig.syntax?.tool_input === true && !fitsInline(part.state.input ?? {})
    const reach = genericFindReach(part, showGenericToolOutput(part.tool), tuiConfig.syntax?.tool_input === true, filter().tool_outputs.shown)
    return toolBodySources(part, { kind: "generic", input: yaml ? "yaml" : "inline", error: yaml ? "block" : "inline", output: reach, syntax: tuiConfig.syntax?.tool_output })
  }
  const findTurnError = createTurnErrorTexts(pluginRuntime.turnErrors)
  const find = useSessionFind({
    sessionID: () => route.sessionID,
    available: () => !!session() && visible() && !applyingRevert() && prompt?.current.mode !== "shell",
    prompt: () => prompt,
    scroll: () => find.olderView() ? olderScroll : scroll,
    order: findOrder,
    partial: () => findCoverage() !== "complete" || !!historyError() || !!revertMessageID(),
    older: {
      session: sdk.client.session,
      gap: () => {
        const gap = hidden()
        if (!gap || revertMessageID()) return
        const before = messages()[gap.head]
        const pinned = gap.head > 0 ? messages()[gap.head - 1] : undefined
        if (before) return {
          before: { id: before.id, time: before.time.created },
          pinned: pinned && { id: pinned.id, time: pinned.time.created },
          hidden: gap.count,
        }
      },
      project: (record, budget) => findReceipt(record.info, record.parts) ? { complete: true, leaves: [] }
        : projectOlderFindBody(record, { localizeUser: findUserTimes, preparation: findPreparation(), tool: findTool, turnError: findTurnError, hasUnindexedToolText }, budget),
    },
    messageAnchor: (messageID) => {
      const loaded = new Map(bodyMessages().map((record) => [record.info.id, record]))
      const records = transcript().flatMap(({ id }) => loaded.get(id) ?? [])
      const drawnAt = ({ info, parts }: (typeof records)[number]) => {
        if (info.role === "user") return info.id
        const shown = parts.find((part) =>
          part.type === "tool" || ((part.type === "text" || part.type === "reasoning") && part.text.trim()))
        return shown?.id ?? (info.error && info.error.name !== "MessageAbortedError" ? `${info.id}:error` : undefined)
      }
      // A message can draw nothing, such as a step that only started. It stands after the one drawn before it.
      const until = records.slice(0, records.findIndex(({ info }) => info.id === messageID) + 1)
      const drawn = until.findLast((record) => drawnAt(record))
      return drawn && drawnAt(drawn)
    },
    onJump: () => { scrollReturn = undefined },
  })
  indexLoadedFindBodies({
    open: find.find.isOpen,
    messages: bodyMessages,
    localizeUser: findUserTimes,
    tool: findTool,
    turnError: findTurnError,
    hasUnindexedToolText,
    preparation: findPreparation,
    register: find.registerProjected,
    projectionCoverage: setFindCoverage,
  })
  const findStatus = () => findBarStatus(find, findCoverage())
  const olderAction = () => {
    const state = find.find.state()
    if (!hidden() || revertMessageID() || state.kind !== "ready") return
    const kind = find.older?.status().kind
    if (kind === "scanning") return "loading" as const
    if (kind === "idle" || kind === "ready" || kind === "incomplete") return "ready" as const
  }
  const findStep = (direction: "next" | "prev") => {
    if (find.find.state().kind === "error") return find.find.retry()
    find.find.step(direction)
  }

  const messageActions = (messageID: string, partID?: string) => {
    const message = messages().find((x) => x.id === messageID)
    if (!message) return
    const idle = () => (sync.data.session_status?.[route.sessionID]?.type ?? "idle") === "idle"
    // A stored approved-action outcome is the owner's record, and automatic input nobody typed is no one's
    // request: neither is a prompt to unqueue or resend.
    const humanPrompt = () => {
      const parts = sync.data.part[messageID] ?? []
      return (
        message.role === "user" &&
        TranscriptFilter.userKind(parts) === "prompts" &&
        !parts.some(isReceipt) &&
        !AutomaticInput.automaticOnly(parts)
      )
    }
    // The server's rule (`MessageV2.unread`): the record of a command a person ran has read nothing.
    const readsPrompts = (x: ReturnType<typeof messages>[number]) => {
      const parts = sync.data.part[x.id] ?? []
      return x.role === "assistant" && (parts.some((part) => part.type === "step-start") || !parts.some((part) => part.type === "tool"))
    }
    dialog.replace(() => (
      <DialogMessage
        messageID={messageID}
        partID={partID}
        sessionID={boundHistory ? message.sessionID : route.sessionID}
        queued={
          // A prompt held by a pause while a turn still runs can be unqueued like a queued one.
          (deliveries().get(messageID)?.state === "queued" ||
            (deliveries().get(messageID)?.state === "paused" && !idle())) &&
          humanPrompt()
        }
        sendable={
          idle() &&
          messages().findLastIndex(readsPrompts) < messages().findIndex((x) => x.id === messageID) &&
          humanPrompt()
        }
        revertComposer={revertComposer}
        restorePrompt={restorePrompt}
      />
    ))
  }

  // Both rows named their profile before `footer` applied to prompts, so an element tui.json leaves unset stays.
  const linkedFooter = (message: UserMessage, first: boolean) => {
    const selects = (element: TuiConfig.FooterElement) => footer(element, "user", message.id)
    const shows = unlessOff(tuiConfig, selects)
    const read = () => promptRead(message, deliveries().get(message.id))
    const model = () => (TuiConfig.footerConfigured(tuiConfig, "model", "user") ? tuiConfig.model_label : "id")
    // The route it asked for is what an unset footer always showed; one that is set also says when another one ran.
    const overruled = () => {
      const step = read()?.step
      if (!step || !(["agent", "model", "variant"] as const).some(selects)) return
      return overruledDetail(
        message,
        step,
        shows,
        { agent: (name) => local.agent.label(name, "notices"), providers: providers(), model: model() },
        theme,
      )
    }
    const profile = () => {
      const variantOnlyStep = shows("variant") && !shows("agent") && !shows("model") ? read()?.step : undefined
      const detail = variantOnlyStep ? undefined : overruled()
      if (detail) return [detail]
      return profileDetails(
        variantOnlyStep ? stepProfile(variantOnlyStep) : message,
        shows,
        {
          agent: (name) => local.agent.label(name, "footer"),
          model: (item) => Model.label(providers(), item.providerID, item.modelID, model()),
        },
        theme,
      )
    }
    return (
      <ResubmittedMessage
        message={message}
        first={first}
        square={
          selects("agent") && local.agent.display("footer").square
            ? local.agent.color((overruled() && read()?.step.agent) || message.agent)
            : undefined
        }
        details={[
          ...profile(),
          ...promptDetails(
            {
              created: message.time.created,
              time: Locale.todayTimeOrDateTime(message.time.created, tuiConfig.datetime_format),
              read: selects("time") || selects("duration") ? read() : undefined,
              machine: messageMachine(message),
              id: message.id,
              format: tuiConfig.datetime_format,
            },
            (element) => (element === "time" ? shows(element) : selects(element)),
            theme,
          ),
        ]}
        onOriginal={jumpToOriginal}
      />
    )
  }
  const usedNextTurn = (message: UserMessage, applied: AppliedNextTurn) => {
    const selects = (element: TuiConfig.FooterElement) => footer(element, "user", message.id)
    const configured = (element: TuiConfig.FooterElement) => TuiConfig.footerConfigured(tuiConfig, element, "user")
    const step = createMemo(() => appliedStep(applied))
    const messageFooter = createMemo(() => {
      const machine = messageMachine(message)
      if (!(["agent", "model", "variant"] as const).some(configured) && !selects("message_id") && !(machine && selects("machine"))) return
      const actual = step()
      const run = actual ? stepProfile(actual) : undefined
      const profile = {
        agent: run?.agent ?? applied.profile.agent,
        model: run?.model ?? applied.profile.model,
        variant: run ? run.variant : applied.profile.variant,
        asked: actual ? { ...applied.profile, agent: applied.profile.agent ?? applied.requested } : undefined,
      }
      const detail = (element: "agent" | "model" | "variant") => configured(element)
        ? profileDetails(
            profile,
            (key) => element === key && selects(key),
            {
              agent: (name) => local.agent.label(name, "footer"),
              model: (item) => Model.label(providers(), item.providerID, item.modelID, tuiConfig.model_label),
            },
            theme,
          )[0] ?? false
        : undefined
      return {
        square: profile.agent && selects("agent") && local.agent.display("footer").square ? local.agent.color(profile.agent) : undefined,
        agent: detail("agent"),
        model: detail("model"),
        variant: detail("variant"),
        trailing: promptDetails(
          { created: message.time.created, machine, id: message.id, format: tuiConfig.datetime_format },
          selects,
          theme,
        ),
      }
    })
    return (
      <NextTurnNotice
        kind="applied"
        id={message.id}
        profile={applied.profile}
        requested={applied.requested}
        ran={step()?.agent}
        visible={filter().notices.shown}
        time={
          selects("time") && !messageFooter()
            ? Locale.todayTimeOrDateFirst(message.time.created, tuiConfig.datetime_format)
            : undefined
        }
        footer={messageFooter()}
      />
    )
  }

  // snap to bottom when session changes
  createEffect(on(() => route.sessionID, toBottom))
  const questionMarks = createQuestionMarks({ sessionID: () => route.sessionID, source: pluginRuntime.questions })

  return (
    <LocationProvider location={location()}>
      <context.Provider
        value={{
          find,
          questionMarks,
          get width() {
            return contentWidth()
          },
          sessionID: route.sessionID,
          textClick: textClick.onMouseUp,
          conceal,
          thinkingMode,
          filter,
          toolEligible: (part) => chat().toolEligible(part),
          live: (part) => part.messageID === liveStep(),
          hydrateTaskHistory: (id) => { if (!find.olderView()) hydrateTaskHistory(id) },
          footer,
          showGenericToolOutput,
          diffWrapMode,
          providers,
          sync,
          tui: tuiConfig,
          messageActions,
          backgroundEnd,
        }}
      >
        <box flexDirection="row" flexGrow={1} minHeight={0}>
          <box
            flexGrow={1}
            minHeight={0}
            paddingBottom={TuiLayout.Session.paddingBottom}
            paddingLeft={TuiLayout.Session.paddingX}
            paddingRight={TuiLayout.Session.paddingX}
            gap={visible() ? 0 : TuiLayout.Session.gap}
            onSizeChange={function () {
              setColumnHeight(this.height)
            }}
          >
            <Show when={session()}>
              <scrollbox
                visible={!find.olderView()}
                onMouseDown={textClick.onMouseDown}
                onMouseUp={textClick.onMouseUp}
                ref={(r) => {
                  scroll = r
                  markTranscript(r)
                  keepScrollAnchor(renderer, r)
                  // The JSX scroll listener runs before OpenTUI applies the wheel delta.
                  const processMouseEvent = r.processMouseEvent.bind(r)
                  r.processMouseEvent = (event) => {
                    const direction = event.scroll?.direction
                    if (
                      event.type !== "scroll" ||
                      event.modifiers.shift ||
                      (direction !== "up" && direction !== "down") ||
                      dialog.stack.length
                    ) {
                      return processMouseEvent(event)
                    }
                    observeTranscriptScroll(r, () => processMouseEvent(event))
                  }
                }}
                viewportOptions={{
                  paddingRight: showScrollbar() ? 1 : 0,
                }}
                verticalScrollbarOptions={{
                  paddingLeft: 1,
                  visible: showScrollbar(),
                  trackOptions: {
                    backgroundColor: theme.backgroundElement,
                    foregroundColor: theme.border,
                  },
                }}
                onMouseScroll={() => (scrollReturn = undefined)}
                stickyScroll={true}
                stickyStart="bottom"
                flexGrow={1}
                scrollAcceleration={scrollAcceleration()}
              >
                <box height={TuiLayout.Session.logPaddingTop} />
                <Show when={historyError()}>
                  {(error) => <HistoryErrorRow error={error()} retrying={retryingHistory()} onRetry={retryHistory} />}
                </Show>
                <For each={transcript()}>
                  {(message, index) => (
                    <>
                      <Show when={hidden()?.head === index() ? hidden() : undefined}>
                        {(value) => (
                          <HiddenMessagesDivider
                            hidden={value()}
                            width={contentWidth()}
                            first={index() === 0}
                            onLoad={loadHidden}
                          />
                        )}
                      </Show>
                      <Show when={index() === approvedAnchor() ? approvedActivity() : undefined}>
                        {(activity) => <ApprovedActionRow activity={activity()} />}
                      </Show>
                      <For each={refused().get(message.id)}>{(refusal) => <RefusedPrompt refusal={refusal} />}</For>
                      <For each={submitting().positions.get(message.id)}>
                        {(entry) => <SubmittingPrompt entry={entry} />}
                      </For>
                      <Switch>
                        <Match when={message.id === revert()?.messageID}>
                          {(function () {
                            const redoShortcut = useCommandShortcut("session.redo")
                            const [hover, setHover] = createSignal(false)
                            const [applyHover, setApplyHover] = createSignal(false)
                            const dialog = useDialog()
                            const apply = onClick(() => applyRevert())
                            const applyHint = () => {
                              if (applyingRevert()) return ""
                              if (!sessionIdle()) return "available once the session is idle"
                              if (revertApplyFailed()) return "the last apply failed"
                              return "remove the reverted messages for good"
                            }
                            const applyColor = () => {
                              if (!canApplyRevert()) return theme.textMuted
                              if (applyHover()) return theme.selectedListItemText
                              if (revertApplyFailed()) return theme.warning
                              return theme.primary
                            }

                            const handleUnrevert = async () => {
                              if (applyingRevert()) return
                              const confirmed = await DialogConfirm.show(
                                dialog,
                                "Confirm Redo",
                                revertInfo()?.snapshot
                                  ? "Are you sure you want to restore the reverted messages? Files go back to how they were when you reverted, overwriting any change made since."
                                  : "Are you sure you want to restore the reverted messages? Files are not touched.",
                              )
                              if (confirmed) {
                                keymap.dispatchCommand("session.redo")
                              }
                            }

                            return (
                              <box
                                onMouseOver={() => setHover(true)}
                                onMouseOut={() => setHover(false)}
                                onMouseUp={(event) => {
                                  // Only a click redoes; a click plugin that takes it keeps it.
                                  if (!isClick(event) || textClick.onMouseUp(event)) return
                                  void handleUnrevert()
                                }}
                                marginTop={1}
                                flexShrink={0}
                                border={["left"]}
                                customBorderChars={SplitBorder.customBorderChars}
                                borderColor={theme.backgroundPanel}
                              >
                                <box
                                  paddingTop={1}
                                  paddingBottom={1}
                                  paddingLeft={2}
                                  backgroundColor={
                                    hover() && !applyHover() ? theme.backgroundElement : theme.backgroundPanel
                                  }
                                >
                                  <text fg={theme.textMuted}>{revertedLabel()}</text>
                                  <text fg={theme.textMuted}>
                                    <span style={{ fg: theme.text }}>{redoShortcut()}</span> or /redo to restore
                                  </text>
                                  <Show when={keptLabel()}>{(label) => <text fg={theme.textMuted}>{label()}</text>}</Show>
                                  <Show when={revert()!.diffFiles?.length}>
                                    <box marginTop={1}>
                                      <For each={revert()!.diffFiles}>
                                        {(file) => (
                                          <text fg={theme.text}>
                                            {file.filename}
                                            <Show when={file.additions > 0}>
                                              <span style={{ fg: theme.diffAdded }}> +{file.additions}</span>
                                            </Show>
                                            <Show when={file.deletions > 0}>
                                              <span style={{ fg: theme.diffRemoved }}> -{file.deletions}</span>
                                            </Show>
                                          </text>
                                        )}
                                      </For>
                                    </box>
                                  </Show>
                                  <box marginTop={1} flexDirection="row" gap={2}>
                                    <box
                                      minWidth={20}
                                      paddingLeft={1}
                                      paddingRight={1}
                                      flexShrink={0}
                                      backgroundColor={applyHover() && canApplyRevert() ? theme.primary : undefined}
                                      onMouseOver={() => setApplyHover(true)}
                                      onMouseOut={() => setApplyHover(false)}
                                      onMouseDown={apply.onMouseDown}
                                      onMouseUp={(event: MouseEvent) => {
                                        // Every release here belongs to the action, never to the card's Redo.
                                        event.stopPropagation()
                                        apply.onMouseUp(event)
                                      }}
                                    >
                                      <Switch>
                                        <Match when={applyingRevert()}>
                                          <Spinner color={theme.textMuted}>Applying revert</Spinner>
                                        </Match>
                                        <Match when={true}>
                                          <text attributes={TextAttributes.BOLD} fg={applyColor()}>
                                            {revertApplyFailed() ? "Retry apply revert" : "Apply revert"}
                                          </text>
                                        </Match>
                                      </Switch>
                                    </box>
                                    <text fg={theme.textMuted}>{applyHint()}</text>
                                  </box>
                                </box>
                              </box>
                            )
                          })()}
                        </Match>
                        <Match
                          when={
                            revert()?.messageID &&
                            revertMessageIndex() !== -1 &&
                            index() >= revertMessageIndex() &&
                            !revertInfo()?.kept?.includes(message.id)
                          }
                        >
                          <></>
                        </Match>
                        <Match
                          when={message.role === "user" && !!message.resubmittedFrom && !submitting().pending.has(message.id) && message}
                        >
                          {(linked) => linkedFooter(linked(), index() === 0)}
                        </Match>
                        <Match
                          when={
                            message.role === "user" &&
                            !submitting().pending.has(message.id) &&
                            sdk.nextTurn.applied({ sessionID: route.sessionID, messageID: message.id, parts: sync.data.part[message.id] ?? [] })
                          }
                        >
                          {(applied) => usedNextTurn(message as UserMessage, applied())}
                        </Match>
                        <Match when={message.role === "user" && !submitting().pending.has(message.id)}>
                          <UserMessage
                            index={index()}
                            onMouseUp={(event) => {
                              if (textClick.onMouseUp(event)) return
                              if (!isClick(event)) return
                              if (idUnder(renderer.currentRenderBuffer, event)) return
                              if (TuiConfig.promptActionsButton(tuiConfig.message_actions)) return
                              // The continuation belongs to the compaction it follows, which has no menu of its own.
                              if (TranscriptFilter.userKind(sync.data.part[message.id] ?? []) === "compaction") return
                              messageActions(message.id)
                            }}
                            message={message as UserMessage}
                            parts={sync.data.part[message.id] ?? []}
                            delivery={deliveries().get(message.id)}
                            queuedBehind={queuedBehind()}
                          />
                        </Match>
                        <Match when={message.role === "assistant"}>
                          <AssistantMessage
                            last={lastAssistant()?.id === message.id}
                            busy={(sync.data.session_status?.[route.sessionID]?.type ?? "idle") !== "idle"}
                            message={message as AssistantMessage}
                            parts={sync.data.part[message.id] ?? []}
                          />
                        </Match>
                      </Switch>
                    </>
                  )}
                </For>
                <Show when={everythingHidden()}>
                  <FilteredNotice selection={filter()} onOpen={openChatVisibility} />
                </Show>
                <Show when={approvedAnchor() === -1 ? approvedActivity() : undefined}>
                  {(activity) => <ApprovedActionRow activity={activity()} />}
                </Show>
                <For each={refused().get(undefined)}>{(refusal) => <RefusedPrompt refusal={refusal} />}</For>
                <For each={submitting().positions.get(undefined)}>{(entry) => <SubmittingPrompt entry={entry} />}</For>
                <Show when={nextTurnPending()}>{(profile) => <NextTurnNotice kind="pending" profile={profile()} />}</Show>
              </scrollbox>
              <Show when={find.olderView()}>
                {(view) => (
                  <scrollbox ref={(node) => { olderScroll = node; markTranscript(node) }} flexGrow={1} minHeight={0} stickyScroll={false}>
                    <text fg={theme.textMuted}>Older chat · Esc returns to recent chat</text>
                    <For each={view().records}>{(record, index) => {
                      if (record.info.role === "assistant")
                        return <AssistantMessage message={record.info} parts={[...record.parts]} busy={false} last={false} />
                      if (record.info.resubmittedFrom) return linkedFooter(record.info, index() === 0)
                      const applied = findReceipt(record.info, record.parts)
                      if (applied) return usedNextTurn(record.info, applied)
                      return <UserMessage message={record.info} parts={[...record.parts]} index={0} onMouseUp={textClick.onMouseUp} />
                    }}</For>
                  </scrollbox>
                )}
              </Show>
              <Show when={visible() && !find.find.isOpen()}>
                <ChatVisibilityStrip
                  width={contentWidth()}
                  machineShown={filter().machine_prompts.shown}
                  toolsMode={chat().toolsMode()}
                  onOpen={openChatVisibility}
                  onToggleMachine={toggleMachineMessages}
                  onCycleTools={cycleTools}
                />
              </Show>
              <Show when={visible() && find.find.isOpen()}>
                <ChatFindBar
                  width={contentWidth()}
                  query={find.find.query()}
                  status={findStatus().text}
                  error={findStatus().error}
                  canStep={!!find.find.query().text}
                  older={olderAction()}
                  active={find.focus.active()}
                  onText={find.find.setQuery}
                  onToggle={find.find.toggleMode}
                  onNext={() => findStep("next")}
                  onPrev={() => findStep("prev")}
                  onOlder={() => void find.older?.scan()}
                  onClose={find.focus.close}
                  inputRef={find.focus.setInput}
                />
              </Show>
              <box
                flexShrink={0}
                onSizeChange={function () {
                  setBottomRows(this.height)
                }}
              >
                <Show when={showBackground()}>
                  <BackgroundSection
                    sessionID={route.sessionID}
                    width={contentWidth()}
                    busy={(sync.data.session_status[route.sessionID]?.type ?? "idle") !== "idle"}
                  />
                </Show>
                <Show when={permissions().length > 0}>
                  <PermissionPrompt
                    request={permissions()[0]}
                    directory={sync.session.get(permissions()[0].sessionID)?.directory}
                  />
                </Show>
                <Show when={permissions().length === 0 && questions().length > 0}>
                  <QuestionPrompt
                    request={questions()[0]}
                    directory={sync.session.get(questions()[0].sessionID)?.directory}
                  />
                </Show>
                <Show when={session()?.parentID && !subagentPrompt()}>
                  <SubagentFooter {...subagentPosition()} />
                </Show>
                <Show when={visible()}>
                  <PromptSpace.Provider value={promptSpace}>
                    <SubagentPlace.Provider value={() => (session()?.parentID ? subagentPosition() : undefined)}>
                      <pluginRuntime.Slot
                        name="session_prompt"
                        mode="replace"
                        session_id={route.sessionID}
                        visible={visible()}
                        disabled={disabled() || applyingRevert()}
                        on_submit={onPromptSubmit}
                        ref={bind}
                      >
                        <Prompt
                          visible={visible()}
                          focusSuspended={find.find.isOpen()}
                          ref={bind}
                          disabled={disabled() || applyingRevert()}
                          onSubmit={onPromptSubmit}
                          sessionID={route.sessionID}
                          right={<pluginRuntime.Slot name="session_prompt_right" session_id={route.sessionID} />}
                        />
                      </pluginRuntime.Slot>
                    </SubagentPlace.Provider>
                  </PromptSpace.Provider>
                </Show>
              </box>
            </Show>
            <Toast />
          </box>
          <Show when={sidebarVisible()}>
            <Switch>
              <Match when={wide()}>
                <Sidebar
                  sessionID={route.sessionID}
                  onRows={setSidebarRows}
                  floating={
                    sidebarFloats()
                      ? dimensions().height - bottomRows() - TuiLayout.Session.paddingBottom - TuiLayout.Session.gap
                      : undefined
                  }
                />
              </Match>
              <Match when={!wide()}>
                <box
                  position="absolute"
                  top={0}
                  left={0}
                  right={0}
                  bottom={0}
                  alignItems="flex-end"
                  backgroundColor={RGBA.fromInts(0, 0, 0, 70)}
                >
                  <Sidebar sessionID={route.sessionID} />
                </box>
              </Match>
            </Switch>
          </Show>
        </box>
      </context.Provider>
    </LocationProvider>
  )
}

// One line in place of a transcript the filter hides entirely, naming what it hides; a click
// opens the filter.
function FilteredNotice(props: { selection: TranscriptFilter.Selection; onOpen: () => void }) {
  const { theme } = useTheme()
  const shortcut = useCommandShortcut("session.transcript_filter")
  const hidden = createMemo(() =>
    TranscriptFilter.Kinds.filter((kind) => !props.selection[kind.key].shown)
      .map((kind) => kind.label.toLowerCase())
      .join(", "),
  )
  return (
    <box paddingLeft={3} marginTop={1} flexShrink={0} {...onClick(props.onOpen)}>
      <text fg={theme.textMuted} wrapMode="none">
        Everything here is hidden by the transcript filter ({hidden()}).{" "}
        <span style={{ fg: theme.text }}>{shortcut() || "/filter"}</span> changes it
      </text>
    </box>
  )
}

// An approved action the owner runs for the person, never a model tool call: no part, no controls, plain state.
function ApprovedActionRow(props: { activity: ApprovedActionActivity }) {
  const { theme } = useTheme()
  const view = createMemo(() => describeActivity(props.activity))
  const color = createMemo(() => (view().warning ? theme.warning : theme.textMuted))
  return (
    <box marginTop={1} flexShrink={0} ref={(el: BoxRenderable) => alwaysSeparate.add(el)}>
      <InlineToolRow
        icon={view().warning ? "!" : "$"}
        color={color()}
        complete={!view().running}
        pending={view().text}
        spinner={view().running}
      >
        {view().text}
      </InlineToolRow>
      <box paddingLeft={3 + INLINE_TOOL_ICON_WIDTH}>
        <For each={approvedPreviewLines(props.activity)}>
          {(line) => (
            <text fg={theme.textMuted} wrapMode="none">
              {line}
            </text>
          )}
        </For>
      </box>
    </box>
  )
}

// Drawn like the stored row it becomes, from what was sent rather than the composer's current text. It has no id
// and no click action, so navigation, message actions and exports never see it.
type SubmittingEntry = ReturnType<ReturnType<typeof usePromptAdmission>["entries"]>[number]

/** How message footers name a profile: `agent_display.footer` and `model_label`. */
function footerNames(ctx: ReturnType<typeof use>, local: ReturnType<typeof useLocal>) {
  return {
    agent: (name: string) => local.agent.label(name, "footer"),
    model: (model: { providerID: string; modelID: string }) =>
      Model.label(ctx.providers(), model.providerID, model.modelID, ctx.tui.model_label),
  }
}

function SubmittingPrompt(props: { entry: SubmittingEntry }) {
  const ctx = use()
  const local = useLocal()
  const renderer = useRenderer()
  const { theme } = useTheme()
  const parts = () => props.entry.body.parts ?? []
  const text = createMemo(() =>
    parts()
      .flatMap((part) => (part.type === "text" && part.id === props.entry.textPartID ? [part.text] : []))
      .join(""),
  )
  const files = createMemo(() => parts().flatMap((part) => (part.type === "file" ? [part] : [])))
  const color = createMemo(() => local.agent.color(props.entry.body.agent ?? ""))
  const badge = createMemo(() => {
    if (props.entry.state === "readback-exhausted") return "ACCEPTED · TRANSCRIPT NOT LOADED"
    if (props.entry.state === "confirmed") return "ACCEPTED"
    if (props.entry.state === "unknown") return props.entry.stored ? "ALREADY STORED" : "UNCONFIRMED"
    return "SUBMITTING"
  })
  const shows = (element: TuiConfig.FooterElement) => ctx.footer(element, "user", props.entry.messageID)
  const details = createMemo(() => [
    ...profileDetails(props.entry.body, shows, footerNames(ctx, local), theme),
    ...promptDetails(
      { created: props.entry.time.created, id: props.entry.messageID, format: ctx.tui.datetime_format },
      shows,
      theme,
    ),
  ])
  const square = createMemo(() =>
    props.entry.body.agent && shows("agent") && local.agent.display("footer").square ? color() : undefined,
  )
  const [footerWidth, setFooterWidth] = createSignal(0)
  const wrapped = createFooterLayout(renderer, () => ({ badge: badge(), square: !!square(), details: details() }), footerWidth)
  return (
    <box
      visible={ctx.filter().prompts.shown}
      ref={(el: BoxRenderable) => alwaysSeparate.add(el)}
      marginTop={1}
      flexShrink={0}
    >
      <box border={["left"]} borderColor={color()} customBorderChars={SplitBorder.customBorderChars}>
        <box paddingTop={1} paddingBottom={1} paddingLeft={2} backgroundColor={theme.backgroundPanel} flexShrink={0}>
          <UserText text={text()} />
          <Show when={files().length}>
            <box flexDirection="row" paddingTop={1} gap={1} flexWrap="wrap">
              <For each={files()}>
                {(file) => (
                  <text fg={theme.text}>
                    <span style={{ bg: theme.secondary, fg: theme.background }}>
                      {file.mime === "application/x-directory" ? " Directory " : " File "}
                    </span>
                    <span style={{ bg: theme.backgroundElement, fg: theme.textMuted }}> {file.filename ?? ""} </span>
                  </text>
                )}
              </For>
            </box>
          </Show>
          <box
            marginTop={1}
            onSizeChange={function () {
              setFooterWidth(this.width)
            }}
          >
            <text ref={markOwnIds} fg={theme.textMuted}>
              <span style={{ bg: color(), fg: selectedForeground(theme, color()), bold: true }}>
                {" "}
                {badge()}{" "}
              </span>
              <Show when={details().length}>
                {" "}
                <FooterDetails square={square()} details={wrapped()?.details ?? []} />
              </Show>
            </text>
          </box>
        </box>
      </box>
    </box>
  )
}

// The step that read a prompt, and what its footer says of that.
function promptRead(message: UserMessage, delivery?: PromptDelivery): (PromptRead & { step: AssistantMessage }) | undefined {
  if (!delivery || !("step" in delivery)) return
  const at = delivery.step.time.created
  return { step: delivery.step, midTurn: delivery.state === "mid-turn", at, waited: at - message.time.created }
}

// The longest usual "after 1m 35s", for the room a waiting prompt's footer keeps.
const LONG_WAIT_MS = 3_599_000

function UserMessage(props: {
  message: UserMessage
  parts: Part[]
  onMouseUp: (event: MouseEvent) => void
  index: number
  delivery?: PromptDelivery
  queuedBehind?: readonly TurnWork[]
}) {
  const ctx = use()
  const local = useLocal()
  const renderer = useRenderer()
  const files = createMemo(() => props.parts.flatMap((x) => (x.type === "file" ? [x] : [])))
  const { theme, automatic } = useTheme()
  // Which of the message's boxes the pointer is over; the whole message highlights while it is over any of them.
  const [hover, setHover] = createSignal<string>()
  const kind = createMemo(() => TranscriptFilter.userKind(props.parts))
  // Only a prompt someone sent waits on a turn: a notice never reaches the model, and automatic input claims no
  // delivery of its own.
  const prompt = createMemo(() => kind() === "prompts" && !AutomaticInput.automaticOnly(props.parts))
  const badge = createMemo(
    () => prompt() && props.delivery && deliveryBadge(props.delivery, (at) => Locale.time(at, ctx.tui.datetime_format)),
  )
  const read = createMemo(() => (prompt() ? promptRead(props.message, props.delivery) : undefined))
  // The continuation after an automatic compaction shows with it; everything else by who sent it.
  const filterKind = createMemo(() => TranscriptFilter.promptKind(props.parts, props.message))
  const color = createMemo(() => local.agent.color(read()?.step.agent ?? props.message.agent))
  const badgeFg = createMemo(() => selectedForeground(theme, color()))
  const shows = (element: TuiConfig.FooterElement) => ctx.footer(element, "user", props.message.id)
  // A machine's stamp is seldom a choice, so only what a person sent says that it ran on something else.
  const overruled = createMemo(() => {
    const step = read()?.step
    if (!step || filterKind() === "machine_prompts") return
    return overruledDetail(
      props.message,
      step,
      unlessOff(ctx.tui, shows),
      { agent: (name) => local.agent.label(name, "notices"), providers: ctx.providers(), model: ctx.tui.model_label },
      theme,
    )
  })
  // What the message ran on once a step answers for it, else what it was sent with. A notice never reaches a model.
  const ran = createMemo(() => promptRead(props.message, props.delivery)?.step)
  const profile = createMemo(() => {
    if (kind() === "notices") return []
    const detail = overruled()
    if (detail) return [detail]
    const step = ran()
    return profileDetails(step ? stepProfile(step) : props.message, shows, footerNames(ctx, local), theme)
  })
  const footerDetails = (read?: PromptRead) => [
    ...profile(),
    ...promptDetails(
      {
        created: props.message.time.created,
        read,
        machine: messageMachine(props.message),
        id: props.message.id,
        format: ctx.tui.datetime_format,
      },
      shows,
      theme,
    ),
  ]
  const details = createMemo(() => footerDetails(read()))
  const square = createMemo(() =>
    kind() !== "notices" && details().length > 0 && shows("agent") && local.agent.display("footer").square
      ? local.agent.color(ran()?.agent ?? props.message.agent)
      : undefined,
  )
  const footerText = createMemo(() => details().length > 0)
  // Kept out of `footerText`, so its appearing beside the badge moves nothing.
  const waits = createMemo(() => {
    if (!prompt() || props.delivery?.state !== "queued" || !props.queuedBehind?.length) return
    return queueWait(props.queuedBehind, {
      created: props.message.time.created,
      now: secondTicker.watch(),
      name: (call) => (call.tool === "task" ? `${taskAgent(local, call)} Task` : call.tool),
    })
  })
  // A prompt that waits says more once it is read, which can take another row. It keeps the rows of the longer of the
  // two from the start and, seen being read, afterwards, so the chat around it does not move. One already read when it
  // is first drawn keeps no row it doesn't use.
  const [footerWidth, setFooterWidth] = createSignal(0)
  const waiting = createMemo<{ current: { badge: string; square: boolean; details: ReturnType<typeof footerDetails> }; read: ReturnType<typeof footerDetails> } | undefined>((kept) => {
    const shown = badge()
    if (!shown) return kept
    return {
      current: { badge: shown, square: !!square(), details: details() },
      read: footerDetails({ midTurn: true, at: props.message.time.created, waited: LONG_WAIT_MS }),
    }
  })
  const metadataVisible = createMemo(() => !!waiting() || footerText())
  const queuedLayout = createFooterLayout(renderer, () => waiting()?.current, footerWidth)
  const anticipatedLayout = createFooterLayout(renderer, () => {
    const kept = waiting()
    return kept && { details: kept.read, square: kept.current.square }
  }, footerWidth)
  const footerHeight = createMemo(() =>
    waiting() ? Math.max(queuedLayout()?.rows ?? 1, anticipatedLayout()?.rows ?? 1) : undefined,
  )
  const readLayout = createFooterLayout(renderer, () => badge() ? undefined : { square: !!square(), details: details() }, footerWidth)
  const wrapped = () => badge() ? queuedLayout() : readLayout()
  // The continuation belongs to the compaction it follows, which has no menu of its own.
  const actions = () => kind() !== "compaction" && TuiConfig.promptActionsButton(ctx.tui.message_actions)

  const compaction = createMemo(() => props.parts.find((x) => x.type === "compaction"))
  const showsCompaction = (element: TuiConfig.FooterElement) => ctx.footer(element, "compaction", props.message.id)
  const compactionSquare = createMemo(() =>
    showsCompaction("agent") && local.agent.display("footer").square
      ? local.agent.color(ran()?.agent ?? props.message.agent)
      : undefined,
  )
  const compact = () => !ctx.filter()[filterKind()].shown || (kind() === "notices" && !ctx.filter().notices.shown)
  const filterLabel = {
    prompts: "Prompt",
    forwarded_prompts: "Forwarded prompt",
    machine_prompts: "Machine prompt",
    question_answers: "Question answer",
    notices: "Notice",
    compaction: "Compaction",
  }
  const head = createMemo(() => vibetermHead(props.parts))
  const segments = createMemo(() => AutomaticInput.segments(props.parts, head()?.lead))
  const body = () => segments().length > 0 || files().length > 0 || head() !== undefined
  const [bodyVisible, setBodyVisible] = createSignal(false)
  // On a line below the divider, whose title has the time: a title that doesn't fit is dropped whole. The divider
  // names the compaction agent already, and an ID in the footer of a body above it is not repeated.
  const compactionDetails = createMemo(() => {
    if (!compaction()) return []
    const step = ran()
    const profile = step ? stepProfile(step) : props.message
    return [
      ...profileDetails(
        { ...profile, agent: profile.agent === "compaction" ? undefined : profile.agent },
        showsCompaction,
        footerNames(ctx, local),
        theme,
      ),
      ...promptDetails(
        { created: props.message.time.created, machine: messageMachine(props.message), id: props.message.id },
        (element) =>
          element !== "time" && showsCompaction(element) &&
          !(element === "message_id" && body() && bodyVisible() && shows("message_id")),
        theme,
      ),
    ]
  })
  const last = createMemo(() => segments().at(-1))
  // The agent's color carries what the user owns: typed text, attached files and the footer. A message ending in
  // automatic input with neither files nor a footer ends in the automatic color.
  const tail = createMemo(() => files().length > 0 || !!metadataVisible() || actions() || !last()?.automatic)
  // Times convert only in what no person typed: a notice opencode or a plugin wrote, an approved
  // action's outcome, or one of Vibeterm's machine deliveries. A typed prompt, a person's answer or
  // paste, and a delivery the shared list does not know, stay exactly as written.
  const written = createMemo(() => {
    const found = head()
    return !prompt() || props.parts.some(isReceipt) || (found !== undefined && machineDelivery(found))
  })
  const typed = createMemo(() => segments().filter((segment) => !segment.automatic))
  const findRef = (segment: AutomaticInput.Segment) => {
    const index = typed().indexOf(segment)
    const source = () => userBodySources(props.message, props.parts, written())[index]
    return findTextRef(
      props.message.id,
      props.message.id,
      userBodyKey(props.message.id, index),
      findBodyOrdinal(index),
      () => source() !== undefined,
    )
  }
  // The continuation after an automatic compaction starts the next turn on the profile it names, here as long as
  // tui.json's `footer` does not say whether the footer below does.
  const label = (segment: AutomaticInput.Segment) =>
    [
      "automatic",
      ...segment.sources,
      ...(kind() === "compaction"
        ? profileDetails(
            props.message,
            (element) => !TuiConfig.footerConfigured(ctx.tui, element, "user"),
            { ...footerNames(ctx, local), agent: (name) => local.agent.label(name, "notices") },
            theme,
          ).map((detail) => detail.text)
        : []),
    ].join(" · ")
  const leave = (key: string) => setHover((current) => (current === key ? undefined : current))

  return (
    <>
      <Show when={body()}>
        <TranscriptDisclosure
          compact={compact()}
          onBodyVisible={setBodyVisible}
          label={filterKind() === "machine_prompts" && kind() === "notices" ? "Machine notice" : filterLabel[filterKind()]}
          id={props.message.id}
          findReveal={ctx.find.revealing(props.message.id)}
          copyText={() =>
            [
              head()?.fields,
              ...segments().map((segment) =>
                segment.automatic ? `${label(segment)}\n${segment.text}` : segment.text,
              ),
              files().map((file) => `${file.mime === "application/x-directory" ? "Directory" : "File"}  ${file.filename}`).join(" "),
            ].filter(Boolean).join("\n\n")
          }
        >
          <box
            id={compact() ? undefined : props.message.id}
            ref={(el: BoxRenderable) => alwaysSeparate.add(el)}
            marginTop={props.index === 0 ? 0 : 1}
          >
            <Show when={head()}>
              {(found) => (
                <VibetermSection head={found()}>
                  <UserText text={found().full?.body ?? ""} />
                </VibetermSection>
              )}
            </Show>
            <For each={segments()}>
              {(segment, index) => (
                <box
                  border={["left"]}
                  borderColor={segment.automatic ? automatic() : color()}
                  customBorderChars={SplitBorder.customBorderChars}
                >
                  <box
                    onMouseOver={() => setHover(segment.id)}
                    onMouseOut={() => leave(segment.id)}
                    onMouseUp={props.onMouseUp}
                    paddingLeft={2}
                    backgroundColor={hover() ? theme.backgroundElement : theme.backgroundPanel}
                    flexShrink={0}
                    paddingTop={index() === 0 && head() ? 0 : 1}
                    paddingBottom={segment === last() && !tail() ? 1 : 0}
                  >
                    <Show
                      when={segment.automatic}
                      fallback={
                        <UserText text={segment.text} createdAt={written() ? props.message.time.created : undefined} findRef={findRef(segment)} />
                      }
                    >
                      <AutomaticText segment={segment} label={label(segment)} createdAt={props.message.time.created} />
                    </Show>
                  </box>
                </box>
              )}
            </For>
            <Show when={tail()}>
              <box border={["left"]} borderColor={color()} customBorderChars={SplitBorder.customBorderChars}>
                <box
                  onMouseOver={() => setHover("tail")}
                  onMouseOut={() => leave("tail")}
                  onMouseUp={props.onMouseUp}
                  paddingLeft={2}
                  paddingBottom={1}
                  backgroundColor={hover() ? theme.backgroundElement : theme.backgroundPanel}
                  flexShrink={0}
                >
                  <Show when={files().length}>
                    <box
                      flexDirection="row"
                      paddingBottom={metadataVisible() ? 1 : 0}
                      paddingTop={1}
                      gap={1}
                      flexWrap="wrap"
                    >
                      <For each={files()}>
                        {(file) => {
                          const directory = file.mime === "application/x-directory"
                          return (
                            <text fg={theme.text}>
                              <span style={{ bg: theme.secondary, fg: theme.background }}>
                                {directory ? " Directory " : " File "}
                              </span>
                              <span style={{ bg: theme.backgroundElement, fg: theme.textMuted }}> {file.filename} </span>
                            </text>
                          )
                        }}
                      </For>
                    </box>
                  </Show>
                  <Show when={metadataVisible() || actions()}>
                    <box
                      flexDirection="row"
                      gap={2}
                      marginTop={
                        last() &&
                        files().length === 0 &&
                        (last()?.automatic ||
                          userFooterGap(
                            last()?.text ?? "",
                            0,
                            actions() || (waiting()?.current.details.length ?? details().length) > 0,
                          ))
                          ? 1
                          : 0
                      }
                    >
                      <box
                        flexDirection="row"
                        flexGrow={1}
                        flexShrink={1}
                        minHeight={footerHeight()}
                        onSizeChange={function () {
                          setFooterWidth(this.width)
                        }}
                      >
                        <text
                          ref={markOwnIds}
                          flexGrow={waits() ? 0 : 1}
                          flexShrink={1}
                          minWidth={(wrapped()?.rows ?? 1) > 1 ? "100%" : undefined}
                          fg={theme.textMuted}
                        >
                          <Show when={badge()}>
                            <span style={{ bg: color(), fg: badgeFg(), bold: true }}> {badge()} </span>
                          </Show>
                          {badge() && details().length ? " " : ""}
                          <FooterDetails square={square()} details={wrapped()?.details ?? []} />
                        </text>
                        {/* In what room is left on the badge's row, cut off rather than wrapped: it comes and goes, and changes
                            every second. */}
                        <Show when={waits()}>
                          {(waits) => (
                            <text flexGrow={1} flexShrink={1} flexBasis={0} minWidth={0} height={1} overflow="hidden" wrapMode="none" fg={theme.textMuted}>
                              {`${details().length ? " · " : " "}${waits()}`}
                            </text>
                          )}
                        </Show>
                      </box>
                      <Show when={actions()}>
                        <ActionsButton messageID={props.message.id} />
                      </Show>
                    </box>
                  </Show>
                </box>
              </box>
            </Show>
          </box>
        </TranscriptDisclosure>
      </Show>
      <Show when={compaction()}>
        <TranscriptDisclosure compact={!ctx.filter().compaction.shown} label="Compaction">
          <box
            marginTop={1}
            border={["top"]}
            title={
              ctx.footer("time", "compaction", props.message.id)
                ? ` Compaction · ${Locale.todayTimeOrDateFirst(props.message.time.created, ctx.tui.datetime_format)} `
                : " Compaction "
            }
            titleAlignment="center"
            borderColor={theme.borderActive}
          />
          <Show when={compactionDetails().length}>
            <text ref={markOwnIds} paddingLeft={3} fg={theme.textMuted}>
              <FooterDetails square={compactionSquare()} details={compactionDetails()} />
            </text>
          </Show>
        </TranscriptDisclosure>
      </Show>
    </>
  )
}

// Text opencode wrote for the model into a user message, under a label naming it as such. Long text starts with its
// own first lines; a click on the line under it, the message's actions or the session command open it whole, and that
// click never opens the message's actions.
function AutomaticText(props: { segment: AutomaticInput.Segment; label: string; createdAt: number }) {
  const { theme, automatic } = useTheme()
  const collapsed = createMemo(() => AutomaticInput.preview(props.segment.text))
  const open = () => AutomaticInput.expanded(props.segment.id)
  const toggle = onClick(() => AutomaticInput.setExpanded([props.segment.id], !open()))
  const hint = () => (open() ? `▾ ${COLLAPSE_HINT}` : `▸ ${collapsed()?.rest} · Click to expand`)
  const markText = (target: TextRenderable) =>
    markCollapsed(target, () => {
      const found = open() ? undefined : collapsed()
      if (!found) return
      const lines = props.segment.text.split("\n").length
      return { full: props.segment.text, hiddenLines: lines - (found.text.endsWith("…") ? 0 : found.text.split("\n").length) }
    })
  return (
    <>
      <text fg={automatic()}>{props.label}</text>
      <UserText text={!open() ? (collapsed()?.text ?? props.segment.text) : props.segment.text} createdAt={props.createdAt} findRef={markText} />
      <Show when={collapsed()}>
        <text
          ref={(target: TextRenderable) => markCollapsed(target, () => ({ hint: hint() }))}
          fg={theme.textMuted}
          onMouseDown={toggle.onMouseDown}
          onMouseUp={(event: MouseEvent) => {
            event.stopPropagation()
            toggle.onMouseUp(event)
          }}
        >
          {hint()}
        </text>
      </Show>
    </>
  )
}

function AssistantMessage(props: { message: AssistantMessage; parts: Part[]; last: boolean; busy: boolean }) {
  const ctx = use()
  const local = useLocal()
  const renderer = useRenderer()
  const dialog = useDialog()
  const { theme } = useTheme()
  const sync = useSync()
  const messages = createMemo(() => sync.data.message[props.message.sessionID] ?? [])
  const newest = createMemo(() => !props.busy && messages().at(-1)?.id === props.message.id)
  const model = createMemo(() =>
    Model.label(ctx.providers(), props.message.providerID, props.message.modelID, ctx.tui.model_label),
  )

  const final = createMemo(() => TranscriptFilter.finalAnswer(props.message))

  const duration = createMemo(() => {
    if (!final()) return 0
    if (!props.message.time.completed) return 0
    const user = messages().find((x) => x.role === "user" && x.id === props.message.parentID)
    if (!user || !user.time) return 0
    return props.message.time.completed - user.time.created
  })

  const shows = (element: TuiConfig.FooterElement) => ctx.footer(element, "assistant", props.message.id)
  const machine = createMemo(() => messageMachine(props.message))
  // Time, duration and the message ID also give a turn's earlier messages a footer once they finish.
  const completed = createMemo(() =>
    (shows("time") || shows("duration") || shows("message_id")) && props.message.time.completed
      ? props.message.time.completed
      : undefined,
  )
  const details = createMemo(() => {
    const aborted = props.message.error?.name === "MessageAbortedError"
    const end = props.message.time.completed
    return [
      ...profileDetails(
        { ...stepProfile(props.message), agent: props.message.mode },
        shows,
        {
          ...footerNames(ctx, local),
          model: () => model() + Model.ranAs(ctx.providers(), props.message, ctx.tui.model_label),
        },
        theme,
      ),
      shows("machine") && machine() && { text: `@${machine()}`, fg: theme.textMuted },
      shows("time") && end && { text: Locale.todayTimeOrDateFirst(end, ctx.tui.datetime_format), fg: theme.textMuted },
      shows("duration") &&
        end && { text: Locale.duration(Math.max(0, end - props.message.time.created)), fg: theme.textMuted },
      shows("total") &&
        duration() && {
          text: `${Locale.duration(duration())}${shows("duration") ? " total" : ""}`,
          fg: theme.textMuted,
        },
      aborted && { text: "interrupted", fg: theme.textMuted },
      shows("message_id") && { text: props.message.id, fg: theme.textMuted },
    ].flatMap((detail) => (detail ? [detail] : []))
  })

  const square = createMemo(() => {
    if (!local.agent.display("footer").square) return
    return props.message.error?.name === "MessageAbortedError" ? theme.textMuted : local.agent.color(props.message.agent)
  })

  // A click on the footer's model opens the model picker on the model this
  // turn ran on. The footer is one text, so the model's cells are found in
  // the row as drawn.
  const openModel = (event: MouseEvent) => {
    const target = event.target
    if (!shows("model") || !target) return
    const row = cellText(renderer.currentRenderBuffer, event.y, target.x, target.x + target.width)
    const start = row.indexOf(model())
    const column = event.x - target.x
    if (start < 0 || column < start || column >= start + model().length) return
    dialog.replace(() => (
      <DialogModel current={{ providerID: props.message.providerID, modelID: props.message.modelID }} />
    ))
  }

  const childShortcut = useCommandShortcut("session.child.first")
  const backgroundShortcut = useCommandShortcut("session.background")

  return (
    <>
      <For each={props.parts}>
        {(part, index) => {
          const last = () => index() === props.parts.length - 1
          if (part.type === "tool") return <ToolPart part={part} findOrdinal={index()} />
          if (part.type === "reasoning") {
            return (
              <ReasoningPart
                part={part}
                message={props.message}
                findOrdinal={index()}
                active={TranscriptFilter.activeReasoning(props.message, part, {
                  current: props.last,
                  busy: props.busy,
                  last: last(),
                })}
              />
            )
          }
          if (part.type !== "text") return
          const kind = createMemo(() => TranscriptFilter.proseKind(props.message, props.parts, part))
          const compact = () => {
            const settled = kind()
            return settled !== undefined && !ctx.filter()[settled].shown
          }
          return (
            <Show when={part.text.trim()}>
              <TranscriptDisclosure
                compact={compact()}
                label={kind() === "answers" ? "Final answer" : "Progress note"}
                id={part.id}
                findReveal={ctx.find.revealing(part.id, savedContextRowID(part.id))}
                copyText={() => shownOpenQuestions(props.message.summary ? openSavedContext(part.text) : part.text).trim()}
              >
                <TextPart part={part} message={props.message} id={compact() ? undefined : part.id} findOrdinal={index()} />
              </TranscriptDisclosure>
            </Show>
          )
        }}
      </For>
      <Show
        when={props.parts.some(
          (x) =>
            x.type === "tool" &&
            x.tool === "task" &&
            (taskRunning(sync, x) || (ctx.toolEligible(x) && TranscriptFilter.showsTool(ctx.filter(), x))),
        )}
      >
        <box paddingTop={1} paddingLeft={3}>
          <text fg={theme.text}>
            {childShortcut()}
            <span style={{ fg: theme.textMuted }}> view subagents</span>
            <Show
              when={
                sync.data.capabilities.experimentalBackgroundSubagents &&
                props.parts.some(
                  (x) =>
                    x.type === "tool" &&
                    x.tool === "task" &&
                    x.state.status === "running" &&
                    x.state.metadata?.background !== true,
                )
              }
            >
              <span style={{ fg: theme.textMuted }}> · </span>
              {backgroundShortcut()}
              <span style={{ fg: theme.textMuted }}> background</span>
            </Show>
          </text>
        </box>
      </Show>
      <Show when={props.message.historyOmitted}>
        {(omitted) => (
          <box paddingLeft={3} marginTop={1}>
            <text fg={theme.textMuted}>
              The model didn't get {omitted().messages.toLocaleString("en-US")} of {omitted().of.toLocaleString("en-US")}{" "}
              messages in this step
            </text>
          </box>
        )}
      </Show>
      <Show when={props.message.error?.name !== "MessageAbortedError" && props.message.error}>
        {(error) => (
          <TurnError message={props.message} error={error()} model={model()} newest={newest()} ordinal={props.parts.length} />
        )}
      </Show>
      <Switch>
        <Match when={props.last || final() || props.message.error?.name === "MessageAbortedError" || completed()}>
          <TranscriptDisclosure compact={!ctx.filter().footers.shown} label="Turn footer">
            <box ref={(el: BoxRenderable) => alwaysSeparate.add(el)} paddingLeft={3}>
              <box flexDirection="row" gap={2} marginTop={1}>
                <text ref={markOwnIds} flexGrow={1} flexShrink={1} {...onClick(openModel)}>
                  <FooterDetails square={square()} details={details()} />
                </text>
                {/* Reverting a summary alone would leave its request pending, so the next prompt would compact again. */}
                <Show when={props.message.time.completed && !props.message.summary}>
                  <ActionsButton messageID={props.message.id} />
                </Show>
              </box>
            </box>
          </TranscriptDisclosure>
        </Match>
      </Switch>
    </>
  )
}

// What went wrong with a turn, and what happens next as long as nothing followed it. The words come from a plugin
// when one gives them; the stored error opens below them.
function TurnError(props: {
  message: AssistantMessage
  error: NonNullable<AssistantMessage["error"]>
  model: string
  newest: boolean
  ordinal: number
}) {
  const ctx = use()
  const runtime = usePluginRuntime()
  const messageID = props.message.id
  const anchor = `${messageID}:error`
  const card = createTurnErrorCard(runtime.turnErrors, () => ({
    sessionID: props.message.sessionID,
    messageID,
    providerID: props.message.providerID,
    modelID: props.message.modelID,
    error: props.error,
    newest: props.newest,
  }))
  const found = () =>
    ctx.find.find.active()?.id === findBodyKey(messageID, { key: `${anchor}.details` }, "root")
      ? ctx.find.revealing(anchor)
      : undefined
  const footer = createMemo(() => [
    ...(ctx.footer("time", "error", messageID)
      ? [{ text: Locale.todayTimeOrDateFirst(props.message.time.completed ?? props.message.time.created, ctx.tui.datetime_format) }]
      : []),
    ...(ctx.footer("model", "error", messageID) ? [{ text: props.model }] : []),
    ...(card().actions ?? []).map((action) => ({
      text: action.label,
      run: () => runtime.turnErrors()?.act?.({ sessionID: props.message.sessionID, messageID, actionID: action.id }),
    })),
  ])
  return (
    <TranscriptDisclosure
      compact={!ctx.filter().errors.shown}
      label="Turn error"
      id={anchor}
      findReveal={ctx.find.revealing(anchor)}
      copyText={() => [card().title, card().next].filter(Boolean).join("\n")}
    >
      <ErrorBox
        id={ctx.filter().errors.shown ? anchor : undefined}
        title={card().title}
        titleRef={findTextRef(messageID, anchor, anchor, findBodyOrdinal(props.ordinal))}
        next={card().next}
        footer={footer()}
        details={card().details}
        detailsRef={findTextRef(messageID, anchor, `${anchor}.details`, findBodyOrdinal(props.ordinal, 1))}
        requestID={card().requestID}
        reveal={found()}
      />
    </TranscriptDisclosure>
  )
}

// The box stays after the text is sent or cleared, so it says where it went, not where it is.
const RETURNED: Record<Refusal["returned"], string> = {
  restored: "Your text went back to the prompt.",
  merged: "Your text went back to the prompt, above what you had typed since.",
  below: "Your text went back to the prompt, below the text that was there.",
  present: "Your text was still in the prompt.",
}

// Why the server did not take a prompt. Words written for the sender stand here whole; a fault it did not expect is
// worded like a failed turn's, with the stored error behind "details". The draft is back in the prompt, so the box
// says that instead of showing it a second time.
function RefusedPrompt(props: { refusal: Refusal }) {
  const ctx = use()
  const runtime = usePluginRuntime()
  const card = createTurnErrorCard(runtime.turnErrors, () => ({
    sessionID: props.refusal.sessionID,
    error: props.refusal.error,
    newest: false,
  }))
  const local = useLocal()
  const { theme } = useTheme()
  const shows = (element: TuiConfig.FooterElement) => ctx.footer(element, "error", props.refusal.messageID)
  const footer = createMemo((): ErrorBoxItem[] => {
    const details = [
      ...profileDetails(
        props.refusal.profile ?? {},
        // Unset, the model is named in the box of a turn that failed, which ran on it.
        (element) => TuiConfig.footerConfigured(ctx.tui, element, "error") && shows(element),
        footerNames(ctx, local),
        theme,
      ),
      ...promptDetails(
        { created: props.refusal.time.created, id: props.refusal.messageID, format: ctx.tui.datetime_format },
        shows,
        theme,
      ),
    ]
    const agent = props.refusal.profile?.agent
    const square =
      agent && TuiConfig.footerConfigured(ctx.tui, "agent", "error") && shows("agent") && local.agent.display("footer").square
        ? local.agent.color(agent)
        : undefined
    return details.map((detail, index) => (index === 0 ? { ...detail, square } : detail))
  })
  const title = () => `Not sent: ${props.refusal.deliberate ? errorMessage(props.refusal.error) : card().title}`
  return (
    <TranscriptDisclosure
      compact={!ctx.filter().errors.shown}
      label="Prompt not sent"
      copyText={() => [title(), RETURNED[props.refusal.returned]].join("\n")}
    >
      <ErrorBox
        title={title()}
        next={RETURNED[props.refusal.returned]}
        footer={footer()}
        details={props.refusal.deliberate ? undefined : card().details}
        requestID={card().requestID}
      />
    </TranscriptDisclosure>
  )
}

type ErrorBoxItem = { text: string; fg?: RGBA; square?: RGBA; run?: () => void }

// The one look of everything that went wrong in the chat: what, what now, and the complete error once opened.
function ErrorBox(props: {
  id?: string
  title: string
  titleRef?: (el: TextRenderable) => void
  next?: string
  /** Shown before "details". */
  footer: readonly ErrorBoxItem[]
  /** The complete error; without one there is nothing to open. */
  details?: () => string
  detailsRef?: (el: TextRenderable) => void
  /** Copied on a click once the details are open. */
  requestID?: string
  /** The match find is on while it is inside the details, which opens them. */
  reveal?: object
}) {
  const { theme } = useTheme()
  const clipboard = useClipboard()
  const toast = useToast()
  const fold = createFindFold(() => props.reveal)
  const expanded = () => props.details !== undefined && fold.open()
  const copy = (text: string, label?: string) => copyText(clipboard, toast.show, text, label)
  const footer = createMemo((): ErrorBoxItem[] => {
    const { details, requestID } = props
    if (!details) return [...props.footer]
    return [
      ...props.footer,
      { text: expanded() ? "hide details" : "details", run: fold.toggle },
      ...(expanded() ? [{ text: "copy", run: () => copy(details(), "the error") }] : []),
      ...(expanded() && requestID ? [{ text: requestID, run: () => copy(requestID) }] : []),
    ]
  })
  return (
    <box
      id={props.id}
      ref={(el: BoxRenderable) => alwaysSeparate.add(el)}
      border={["left"]}
      paddingTop={1}
      paddingBottom={1}
      paddingLeft={2}
      marginTop={1}
      flexShrink={0}
      backgroundColor={theme.backgroundPanel}
      customBorderChars={SplitBorder.customBorderChars}
      borderColor={theme.error}
    >
      <text fg={theme.text} ref={props.titleRef}>
        {props.title}
      </text>
      <Show when={props.next}>
        <text fg={theme.textMuted}>{props.next}</text>
      </Show>
      <box flexDirection="row" flexWrap="wrap">
        <For each={footer()}>
          {(item, index) => (
            <>
              <Show when={index() > 0}>
                <text fg={theme.textMuted}> · </text>
              </Show>
              <ErrorBoxFooterItem {...item} />
            </>
          )}
        </For>
      </box>
      <Show when={expanded()}>
        <text fg={theme.textMuted} marginTop={1} ref={props.detailsRef}>
          {props.details?.()}
        </text>
      </Show>
    </box>
  )
}

function ErrorBoxFooterItem(props: ErrorBoxItem) {
  const { theme } = useTheme()
  const [hover, setHover] = createSignal(false)
  const click = onClick(() => props.run?.())
  return (
    <text
      ref={(el: TextRenderable) => !props.run && markOwnIds(el)}
      selectable={!props.run}
      fg={props.run && !hover() ? theme.primary : props.run ? theme.text : theme.textMuted}
      onMouseOver={() => setHover(true)}
      onMouseOut={() => setHover(false)}
      onMouseDown={click.onMouseDown}
      onMouseUp={(event: MouseEvent) => {
        if (props.run) event.stopPropagation()
        click.onMouseUp(event)
      }}
    >
      <Show when={!props.run} fallback={props.text}>
        <FooterDetails square={props.square} details={[{ text: props.text, fg: props.fg ?? theme.textMuted }]} />
      </Show>
    </text>
  )
}

const INLINE_TOOL_ICON_WIDTH = 2

function ActionsButton(props: { messageID: string; partID?: string }) {
  const { theme } = useTheme()
  const ctx = use()
  const [hover, setHover] = createSignal(false)
  const click = onClick(() => ctx.messageActions(props.messageID, props.partID))
  return (
    <box
      flexShrink={0}
      onMouseOver={() => setHover(true)}
      onMouseOut={() => setHover(false)}
      onMouseDown={(event: MouseEvent) => {
        click.onMouseDown(event)
        // Else OpenTUI begins a selection here, and a drag from the button copies what it passes.
        if (event.button === MouseButton.LEFT) event.preventDefault()
      }}
      onMouseUp={(event: MouseEvent) => {
        // The row around it expands, collapses or opens something of its own on click.
        event.stopPropagation()
        click.onMouseUp(event)
      }}
    >
      <text selectable={false} fg={hover() ? theme.text : theme.textMuted}>
        [ actions ]
      </text>
    </box>
  )
}

function ReasoningPart(props: { active: boolean; part: ReasoningPart; message: AssistantMessage; findOrdinal: number }) {
  const { theme } = useTheme()
  const ctx = use()
  // Collapsed by default in hide mode: a single line throughout, so the
  // layout never shifts. Click to open the full markdown block, click to close.
  const fold = createFindFold(() => ctx.find.revealing(props.part.id))

  const written = createMemo(() => props.part.text.replaceAll("[REDACTED]", ""))
  const content = createMemo(() => written().trim())
  const opaque = createMemo(() => !content() && Boolean(props.part.metadata || props.part.text.includes("[REDACTED]")))
  const compact = () => !props.active && ctx.thinkingMode() === "compact"
  const inMinimal = () => !compact() && ctx.thinkingMode() !== "stream"
  // An engine older than this TUI can send an absent time or end as null.
  const duration = createMemo(() => {
    const end = props.part.time?.end
    return end == null ? 0 : Math.max(0, end - props.part.time.start)
  })
  const summary = createMemo(() => reasoningSummary(content()))
  const syntax = createSyntaxStyleMemo(() => generateSubtleSyntax(theme))
  // A body under a title is drawn with its own indentation; one without is drawn trimmed.
  const times = localizeMarkdown({
    createdAt: () => props.message.time.created,
    format: () => ctx.tui.datetime_format,
    written: () => (summary().title === null ? written() : undefined),
  })
  const findRef = findRichRef(props.message.id, props.part.id, `${props.part.id}:body`, findBodyOrdinal(props.findOrdinal, 1), times, () => !props.part.text.includes("[REDACTED]"))
  const reasoningTitle = findAffixedRef({
    messageID: props.message.id, anchorID: props.part.id, key: `${props.part.id}:title`, ordinal: findBodyOrdinal(props.findOrdinal),
  }, () => props.part.text.includes("[REDACTED]") ? "" : summary().title ?? "", () =>
    `${toggleable() ? (fold.open() ? "- " : "+ ") : ""}Thought: `,
  )

  const toggleable = () => inMinimal() && Boolean(summary().body)
  const toggle = () => {
    if (!toggleable()) return
    fold.toggle()
  }

  return (
    <Show when={content() || opaque() || props.active}>
      <TranscriptDisclosure
        compact={compact()}
        label={opaque() ? "Thinking unavailable" : "Thinking"}
        id={props.part.id}
        expandable={!opaque() && Boolean(content())}
        findReveal={ctx.find.revealing(props.part.id)}
        copyText={() => [summary().title === null ? "Thought" : `Thought: ${summary().title}`, summary().body].filter(Boolean).join("\n\n")}
      >
        <box
          id={compact() ? undefined : props.part.id}
          ref={(el: BoxRenderable) => alwaysSeparate.add(el)}
          paddingLeft={3}
          marginTop={1}
          flexDirection="column"
          flexShrink={0}
        >
          <box onMouseUp={(event) => isClick(event) && !ctx.textClick(event) && toggle()}>
            <ReasoningHeader
              toggleable={toggleable()}
              open={!inMinimal() || fold.open()}
              done={!props.active}
              title={summary().title}
              time={
                ctx.footer("time", "reasoning", props.message.id, props.part.id) && props.part.time?.end != null
                  ? Locale.todayTimeOrDateFirst(props.part.time.end, ctx.tui.datetime_format)
                  : undefined
              }
              duration={
                props.part.time?.end != null &&
                ctx.footer("duration", "reasoning", props.message.id, props.part.id)
                  ? Locale.duration(duration())
                  : undefined
              }
              encrypted={opaque()}
              body={summary().body}
              findRef={reasoningTitle}
            />
          </box>
          <Show when={!opaque() && (!inMinimal() || fold.open()) && summary().body}>
            <box paddingLeft={inMinimal() ? 2 : 0} marginTop={1}>
              <code
                ref={findRef}
                filetype="markdown"
                drawUnstyledText={false}
                streaming={true}
                syntaxStyle={syntax()}
                content={summary().body}
                conceal={ctx.conceal()}
                fg={theme.textMuted}
              />
            </box>
          </Show>
        </box>
      </TranscriptDisclosure>
    </Show>
  )
}

function ReasoningHeader(props: {
  toggleable: boolean
  open: boolean
  done: boolean
  title: string | null
  time?: string
  duration?: string
  encrypted?: boolean
  body?: string
  findRef?: (target: TextRenderable) => void
}) {
  const { theme } = useTheme()
  const fg = () =>
    props.open
      ? RGBA.fromValues(theme.warning.r, theme.warning.g, theme.warning.b, theme.thinkingOpacity)
      : theme.warning
  const completed = (open = props.open) => {
    const timing = [props.time, props.duration].filter(Boolean).join(" · ")
    if (props.encrypted) return `Thought${timing ? ` · ${timing}` : ""}`
    const detail = [props.title, timing].filter(Boolean).join(" · ")
    return `${props.toggleable ? (open ? "- " : "+ ") : ""}Thought${detail ? `: ${detail}` : ""}`
  }

  const collapsed = () => {
    if (!props.toggleable || props.open || !props.body) return
    return { full: `${completed(true)}\n\n${props.body}`, hiddenLines: props.body.split("\n").length }
  }

  return (
    <Switch>
      <Match when={!props.done}>
        <box flexDirection="row">
          <Spinner color={fg()}>{props.title ? "Thinking: " + props.title : "Thinking"}</Spinner>
        </box>
      </Match>
      <Match when={true}>
        <text
          fg={fg()}
          wrapMode="none"
          ref={(target: TextRenderable) => {
            props.findRef?.(target)
            markCollapsed(target, collapsed)
          }}
        >
          {completed()}
        </text>
      </Match>
    </Switch>
  )
}

function TextPart(props: { part: TextPart; message: AssistantMessage; id?: string; findOrdinal: number }) {
  const ctx = use()
  const { theme } = useTheme()
  const saved = createMemo(() => (props.message.summary ? splitSavedContext(props.part.text) : { body: props.part.text }))
  const written = createMemo(() => splitOpenQuestions(saved().body))
  const text = createMemo(() => written().body.trim())
  const context = () => saved().context
  const contextRow = savedContextRowID(props.part.id)
  ctx.questionMarks.track(() => written().questions?.map((line) => line.request) ?? [])
  return (
    <Show when={text() || written().questions || context()}>
      <box
        id={props.id}
        ref={(el: BoxRenderable) => alwaysSeparate.add(el)}
        paddingLeft={3}
        marginTop={1}
        flexShrink={0}
      >
        <SpeechText
          text={text()}
          written={written().body}
          message={props.message}
          anchorID={props.part.id}
          findKey={`${props.part.id}:body`}
          ordinal={findBodyOrdinal(props.findOrdinal)}
        />
        <Show when={written().questions}>
          {(questions) => (
            <box marginTop={text() ? 1 : 0} flexShrink={0}>
              <text fg={theme.textMuted}>Questions:</text>
              <Index each={questions()}>
                {(line, index) => {
                  const status = createMemo(() => ctx.questionMarks.read(line()))
                  const fg = () => (status().word ? theme.textMuted : theme.text)
                  // The numbering, mark and word are texts of their own: Find indexes only what the answer says.
                  return (
                    <box flexDirection="row" flexShrink={0}>
                      <text fg={fg()} flexShrink={0}>{line().lead}</text>
                      <Show when={status().mark}>
                        {(mark) => <text fg={fg()} flexShrink={0} wrapMode="none">{mark() + " "}</text>}
                      </Show>
                      <LocalizedText
                        fg={fg()}
                        flexShrink={1}
                        text={line().text}
                        createdAt={props.message.time.created}
                        format={ctx.tui.datetime_format}
                        ref={findTextRef(props.message.id, props.part.id, `${props.part.id}:questions.${index}`, findBodyOrdinal(props.findOrdinal, 1, index))}
                      />
                      <Show when={status().word}>
                        {(word) => <text fg={theme.textMuted} flexShrink={0} wrapMode="none">{" · " + word()}</text>}
                      </Show>
                    </box>
                  )
                }}
              </Index>
            </box>
          )}
        </Show>
        <Show when={context()}>
          {(context) => (
            <box marginTop={text() || written().questions ? 1 : 0} flexShrink={0}>
              <TranscriptDisclosure
                compact
                open={ctx.tui.transcript?.collapse_saved_context === false}
                label={SAVED_CONTEXT}
                id={contextRow}
                findReveal={ctx.find.revealing(contextRow)}
                copyText={context}
              >
                <box marginTop={1} flexShrink={0}>
                  <SpeechText
                    text={context()}
                    written={context()}
                    message={props.message}
                    anchorID={contextRow}
                    findKey={contextRow}
                    ordinal={findBodyOrdinal(props.findOrdinal, 2)}
                  />
                </box>
              </TranscriptDisclosure>
            </box>
          )}
        </Show>
        <Show when={ctx.footer("time", "text", props.message.id, props.part.id) && props.part.time?.end}>
          {(end) => <text fg={theme.textMuted}>{Locale.todayTimeOrDateFirst(end(), ctx.tui.datetime_format)}</text>}
        </Show>
      </box>
    </Show>
  )
}

// What the agent wrote, as Markdown up to a size. `written` is `text` before it was trimmed.
function SpeechText(props: {
  text: string
  written: string
  message: AssistantMessage
  anchorID: string
  findKey: string
  ordinal: number
}) {
  const ctx = use()
  const { theme, syntax } = useTheme()
  const yaml = answerYaml(() => times.refresh())
  // Times are read in the text as written: the trim drops indentation that makes a first line code,
  // and blocks alone cannot tell the whole text is one JSON document.
  const times = localizeMarkdown({
    createdAt: () => props.message.time.created,
    format: () => ctx.tui.datetime_format,
    written: () => props.written,
    recolor: (chunks, source, block) => (ctx.tui.syntax?.yaml_text ? yaml(chunks, source, theme, block) : chunks),
  })
  return (
    <Show when={props.text}>
      <Show
        when={props.text.length <= TRANSCRIPT_MARKDOWN_LIMIT}
        fallback={
          <LocalizedText
            fg={theme.markdownText}
            text={props.text}
            source={props.written}
            createdAt={props.message.time.created}
            format={ctx.tui.datetime_format}
            ref={findTextRef(props.message.id, props.anchorID, props.findKey, props.ordinal)}
          />
        }
      >
        <markdown
          ref={findRichRef(props.message.id, props.anchorID, props.findKey, props.ordinal, times)}
          syntaxStyle={syntax()}
          streaming={true}
          internalBlockMode="top-level"
          content={props.text}
          tableOptions={{ style: "grid" }}
          conceal={ctx.conceal()}
          linkColor={(address) => answerColor(address, theme, ctx.tui.syntax?.answer_colors === true)}
          fg={theme.markdownText}
          bg={theme.background}
        />
      </Show>
    </Show>
  )
}

const toolCallScope = createContext<{ readonly compact: () => boolean; readonly label: () => string; readonly findOrdinal: () => number }>()

function toolFindRef(part: ToolPart, output: boolean, eligible?: () => boolean) {
  const scope = useContext(toolCallScope)
  const ordinal = findBodyOrdinal(scope?.findOrdinal() ?? 0, output ? 1 : 0)
  return findTextRef(part.messageID, output ? toolOutputRowID(part.id) : part.id, `${part.id}:${output ? "output" : "input"}`, ordinal, eligible)
}

function useToolCallSummary(part: ToolPart) {
  const path = usePathFormatter()
  const scope = useContext(toolCallScope)
  const ctx = use()
  const text = () => toolCallText(part, path.format) ?? ""
  const ref = (target: TextRenderable) => ctx.find.bindPreview(target, {
    id: findBodyKey(part.messageID, { key: `${part.id}:summary` }, "root"),
    messageID: part.messageID,
    anchorID: part.id,
    ordinal: findBodyOrdinal(scope?.findOrdinal() ?? 0, 0, -1),
  }, () => findAffixedDisplay(target, text(), "") ?? findAffixedDisplay(target, text(), "⋯ "))
  return { text, ref }
}

function toolFindPreview(part: ToolPart, display: () => FindDisplay | undefined) {
  const ctx = use()
  const scope = useContext(toolCallScope)
  return (target: TextRenderable) => ctx.find.bindPreview(target, {
    id: findBodyKey(part.messageID, { key: `${part.id}:output` }, "root"),
    messageID: part.messageID,
    anchorID: toolOutputRowID(part.id),
    ordinal: findBodyOrdinal(scope?.findOrdinal() ?? 0, 1),
  }, display)
}

// A call and its output are two entries of the transcript, each with its own place to scroll and jump to, drawn as one
// box while the output is drawn as a block. The entries stack their pieces without a gap between them: one bar, one
// background that lights up as a whole, one blank line between pieces, and what the call ends with (its error, its
// time, its actions) once, after the last piece.
type ToolBox = {
  readonly part: () => ToolPart
  readonly joined: () => boolean
  readonly callCompact: () => boolean
  readonly outputCompact: () => boolean
  readonly hover: () => boolean
  readonly setHover: (value: boolean) => void
  /** The call's time and duration. */
  readonly timestamp: () => string | undefined
  /** Whether the output's own hint is the last line, so the time goes on after it. */
  readonly endsWithHint: () => boolean
  /** What a running Bash command offers in the last row, where its actions come once it has ended. */
  readonly background: () => BashBackground | undefined
  /** The command the call left in the background, told above the last row. */
  readonly sent: () => BackgroundCommand | undefined
}
const toolBox = createContext<ToolBox>()

function outputIsCompact(ctx: ReturnType<typeof use>, part: ToolPart, callCompact: boolean, held = false) {
  if (part.state.status === "completed") return held || !ctx.filter().tool_outputs.shown
  return callCompact
}

// `output` says whether the call has output drawn as a block, `hint` whether that block ends in a hint.
function ToolBoxProvider(props: {
  part: ToolPart
  output: boolean
  held?: boolean
  hint?: boolean
  background?: BashBackground
  sent?: BackgroundCommand
  children: JSX.Element
}) {
  const ctx = use()
  const call = useContext(toolCallScope)
  const [hover, setHover] = createSignal(false)
  const callCompact = () => call?.compact() === true
  const outputCompact = () => outputIsCompact(ctx, props.part, callCompact(), props.held)
  const joined = createMemo(() => props.output && !(callCompact() && outputCompact()))
  const endsWithHint = () => props.hint === true && !props.sent && !outputCompact() && props.part.state.status !== "error"
  // Beside the button the hint and the button stay whole: the message ID gives way first, then the time, then the
  // stopwatch. Decided by the widest stopwatch of a call under an hour, so nothing comes and goes as the seconds count.
  const kept = createMemo(() => {
    const button = props.background ? bashBackgroundWidth(props.background) : 0
    if (!joined() || button === 0) return "all"
    // Taken off the width: the bar and indent (3), a scrollbar (2), the gap before the button (2) and the longer hint.
    const room = ctx.width - 7 - button - (endsWithHint() ? `${COLLAPSE_HINT} · `.length : 0)
    const shows = toolFooterShows(ctx, props.part)
    const stopwatch = shows.duration ? "59m 59s".length : 0
    const time = shows.time ? (formatToolTimestamp(props.part.state, { time: true, duration: false, format: shows.format })?.length ?? 0) : 0
    const both = time + stopwatch + (time && stopwatch ? 3 : 0)
    if (both + (shows.messageID ? shows.messageID.length + 3 : 0) <= room) return "all"
    if (both <= room) return "time"
    return stopwatch && stopwatch <= room ? "stopwatch" : "none"
  })
  const timestamp = createMemo(() => {
    if (!joined() || kept() === "none") return
    const footer = toolFooter(ctx, props.part)
    if (kept() === "all") return formatToolTimestamp(props.part.state, footer)
    return formatToolTimestamp(props.part.state, { ...footer, messageID: undefined, time: footer.time && kept() === "time" })
  })
  return (
    <toolBox.Provider value={{ part: () => props.part, joined, callCompact, outputCompact, hover, setHover, timestamp, endsWithHint, background: () => props.background, sent: () => props.sent }}>
      {props.children}
    </toolBox.Provider>
  )
}

// A piece of a call's box: the first one opens it, every other goes on below without a gap.
function ToolBoxPiece(props: { first?: boolean; children: JSX.Element }) {
  const { theme } = useTheme()
  const box = useContext(toolBox)
  return (
    <box
      ref={(el: BoxRenderable) => alwaysSeparate.add(el)}
      border={["left"]}
      paddingTop={props.first ? 1 : 0}
      paddingBottom={1}
      paddingLeft={2}
      marginTop={props.first ? 1 : 0}
      flexShrink={0}
      backgroundColor={box?.hover() ? theme.backgroundMenu : theme.backgroundPanel}
      customBorderChars={SplitBorder.customBorderChars}
      borderColor={theme.background}
    >
      {props.children}
    </box>
  )
}

// Lines of a call's output, such as how many matches it found, in the box while there is one.
function ToolBoxLines(props: { children: JSX.Element }) {
  const box = useContext(toolBox)
  return (
    <Show when={box?.joined()} fallback={props.children}>
      <ToolBoxPiece>{props.children}</ToolBoxPiece>
    </Show>
  )
}

// The same line in a call's own block, for a call without a box of joined pieces.
function ToolBoxSent() {
  const box = useContext(toolBox)
  return <Show when={!box?.joined() && box?.sent()}>{(sent) => <BackgroundCommandLine {...sent()} />}</Show>
}

function ToolBoxEnd(props: { box: ToolBox }) {
  const { theme } = useTheme()
  return (
    <>
      <Show when={props.box.part().state.status === "error" && !props.box.callCompact()}>
        <ToolBoxPiece>
          <ToolError part={props.box.part()} />
        </ToolBoxPiece>
      </Show>
      <Show when={props.box.sent()}>
        {(sent) => (
          <ToolBoxPiece>
            <BackgroundCommandLine {...sent()} />
          </ToolBoxPiece>
        )}
      </Show>
      {/* There from the first output on, so a call that finishes moves nothing: its time and actions fill the row. */}
      <Show when={!props.box.endsWithHint()}>
        <ToolBoxPiece>
          <box flexDirection="row" gap={2}>
            <text ref={markOwnIds} flexGrow={1} flexShrink={1} fg={theme.textMuted}>
              {props.box.timestamp()}
            </text>
            <ToolBoxControls box={props.box} />
          </box>
        </ToolBoxPiece>
      </Show>
      <Show when={props.box.background()?.error()}>
        {(error) => (
          <ToolBoxPiece>
            <text fg={theme.warning}>{error()}</text>
          </ToolBoxPiece>
        )}
      </Show>
    </>
  )
}

// At the right end of the last row: the actions of a call that has ended, before that what a running one offers.
function ToolBoxControls(props: { box: ToolBox }) {
  return (
    <Show
      when={toolSettled(props.box.part())}
      fallback={
        <Show when={props.box.background()}>{(background) => <BashBackgroundButton background={background()} />}</Show>
      }
    >
      <ToolActions part={props.box.part()} />
    </Show>
  )
}

function ToolError(props: { part: ToolPart }) {
  const { theme } = useTheme()
  const call = useContext(toolCallScope)
  const error = () => toolErrorText(props.part)
  const ref = findTextRef(props.part.messageID, props.part.id, `${props.part.id}:error`, findBodyOrdinal(call?.findOrdinal() ?? 0, 2), () => toolDisplay(props.part.tool) === "generic")
  return (
    <Show when={error()}>
      <text fg={theme.error} ref={ref}>{error()}</text>
    </Show>
  )
}

function toolErrorText(part: ToolPart) {
  return part.state.status === "error" ? part.state.error : ""
}

// A step still running has no boundary after its tool calls to cut or revert at.
function toolSettled(part: ToolPart) {
  return part.state.status === "completed" || part.state.status === "error"
}

function ToolActions(props: { part: ToolPart }) {
  return (
    <Show when={toolSettled(props.part)}>
      <ActionsButton messageID={props.part.messageID} partID={props.part.id} />
    </Show>
  )
}

// `copyText` is the call as text where it is more than its one-line summary.
function ToolCallDisclosure(props: { part: ToolPart; copyText?: () => string | undefined; children: JSX.Element }) {
  const scope = useContext(toolCallScope)
  const ctx = use()
  const box = useContext(toolBox)
  const path = usePathFormatter()
  const copyText = () => props.copyText?.() ?? toolCallText(props.part, path.format)
  return (
    <TranscriptDisclosure compact={scope?.compact() ?? false} label={scope?.label() ?? "Tool call"} id={props.part.id} findReveal={ctx.find.revealing(props.part.id)} copyText={copyText} frame={box?.joined() ? (label) => <ToolBoxPiece first>{label}</ToolBoxPiece> : undefined}>
      {props.children}
    </TranscriptDisclosure>
  )
}

function ToolPart(props: { part: ToolPart; findOrdinal: number }) {
  const ctx = use()
  const sync = useSync()
  const local = useLocal()
  const display = createMemo(() => toolDisplay(props.part.tool))
  const entry = createMemo(() => TranscriptFilter.toolEntry(props.part))
  const answers = createMemo(() => TranscriptFilter.questionAnswers(props.part))
  const compact = () => {
    const status = props.part.state.status
    if (status === "pending" || status === "running" || (props.part.tool === "task" && taskRunning(sync, props.part)))
      return false
    if (status === "error" && ctx.filter().errors.shown) return false
    return !ctx.toolEligible(props.part) || !TranscriptFilter.showsTool(ctx.filter(), props.part, entry())
  }
  const label = () => {
    const name = props.part.tool
    const safe = name.length > 0 && name.length <= 80 && !/[^A-Za-z0-9_.-]/.test(name) ? name : undefined
    if (props.part.state.status === "error") return safe ? `Tool failed: ${safe}` : "Tool failed"
    const kind = entry().kind
    if (kind === "subagents") return "Subagent task"
    if (TranscriptFilter.importantTool(name)) {
      if (kind === "todos") return "Todo update"
      return "Question call"
    }
    return safe ? `Tool call: ${safe}` : "Tool call"
  }

  const toolprops = {
    get metadata() {
      return props.part.state.status === "pending" ? {} : (props.part.state.metadata ?? {})
    },
    get input() {
      return props.part.state.input ?? {}
    },
    get output() {
      return props.part.state.status === "completed" ? props.part.state.output : undefined
    },
    get tool() {
      return props.part.tool
    },
    get part() {
      return props.part
    },
  }

  // What opening one of the calls that are more than their summary shows.
  const opened = () => {
    const todos = writtenTodos(toolprops.input, toolprops.metadata)
    const questions = parseQuestions(toolprops.input.questions)
    if (display() === "todowrite" && todos.length > 0)
      return ["# Todos", todos.map((todo) => `${todoMark(todo.status)} ${todoText(todo)}`).join("\n"), toolErrorText(props.part)]
        .filter(Boolean)
        .join("\n\n")
    if (display() === "question" && props.part.state.status === "completed" && questions.length > 0)
      return ["# Questions", ...questions.map((item) => item.question)].join("\n\n")
    if (display() === "question") return askedText(questions.length)
    const description = display() === "task" && stringValue(toolprops.input.description)
    if (!description) return
    const title = formatSubagentTitle(taskAgent(local, props.part), description, toolprops.metadata.background === true)
    // A hidden task has not loaded its messages, so until it was opened there is nothing to count.
    const loaded = sync.data.message[stringValue(toolprops.metadata.sessionId) ?? ""]?.length
    return [title, loaded && completedTask(sync, props.part)].filter(Boolean).join("\n")
  }

  return (
    <>
      <toolCallScope.Provider value={{ compact, label, findOrdinal: () => props.findOrdinal }}>
        <Switch>
          <Match when={props.part.state.status === "pending" && props.part.state.metadata?.deferred}>
            <DeferredTool part={props.part} />
          </Match>
          <Match when={display() === "bash"}>
            <Shell {...toolprops} />
          </Match>
          <Match when={display() === "read"}>
            <Read {...toolprops} />
          </Match>
          <Match when={display() === "grep"}>
            <Grep {...toolprops} />
          </Match>
          <Match when={display() === "glob"}>
            <Glob {...toolprops} />
          </Match>
          <Match when={display() === "websearch"}>
            <WebSearch {...toolprops} />
          </Match>
          <Match when={display() === "write"}>
            <Write {...toolprops} />
          </Match>
          <Match when={display() === "edit"}>
            <Edit {...toolprops} />
          </Match>
          <Match when={display() === "execute"}>
            <Execute {...toolprops} />
          </Match>
          <Match when={display() === "apply_patch"}>
            <ApplyPatch {...toolprops} />
          </Match>
          <Match when={display() === "generic"}>
            <GenericTool {...toolprops} />
          </Match>
          <Match when={true}>
            <ToolCallDisclosure part={props.part} copyText={opened}>
              <Switch>
                <Match when={display() === "webfetch"}>
                  <WebFetch {...toolprops} />
                </Match>
                <Match when={display() === "task"}>
                  <Task {...toolprops} />
                </Match>
                <Match when={display() === "todowrite"}>
                  <TodoWrite {...toolprops} />
                </Match>
                <Match when={display() === "question"}>
                  <Question {...toolprops} />
                </Match>
                <Match when={display() === "skill"}>
                  <Skill {...toolprops} />
                </Match>
              </Switch>
            </ToolCallDisclosure>
          </Match>
        </Switch>
      </toolCallScope.Provider>
      <Show when={answers()}>
        {(answers) => (
          <TranscriptDisclosure compact={!ctx.filter().question_answers.shown} label="Question answer" id={toolOutputRowID(props.part.id)} findReveal={ctx.find.revealing(toolOutputRowID(props.part.id))} copyText={() => [questionAnswersTitle(answers()), ...answers().map((answer, index) => questionAnswerText(answers(), answer, index))].join("\n")}>
            <QuestionAnswers answers={answers()} part={props.part} findOrdinal={props.findOrdinal} />
          </TranscriptDisclosure>
        )}
      </Show>
    </>
  )
}

// A call the model asked for while the session was paused: recorded with its input, run by /unpause.
function DeferredTool(props: { part: ToolPart }) {
  const { theme } = useTheme()
  return (
    <InlineTool icon="⏸" iconColor={theme.warning} pending={props.part.tool} complete={true} part={props.part}>
      {props.part.tool} {input(props.part.state.input ?? {})}{" "}
      <span style={{ fg: theme.warning }}>· waiting for /unpause</span>
    </InlineTool>
  )
}

type ToolProps = {
  input: Record<string, unknown>
  metadata: Record<string, unknown>
  tool: string
  output?: string
  part: ToolPart
}

function ToolOutputDisclosure(props: { part: ToolPart; copyText: () => string | undefined; children: JSX.Element }) {
  const ctx = use()
  const call = useContext(toolCallScope)
  const box = useContext(toolBox)
  const compact = () => (box ? box.outputCompact() : outputIsCompact(ctx, props.part, call?.compact() === true))
  return (
    <box
      id={toolOutputRowID(props.part.id)}
      flexDirection="column"
      flexShrink={0}
      ref={(el: BoxRenderable) =>
        // What follows the call's box stands apart from it in the first frame already, before its height is known.
        createRenderEffect(() => (box?.joined() ? alwaysSeparate.add(el) : alwaysSeparate.delete(el)))
      }
    >
      <TranscriptDisclosure
        compact={compact()}
        label="Tool output"
        findReveal={ctx.find.revealing(toolOutputRowID(props.part.id))}
        copyText={props.copyText}
        frame={box?.joined() ? (label) => <ToolBoxPiece>{label}</ToolBoxPiece> : undefined}
      >
        {props.children}
      </TranscriptDisclosure>
      <Show when={box?.joined() ? box : undefined}>{(box) => <ToolBoxEnd box={box()} />}</Show>
    </box>
  )
}

function genericFindReach(part: ToolPart, toggle: boolean, toolInput: boolean, outputsShown: boolean) {
  if (part.state.status !== "completed" || part.state.time.compacted || !part.state.output.trim()) return false
  if (!outputsShown) return true
  return toolOutputReach({ output: true, toggle, toolInput, expanded: true }).shown
}

function hasUnindexedToolText(part: ToolPart) {
  const state = part.state
  if (state.status === "pending") return state.metadata?.deferred === true
  const display = toolDisplay(part.tool)
  const metadata = state.metadata
  if (display !== "generic" && state.status === "error" && state.error &&
      !refusedCall(state.error)) return true
  if (display === "execute") return executeCalls(metadata?.toolCalls).length > 0 ||
    (state.status === "completed" && metadata?.error === true && !!state.output.trim())
  if (display === "apply_patch") return parseApplyPatchFiles(metadata?.files).length > 0
  if (display === "read" && state.status === "completed" && !state.time.compacted)
    return Array.isArray(metadata?.loaded) && metadata.loaded.some((item) => typeof item === "string")
  if (display === "write" || display === "edit") {
    const diagnostics = recordValue(metadata?.diagnostics)
    return Object.keys(diagnostics ?? {}).some((file) => parseDiagnostics(diagnostics, file).length > 0)
  }
  if (display === "task") return (state.status === "running" || state.status === "completed") && !!stringValue(state.input.description)
  return false
}

function GenericTool(props: ToolProps) {
  const { theme } = useTheme()
  const ctx = use()
  const call = useContext(toolCallScope)
  // Never red: in the transcript red means a failed tool call.
  const colors = createMemo(() => toolInputColors(theme))
  const asksPermission = useAsksPermission(() => props.part)
  const spins = createMemo(
    () =>
      (props.part.state.status === "pending" || props.part.state.status === "running") &&
      ctx.live(props.part) &&
      !asksPermission(),
  )
  const output = createMemo(() => props.output?.trim() ?? "")
  const inputFold = createFindFold(() => ctx.find.revealing(props.part.id))
  const outputFold = createFindFold(() =>
    genericFindReach(props.part, ctx.showGenericToolOutput(props.tool), ctx.tui.syntax?.tool_input === true, ctx.filter().tool_outputs.shown)
      ? ctx.find.revealing(toolOutputRowID(props.part.id))
      : undefined,
  )
  const outputRef = toolFindRef(props.part, true, () => limited() === output() || !!yamlOutput() && (!yamlOutput()?.overflow || outputFold.open()))
  const inputRef = toolFindRef(props.part, false, () => !inputBlock()?.overflow || inputFold.open())
  const inlineInputRef = findAffixedRef({
    messageID: props.part.messageID, anchorID: props.part.id, key: `${props.part.id}:input`,
    ordinal: findBodyOrdinal(call?.findOrdinal() ?? 0),
  }, () => input(props.input), () => `${props.tool} `)
  const nestedKey = `${props.part.id}:input.nested`
  const nestedRef = findTextRef(props.part.messageID, props.part.id, nestedKey, findBodyOrdinal(call?.findOrdinal() ?? 0, 0, 1))
  const nestedInput = createMemo(() => {
    if (ctx.find.find.active()?.id !== findBodyKey(props.part.messageID, { key: nestedKey }, "root")) return
    const nested = nestedToolInput(props.input)
    return nested && formatToolInput(nested).rows
  })
  const outputCompact = () => !ctx.filter().tool_outputs.shown && Boolean(TranscriptFilter.toolOutput(props.part))
  const limit = createMemo(() => TuiConfig.toolOutputLimit(ctx.tui.tool_output, props.tool, "generic"))
  const collapsed = createMemo(() =>
    collapseOutputPreview(
      output(),
      limit(),
      ctx.width,
      TuiConfig.toolOutputTail(ctx.tui.tool_output, props.tool, "generic"),
      TuiConfig.toolOutputHead(ctx.tui.tool_output, props.tool, "generic"),
    ),
  )
  const limited = createMemo(() => {
    if (outputFold.open() || !collapsed().overflow) return output()
    return collapsed().output
  })
  const showOutput = createMemo(() => Boolean(props.output && ctx.showGenericToolOutput(props.tool)))
  const reach = createMemo(() =>
    toolOutputReach({
      output: Boolean(props.output),
      toggle: ctx.showGenericToolOutput(props.tool),
      toolInput: ctx.tui.syntax?.tool_input === true,
      expanded: outputFold.open(),
    }),
  )
  const heldOutput = () => !outputCompact() && reach().held
  const offerOutput = () => heldOutput() && !outputFold.expanded() && call?.compact() === true
  const outputShown = () => reach().shown || outputCompact() || offerOutput() || outputFold.open()
  // Only output that is shown is sniffed or colored.
  const language = createMemo(() =>
    outputShown() ? outputLanguage(ctx.tui.syntax?.tool_output, props.tool, output()) : undefined,
  )
  // The block's measured width, reported on layout and on resize only; until then an estimate.
  const [inputWidth, setInputWidth] = createSignal<number>()
  const rowWidth = () => inputWidth() ?? Math.max(20, ctx.width - 6)
  // `tool_input.collapse` naming the tool or 'generic' always shows the input as a block and caps
  // its rows; unset, the block shows with syntax.tool_input and is whole when output never collapses.
  const inputSetting = createMemo(() => TuiConfig.toolInputSetting(ctx.tui.tool_input, props.tool, "generic"))
  // The collapsed forms decide whether there is anything to expand, expanded or not, so an expanded
  // block keeps its hint and folds back on a click.
  const inputCollapsed = createMemo(() => {
    const setting = inputSetting()
    if (setting === undefined) {
      if (ctx.tui.syntax?.tool_input !== true || fitsInline(props.input)) return
      return formatToolInput(props.input, limit() === undefined ? undefined : rowWidth())
    }
    if (setting === "never") return formatToolInput(props.input)
    return formatToolInput(props.input, rowWidth(), setting)
  })
  const inputBlock = createMemo(() => {
    const collapsed = inputCollapsed()
    if (!collapsed || !inputFold.open()) return collapsed
    return { rows: formatToolInput(props.input).rows, overflow: collapsed.overflow }
  })
  // Output recognized as JSON under syntax.tool_output 'json-as-yaml' is drawn as YAML rows.
  const yamlValue = createMemo(() => (language() === JSON_AS_YAML ? parseOutputJson(output()) : undefined))
  const yamlOutput = createMemo(() => {
    const value = yamlValue()
    if (value === undefined) return
    const yamlLimit = TuiConfig.toolOutputYamlLimit(ctx.tui.tool_output, props.tool)
    const collapsed = yamlLimit === undefined ? formatToolInput(value) : formatToolInput(value, rowWidth(), yamlLimit)
    if (!outputFold.open()) return collapsed
    return { rows: formatToolInput(value).rows, overflow: collapsed.overflow }
  })
  const outputCollapsed = () => yamlOutput()?.overflow ?? collapsed().overflow
  const expandableOutput = () => !outputCompact() && (heldOutput() || (showOutput() && outputCollapsed()))
  const toggleCall = () => {
    const next = inputBlock()?.overflow ? !inputFold.open() : !outputFold.open()
    if (inputBlock()?.overflow) inputFold.set(next)
    if (expandableOutput()) outputFold.set(next)
  }
  // Output `syntax.tool_output` leaves plain, unless it is set to 'none' for the tool, may still show
  // files: code search snippets, docs with fenced code, `path:line:` matches.
  const fileModel = createMemo(() => {
    if (ctx.tui.syntax?.file_output !== true || !outputShown() || language()) return
    if (toolOutputSetting(ctx.tui.syntax?.tool_output, props.tool) === "none") return
    return genericOutputModel(output())
  })
  // Prose a tool wrote shows its times on the viewer's clock; data keeps them as written, whatever
  // `syntax` colors. Times are read in the whole output as written, untrimmed, so a collapsed preview
  // is judged as what it previews and an indented first line stays code. A tool records when the call
  // finished, not when its text was written, so a bare time stays as written.
  const prose = createMemo(() => (outputShown() && !genericOutputIsData(output()) ? props.output : undefined))
  const previewRef = toolFindPreview(props.part, () => {
    if (prose() && !language()) return
    return { source: output(), text: limited(), preview: limited() === output() ? { kind: "full" } : collapsed().preview }
  })
  const textOutputRef = (target: TextRenderable) => {
    previewRef(target)
    if (prose() && !language()) outputRef(target)
  }
  // What the call's input and its output stand for while they are collapsed, for a copy that takes them in full.
  const inputText = () => toolInputText(formatToolInput(props.input).rows)
  const outputText = () => (yamlOutput() ? toolInputText(formatToolInput(yamlValue()).rows) : output())
  const collapsedInput = () => {
    const block = inputBlock()
    if (!block?.overflow || inputFold.open()) return
    return { full: inputText(), hiddenLines: hiddenRows(formatToolInput(props.input).rows, block.rows) }
  }
  const collapsedOutput = () => {
    const yaml = yamlOutput()
    if (outputFold.open() || !outputCollapsed()) return
    if (yaml) return { full: outputText(), hiddenLines: hiddenRows(formatToolInput(yamlValue()).rows, yaml.rows) }
    return { full: output(), hiddenLines: hiddenLines(output(), collapsed().preview) }
  }
  // The call's hint stands for input no row of which shows, and for output only expanding the call brings.
  const collapsedCall = () =>
    joinCollapsed([
      inputBlock()?.rows.length ? undefined : collapsedInput(),
      heldOutput() && !outputFold.open() ? { full: output(), hiddenLines: output().split("\n").length } : undefined,
    ])
  const outputView = () => (
    <Show
      when={yamlOutput()}
      fallback={
        <Show
          when={language()}
          fallback={
            <FileOutput
              model={fileModel()}
              shown={limited()}
              prose={prose()}
              findRef={collapsedRef(collapsedOutput, textOutputRef)}
            />
          }
        >
          {(language) => (
            <ToolOutputText
              output={output()}
              shown={limited()}
              language={language()}
              findRef={collapsedRef(collapsedOutput, previewRef)}
            />
          )}
        </Show>
      }
    >
      {(yaml) => (
        <ToolInput
          onWidth={setInputWidth}
          rows={yaml().rows}
          colors={colors()}
          findRef={collapsedRef(collapsedOutput, outputRef)}
        />
      )}
    </Show>
  )
  const outputVisible = () => {
    const yaml = yamlOutput()
    return yaml ? yaml.rows.length > 0 : Boolean(limited())
  }
  const outputDrawn = () => outputShown() && (outputVisible() || outputCollapsed())
  // A call drawn as one line stays one while its output is a label under it.
  const outputBlock = () => outputDrawn() && (inputBlock() !== undefined || (!outputCompact() && !offerOutput()))
  return (
    <ToolBoxProvider part={props.part} output={outputBlock()} held={offerOutput()} hint={outputCollapsed()}>
      <ToolCallDisclosure
        part={props.part}
        copyText={() => (inputBlock() ? [`# ${props.tool}`, inputText(), toolErrorText(props.part)].filter(Boolean).join("\n\n") : `${props.tool} ${input(props.input)}`.trim())}
      >
        <Show
          when={inputBlock()}
          fallback={
            <InlineTool
              icon="⚙"
              pending="Writing command…"
              complete={true}
              spinner={spins() && "icon"}
              part={props.part}
              footerBelow={input(props.input).includes("\n")}
              onClick={expandableOutput() ? toggleCall : undefined}
              details={
                <>
                  <Show when={nestedInput()}>
                    {(rows) => (
                      <box paddingLeft={INLINE_TOOL_ICON_WIDTH}>
                        <ToolInput rows={rows()} colors={colors()} findRef={nestedRef} />
                      </box>
                    )}
                  </Show>
                  <Show when={ctx.live(props.part)}>
                    <RunningToolProgress state={props.part.state} indent={INLINE_TOOL_ICON_WIDTH} />
                  </Show>
                </>
              }
              findRef={inlineInputRef}
            >
              {props.tool} <span>{input(props.input)}</span>
            </InlineTool>
          }
        >
          {(block) => (
            <BlockTool
              title={`# ${props.tool}`}
              spinner={spins()}
              part={props.part}
              hint={expandHint(
                block().overflow || heldOutput(),
                block().overflow ? inputFold.open() : outputFold.open(),
              )}
              collapsed={collapsedCall}
              onClick={block().overflow || expandableOutput() ? toggleCall : undefined}
            >
              <Show when={block().rows.length > 0}>
                <ToolInput onWidth={setInputWidth} rows={block().rows} colors={colors()} findRef={collapsedRef(collapsedInput, inputRef)} />
              </Show>
              <Show when={ctx.live(props.part)}>
                <RunningToolProgress state={props.part.state} />
              </Show>
            </BlockTool>
          )}
        </Show>
      </ToolCallDisclosure>
      <Show when={outputDrawn()}>
        <ToolOutputDisclosure part={props.part} copyText={outputText}>
          <BlockTool
            hint={expandHint(outputCollapsed(), outputFold.open())}
            collapsed={() => (outputVisible() ? undefined : collapsedOutput())}
            onClick={outputCollapsed() ? outputFold.toggle : undefined}
          >
            <Show when={outputVisible()}>{outputView()}</Show>
          </BlockTool>
        </ToolOutputDisclosure>
      </Show>
    </ToolBoxProvider>
  )
}

// A tool's input as rows of key and value, each value colored by its type. `onWidth` reports the
// width the rows have to fit in, on layout and on resize.
export function ToolInput(props: {
  rows: ToolInputRow[]
  colors: Record<ToolInputKind, RGBA>
  onWidth?: (width: number) => void
  findRef?: (target: TextRenderable) => void
}) {
  return (
    <box
      onSizeChange={function () {
        props.onWidth?.(this.width)
      }}
    >
      <text ref={props.findRef}>
        <For each={props.rows}>
          {(row, index) => (
            <>
              <Show when={index() > 0}>{"\n"}</Show>
              <For each={row}>
                {(segment) => <span style={{ fg: props.colors[segment.kind] }}>{segment.text}</span>}
              </For>
            </>
          )}
        </For>
      </text>
    </box>
  )
}

// A tool's output colored as `language`. It is drawn plain at once and takes its colors when the
// parser worker answers, in the same non-red palette as a bash command: red means failure.
// `shown` is the output as displayed: the whole of it, or a collapsed preview that is a prefix of it
// plus an ellipsis. The whole output is highlighted, once and cached, because a preview cut through
// the middle of a JSON value does not parse; the preview takes the highlights that fall inside the
// part it shares with the output, and the ellipsis stays plain.
function ToolOutputText(props: { output: string; shown: string; language: string; findRef?: (target: TextRenderable) => void }) {
  const { theme, toolSyntax } = useTheme()
  const [highlighted, setHighlighted] = createSignal<{
    output: string
    language: string
    highlights: SimpleHighlight[]
  }>()
  createEffect(() => {
    const output = props.output
    const language = props.language
    highlightCached(output, language)
      .then((result) => setHighlighted({ output, language, highlights: result.highlights ?? [] }))
      .catch(() => setHighlighted(undefined))
  })
  const chunks = createMemo(() => {
    const result = highlighted()
    if (!result || result.output !== props.output || result.language !== props.language) return
    if (result.highlights.length === 0) return
    return treeSitterToTextChunks(
      props.shown,
      previewHighlights(props.shown, result.output, result.highlights),
      toolSyntax(),
      { enabled: false },
    )
  })
  return <StyledOutput content={props.shown} chunks={chunks()} fg={theme.text} findRef={props.findRef} />
}

// Output that shows the contents of files (`syntax.file_output`), colored by `model`: the prefixes
// muted at once, and each file's code in its language when the parser worker answers. Each file's
// lines are highlighted together, once and cached, and the colors go onto whatever part of them
// `shown` holds: the whole output or a collapsed preview. The text itself is unchanged, so it
// wraps exactly as it does plain.
function FileOutputText(props: { model: FileOutputModel; shown: string; findRef?: (target: TextRenderable) => void }) {
  const { theme, toolSyntax } = useTheme()
  const [highlighted, setHighlighted] = createSignal<{
    model: FileOutputModel
    lines: (SimpleHighlight[] | undefined)[]
  }>()
  createEffect(() => {
    const model = props.model
    Promise.all(
      model.chunks.slice(0, FILE_OUTPUT_CHUNKS).map((chunk) => {
        const bodies = chunk.lines.map((index) => model.lines[index].slice(model.info[index].gutter))
        return highlightCached(bodies.join("\n"), chunk.language).then((result) => ({
          chunk,
          bodies,
          highlights: result.highlights ?? [],
        }))
      }),
    )
      .then((results) => {
        const lines: (SimpleHighlight[] | undefined)[] = []
        for (const result of results) {
          let offset = 0
          result.chunk.lines.forEach((index, position) => {
            const end = offset + result.bodies[position].length
            lines[index] = shiftHighlights(result.highlights, offset, end)
            offset = end + 1
          })
        }
        setHighlighted({ model, lines })
      })
      .catch(() => setHighlighted(undefined))
  })
  const chunks = createMemo(() => {
    const found = highlighted()
    const lines = found?.model === props.model ? found.lines : []
    return fileOutputChunks(props.model, props.shown, lines, { text: theme.text, muted: theme.textMuted }, toolSyntax())
  })
  return <StyledOutput content={props.shown} chunks={chunks()} fg={theme.text} findRef={props.findRef} />
}

// `shown`, a whole output or a preview of it, as chunks: each line's prefix muted, its code colored by
// `lines` (the highlights of each output line's code), and a preview's markers plain.
export function fileOutputChunks(
  model: FileOutputModel,
  shown: string,
  lines: (SimpleHighlight[] | undefined)[],
  colors: { text: RGBA; muted: RGBA },
  syntax: SyntaxStyle,
) {
  const plain = (text: string, fg = colors.text): TextChunk[] => (text ? [{ __isChunk: true, text, fg }] : [])
  const rows = shown.split("\n")
  const sources = previewLines(rows, model.lines)
  return rows.flatMap((text, index): TextChunk[] => {
    const newline = index > 0 ? plain("\n") : []
    const at = sources[index]
    if (!at) return [...newline, ...plain(text)]
    const source = model.lines[at.line]
    const gutter = model.info[at.line].gutter
    const start = Math.max(at.from, gutter)
    const body = source.slice(start, Math.max(start, at.to))
    const highlights = lines[at.line] && shiftHighlights(lines[at.line]!, start - gutter, at.to - gutter)
    return [
      ...newline,
      ...plain(source.slice(at.from, Math.min(at.to, gutter)), colors.muted),
      ...(highlights?.length ? treeSitterToTextChunks(body, highlights, syntax, { enabled: false }) : plain(body)),
      ...plain(text.slice(at.to - at.from)),
    ]
  })
}

// The highlights inside [start, end), moved so `start` is 0.
function shiftHighlights(highlights: SimpleHighlight[], start: number, end: number): SimpleHighlight[] {
  return highlights.flatMap((highlight): SimpleHighlight[] => {
    if (highlight[1] <= start || highlight[0] >= end) return []
    const moved: SimpleHighlight = [...highlight]
    moved[0] = Math.max(highlight[0], start) - start
    moved[1] = Math.min(highlight[1], end) - start
    return [moved]
  })
}

// `shown` colored by `model` when there is one, else plain. Plain output given as `prose`, the whole
// output `shown` previews, shows the times written with a date in it on the viewer's clock.
function FileOutput(props: { model: FileOutputModel | undefined; shown: string; prose?: string; findRef?: (target: TextRenderable) => void }) {
  const { theme } = useTheme()
  const ctx = use()
  return (
    <Show
      when={props.model}
      fallback={
        <Show when={props.prose} fallback={<text fg={theme.text} ref={props.findRef}>{props.shown}</text>}>
          {(prose) => (
            <LocalizedText fg={theme.text} text={props.shown} source={prose()} format={ctx.tui.datetime_format} ref={props.findRef} />
          )}
        </Show>
      }
    >
      {(model) => <FileOutputText model={model()} shown={props.shown} findRef={props.findRef} />}
    </Show>
  )
}

// What the user wrote, with `syntax.user_messages` colored as markdown and the blocks of
// `syntax.blocks` and plugins drawn by their formatter, in the same non-red palette as tool code.
// The colors land on the typed characters, so the text wraps as it does plain.
// `createdAt`, when given, converts the times in the text to the viewer's clock, dating a bare one.
function UserText(props: { text: string; createdAt?: number; findRef?: (target: TextRenderable) => void }) {
  const ctx = use()
  const { theme, toolSyntax } = useTheme()
  const pluginRuntime = usePluginRuntime()
  const markdown = createMemo(() => ctx.tui.syntax?.user_messages === true)
  const yaml = createMemo(() => ctx.tui.syntax?.yaml_text === true)
  const segments = createMemo(() => {
    if (props.text.length > TRANSCRIPT_MARKDOWN_LIMIT) return []
    return messageSegments(props.text, [...(ctx.tui.syntax?.blocks ?? []), ...pluginRuntime.blocks()])
  })
  const [highlighted, setHighlighted] = createSignal<{
    segments: MessageSegment[]
    highlights: (SimpleHighlight[] | undefined)[]
  }>()
  createEffect(() => {
    const text = props.text
    const list = segments()
    const colorMarkdown = markdown()
    if (!colorMarkdown && !yaml() && !list.some((segment) => segment.kind === "block")) return setHighlighted(undefined)
    Promise.all(
      list.map((segment) => {
        if (segment.kind === "text") {
          const part = text.slice(segment.start, segment.end)
          if (!colorMarkdown) return undefined
          return highlightCached(part, "markdown").then((result) => forgivingMarkdown(part, result.highlights ?? []))
        }
        if (segment.format === "yaml") return undefined
        return highlightCached(text.slice(segment.body.start, segment.body.end), segment.format).then(
          (result) => result.highlights ?? [],
        )
      }),
    )
      .then((highlights) => setHighlighted({ segments: list, highlights }))
      .catch(() => setHighlighted(undefined))
  })
  const chunks = createMemo(() => {
    const result = highlighted()
    if (!result || result.segments !== segments()) return
    return messageChunks(props.text, result.segments, result.highlights, theme, toolSyntax(), yaml())
  })
  const local = createMemo(() => {
    if (props.createdAt === undefined) return
    const base = chunks() ?? [{ __isChunk: true as const, text: props.text, fg: theme.text }]
    const result = localizeChunks(base, props.text, props.createdAt, ctx.tui.datetime_format)
    return result.spans.length > 0 ? result : undefined
  })
  return <StyledOutput content={props.text} chunks={local()?.chunks ?? chunks()} times={local()} fg={theme.text} findRef={props.findRef} />
}

// A user message as colored chunks: each text segment by its markdown highlights, each block's
// opening and closing lines muted and its body by its format. `highlights` holds one entry per
// segment; a segment without any is plain. With `yaml`, the YAML in a text segment is colored on top.
export function messageChunks(
  text: string,
  segments: MessageSegment[],
  highlights: (SimpleHighlight[] | undefined)[],
  theme: Theme,
  syntax: SyntaxStyle,
  yaml = false,
) {
  const colors = toolInputColors(theme)
  const plain = (part: string, fg = theme.text): TextChunk[] => (part ? [{ __isChunk: true, text: part, fg }] : [])
  const highlight = (part: string, found: SimpleHighlight[] | undefined) =>
    found?.length ? treeSitterToTextChunks(part, found, syntax, { enabled: false }) : plain(part)
  const slice = (range: { start: number; end: number }) => text.slice(range.start, range.end)
  return segments.flatMap((segment, index) => {
    if (segment.kind === "text") {
      const drawn = highlight(slice(segment), highlights[index])
      return yaml ? colorYaml(drawn, slice(segment), theme) : drawn
    }
    const body =
      segment.format === "yaml"
        ? yamlSegments(slice(segment.body)).flatMap((part) => plain(part.text, colors[part.kind]))
        : highlight(slice(segment.body), highlights[index])
    return [...plain(slice(segment.open), colors.fold), ...body, ...plain(slice(segment.close), colors.fold)]
  })
}

// One text renderable whose content is the plain text, or the same text as colored chunks, so the
// colors never change how it wraps. Chunks are set on the renderable rather than drawn as one
// span each, which keeps a large output a single renderable.
// `times` are the written times the chunks show on the viewer's clock, for copy and click.
export function StyledOutput(props: {
  content: string
  chunks?: TextChunk[]
  fg: RGBA
  times?: { text: string; spans: readonly ShownTime[] }
  findRef?: (target: TextRenderable) => void
}) {
  let text: TextRenderable | undefined
  // Once times were shown, a later text without any clears them, so copy never maps stale spans.
  let recorded = false
  const content = () => (props.chunks ? new StyledText(props.chunks) : props.content)
  createEffect(() => {
    const value = content()
    if (text) text.content = value
    if (text && (props.times || recorded)) {
      recorded = true
      record(text, props.times?.text ?? "", props.times?.spans ?? [])
    }
  })
  return (
    <text
      fg={props.fg}
      ref={(el: TextRenderable) => {
        text = el
        el.content = content()
        props.findRef?.(el)
      }}
    />
  )
}

// `true` draws the spinner before the row with its times on a line below; "icon" puts it in the icon's place, so
// the row looks the same once the call has finished, but for its icon.
type InlineSpinner = boolean | "icon"

// Whether the call waits for permission, also while another request of the session is answered first. The engine marks a
// call as running before it asks.
function useAsksPermission(part: () => ToolPart) {
  const ctx = use()
  const sync = useSync()
  return createMemo(() => (sync.data.permission[ctx.sessionID] ?? []).some((request) => request.tool?.callID === part().callID))
}

// A call that never ran because it was refused, by the person or by a rule.
function refusedCall(error: string | undefined) {
  return ["QuestionRejectedError", "rejected permission", "specified a rule", "user dismissed"].some((label) => error?.includes(label))
}

function InlineTool(props: {
  icon: string
  iconColor?: RGBA
  color?: RGBA
  complete: unknown
  pending: string
  failure?: string
  spinner?: InlineSpinner
  separate?: boolean
  footerBelow?: boolean
  children: JSX.Element
  details?: JSX.Element
  part: ToolPart
  onClick?: () => void
  findRef?: (target: TextRenderable) => void
}) {
  const { theme } = useTheme()
  const ctx = use()
  const sync = useSync()
  const renderer = useRenderer()
  const call = useContext(toolCallScope)
  const [hover, setHover] = createSignal(false)
  const [errorExpanded, setErrorExpanded] = createSignal(false)

  const permission = createMemo(() => {
    const callID = sync.data.permission[ctx.sessionID]?.at(0)?.tool?.callID
    if (!callID) return false
    return callID === props.part.callID
  })

  const error = createMemo(() => (props.part.state.status === "error" ? props.part.state.error : undefined))

  const denied = createMemo(() => refusedCall(error()))

  const failed = createMemo(() => Boolean(error() && !denied()))
  const errorKey = findBodyKey(props.part.messageID, { key: `${props.part.id}:error` }, "root")
  const errorRef = findTextRef(props.part.messageID, props.part.id, `${props.part.id}:error`, findBodyOrdinal(call?.findOrdinal() ?? 0, 2), () => toolDisplay(props.part.tool) === "generic")
  const box = useContext(toolBox)
  const joined = () => box?.joined() === true && !box.callCompact()
  const timestamp = createMemo(() =>
    box?.joined() ? undefined : formatToolTimestamp(props.part.state, toolFooter(ctx, props.part)),
  )
  const clickable = createMemo(() => Boolean(props.onClick || failed()))
  const fg = createMemo(() => {
    if (props.color) return props.color
    if (permission()) return theme.warning
    if (failed()) return theme.error
    if (hover() && props.onClick) return theme.text
    if (props.complete) return theme.textMuted
    return theme.text
  })

  const pointer = {
    onMouseOver: () => {
      if (!clickable()) return
      setHover(true)
      if (joined()) box?.setHover(true)
    },
    onMouseOut: () => {
      setHover(false)
      if (joined()) box?.setHover(false)
    },
    onMouseUp: (event: MouseEvent) => {
      if (ctx.textClick(event)) return
      if (!isClick(event)) return
      if (idUnder(renderer.currentRenderBuffer, event)) return
      if (failed()) {
        setErrorExpanded((value) => !value)
        return
      }
      props.onClick?.()
    },
  }
  return (
    <InlineToolRow
      id={call?.compact() ? undefined : props.part.id}
      frame={joined() ? (box!.hover() ? theme.backgroundMenu : theme.backgroundPanel) : undefined}
      frameBar={theme.background}
      icon={props.icon}
      iconColor={props.iconColor}
      color={fg()}
      errorColor={theme.error}
      failed={failed()}
      denied={Boolean(denied())}
      error={error()}
      errorExpanded={errorExpanded() || ctx.find.find.active()?.id === errorKey}
      errorRef={errorRef}
      complete={props.complete}
      pending={props.pending}
      failure={props.failure}
      spinner={props.spinner}
      separate={props.separate}
      footerBelow={props.footerBelow}
      timestamp={timestamp()}
      details={props.details}
      timestampColor={theme.textMuted}
      findRef={props.findRef}
      {...pointer}
    >
      {props.children}
    </InlineToolRow>
  )
}

export function InlineToolRow(props: {
  id?: string
  /**
   * The background it has as the first piece of its call's box. The row stays the same renderable when the box comes
   * around it, so a selection that began on it goes on.
   */
  frame?: RGBA
  frameBar?: RGBA
  icon: string
  iconColor?: RGBA
  color?: RGBA
  errorColor?: RGBA
  failed?: boolean
  denied?: boolean
  error?: string
  errorExpanded?: boolean
  errorRef?: (target: TextRenderable) => void
  complete: unknown
  pending: string
  failure?: string
  spinner?: InlineSpinner
  separate?: boolean
  footerBelow?: boolean
  timestamp?: string
  timestampColor?: RGBA
  findRef?: (target: TextRenderable) => void
  children: JSX.Element
  details?: JSX.Element
  onMouseOver?: () => void
  onMouseOut?: () => void
  onMouseUp?: (event: MouseEvent) => void
}) {
  return (
    <box
      id={props.id}
      paddingLeft={props.frame ? 2 : 3}
      paddingTop={props.frame ? 1 : 0}
      paddingBottom={props.frame ? 1 : 0}
      backgroundColor={props.frame}
      onMouseOver={props.onMouseOver}
      onMouseOut={props.onMouseOut}
      onMouseUp={props.onMouseUp}
      ref={(el: BoxRenderable) => {
        // Setting the color or the characters of a border turns it on, so it is taken off last.
        createRenderEffect(() => {
          if (props.frameBar) {
            el.customBorderChars = SplitBorder.customBorderChars
            el.borderColor = props.frameBar
          }
          el.border = props.frame ? ["left"] : false
          if (props.frame || props.separate) alwaysSeparate.add(el)
          else alwaysSeparate.delete(el)
        })
        setPreLayoutSiblingMargin(el, (previous) => {
          return props.frame ||
            props.separate ||
            (previous instanceof BoxRenderable && (previous.height > 1 || alwaysSeparate.has(previous)))
            ? 1
            : 0
        })
      }}
    >
      <Switch>
        <Match when={props.spinner === true}>
          <Spinner color={props.color} children={props.children} textRef={props.findRef} />
          <Show when={props.timestamp}>
            <box paddingLeft={INLINE_TOOL_ICON_WIDTH}>
              <text ref={markOwnIds} fg={props.timestampColor}>
                {props.timestamp}
              </text>
            </box>
          </Show>
        </Match>
        <Match when={true}>
          <Show
            fallback={
              <text
                paddingLeft={3}
                fg={props.color}
                attributes={props.denied ? TextAttributes.STRIKETHROUGH : undefined}
              >
                ~ {props.pending}
              </text>
            }
            when={props.complete || props.failed}
          >
            <box flexDirection="row">
              <Show
                when={props.spinner === "icon"}
                fallback={
                  <text
                    width={INLINE_TOOL_ICON_WIDTH}
                    fg={props.failed ? props.errorColor : (props.iconColor ?? props.color)}
                    attributes={props.denied ? TextAttributes.STRIKETHROUGH : undefined}
                  >
                    {props.icon}
                  </text>
                }
              >
                <box width={INLINE_TOOL_ICON_WIDTH} flexShrink={0}>
                  <Spinner color={props.color} />
                </box>
              </Show>
              <text
                ref={(el: TextRenderable) => { markOwnIds(el); props.findRef?.(el) }}
                flexGrow={1}
                fg={props.failed ? props.errorColor : props.color}
                attributes={props.denied ? TextAttributes.STRIKETHROUGH : undefined}
              >
                {props.failed && !props.complete ? (props.failure ?? props.children) : props.children}
                <Show when={!props.footerBelow && props.timestamp}>
                  <span style={{ fg: props.timestampColor }}> · {props.timestamp}</span>
                </Show>
              </text>
            </box>
            <Show when={props.footerBelow && props.timestamp}>
              <box paddingLeft={INLINE_TOOL_ICON_WIDTH}>
                <text ref={markOwnIds} fg={props.timestampColor}>
                  {props.timestamp}
                </text>
              </box>
            </Show>
          </Show>
        </Match>
      </Switch>
      {props.details}
      <Show when={props.failed && props.errorExpanded}>
        <box paddingLeft={INLINE_TOOL_ICON_WIDTH}>
          <text fg={props.errorColor} ref={props.errorRef}>{props.error}</text>
        </box>
      </Show>
    </box>
  )
}

type CollapsedPart = { readonly full: string; readonly hiddenLines: number }

function joinCollapsed(parts: readonly (CollapsedPart | undefined)[]): CollapsedPart | undefined {
  const found = parts.flatMap((part) => (part ? [part] : []))
  if (found.length === 0) return
  return {
    full: found.map((part) => part.full).join("\n\n"),
    hiddenLines: found.reduce((sum, part) => sum + part.hiddenLines, 0),
  }
}

// A text's ref that also says what the text stands for while it is collapsed.
function collapsedRef(collapsed: () => CollapsedPart | undefined, ref: (target: TextRenderable) => void) {
  return (target: TextRenderable) => {
    ref(target)
    markCollapsed(target, collapsed)
  }
}

// `part` is given by the block that draws a call itself, not its output.
function BlockTool(props: {
  title?: string
  titleRef?: (target: TextRenderable) => void
  children?: JSX.Element
  hint?: string
  /** The collapsed part nothing shows of but the hint. */
  collapsed?: () => CollapsedPart | undefined
  onClick?: () => void
  part?: ToolPart
  spinner?: boolean
  /** Below everything else while the call has no output; its box has it in the last row after that. */
  action?: JSX.Element
}) {
  const { theme } = useTheme()
  const ctx = use()
  const renderer = useRenderer()
  const call = useContext(toolCallScope)
  const box = useContext(toolBox)
  const [hovered, setHovered] = createSignal(false)
  const joined = () => box?.joined() === true
  const hover = () => (joined() ? box!.hover() : hovered())
  const setHover = (value: boolean) => (joined() ? box!.setHover(value) : setHovered(value))
  // Below the call, or below the label that stands for it.
  const continued = () => joined() && (!props.part || box!.callCompact())
  const timestamp = createMemo(() => {
    if (joined()) return !props.part && box!.endsWithHint() ? box!.timestamp() : undefined
    return props.part ? formatToolTimestamp(props.part.state, toolFooter(ctx, props.part)) : undefined
  })
  const settled = () => props.part !== undefined && toolSettled(props.part)
  const actions = () => (
    <Show
      when={joined()}
      fallback={<Show when={props.part}>{(part) => <ToolActions part={part()} />}</Show>}
    >
      <Show when={!props.part && box!.endsWithHint()}>
        <ToolBoxControls box={box!} />
      </Show>
    </Show>
  )
  return (
    <box
      id={call?.compact() ? undefined : props.part?.id}
      ref={(el: BoxRenderable) => alwaysSeparate.add(el)}
      border={["left"]}
      paddingTop={continued() ? 0 : 1}
      paddingBottom={1}
      paddingLeft={2}
      marginTop={continued() ? 0 : 1}
      gap={1}
      backgroundColor={hover() ? theme.backgroundMenu : theme.backgroundPanel}
      customBorderChars={SplitBorder.customBorderChars}
      borderColor={theme.background}
      onMouseOver={() => props.onClick && setHover(true)}
      onMouseOut={() => setHover(false)}
      onMouseUp={(event: MouseEvent) => {
        if (ctx.textClick(event)) return
        if (!isClick(event)) return
        if (idUnder(renderer.currentRenderBuffer, event)) return
        props.onClick?.()
      }}
    >
      <Show when={props.title}>
        {(title) => (
          <box flexDirection="row" gap={2} paddingLeft={3}>
            <text flexGrow={1} flexShrink={1} fg={theme.textMuted} ref={props.titleRef}>
              {title()}
            </text>
            <Show when={!joined() && !props.hint && !timestamp()}>{actions()}</Show>
            {/* Over the title's "#", so the title stays the same text when the call ends. */}
            <Show when={props.spinner}>
              <box position="absolute" left={3} top={0}>
                <Spinner color={theme.textMuted} />
              </box>
            </Show>
          </box>
        )}
      </Show>
      {props.children}
      <Show when={props.hint}>
        {(hint) => (
          <box flexDirection="row" gap={2}>
            <text
              ref={(target: TextRenderable) => {
                markOwnIds(target)
                markCollapsed(target, () => ({ hint: hint(), around: target.parent?.parent ?? undefined, ...props.collapsed?.() }))
              }}
              flexGrow={1}
              flexShrink={1}
              fg={theme.textMuted}
            >
              {timestamp() ? `${hint()} · ${timestamp()}` : hint()}
            </text>
            {actions()}
          </box>
        )}
      </Show>
      <Show when={!joined() || box!.callCompact() ? props.part : undefined}>
        {(part) => <ToolError part={part()} />}
      </Show>
      <Show when={!props.hint && !joined() && (timestamp() || (settled() && !props.title))}>
        <box flexDirection="row" gap={2} paddingLeft={props.title ? 3 : 0}>
          <text ref={markOwnIds} flexGrow={1} flexShrink={1} fg={theme.textMuted}>
            {timestamp()}
          </text>
          {actions()}
        </box>
      </Show>
      <Show when={!joined()}>{props.action}</Show>
    </box>
  )
}

function Shell(props: ToolProps) {
  const { theme } = useTheme()
  const summary = useToolCallSummary(props.part)
  const ctx = use()
  const call = useContext(toolCallScope)
  const isRunning = createMemo(() => props.part.state.status === "running")
  const asksPermission = useAsksPermission(() => props.part)
  // Only a running command has the button, and with it a check with the owner and a command in the palette.
  const background = createMemo(() => {
    if (!isRunning()) return
    return untrack(() =>
      useBashBackground({
        get part() {
          return props.part
        },
        sessionID: ctx.sessionID,
      }),
    )
  })
  const backgroundID = createMemo(() => backgroundCommand(props.part)?.id)
  const told = createMemo(() => {
    const id = backgroundID()
    return id ? ctx.backgroundEnd(id) : undefined
  })
  const sent = createMemo((): BackgroundCommand | undefined => {
    const id = backgroundID()
    return id ? { id, sessionID: props.part.sessionID, ended: told()?.() ?? backgroundCommand(props.part)?.ended } : undefined
  })
  const output = createMemo(() => stripAnsi(stringValue(props.metadata.output)?.trim() ?? ""))
  // From the start of a run, before its first output, and for good: a call that fails there keeps its rows. One that
  // waits for permission or was refused shows its whole command as text.
  const boxed = createMemo(() => {
    if (stringValue(props.metadata.output) !== undefined) return true
    if (!stringValue(props.input.command)) return false
    const state = props.part.state
    return state.status === "running" ? !asksPermission() : state.status === "error" && !refusedCall(state.error)
  })
  const commandFold = createFindFold(() => ctx.find.revealing(props.part.id))
  const outputFold = createFindFold(() => ctx.find.revealing(toolOutputRowID(props.part.id)))
  const outputRef = toolFindPreview(props.part, () => {
    if (props.part.state.status === "completed" && props.part.state.time.compacted) return
    return { source: output(), text: limited(), preview: limited() === output() ? { kind: "full" } : collapsed().preview }
  })
  const collapsed = createMemo(() =>
    collapseOutputPreview(
      output(),
      TuiConfig.toolOutputLimit(ctx.tui.tool_output, props.tool, "bash"),
      ctx.width,
      TuiConfig.toolOutputTail(ctx.tui.tool_output, props.tool, "bash"),
      TuiConfig.toolOutputHead(ctx.tui.tool_output, props.tool, "bash"),
    ),
  )
  const limited = createMemo(() => {
    if (outputFold.open() || !collapsed().overflow) return output()
    return collapsed().output
  })
  // The command is cut after `tool_input.collapse` rendered rows, apart from the output's own limit;
  // one click expands both.
  const command = createMemo(() => stringValue(props.input.command) ?? "")
  const commandLeaf = {
    messageID: props.part.messageID, anchorID: props.part.id, key: `${props.part.id}:input`,
    ordinal: findBodyOrdinal(call?.findOrdinal() ?? 0),
  }
  const shellRef = findAffixedRef(commandLeaf, command, () => "$ ")
  const inlineRef = findAffixedRef(commandLeaf, command, () => "")
  const commandLimit = createMemo(() => TuiConfig.toolInputLimit(ctx.tui.tool_input, props.tool, "bash"))
  const [commandClipped, setCommandClipped] = createSignal(false)
  const commandOverflow = () => (commandLimit() === 0 ? command().length > 0 : commandClipped())
  const outputCompact = () => props.part.state.status === "completed" && !ctx.filter().tool_outputs.shown
  // With its output in full, the line stands in the box below a call kept to one line, and is copied from there.
  const drawnBelow = () => Boolean(output()) && !outputCompact()
  const expandableOutput = () => !outputCompact() && collapsed().overflow
  const toggleCall = () => {
    const next = commandOverflow() ? !commandFold.open() : !outputFold.open()
    if (commandOverflow()) commandFold.set(next)
    if (expandableOutput()) outputFold.set(next)
  }
  // Worked out once the call has finished, from the whole output, never per frame or while it streams.
  const fileModel = createMemo(() =>
    ctx.tui.syntax?.file_output === true && !isRunning() ? bashOutputModel(command(), output()) : undefined,
  )

  const collapsedOutput = () => {
    if (limited() === output()) return
    return { full: output(), hiddenLines: hiddenLines(output(), collapsed().preview) }
  }

  return (
    <ToolBoxProvider part={props.part} output={Boolean(output())} hint={collapsed().overflow} background={background()} sent={sent()}>
      <ToolCallDisclosure
        part={props.part}
        copyText={() => [summary.text(), `$ ${command()}`, boxed() ? toolErrorText(props.part) : "", !drawnBelow() && sent() ? backgroundCommandText(sent()!) : ""].filter(Boolean).join("\n\n")}
      >
        <Show
          when={boxed()}
          fallback={
            <InlineTool icon="$" pending="Writing command…" complete={stringValue(props.input.command)} part={props.part} findRef={inlineRef}>
              {stringValue(props.input.command)}
            </InlineTool>
          }
        >
          <BlockTool
            title={summary.text()}
            titleRef={summary.ref}
            part={props.part}
            action={<Show when={background()}>{(background) => <BashBackgroundAction background={background()} />}</Show>}
            hint={expandHint(commandOverflow(), commandFold.open())}
            collapsed={() => hiddenBehindHint(commandLimit(), commandFold.open(), `$ ${command()}`)}
            onClick={commandOverflow() || expandableOutput() ? toggleCall : undefined}
          >
            <ClippedRows limit={commandLimit()} expanded={commandFold.open()} onClip={setCommandClipped}>
              <box flexShrink={0}>
                <Show
                  when={ctx.tui.syntax?.bash !== false}
                  fallback={<text fg={theme.text} ref={shellRef}>$ {command()}</text>}
                >
                  <ShellCommand command={command()} findRef={shellRef} />
                </Show>
                {/* Over the "$" rather than in a row with the command: the command keeps its rows when the call ends, and a
                    row in ClippedRows is measured no higher than the limit, so a cut command would offer no "Click to expand". */}
                <Show when={isRunning() && ctx.live(props.part)}>
                  <box position="absolute" left={0} top={0}>
                    <Spinner color={theme.text} />
                  </box>
                </Show>
              </box>
            </ClippedRows>
            <ToolBoxSent />
          </BlockTool>
        </Show>
      </ToolCallDisclosure>
      <Show when={output()}>
        <ToolOutputDisclosure part={props.part} copyText={output}>
          <BlockTool
            hint={expandHint(collapsed().overflow, outputFold.open())}
            collapsed={() => (limited() ? undefined : collapsedOutput())}
            onClick={collapsed().overflow ? outputFold.toggle : undefined}
          >
            <Show when={limited()}>
              <FileOutput model={fileModel()} shown={limited()} findRef={collapsedRef(collapsedOutput, outputRef)} />
            </Show>
          </BlockTool>
        </ToolOutputDisclosure>
      </Show>
    </ToolBoxProvider>
  )
}

// The command as shell code, each heredoc body in the language of the command that reads it. It
// is the same <text> the plain command is, so it wraps and indents
// exactly as before, with each token a colored span. It draws plain at once and takes its colors
// when the parser worker answers, which the shared cache makes immediate for a command already
// seen. Colors come from toolSyntax, which never uses red: in the transcript red means failure.
export function ShellCommand(props: { command: string; findRef?: (target: TextRenderable) => void }) {
  const { theme, toolSyntax } = useTheme()
  const ctx = use()
  const [highlighted, setHighlighted] = createSignal<{ command: string; highlights: SimpleHighlight[] }>()
  createEffect(() => {
    const command = props.command
    shellHighlights(command, ctx.tui.syntax?.heredoc !== false)
      .then((highlights) => setHighlighted({ command, highlights }))
      .catch(() => setHighlighted(undefined))
  })
  const segments = createMemo((): CommandSegment[] => {
    const result = highlighted()
    if (result?.command !== props.command) return [{ text: props.command, fg: theme.text }]
    return treeSitterToTextChunks(result.command, result.highlights, toolSyntax(), { enabled: false })
  })
  return (
    <text fg={theme.text} ref={props.findRef}>
      $ <CommandSpans segments={segments()} />
    </text>
  )
}

type CommandSegment = { text: string; fg?: RGBA; bg?: RGBA; attributes?: number }

export function CommandSpans(props: { segments: CommandSegment[] }) {
  return (
    <For each={props.segments}>
      {(segment) => (
        <span style={{ fg: segment.fg, bg: segment.bg, attributes: segment.attributes }}>{segment.text}</span>
      )}
    </For>
  )
}

async function shellHighlights(command: string, heredocs: boolean) {
  const result = await highlightCached(command, "bash")
  const narrowed = narrowBashHighlights(result.highlights ?? [], command)
  if (!heredocs) return narrowed
  const merged = await highlightHeredocs(narrowed, command, (body, filetype) =>
    highlightCached(body, filetype).then((answer) =>
      filetype === "bash" ? { highlights: narrowBashHighlights(answer.highlights ?? [], body) } : answer,
    ),
  )
  return merged ?? narrowed
}

function Write(props: ToolProps) {
  const { theme, syntax } = useTheme()
  const ctx = use()
  const scope = useContext(toolCallScope)
  const codeRef = findRichRef(props.part.messageID, props.part.id, `${props.part.id}:input`, findBodyOrdinal(scope?.findOrdinal() ?? 0), undefined, () => !(props.part.state.status === "completed" && props.part.state.time.compacted))
  const summary = useToolCallSummary(props.part)
  const code = createMemo(() => {
    return stringValue(props.input.content) ?? ""
  })
  const written = createMemo(() => props.metadata.diagnostics !== undefined)
  const diagnostics = useToolDiagnostics(() => props.metadata.diagnostics, () => stringValue(props.input.filePath))
  // A running write already has its whole content, so it shows as code before the file is written.
  const writing = createMemo(() => props.part.state.status === "running" && code().length > 0)
  const collapse = useBlockCollapse(
    () => props.tool,
    "write",
    () => code().length > 0,
    () => ctx.find.revealing(props.part.id),
  )

  return (
    <ToolBoxProvider part={props.part} output={diagnostics().length > 0 && (written() || writing())}>
      <ToolCallDisclosure part={props.part} copyText={() => [summary.text(), ...(written() || writing() ? [code(), toolErrorText(props.part)] : [])].filter(Boolean).join("\n\n")}>
        <Switch>
          <Match when={written() || writing()}>
            <BlockTool
              title={summary.text()}
              titleRef={summary.ref}
              part={props.part}
              hint={collapse.hint()}
              collapsed={() => hiddenBehindHint(collapse.limit(), collapse.expanded(), code())}
              onClick={collapse.onClick()}
            >
              <ClippedRows limit={collapse.limit()} expanded={collapse.expanded()} onClip={collapse.setClipped}>
                <line_number fg={theme.textMuted} minWidth={3} paddingRight={1}>
                  <code
                    ref={codeRef}
                    conceal={false}
                    fg={theme.text}
                    filetype={fileLanguage(ctx, stringValue(props.input.filePath), code())}
                    syntaxStyle={syntax()}
                    content={code()}
                  />
                </line_number>
              </ClippedRows>
            </BlockTool>
          </Match>
          <Match when={true}>
            <InlineTool icon="←" pending="Preparing write…" complete={stringValue(props.input.filePath)} part={props.part} findRef={summary.ref}>
              {summary.text()}
            </InlineTool>
          </Match>
        </Switch>
      </ToolCallDisclosure>
      <Show when={diagnostics().length > 0}>
        <ToolOutputDisclosure part={props.part} copyText={() => diagnosticsText(diagnostics())}>
          <BlockTool>
            <Diagnostics errors={diagnostics()} />
          </BlockTool>
        </ToolOutputDisclosure>
      </Show>
    </ToolBoxProvider>
  )
}

function toolResultText(part: ToolPart) {
  if (part.state.status === "pending") return
  const metadata = part.state.metadata
  const field = part.tool === "websearch" ? "numResults" : part.tool === "glob" ? "count" : part.tool === "grep" ? "matches" : undefined
  const count = field && numberValue(metadata?.[field])
  if (count) return `(${count} ${part.tool === "websearch" ? "results" : count === 1 ? "match" : "matches"})`
}

function ToolResultCounter(props: { readonly part: ToolPart; readonly text: string }) {
  const scope = useContext(toolCallScope)
  const ref = findTextRef(props.part.messageID, toolOutputRowID(props.part.id), `${props.part.id}:output.result`, findBodyOrdinal(scope?.findOrdinal() ?? 0, 1, -1))
  return <ToolResultLine textRef={ref}>{props.text}</ToolResultLine>
}

function ToolResultLine(props: { readonly children: JSX.Element; readonly textRef?: (target: TextRenderable) => void }) {
  const { theme } = useTheme()
  const box = useContext(toolBox)
  return (
    <box paddingLeft={box?.joined() ? 0 : 3}>
      <text paddingLeft={3} fg={theme.textMuted} ref={props.textRef}>
        {props.children}
      </text>
    </box>
  )
}

function Glob(props: ToolProps) {
  const summary = useToolCallSummary(props.part)
  return (
    <>
      <ToolCallDisclosure part={props.part}>
        <InlineTool icon="✱" pending="Finding files…" complete={stringValue(props.input.pattern)} part={props.part} findRef={summary.ref}>
          {summary.text()}
        </InlineTool>
      </ToolCallDisclosure>
      <Show when={toolResultText(props.part)}>
        {(result) => (
          <ToolOutputDisclosure part={props.part} copyText={result}>
            <ToolResultCounter part={props.part} text={result()} />
          </ToolOutputDisclosure>
        )}
      </Show>
    </>
  )
}

function Read(props: ToolProps) {
  const ctx = use()
  const pathFormatter = usePathFormatter()
  const summary = useToolCallSummary(props.part)
  const isRunning = createMemo(() => props.part.state.status === "running")
  const found = useFoundOutput(props)
  const outputRef = toolFindRef(props.part, true)
  const display = createMemo(() => (found.available() ? readDisplay(props.output ?? "") : ""))
  const model = createMemo(() =>
    display() && ctx.tui.syntax?.file_output === true
      ? readOutputModel(stringValue(props.input.filePath), display())
      : undefined,
  )
  const loaded = createMemo(() => {
    if (props.part.state.status !== "completed") return []
    if (props.part.state.time.compacted) return []
    const value = props.metadata.loaded
    if (!value || !Array.isArray(value)) return []
    return value.filter((p): p is string => typeof p === "string")
  })
  const preview = () => found.outputShown() && display()
  return (
    <ToolBoxProvider part={props.part} output={found.previewOpen()} held={loaded().length === 0 && found.held()} hint={found.expanded()}>
      <ToolCallDisclosure part={props.part}>
        <InlineTool
          icon="→"
          pending="Reading file…"
          complete={stringValue(props.input.filePath)}
          spinner={isRunning() && ctx.live(props.part)}
          part={props.part}
          onClick={found.toggle()}
          findRef={summary.ref}
        >
          {summary.text()}
        </InlineTool>
      </ToolCallDisclosure>
      <Show when={loaded().length > 0 || preview()}>
        <ToolOutputDisclosure part={props.part} copyText={() => [...loaded().map((path) => `↳ Loaded ${pathFormatter.format(path)}`), display()].filter(Boolean).join("\n\n")}>
          <Show when={loaded().length > 0}>
            <ToolBoxLines>
              <For each={loaded()}>
                {(filepath) => <ToolResultLine>↳ Loaded {pathFormatter.format(filepath)}</ToolResultLine>}
              </For>
            </ToolBoxLines>
          </Show>
          <Show when={preview()}>
            <FoundToolPreview found={found} held={loaded().length > 0 && found.held()} copyText={display}>
              <FileOutput model={model()} shown={display()} findRef={outputRef} />
            </FoundToolPreview>
          </Show>
        </ToolOutputDisclosure>
      </Show>
    </ToolBoxProvider>
  )
}

function Grep(props: ToolProps) {
  const ctx = use()
  const summary = useToolCallSummary(props.part)
  const found = useFoundOutput(props)
  const outputRef = toolFindRef(props.part, true)
  const matches = () => toolResultText(props.part)
  const model = createMemo(() =>
    found.available() && ctx.tui.syntax?.file_output === true
      ? grepToolOutputModel(props.output ?? "")
      : undefined,
  )
  return (
    <ToolBoxProvider part={props.part} output={found.previewOpen()} held={!matches() && found.held()} hint={found.expanded()}>
      <ToolCallDisclosure part={props.part}>
        <InlineTool
          icon="✱"
          pending="Searching content…"
          complete={stringValue(props.input.pattern)}
          part={props.part}
          onClick={found.toggle()}
          findRef={summary.ref}
        >
          {summary.text()}
        </InlineTool>
      </ToolCallDisclosure>
      <Show when={matches() || found.outputShown()}>
        <ToolOutputDisclosure part={props.part} copyText={() => [matches(), props.output?.trim()].filter(Boolean).join("\n\n")}>
          <Show when={matches()}>
            {(result) => (
              <ToolBoxLines>
                <ToolResultCounter part={props.part} text={result()} />
              </ToolBoxLines>
            )}
          </Show>
          <Show when={found.outputShown()}>
            <FoundToolPreview found={found} held={Boolean(matches()) && found.held()} copyText={() => props.output?.trim()}>
              <FileOutput model={model()} shown={props.output?.trim() ?? ""} findRef={outputRef} />
            </FoundToolPreview>
          </Show>
        </ToolOutputDisclosure>
      </Show>
    </ToolBoxProvider>
  )
}

function FoundToolPreview(props: {
  readonly found: ReturnType<typeof useFoundOutput>
  readonly held: boolean
  readonly copyText: () => string | undefined
  readonly children: JSX.Element
}) {
  return (
    <TranscriptDisclosure compact={props.held} label="File preview" findReveal={props.found.revealing()} copyText={props.copyText}>
      <BlockTool
        hint={props.found.expanded() ? COLLAPSE_HINT : undefined}
        onClick={props.found.expanded() ? props.found.toggle() : undefined}
      >
        {props.children}
      </BlockTool>
    </TranscriptDisclosure>
  )
}

// With `syntax.file_output`, a finished read or grep call's row can be clicked to show what it
// found as a block, colored by file, and the block clicked to fold back into the row.
function useFoundOutput(props: ToolProps) {
  const ctx = use()
  const call = useContext(toolCallScope)
  const compact = () => !ctx.filter().tool_outputs.shown && Boolean(TranscriptFilter.toolOutput(props.part))
  const reachable = createMemo(() => {
    const state = props.part.state
    return (
      !compact() &&
      ctx.tui.syntax?.file_output === true &&
      state.status === "completed" &&
      !state.time.compacted &&
      Boolean(props.output?.trim())
    )
  })
  const revealing = () => ctx.find.revealing(toolOutputRowID(props.part.id))
  const fold = createFindFold(revealing)
  // Read and grep are on demand even when outputs are shown. Keep their output reachable when
  // the call row (normally the expand target) is itself compact.
  const held = () => reachable() && !fold.expanded() && call?.compact() === true
  return {
    available: () => compact() || reachable(),
    held,
    outputShown: () => compact() || held() || (reachable() && fold.open()),
    revealing,
    /** Open below its call's row, where a click closes it; held as a label, the label does. */
    expanded: () => reachable() && !held() && fold.open(),
    /** Whether what the call found shows as a block, rather than as a label or not at all. */
    previewOpen: () => reachable() && fold.open(),
    toggle: () => (reachable() ? () => fold.set(held() || !fold.open()) : undefined),
  }
}

function WebFetch(props: ToolProps) {
  const summary = useToolCallSummary(props.part)
  return (
    <InlineTool icon="%" pending="Fetching from the web…" complete={stringValue(props.input.url)} part={props.part} findRef={summary.ref}>
      {summary.text()}
    </InlineTool>
  )
}

function WebSearch(props: ToolProps) {
  const summary = useToolCallSummary(props.part)
  return (
    <>
      <ToolCallDisclosure part={props.part}>
        <InlineTool icon="◈" pending="Searching web…" complete={stringValue(props.input.query)} part={props.part} findRef={summary.ref}>
          {summary.text()}
        </InlineTool>
      </ToolCallDisclosure>
      <Show when={toolResultText(props.part)}>
        {(result) => (
          <ToolOutputDisclosure part={props.part} copyText={result}>
            <ToolResultCounter part={props.part} text={result()} />
          </ToolOutputDisclosure>
        )}
      </Show>
    </>
  )
}

function taskRunning(sync: ReturnType<typeof useSync>, part: ToolPart) {
  const state = part.state
  if (state.status === "running") return true
  if (state.status !== "completed" || state.metadata.background !== true) return false
  const child = stringValue(state.metadata.sessionId)
  return child !== undefined && (sync.data.session_status[child]?.type ?? "idle") !== "idle"
}

// tui.json agent_display.notices names the subagent; with 'none' the card says 'Subagent Task'.
function taskAgent(local: ReturnType<typeof useLocal>, part: ToolPart) {
  return local.agent.label(stringValue(part.state.input?.subagent_type) ?? "general", "notices") ?? "Subagent"
}

// The line under a finished subagent: how many tools it called and how long it took.
function completedTask(sync: ReturnType<typeof useSync>, part: ToolPart) {
  if (part.state.status !== "completed") return
  const messages = sync.data.message[stringValue(part.state.metadata.sessionId) ?? ""] ?? []
  const calls = messages.flatMap((message) => (sync.data.part[message.id] ?? []).filter((item) => item.type === "tool"))
  const first = messages.find((message) => message.role === "user")?.time.created
  const last = messages.findLast((message) => message.role === "assistant")?.time.completed
  return `↳ ${formatCompletedSubagentDetail(calls.length, Locale.duration(first && last ? last - first : 0))}`
}

function Task(props: ToolProps) {
  const ctx = use()
  const call = useContext(toolCallScope)
  const local = useLocal()
  const kind = () => taskAgent(local, props.part)
  const descriptionRef = findAffixedRef({
    messageID: props.part.messageID, anchorID: props.part.id, key: `${props.part.id}:input`,
    ordinal: findBodyOrdinal(call?.findOrdinal() ?? 0),
  }, () => stringValue(props.input.description) ?? "", () => `${kind()} Task${props.metadata.background === true ? " (background)" : ""} — `)
  const { theme } = useTheme()
  const { navigate, data: route } = useRoute()
  const boundHistory = useTuiConfig().transcript.bound_offscreen_history
  const sync = useSync()
  const dialog = useDialog()
  const sessionID = createMemo(() => stringValue(props.metadata.sessionId))
  createComputed(on(sessionID, (id) => {
    if (id) onCleanup(sync.session.hold(id))
  }))
  createEffect(on([sessionID, () => boundHistory && route.type === "session" ? route.sessionID : undefined], ([id]) => {
    if (id) ctx.hydrateTaskHistory(id)
  }))
  const messages = createMemo(() => sync.data.message[sessionID() ?? ""] ?? [])

  const tools = createMemo(() => {
    return messages().flatMap((msg) =>
      (sync.data.part[msg.id] ?? [])
        .filter((part): part is ToolPart => part.type === "tool")
        .map((part) => ({ tool: part.tool, state: part.state })),
    )
  })

  const current = createMemo(() =>
    tools().findLast((x) => (x.state.status === "running" || x.state.status === "completed") && x.state.title),
  )

  const status = createMemo(() => sync.data.session_status[sessionID() ?? ""])
  const isRunning = createMemo(() => taskRunning(sync, props.part))
  const retry = createMemo(() => {
    const value = status()
    if (value?.type !== "retry") return
    return value
  })

  const content = createMemo(() => {
    const description = stringValue(props.input.description)
    if (!description) return ""
    let content = [
      formatSubagentTitle(
        kind(),
        description,
        props.metadata.background === true,
      ),
    ]

    const retrying = retry()
    if (isRunning() && retrying) {
      content.push(`↳ ${formatSubagentRetry(retrying.attempt, Locale.truncate(retrying.message, 80))}`)
    } else if (isRunning() && tools().length > 0) {
      if (current()) {
        const state = current()!.state
        const title = state.status === "running" || state.status === "completed" ? state.title : undefined
        content.push(`↳ ${Locale.titlecase(current()!.tool)} ${title}`)
      } else content.push(`↳ ${formatSubagentToolcalls(tools().length)}`)
    }

    const completed = isRunning() ? undefined : completedTask(sync, props.part)
    if (completed) content.push(completed)

    return content.join("\n")
  })

  return (
    <InlineTool
      icon={props.part.state.status === "completed" ? "✓" : "│"}
      separate={true}
      color={retry() ? theme.error : undefined}
      // One in the background runs on while this session is idle; its own session says so.
      spinner={isRunning() && (props.part.state.status === "completed" || ctx.live(props.part))}
      complete={stringValue(props.input.description)}
      pending="Delegating…"
      findRef={descriptionRef}
      part={props.part}
      onClick={() => {
        if (sessionID()) {
          navigate({ type: "session", sessionID: sessionID()! })
        }
        const status = retry()
        if (status) void DialogAlert.show(dialog, "Retry Error", status.message)
      }}
    >
      {content()}
    </InlineTool>
  )
}

// The footer elements every tool call takes, whichever renderer draws it.
function toolFooterShows(ctx: ReturnType<typeof use>, part: ToolPart) {
  const shows = (element: TuiConfig.FooterElement) => ctx.footer(element, "tool", part.messageID, part.id)
  const messageID = TuiConfig.toolFooterShowsMessageID((type) =>
    type === "tool" ? shows("message_id") : ctx.footer("message_id", "assistant", part.messageID),
  )
  return {
    time: shows("time"),
    duration: shows("duration"),
    messageID: messageID ? part.messageID : undefined,
    format: ctx.tui.datetime_format,
  }
}

function toolFooter(ctx: ReturnType<typeof use>, part: ToolPart) {
  const shows = toolFooterShows(ctx, part)
  return { ...shows, now: shows.duration && part.state.status === "running" && ctx.live(part) ? secondTicker.watch() : undefined }
}

// A tool's text output cut to `limit` lines and that many lines' worth of characters; undefined never cuts.
export function collapseOutput(output: string, limit: number | undefined, width: number, tail = false, head = 0) {
  const collapsed = collapseOutputPreview(output, limit, width, tail, head)
  return { output: collapsed.output, overflow: collapsed.overflow }
}

function collapseOutputPreview(output: string, limit: number | undefined, width: number, tail = false, head = 0) {
  if (limit === undefined) return { output, overflow: false, preview: { kind: "full" } as const }
  return toolOutputPreview(output, limit, limit * Math.max(20, width - 6), tail, head)
}

// Collapsing for a tool block drawn by a component (code, diff) rather than as text: shows the
// first `limit` rows of what it renders, and reports whether anything is hidden.
function useBlockCollapse(
  tool: () => string,
  group: TuiConfig.ToolOutputGroup,
  content: () => boolean,
  reveal?: () => object | undefined,
) {
  const ctx = use()
  const limit = createMemo(() => TuiConfig.toolOutputLimit(ctx.tui.tool_output, tool(), group))
  const fold = createFindFold(reveal)
  const [clipped, setClipped] = createSignal(false)
  const overflow = () => (limit() === 0 ? content() : clipped())
  return {
    limit,
    expanded: fold.open,
    setClipped,
    hint: () => expandHint(overflow(), fold.open()),
    onClick: () => (overflow() ? fold.toggle : undefined),
  }
}

// A part whose limit is 0 rows draws nothing at all, so its hint stands for the whole text.
function hiddenBehindHint(limit: number | undefined, expanded: boolean, full: string): CollapsedPart | undefined {
  if (limit !== 0 || expanded || !full) return
  return { full, hiddenLines: full.split("\n").length }
}

export function ClippedRows(props: {
  limit: number | undefined
  expanded: boolean
  onClip: (clipped: boolean) => void
  children: JSX.Element
}) {
  return (
    <Show when={props.limit !== undefined && !props.expanded} fallback={props.children}>
      <Show when={props.limit! > 0}>
        <box maxHeight={props.limit} overflow="hidden" flexShrink={0}>
          <box
            flexShrink={0}
            onSizeChange={function () {
              props.onClip(this.height > props.limit!)
            }}
          >
            {props.children}
          </box>
        </box>
      </Show>
    </Show>
  )
}

function expandHint(overflow: boolean, expanded: boolean) {
  if (!overflow) return
  return expanded ? COLLAPSE_HINT : "Click to expand"
}

// A running call shows when it started and a whole-second stopwatch up to `now`; a finished one
// when it ended and how long it ran.
export function formatToolTimestamp(
  state: ToolPart["state"],
  show: {
    time: boolean
    duration: boolean
    messageID?: string
    format?: Locale.DateTimeFormat
    now?: number
  } = {
    time: true,
    duration: true,
  },
) {
  if (state.status === "pending") return
  const running = state.status === "running"
  const details = running
    ? [
        show.time && Locale.todayTimeOrDateFirst(state.time.start, show.format),
        show.duration && show.now !== undefined && Locale.stopwatch(show.now - state.time.start),
        show.messageID,
      ]
    : [
        show.time && Locale.todayTimeOrDateFirst(state.time.end, show.format),
        show.duration && Locale.duration(Math.max(0, state.time.end - state.time.start), true),
        show.messageID,
      ]
  const shown = details.flatMap((detail) => (detail ? [detail] : []))
  return shown.length ? shown.join(" · ") : undefined
}

// A prompt's footer (time, message ID) sits one blank line below its text, unless the file chips
// already pad it or the text itself ends in a blank line.
export function userFooterGap(text: string, files: number, footer: boolean) {
  return footer && files === 0 && !/\n[ \t]*$/.test(text)
}

export function formatSubagentToolcalls(count: number) {
  return `${count} toolcall${count === 1 ? "" : "s"}`
}

export function formatSubagentTitle(agent: string, description: string, background: boolean) {
  return `${agent} Task${background ? " (background)" : ""} — ${description}`
}

export function formatSubagentRetry(attempt: number, message: string) {
  return `Retrying (attempt ${attempt}) · ${message}`
}

export function formatCompletedSubagentDetail(toolcalls: number, duration: string) {
  if (toolcalls === 0) return duration
  return `${formatSubagentToolcalls(toolcalls)} · ${duration}`
}

type ExecuteCall = { tool: string; status: "running" | "completed" | "error"; input?: Record<string, unknown> }

function executeCalls(value: unknown): ExecuteCall[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((call) => {
    const item = recordValue(call)
    const tool = stringValue(item?.tool)
    const status = stringValue(item?.status)
    if (!tool || !status || !["running", "completed", "error"].includes(status)) return []
    return [{ tool, status: status as ExecuteCall["status"], input: recordValue(item?.input) }]
  })
}

// The `execute` tool streams child tool calls through metadata, not a child session like Task.
function Execute(props: ToolProps) {
  const ctx = use()
  const { theme } = useTheme()
  const isLoading = createMemo(() => props.part.state.status === "pending" || props.part.state.status === "running")
  const calls = createMemo(() => executeCalls(props.metadata.toolCalls))
  const output = createMemo(() => stripAnsi(props.output?.trim() ?? ""))
  const hasRuntimeError = createMemo(() => props.metadata.error === true)
  // An error is never shown beyond these lines, so a copy has no more of it either.
  const previewLines = createMemo(() =>
    collapseToolOutput(output(), 4, 4 * Math.max(20, ctx.width - 6))
      .output.split("\n")
      .map((line, index) => `${index === 0 ? "↳ " : "  "}${line}`),
  )
  const showOutput = createMemo(() => output() && hasRuntimeError())
  const content = createMemo(() => {
    const lines = ["execute"]
    for (const call of calls()) {
      const args = input(call.input ?? {})
      lines.push(`↳ ${call.tool}${args ? ` ${args}` : ""}${call.status === "error" ? " (failed)" : ""}`)
    }
    return lines.join("\n")
  })

  return (
    <>
      <ToolCallDisclosure part={props.part} copyText={content}>
        <InlineTool
          icon={hasRuntimeError() ? "✗" : props.part.state.status === "completed" ? "✓" : "│"}
          color={hasRuntimeError() ? theme.error : undefined}
          spinner={isLoading() && ctx.live(props.part)}
          pending="execute"
          complete={true}
          part={props.part}
        >
          {content()}
        </InlineTool>
      </ToolCallDisclosure>
      <Show when={showOutput()}>
        <ToolOutputDisclosure part={props.part} copyText={() => previewLines().join("\n")}>
          <box paddingLeft={3}>
            <For each={previewLines()}>
              {(line) => (
                <text paddingLeft={3} fg={theme.error}>
                  {line}
                </text>
              )}
            </For>
          </box>
        </ToolOutputDisclosure>
      </Show>
    </>
  )
}

function Edit(props: ToolProps) {
  const ctx = use()
  const { theme, syntax } = useTheme()
  const summary = useToolCallSummary(props.part)

  const view = createMemo(() => {
    const diffStyle = ctx.tui.diff_style
    if (diffStyle === "stacked") return "unified"
    // Default to "auto" behavior
    return ctx.width > 120 ? "split" : "unified"
  })

  const ft = createMemo(() => fileLanguage(ctx, stringValue(props.input.filePath), stringValue(props.metadata.diff)))

  const diffContent = createMemo(() => stringValue(props.metadata.diff) ?? "")
  const diagnostics = useToolDiagnostics(() => props.metadata.diagnostics, () => stringValue(props.input.filePath))
  const collapse = useBlockCollapse(
    () => props.tool,
    "edit",
    () => diffContent().length > 0,
  )
  const hasOutput = () =>
    stringValue(props.metadata.diff) !== undefined && (diffContent().length > 0 || diagnostics().length > 0)

  return (
    <ToolBoxProvider part={props.part} output={hasOutput()} hint={collapse.hint() !== undefined}>
      <ToolCallDisclosure
        part={props.part}
        copyText={() => [summary.text(), stringValue(props.metadata.diff) === undefined ? "" : toolErrorText(props.part)].filter(Boolean).join("\n\n")}
      >
        <Show
          when={stringValue(props.metadata.diff) !== undefined}
          fallback={
            <InlineTool icon="←" pending="Preparing edit…" complete={stringValue(props.input.filePath)} part={props.part} findRef={summary.ref}>
              {summary.text()}
            </InlineTool>
          }
        >
          <BlockTool
            title={summary.text()}
            titleRef={summary.ref}
            part={props.part}
            onClick={
              props.part.state.status !== "completed" || ctx.filter().tool_outputs.shown ? collapse.onClick() : undefined
            }
          />
        </Show>
      </ToolCallDisclosure>
      <Show when={hasOutput()}>
        <ToolOutputDisclosure
          part={props.part}
          copyText={() => [diffText(diffContent()), diagnosticsText(diagnostics())].filter(Boolean).join("\n\n")}
        >
          <BlockTool
            hint={collapse.hint()}
            collapsed={() => hiddenBehindHint(collapse.limit(), collapse.expanded(), diffText(diffContent()))}
            onClick={collapse.onClick()}
          >
            <Show when={diffContent()}>
              <ClippedRows limit={collapse.limit()} expanded={collapse.expanded()} onClip={collapse.setClipped}>
                <box paddingLeft={1}>
                  <diff
                    ref={markPart}
                    diff={diffContent()}
                    view={view()}
                    filetype={ft()}
                    syntaxStyle={syntax()}
                    showLineNumbers={true}
                    width="100%"
                    wrapMode={ctx.diffWrapMode()}
                    fg={theme.text}
                    addedBg={theme.diffAddedBg}
                    removedBg={theme.diffRemovedBg}
                    contextBg={theme.diffContextBg}
                    addedSignColor={theme.diffHighlightAdded}
                    removedSignColor={theme.diffHighlightRemoved}
                    lineNumberFg={theme.diffLineNumber}
                    lineNumberBg={theme.diffContextBg}
                    addedLineNumberBg={theme.diffAddedLineNumberBg}
                    removedLineNumberBg={theme.diffRemovedLineNumberBg}
                  />
                </box>
              </ClippedRows>
            </Show>
            <Diagnostics errors={diagnostics()} />
          </BlockTool>
        </ToolOutputDisclosure>
      </Show>
    </ToolBoxProvider>
  )
}

function ApplyPatch(props: ToolProps) {
  const ctx = use()
  const { theme, syntax } = useTheme()
  const pathFormatter = usePathFormatter()

  const files = createMemo(() => parseApplyPatchFiles(props.metadata.files))

  const view = createMemo(() => {
    const diffStyle = ctx.tui.diff_style
    if (diffStyle === "stacked") return "unified"
    return ctx.width > 120 ? "split" : "unified"
  })

  function Diff(p: { diff: string; filePath: string }) {
    return (
      <box paddingLeft={1}>
        <diff
          ref={markPart}
          diff={p.diff}
          view={view()}
          filetype={fileLanguage(ctx, p.filePath, p.diff)}
          syntaxStyle={syntax()}
          showLineNumbers={true}
          width="100%"
          wrapMode={ctx.diffWrapMode()}
          fg={theme.text}
          addedBg={theme.diffAddedBg}
          removedBg={theme.diffRemovedBg}
          contextBg={theme.diffContextBg}
          addedSignColor={theme.diffHighlightAdded}
          removedSignColor={theme.diffHighlightRemoved}
          lineNumberFg={theme.diffLineNumber}
          lineNumberBg={theme.diffContextBg}
          addedLineNumberBg={theme.diffAddedLineNumberBg}
          removedLineNumberBg={theme.diffRemovedLineNumberBg}
        />
      </box>
    )
  }

  const terminalEnvironment = useTuiTerminalEnvironment()
  const fileDiagnostics = (file: { filePath: string; movePath?: string }) => () =>
    parseDiagnostics(
      props.metadata.diagnostics,
      normalizePath(file.movePath ?? file.filePath, terminalEnvironment.platform),
    )
  const deletedLines = (file: { deletions: number }) => `-${file.deletions} line${file.deletions !== 1 ? "s" : ""}`

  function title(file: { type: string; relativePath: string; filePath: string; deletions: number }) {
    if (file.type === "delete") return "# Deleted " + file.relativePath
    if (file.type === "add") return "# Created " + file.relativePath
    if (file.type === "move") return "# Moved " + pathFormatter.format(file.filePath) + " → " + file.relativePath
    return "← Patched " + file.relativePath
  }

  return (
    <ToolBoxProvider part={props.part} output={files().length > 0}>
      <ToolCallDisclosure part={props.part} copyText={() => (files().length > 0 ? [files().map(title).join("\n"), toolErrorText(props.part)].filter(Boolean).join("\n\n") : "Patch")}>
        <Show
          when={files().length > 0}
          fallback={
            <InlineTool icon="%" pending="Preparing patch…" failure="Patch failed" complete={false} part={props.part}>
              Patch
            </InlineTool>
          }
        >
          <BlockTool title={files().map(title).join("\n")} part={props.part} />
        </Show>
      </ToolCallDisclosure>
      <Show when={files().length > 0}>
        <ToolOutputDisclosure
          part={props.part}
          copyText={() =>
            files()
              .flatMap((file) => [
                files().length > 1 ? file.relativePath : "",
                file.type === "delete" ? deletedLines(file) : diffText(file.patch),
                file.type === "delete" ? "" : diagnosticsText(fileDiagnostics(file)()),
              ])
              .filter(Boolean)
              .join("\n\n")
          }
        >
          <For each={files()}>
            {(file) => {
              const diagnostics = createMemo(fileDiagnostics(file))
              const collapse = useBlockCollapse(
                () => props.tool,
                "apply_patch",
                () => file.type !== "delete" && file.patch.length > 0,
              )
              return (
                <BlockTool
                  title={files().length > 1 ? file.relativePath : undefined}
                  hint={collapse.hint()}
                  collapsed={() => hiddenBehindHint(collapse.limit(), collapse.expanded(), diffText(file.patch))}
                  onClick={collapse.onClick()}
                >
                  <Show
                    when={file.type !== "delete"}
                    fallback={
                      <text fg={theme.diffRemoved}>
                        {deletedLines(file)}
                      </text>
                    }
                  >
                    <ClippedRows limit={collapse.limit()} expanded={collapse.expanded()} onClip={collapse.setClipped}>
                      <Diff diff={file.patch} filePath={file.filePath} />
                    </ClippedRows>
                    <Diagnostics errors={diagnostics()} />
                  </Show>
                </BlockTool>
              )
            }}
          </For>
        </ToolOutputDisclosure>
      </Show>
    </ToolBoxProvider>
  )
}

function TodoWrite(props: ToolProps) {
  const todos = createMemo(() => writtenTodos(props.input, props.metadata))
  const call = useContext(toolCallScope)
  return (
    <Switch>
      <Match when={todos().length}>
        <BlockTool title="# Todos" part={props.part}>
          <box>
            <For each={todos()}>{(todo, index) => <TodoItem status={todo.status} content={todoText(todo)} textRef={findTextRef(props.part.messageID, props.part.id, `${props.part.id}:input.${index()}`, findBodyOrdinal(call?.findOrdinal() ?? 0, 0, index()))} />}</For>
          </box>
        </BlockTool>
      </Match>
      <Match when={true}>
        <InlineTool
          icon="⚙"
          pending="Updating todos…"
          failure="Todo update failed"
          complete={props.part.state.status === "completed"}
          part={props.part}
        >
          Todos read, none changed
        </InlineTool>
      </Match>
    </Switch>
  )
}

function Question(props: ToolProps) {
  const { theme } = useTheme()
  const call = useContext(toolCallScope)
  const questions = createMemo(() => parseQuestions(props.input.questions))
  const count = createMemo(() => questions().length)

  return (
    <Switch>
      <Match when={props.part.state.status === "completed" && count()}>
        <BlockTool title="# Questions" part={props.part}>
          <box gap={1}>
            <For each={questions()}>{(q, index) => <text fg={theme.textMuted} ref={findTextRef(props.part.messageID, props.part.id, `${props.part.id}:input.${index()}`, findBodyOrdinal(call?.findOrdinal() ?? 0, 0, index()), () => props.part.state.status === "completed" && !props.part.state.time.compacted)}>{q.question}</text>}</For>
          </box>
        </BlockTool>
      </Match>
      <Match when={true}>
        <InlineTool icon="→" pending="Asking questions…" complete={count()} part={props.part}>
          {askedText(count())}
        </InlineTool>
      </Match>
    </Switch>
  )
}

function askedText(count: number) {
  return `Asked ${count} question${count === 1 ? "" : "s"}`
}

function questionAnswersTitle(answers: readonly (readonly string[])[]) {
  return `Question answer${answers.length === 1 ? "" : "s"}`
}

function questionAnswerText(answers: readonly (readonly string[])[], answer: readonly string[], index: number) {
  return `${answers.length === 1 ? "" : `${index + 1}. `}${answer.length ? answer.join(", ") : "(no answer)"}`
}

function QuestionAnswers(props: { readonly answers: readonly (readonly string[])[]; readonly part: ToolPart; readonly findOrdinal: number }) {
  const { theme } = useTheme()
  const ctx = use()
  return (
    <box id={ctx.filter().question_answers.shown ? toolOutputRowID(props.part.id) : undefined} paddingLeft={3} marginTop={1} flexShrink={0} ref={(el: BoxRenderable) => alwaysSeparate.add(el)}>
      <text fg={theme.textMuted}>{questionAnswersTitle(props.answers)}</text>
      <For each={props.answers}>
        {(answer, index) => (
          <text fg={theme.text} ref={findAffixedRef({ messageID: props.part.messageID, anchorID: toolOutputRowID(props.part.id), key: `${props.part.id}:output.${index()}`, ordinal: findBodyOrdinal(props.findOrdinal, 1, index()) }, () => props.part.state.status === "completed" && !props.part.state.time.compacted ? answer.join(", ") : "", () => props.answers.length === 1 ? "" : `${index() + 1}. `)}>
            {questionAnswerText(props.answers, answer, index())}
          </text>
        )}
      </For>
    </box>
  )
}

function Skill(props: ToolProps) {
  const summary = useToolCallSummary(props.part)
  return (
    <InlineTool icon="→" pending="Loading skill…" complete={stringValue(props.input.name)} part={props.part} findRef={summary.ref}>
      {summary.text()}
    </InlineTool>
  )
}

function useToolDiagnostics(diagnostics: () => unknown, filePath: () => string | undefined) {
  const terminalEnvironment = useTuiTerminalEnvironment()
  return createMemo(() =>
    parseDiagnostics(diagnostics(), normalizePath(filePath() ?? "", terminalEnvironment.platform)),
  )
}

function diagnosticsText(errors: ReturnType<typeof parseDiagnostics>) {
  return errors
    .map(({ range, message }) => `Error [${range.start.line + 1}:${range.start.character + 1}] ${message}`)
    .join("\n")
}

function Diagnostics(props: { errors: ReturnType<typeof parseDiagnostics> }) {
  const { theme } = useTheme()
  return (
    <Show when={props.errors.length}>
      <box>
        <For each={props.errors}>
          {(diagnostic) => (
            <text fg={theme.error}>
              Error [{diagnostic.range.start.line + 1}:{diagnostic.range.start.character + 1}] {diagnostic.message}
            </text>
          )}
        </For>
      </box>
    </Show>
  )
}

function input(input: Record<string, unknown>, omit?: string[]): string {
  return inlineToolInput(input, omit)
}

function fileLanguage(ctx: ReturnType<typeof use>, file?: string, content?: string) {
  return ctx.tui.syntax?.files === false ? filetype(file) : detectFiletype(file, content)
}

function stringValue(value: unknown) {
  return typeof value === "string" ? value : undefined
}

function numberValue(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

const toolDisplays = new Set([
  "bash",
  "glob",
  "read",
  "grep",
  "webfetch",
  "websearch",
  "write",
  "edit",
  "task",
  "apply_patch",
  "todowrite",
  "question",
  "skill",
  "execute",
])

export function toolDisplay(tool: string) {
  return toolDisplays.has(tool) ? tool : "generic"
}

function recordValue(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return
  return value as Record<string, unknown>
}

export function parseApplyPatchFiles(value: unknown) {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    const file = recordValue(item)
    if (!file) return []
    const type = stringValue(file.type)
    const relativePath = stringValue(file.relativePath)
    const filePath = stringValue(file.filePath)
    const patch = stringValue(file.patch)
    const deletions = numberValue(file.deletions)
    if (!type || !relativePath || !filePath || patch === undefined || deletions === undefined) return []
    return [{ type, relativePath, filePath, patch, deletions, movePath: stringValue(file.movePath) }]
  })
}

export function parseTodos(value: unknown) {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    const todo = recordValue(item)
    const status = stringValue(todo?.status)
    const content = stringValue(todo?.content)
    const id = numberValue(todo?.id)
    return status && content ? [{ status, content, ...(id === undefined ? {} : { id }) }] : []
  })
}

// The todos a finished call wrote: the ones it changed, or its whole list from before items had numbers.
export function writtenTodos(input: Record<string, unknown>, metadata: Record<string, unknown> | undefined) {
  if (metadata?.changed !== undefined) return parseTodos(metadata.changed)
  return parseTodos(metadata?.todos).length > 0 ? parseTodos(input.todos) : []
}

const todoText = (todo: { id?: number; content: string }) =>
  todo.id === undefined ? todo.content : `${todo.id} ${todo.content}`

export function parseQuestions(value: unknown) {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    const question = stringValue(recordValue(item)?.question)
    return question ? [{ question }] : []
  })
}

export function parseQuestionAnswers(value: unknown) {
  if (!Array.isArray(value)) return
  return value.map((answer) =>
    Array.isArray(answer) ? answer.filter((item): item is string => typeof item === "string") : [],
  )
}

export function parseDiagnostics(value: unknown, filePath: string) {
  const diagnostics = recordValue(value)?.[filePath]
  if (!Array.isArray(diagnostics)) return []
  return diagnostics
    .flatMap((item) => {
      const diagnostic = recordValue(item)
      const start = recordValue(recordValue(diagnostic?.range)?.start)
      const line = numberValue(start?.line)
      const character = numberValue(start?.character)
      const message = stringValue(diagnostic?.message)
      if (diagnostic?.severity !== 1 || line === undefined || character === undefined || !message) return []
      return [{ range: { start: { line, character } }, message }]
    })
    .slice(0, 3)
}
