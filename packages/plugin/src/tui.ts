import type {
  AgentPart,
  OpencodeClient,
  Event,
  FilePart,
  LspStatus,
  McpStatus,
  Todo,
  Message,
  Part,
  Provider,
  PermissionRequest,
  QuestionRequest,
  Session,
  SessionStatus,
  TextPart,
  Config as SdkConfig,
} from "@opencode-ai/sdk/v2"
import type { CliRenderer, KeyEvent, RGBA, Renderable, SlotMode } from "@opentui/core"
import type { Binding, Keymap } from "@opentui/keymap"
import {
  createBindingLookup as createKeymapBindingLookup,
  type BindingConfig,
  type CreateBindingLookupOptions,
  type KeySequenceFormatPart,
  type SequenceBindingLike,
} from "@opentui/keymap/extras"
import type { JSX, SolidPlugin } from "@opentui/solid"
import type { Config as PluginConfig, PluginOptions } from "./index.js"
import type { TuiComposerApi, TuiComposerCaret, TuiPromptOptions } from "./tui-prompt.js"
export type {
  TuiAgentDisplayName,
  TuiComposerAdmissionGuard,
  TuiComposerAdmissionPart,
  TuiComposerAdmissionRelease,
  TuiComposerAdmissionRequest,
  TuiComposerAdmissionVerdict,
  TuiComposerAgentDisplay,
  TuiComposerApi,
  TuiComposerCaret,
  TuiComposerDeliverRefusal,
  TuiComposerDeliverRequest,
  TuiComposerDeliverResult,
  TuiComposerDraft,
  TuiComposerExecutionHomeRefusal,
  TuiComposerGuard,
  TuiComposerNextTurn,
  TuiComposerProfile,
  TuiComposerProfileRefusal,
  TuiComposerProfileRequest,
  TuiComposerProfileResult,
  TuiComposerResult,
  TuiComposerSeal,
  TuiComposerSealRefusal,
  TuiComposerSealResult,
  TuiComposerSnapshot,
  TuiComposerTypingEvent,
  TuiComposerTypingDispatch,
  TuiComposerTypingSubmit,
  TuiComposerTypingObserver,
  TuiPromptOptions,
} from "./tui-prompt.js"

export type { CliRenderer, KeyEvent, Renderable, SlotMode } from "@opentui/core"
export { stringifyKeySequence, stringifyKeyStroke } from "@opentui/keymap"
export type { Binding, KeyLike, KeySequencePart, KeyStringifyInput, StringifyOptions } from "@opentui/keymap"
export { formatCommandBindings, formatKeySequence } from "@opentui/keymap/extras"
export type {
  BindingConfig,
  BindingLookup,
  BindingValue,
  CreateBindingLookupOptions,
  FormatCommandBindingsOptions,
  FormatKeySequenceOptions,
  KeySequenceFormatPart,
  SequenceBindingLike,
} from "@opentui/keymap/extras"

export function createBindingLookup(
  config: BindingConfig<Renderable, KeyEvent> | undefined,
  options?: CreateBindingLookupOptions<Renderable, KeyEvent>,
) {
  return createKeymapBindingLookup<Renderable, KeyEvent>(config ?? {}, options)
}

export type TuiRouteCurrent =
  | {
      name: "home"
    }
  | {
      name: "session"
      params: {
        sessionID: string
        prompt?: unknown
      }
    }
  | {
      name: string
      params?: Record<string, unknown>
    }

export type TuiRouteDefinition = {
  name: string
  render: (input: { params?: Record<string, unknown> }) => JSX.Element
}

export type TuiKeys = {
  formatSequence: (parts: readonly KeySequenceFormatPart[] | undefined) => string
  formatBindings: (bindings: readonly SequenceBindingLike[] | undefined) => string | undefined
}

export type TuiKeymap = Keymap<Renderable, KeyEvent>

export type TuiModeApi = {
  current: () => string
  push: (mode: string) => () => void
}

/**
 * Legacy `api.command` shape kept so v1 plugins can initialize. Remove in v2.
 *
 * @deprecated Use `api.keymap.registerLayer({ commands, bindings })` instead.
 */
export type TuiCommand = {
  title: string
  value: string
  description?: string
  category?: string
  keybind?: string
  suggested?: boolean
  hidden?: boolean
  enabled?: boolean
  slash?: {
    name: string
    aliases?: string[]
  }
  onSelect?: (dialog?: TuiDialogStack) => void | Promise<void>
}

/**
 * Legacy `api.command` API kept so v1 plugins can initialize. Remove in v2.
 *
 * @deprecated Use `api.keymap.registerLayer`, `api.keymap.dispatchCommand`, and
 * `api.keymap.dispatchCommand("command.palette.show")` instead.
 */
export type TuiCommandApi = {
  /** @deprecated Use `api.keymap.registerLayer({ commands, bindings })` instead. */
  register: (cb: () => TuiCommand[]) => () => void
  /** @deprecated Use `api.keymap.dispatchCommand(name)` instead. */
  trigger: (value: string) => void
  /** @deprecated Use `api.keymap.dispatchCommand("command.palette.show")` instead. */
  show: () => void
}

export type TuiDialogProps = {
  size?: "medium" | "large" | "xlarge"
  onClose: () => void
  children?: JSX.Element
}

export type TuiDialogStack = {
  replace: (render: () => JSX.Element, onClose?: () => void) => void
  clear: () => void
  setSize: (size: "medium" | "large" | "xlarge") => void
  readonly size: "medium" | "large" | "xlarge"
  readonly depth: number
  readonly open: boolean
}

export type TuiDialogAlertProps = {
  title: string
  message: string
  onConfirm?: () => void
}

export type TuiDialogConfirmProps = {
  title: string
  message: string
  onConfirm?: () => void
  onCancel?: () => void
}

export type TuiDialogPromptProps = {
  title: string
  description?: () => JSX.Element
  placeholder?: string
  value?: string
  busy?: boolean
  busyText?: string
  onConfirm?: (value: string) => void
  onCancel?: () => void
}

export type TuiDialogSelectOption<Value = unknown> = {
  title: string
  value: Value
  description?: string
  footer?: JSX.Element | string
  category?: string
  disabled?: boolean
  onSelect?: () => void
}

export type TuiDialogSelectProps<Value = unknown> = {
  title: string
  placeholder?: string
  options: TuiDialogSelectOption<Value>[]
  flat?: boolean
  onMove?: (option: TuiDialogSelectOption<Value>) => void
  onFilter?: (query: string) => void
  onSelect?: (option: TuiDialogSelectOption<Value>) => void
  skipFilter?: boolean
  current?: Value
}

export type TuiPromptInfo = {
  /** Explicit restore/move of an existing draft; omitted text replacements create a new identity. */
  draftID?: string
  input: string
  mode?: "normal" | "shell"
  /** The prompt-options control's choices; omitted by `set()`, the control keeps its choices. */
  promptOptions?: TuiPromptOptions
  /** The new session's title on the home screen; omitted by `set()`, the field keeps its text. */
  title?: string
  /** The model picked to write that title when it is left empty. */
  titleModel?: { providerID: string; modelID: string }
  parts: (
    | Omit<FilePart, "id" | "messageID" | "sessionID">
    | Omit<AgentPart, "id" | "messageID" | "sessionID">
    | (Omit<TextPart, "id" | "messageID" | "sessionID"> & {
        source?: {
          text: {
            start: number
            end: number
            value: string
          }
        }
      })
  )[]
}

export type TuiPromptRef = {
  /** Optional capability for revision-safe automation; custom providers may opt in. */
  readonly handoff?: {
    readonly revision: number
    readonly visible: boolean
    readonly disabled: boolean
    readonly ready: boolean
    /** `ready` is false only because a completion popup is open, which `submit` closes without picking from it. */
    readonly popup?: boolean
    /** Work already started can still change the prompt; a provider without it cannot be sealed. */
    readonly busy?: boolean
    /** False when nothing was sent, because a newer text may still replace this one. */
    submit?(expected: { input: string; parts: number }, typed?: boolean): boolean | void
    /** The home prompt shows the title field, so `set()` honors `title` and `titleModel`. */
    readonly acceptsTitle?: boolean
    presetPromptOptions?(take: () => NonNullable<Parameters<TuiComposerApi["replace"]>[0]["promptOptions"]> | undefined): void
    caret?(): TuiComposerCaret
    place?(caret: TuiComposerCaret): void
  }
  focused: boolean
  current: TuiPromptInfo
  set(prompt: TuiPromptInfo): void
  reset(): void
  blur(): void
  focus(): void
  submit(): void
}

export type TuiPromptProps = {
  sessionID?: string
  visible?: boolean
  disabled?: boolean
  onSubmit?: () => void
  ref?: (ref: TuiPromptRef | undefined) => void
  hint?: JSX.Element
  right?: JSX.Element
  showPlaceholder?: boolean
  placeholders?: {
    normal?: string[]
    shell?: string[]
  }
}

export type TuiToast = {
  variant?: "info" | "success" | "warning" | "error"
  title?: string
  message: string
  duration?: number
}

export type TuiAttentionWhen = "always" | "focused" | "blurred"

export const TuiAttentionSoundNames = ["default", "question", "permission", "error", "done", "subagent_done"] as const
export type TuiAttentionSoundName = (typeof TuiAttentionSoundNames)[number]

export type TuiAttentionSound =
  | boolean
  | {
      name?: TuiAttentionSoundName
      volume?: number
      when?: TuiAttentionWhen
    }

export type TuiAttentionNotification =
  | boolean
  | {
      when?: TuiAttentionWhen
    }

export type TuiAttentionSoundPack = {
  id: string
  name?: string
  sounds: Partial<Record<TuiAttentionSoundName, string>>
}

export type TuiAttentionSoundPackInfo = {
  id: string
  name?: string
  active: boolean
  builtin: boolean
}

export type TuiAttentionSoundboardActivateOptions = {
  persist?: boolean
}

export type TuiAttentionSoundboard = {
  registerPack(pack: TuiAttentionSoundPack): () => void
  activate(id: string, options?: TuiAttentionSoundboardActivateOptions): boolean
  current(): string
  list(): ReadonlyArray<TuiAttentionSoundPackInfo>
}

export type TuiAttentionNotifyInput = {
  title?: string
  message: string
  notification?: TuiAttentionNotification
  sound?: TuiAttentionSound
}

export type TuiAttentionNotifySkipReason =
  | "attention_disabled"
  | "empty_message"
  | "blurred"
  | "focused"
  | "focus_unknown"
  | "renderer_destroyed"

export type TuiAttentionNotifyResult = {
  ok: boolean
  notification: boolean
  sound: boolean
  skipped?: TuiAttentionNotifySkipReason
}

export type TuiAttention = {
  notify(input: TuiAttentionNotifyInput): Promise<TuiAttentionNotifyResult>
  soundboard: TuiAttentionSoundboard
}

export type TuiThemeCurrent = {
  readonly primary: RGBA
  readonly secondary: RGBA
  readonly accent: RGBA
  readonly error: RGBA
  readonly warning: RGBA
  readonly success: RGBA
  readonly info: RGBA
  readonly text: RGBA
  readonly textMuted: RGBA
  readonly selectedListItemText: RGBA
  readonly background: RGBA
  readonly backgroundPanel: RGBA
  readonly backgroundElement: RGBA
  readonly backgroundMenu: RGBA
  readonly border: RGBA
  readonly borderActive: RGBA
  readonly borderSubtle: RGBA
  readonly diffAdded: RGBA
  readonly diffRemoved: RGBA
  readonly diffContext: RGBA
  readonly diffHunkHeader: RGBA
  readonly diffHighlightAdded: RGBA
  readonly diffHighlightRemoved: RGBA
  readonly diffAddedBg: RGBA
  readonly diffRemovedBg: RGBA
  readonly diffContextBg: RGBA
  readonly diffLineNumber: RGBA
  readonly diffAddedLineNumberBg: RGBA
  readonly diffRemovedLineNumberBg: RGBA
  readonly markdownText: RGBA
  readonly markdownHeading: RGBA
  readonly markdownLink: RGBA
  readonly markdownLinkText: RGBA
  readonly markdownCode: RGBA
  readonly markdownBlockQuote: RGBA
  readonly markdownEmph: RGBA
  readonly markdownStrong: RGBA
  readonly markdownHorizontalRule: RGBA
  readonly markdownListItem: RGBA
  readonly markdownListEnumeration: RGBA
  readonly markdownImage: RGBA
  readonly markdownImageText: RGBA
  readonly markdownCodeBlock: RGBA
  readonly syntaxComment: RGBA
  readonly syntaxKeyword: RGBA
  readonly syntaxFunction: RGBA
  readonly syntaxVariable: RGBA
  readonly syntaxString: RGBA
  readonly syntaxNumber: RGBA
  readonly syntaxType: RGBA
  readonly syntaxOperator: RGBA
  readonly syntaxPunctuation: RGBA
  readonly thinkingOpacity: number
}

export type TuiTheme = {
  readonly current: TuiThemeCurrent
  readonly selected: string
  has: (name: string) => boolean
  set: (name: string) => boolean
  install: (jsonPath: string) => Promise<void>
  mode: () => "dark" | "light"
  readonly ready: boolean
}

export type TuiKV = {
  get: <Value = unknown>(key: string, fallback?: Value) => Value
  set: (key: string, value: unknown) => void
  readonly ready: boolean
}

export type TuiState = {
  readonly ready: boolean
  readonly config: SdkConfig
  readonly provider: ReadonlyArray<Provider>
  readonly path: {
    state: string
    config: string
    worktree: string
    directory: string
  }
  readonly vcs: { branch?: string; default_branch?: string } | undefined
  session: {
    count: () => number
    get: (sessionID: string) => Session | undefined
    diff: (sessionID: string) => ReadonlyArray<TuiSidebarFileItem>
    todo: (sessionID: string) => ReadonlyArray<TuiSidebarTodoItem>
    messages: (sessionID: string) => ReadonlyArray<Message>
    status: (sessionID: string) => SessionStatus | undefined
    permission: (sessionID: string) => ReadonlyArray<PermissionRequest>
    question: (sessionID: string) => ReadonlyArray<QuestionRequest>
  }
  part: (messageID: string) => ReadonlyArray<Part>
  lsp: () => ReadonlyArray<TuiSidebarLspItem>
  mcp: () => ReadonlyArray<TuiSidebarMcpItem>
}

type TuiBindingLookupView = {
  readonly bindings: ReadonlyArray<Binding<Renderable, KeyEvent>>
  get: (command: string) => ReadonlyArray<Binding<Renderable, KeyEvent>>
  has: (command: string) => boolean
  gather: (name: string, commands: readonly string[]) => ReadonlyArray<Binding<Renderable, KeyEvent>>
  pick: (name: string, commands: readonly string[]) => Binding<Renderable, KeyEvent>[]
  omit: (name: string, commands: readonly string[]) => Binding<Renderable, KeyEvent>[]
}

type TuiAttentionConfigView = {
  enabled: boolean
  notifications: boolean
  sound: boolean
  volume: number
  sound_pack: string
  sounds: Partial<Record<TuiAttentionSoundName, string>>
}

type TuiConfigView = Pick<PluginConfig, "$schema" | "theme" | "plugin"> &
  NonNullable<PluginConfig["tui"]> & {
    leader_timeout: number
    attention: TuiAttentionConfigView
    plugin_enabled?: Record<string, boolean>
    keybinds: TuiBindingLookupView
  }

export type TuiApp = {
  readonly version: string
}

type Frozen<Value> = Value extends (...args: never[]) => unknown
  ? Value
  : Value extends ReadonlyArray<infer Item>
    ? ReadonlyArray<Frozen<Item>>
    : Value extends object
      ? { readonly [Key in keyof Value]: Frozen<Value[Key]> }
      : Value

export type TuiSidebarMcpItem = {
  name: string
  status: McpStatus["status"]
  error?: string
}

export type TuiSidebarLspItem = Pick<LspStatus, "id" | "root" | "status">

export type TuiSidebarTodoItem = Pick<Todo, "id" | "content" | "status">

export type TuiSidebarFileItem = {
  file: string
  additions: number
  deletions: number
}

export type TuiHostSlotMap = {
  app: {}
  app_bottom: {}
  home_logo: {}
  home_prompt: {
    ref?: (ref: TuiPromptRef | undefined) => void
  }
  home_prompt_right: {}
  session_prompt: {
    session_id: string
    visible?: boolean
    disabled?: boolean
    on_submit?: () => void
    ref?: (ref: TuiPromptRef | undefined) => void
  }
  session_prompt_right: {
    session_id: string
  }
  home_bottom: {}
  home_footer: {}
  sidebar_title: {
    session_id: string
    title: string
    share_url?: string
  }
  sidebar_content: {
    session_id: string
  }
  sidebar_footer: {
    session_id: string
  }
}

export type TuiSlotMap<Slots extends Record<string, object> = {}> = TuiHostSlotMap & Slots

type TuiSlotShape<Name extends string, Slots extends Record<string, object>> = Name extends keyof TuiHostSlotMap
  ? TuiHostSlotMap[Name]
  : Name extends keyof Slots
    ? Slots[Name]
    : Record<string, unknown>

export type TuiSlotProps<Name extends string = string, Slots extends Record<string, object> = {}> = {
  name: Name
  mode?: SlotMode
  children?: JSX.Element
} & TuiSlotShape<Name, Slots>

export type TuiSlotContext = {
  theme: TuiTheme
}

type SlotCore<Slots extends Record<string, object> = {}> = SolidPlugin<TuiSlotMap<Slots>, TuiSlotContext>

export type TuiSlotPlugin<Slots extends Record<string, object> = {}> = Omit<SlotCore<Slots>, "id"> & {
  id?: never
}

export type TuiSlots = {
  register: {
    (plugin: TuiSlotPlugin): string
    <Slots extends Record<string, object>>(plugin: TuiSlotPlugin<Slots>): string
  }
}

export type TuiEventBus = {
  on: <Type extends Event["type"]>(type: Type, handler: (event: Extract<Event, { type: Type }>) => void) => () => void
}

export type TuiDispose = () => void | Promise<void>

export type TuiLifecycle = {
  readonly signal: AbortSignal
  onDispose: (fn: TuiDispose) => () => void
  retire: (seal: { readonly generation: number; release(): boolean }) => { status: "accepted" } | { status: "stale" }
}

export type TuiPluginState = "first" | "updated" | "same"

export type TuiPluginEntry = {
  id: string
  source: "file" | "npm" | "internal"
  spec: string
  target: string
  requested?: string
  version?: string
  modified?: number
  first_time: number
  last_time: number
  time_changed: number
  load_count: number
  fingerprint: string
}

export type TuiPluginMeta = TuiPluginEntry & {
  state: TuiPluginState
}

export type TuiPluginStatus = {
  id: string
  source: TuiPluginEntry["source"]
  spec: string
  target: string
  enabled: boolean
  active: boolean
}

export type TuiPluginInstallOptions = {
  global?: boolean
}

export type TuiPluginInstallResult =
  | {
      ok: true
      dir: string
      tui: boolean
    }
  | {
      ok: false
      message: string
      missing?: boolean
    }

export type TuiWorkspace = {
  current: () => string | undefined
  set: (workspaceID?: string) => void
}

/** An ID or commit hash the user clicked. */
export type TuiClickEvent = {
  target: {
    /**
     * `id` is any other prefixed ID, or a provider call ID after a `callID:` label.
     * `commit` is 7 to 40 lowercase hex that may be a git commit hash; opencode
     * does nothing with one no handler takes.
     */
    kind: "session" | "message" | "id" | "commit"
    value: string
    /** The full indexed question reference, when present. `value` still holds the bare ID. */
    reference?: string
    /** For `id`: what the row shows left of the ID, which says what an unprefixed one is. */
    before?: string
  }
  context: {
    /** The session on screen; undefined outside a session. */
    sessionID?: string
  }
}

/** Return true to take the click; otherwise opencode copies the ID, and leaves a `commit` alone. */
export type TuiClickHandler = (event: TuiClickEvent) => boolean | void

/** A directory path the user clicked. */
export type TuiDirectoryClickEvent = {
  /** The absolute path, not the `~`-abbreviated text drawn. */
  directory: string
  /** Where it is drawn. `home_footer`: the home screen's footer, below the prompt a new session starts from. */
  location: "home_footer"
}

/** Return true to take the click; otherwise opencode copies the path. */
export type TuiDirectoryClickHandler = (event: TuiDirectoryClickEvent) => boolean | void

export type TuiTextClickEvent = {
  /** Rendered visual row, or its full logical line when the renderer can resolve it. */
  readonly text: string
  /** Zero-based display-cell offset in text, not a JavaScript string index. */
  readonly column: number
  /** The rendered row can be a fragment of a wrapped or clipped logical line. */
  readonly rowOnly?: true
  /** The explicit terminal hyperlink under the pointer, when present. */
  readonly href?: string
  readonly sessionID?: string
}

export type TuiTextClickHandler = (event: TuiTextClickEvent) => boolean | void

export type TuiClick = {
  /** Offers a plain left click on transcript text. Return true synchronously to claim it. */
  onText: (handler: TuiTextClickHandler) => () => void
  /**
   * Called for a plain click (press and release on one cell, nothing selected)
   * on an ID in message text, reasoning or tool calls, most
   * recently added first, until a handler returns true. IDs opencode draws
   * about the open session itself (message footers, the sidebar) are always
   * copied and never reach handlers. A drag over an ID still selects and copies it. Handlers run
   * synchronously: start any async work and return true.
   */
  on: (handler: TuiClickHandler) => () => void
  /**
   * Called for a plain click on a directory opencode draws (see
   * `TuiDirectoryClickEvent.location`), most recently added first, until a
   * handler returns true. When none does, opencode copies the path. Handlers
   * run synchronously: start any async work and return true.
   */
  onDirectory: (handler: TuiDirectoryClickHandler) => () => void
}

/**
 * A block of submitted message text, from an opening line to a closing line, drawn by a
 * formatter instead of as markdown. Only colors change: the text shows as written.
 */
export type TuiMessageBlock = {
  /** The opening line, matched whole. `*` matches a run of non-space characters: `[vibeterm_*]`. */
  open: string
  /** The closing line, matched whole. Each `*` stands for what the opening line's `*` matched: `[/vibeterm_*]`. */
  close: string
  /** `yaml` colors `key: value` lines like a tool input block; any other language id is colored by its grammar. */
  format: string
}

export type TuiMessageBlocks = {
  /** Draw matching blocks with `format`. Blocks from `syntax.blocks` in tui.json come first. */
  register: (block: TuiMessageBlock) => () => void
}

/**
 * One row of the prompt's advanced options modal, as a host such as Vibeterm resolves it: what the option is set to,
 * what that comes to, and why (`Off · rule: [coordinator] title`).
 */
export type TuiSessionOptionRow = {
  key: string
  /** `prompt` rows go with the next prompt only; `session` rows are standing choices of the session. */
  scope: "prompt" | "session"
  label: string
  /** The stored choice, or null when nothing is stored. */
  value: string | null
  resolved: string
  source: { kind: string; label: string }
  /** `resolved · source`, for a narrow row. */
  summary: string
  /** Differs from what the session gets without anyone choosing. */
  changed: boolean
  editable: boolean
  /** `detail` says what a choice comes to that has no value of its own, such as `inherit`; shown dimmed behind the label. */
  choices?: { value: string; label: string; detail?: string }[]
  details?: { label: string; value: string }[]
}

export type TuiSessionModelDefaultProfile = { agent: string | null; model: string; variant: string | null }

export type TuiSessionModelDefaultRow = {
  key: "session.spawnModel"
  stored: TuiSessionModelDefaultProfile | null
  resolved: { profile: TuiSessionModelDefaultProfile | null; label: string; source: { kind: string; label: string } }
  agents: readonly { id: string; label: string }[]
  models: readonly { id: string; label: string; variants: readonly string[] }[]
}

export type TuiSessionModelDefaultWrite = {
  sessionID: string
  key: TuiSessionModelDefaultRow["key"]
  ifOwnerEpoch: string
  ifRevision: string
  value: TuiSessionModelDefaultProfile | null
}

export type TuiSessionModelDefaultReply =
  | { kind: "ready"; catalog: TuiSessionOptions }
  | { kind: "conflict"; error: "stale_revision" | "owner_changed"; catalog?: TuiSessionOptions }

export type TuiSubtaskTarget = { kind: "category" | "agent"; name: string }
/** `model` is "provider/model"; a null `variant` is the model's own default. */
export type TuiSubtaskModelPick = { model: string; variant: string | null }

export type TuiSubtaskModelRow = TuiSubtaskTarget & {
  /** What the row runs on without a pick; a null `model` is opencode's default model. */
  setting: { model: string | null; variant: string | null }
  pick: TuiSubtaskModelPick | null
  /** False: this machine cannot run the pick, so the row runs on its setting; `pickReason` is a short code for why. */
  pickUsable: boolean
  pickReason?: string
  /** Why no task can start on the row right now. */
  unavailable?: string
}

export type TuiSubtaskModels = {
  kind: "ready"
  ownerEpoch: string
  /** Of the saved picks and of which rows are listed: a write names the one its choice was made from. */
  revision: string
  rows: readonly TuiSubtaskModelRow[]
  models: readonly { id: string; label: string; variants: readonly string[] }[]
  /** Picks saved for names the owner does not list. */
  otherPicks: number
  /** Why picks do not count in this session at all. */
  notApplied?: string
}

/** One pick for all of `targets`, or their picks dropped with null; "all" only drops, picks for unlisted names too. */
export type TuiSubtaskModelsWrite = {
  sessionID: string
  key: "session.subtaskModels"
  ifOwnerEpoch: string
  ifRevision: string
  targets: readonly TuiSubtaskTarget[] | "all"
  pick: TuiSubtaskModelPick | null
}

export type TuiSessionOptions = {
  sessionID: string | null
  rows: TuiSessionOptionRow[]
  extensions?: {
    modelDefaults?: {
      version: 1
      state:
        | { kind: "unsupported"; reason: string }
        | { kind: "ready"; ownerEpoch: string; revision: string; rows: readonly TuiSessionModelDefaultRow[] }
    }
    subtaskModels?: {
      version: 1
      state: { kind: "unsupported"; reason: string } | TuiSubtaskModels
      /** After a write: how many picks it really changed. */
      changed?: number
    }
  }
  /** Which options this machine knows to be customized, by row key; supplied by a local options source only. */
  advanced?: { readonly customized: Readonly<Partial<Record<string, "active" | "muted">>> }
}

/** Where the prompt's advanced options modal reads its session rows. Without one, it shows the prompt's own options only. */
export type TuiSessionOptionsSource = {
  /** Older sources reject a home target's directory. Send it only after they opt in. */
  supportsHomeDirectory?: true
  /** A home prompt has no `sessionID` and names the agent and model it will start on. Undefined: nothing to show. */
  read: (target: { sessionID?: string; agent?: string; model?: string; variant?: string; directory?: string }) => Promise<TuiSessionOptions | undefined>
  /** Sets one editable session row and answers the new options; a refusal rejects with a message to show. */
  write?: (input: { sessionID: string; key: string; value: string }) => Promise<TuiSessionOptions | undefined>
  readModelDefaults?: (input: { sessionID: string }) => Promise<TuiSessionOptions | undefined>
  writeModelDefault?: (input: TuiSessionModelDefaultWrite) => Promise<TuiSessionModelDefaultReply>
  /** The models the session picked for its subtasks, as `extensions.subtaskModels`. */
  readSubtaskModels?: (input: { sessionID: string }) => Promise<TuiSessionOptions | undefined>
  writeSubtaskModels?: (input: TuiSubtaskModelsWrite) => Promise<TuiSessionModelDefaultReply>
}

export type TuiSessionOptionsApi = {
  /** The newest registration wins; disposing it restores the one before. */
  register: (source: TuiSessionOptionsSource) => () => void
}

/** A failed turn, or an error opencode reports without a message. */
export type TuiTurnErrorInput = {
  sessionID?: string
  messageID?: string
  providerID?: string
  modelID?: string
  /** The error as stored: its `name`, and `data` with the message and whatever else came with it. */
  error: { name: string; data?: unknown }
  /** The session's newest turn, with nothing after it. The card is described again when that ends. */
  newest: boolean
  /** Aborts when the card leaves the screen or is described again; a later answer is ignored after that. */
  signal: AbortSignal
}

export type TuiTurnErrorAction = { id: string; label: string }

export type TuiTurnErrorCard = {
  /** What went wrong, on one line. */
  title: string
  /** What happens next. */
  next?: string
  /** The provider's request ID, copied on a click once the details are open. */
  requestID?: string
  /** The complete error, shown as written. Called once, when the user first opens, copies or searches it. */
  details: () => string
  /** Shown before "details"; a click hands the ID to `act`. */
  actions?: TuiTurnErrorAction[]
}

/** Words for the card of a failed turn. Without a source, opencode shows the error's own first sentence. */
export type TuiTurnErrorSource = {
  /**
   * Called once per card and again when its input, the stored error included, changes, never on a repaint. It answers synchronously; `change`
   * replaces the answer later, until `input.signal` aborts.
   */
  describe: (input: TuiTurnErrorInput, change: (card: TuiTurnErrorCard) => void) => TuiTurnErrorCard
  act?: (input: { sessionID: string; messageID: string; actionID: string }) => void
}

export type TuiTurnErrorsApi = {
  /** The newest registration wins; disposing it restores the one before. */
  register: (source: TuiTurnErrorSource) => () => void
}

export type TuiQuestionState = "open" | "answered" | "denied" | "dismissed" | "withdrawn"

/**
 * By request ID, then by question number, counted from 1 as the list shows it (`Q2`). A request that asked one
 * question has only number 1. `mark` is a short text, such as an emoji, drawn in front of the question.
 */
export type TuiQuestionStates = Readonly<
  Record<string, Readonly<Record<number, { readonly state: TuiQuestionState; readonly mark?: string }>>>
>

/** Says what became of the questions listed at the end of answers. Without one, the lists show as written. */
export type TuiQuestionsSource = {
  /**
   * Called while the session on screen shows question lists, with the request IDs in them, and again when they change.
   * `update` may be called any number of times: an ID or number it leaves out keeps what is shown, and one never
   * reported stays as written. Must return at once and do no I/O itself. The returned function ends the watch; an
   * `update` after that is ignored.
   */
  watch: (
    target: { sessionID: string; ids: readonly string[] },
    update: (states: TuiQuestionStates) => void,
  ) => () => void
}

export type TuiQuestionsApi = {
  /** The newest registration wins; disposing it restores the one before. */
  register: (source: TuiQuestionsSource) => () => void
}

export type TuiActivityEvent = {
  readonly kind: "prompt-draft" | "transcript-scroll"
  readonly sessionID: string | null
  readonly atMs: number
}

export type TuiActivityApi = {
  /** Observe live TUI activity synchronously, without replay. Listeners must only enqueue work and must not perform I/O. */
  observe: (listener: (event: TuiActivityEvent) => void) => () => void
}

export type TuiPluginApi = {
  /**
   * Active host-registered composer, independent of slot providers. Always
   * present: a composer that cannot be driven right now says so in its
   * snapshot's `reason`, so absence never has to mean unavailability.
   */
  prompt: TuiComposerApi
  app: TuiApp
  attention: TuiAttention
  activity?: TuiActivityApi
  /**
   * Legacy `api.command` API kept so v1 plugins can initialize. Remove in v2.
   *
   * @deprecated Use `api.keymap.registerLayer`, `api.keymap.dispatchCommand`, and
   * `api.keymap.dispatchCommand("command.palette.show")` instead.
   */
  command?: TuiCommandApi
  click: TuiClick
  blocks: TuiMessageBlocks
  sessionOptions: TuiSessionOptionsApi
  turnErrors: TuiTurnErrorsApi
  questions: TuiQuestionsApi
  keys: TuiKeys
  keymap: TuiKeymap
  mode: TuiModeApi
  route: {
    register: (routes: TuiRouteDefinition[]) => () => void
    navigate: (name: string, params?: Record<string, unknown>) => void
    readonly current: TuiRouteCurrent
  }
  ui: {
    Dialog: (props: TuiDialogProps) => JSX.Element
    DialogAlert: (props: TuiDialogAlertProps) => JSX.Element
    DialogConfirm: (props: TuiDialogConfirmProps) => JSX.Element
    DialogPrompt: (props: TuiDialogPromptProps) => JSX.Element
    DialogSelect: <Value = unknown>(props: TuiDialogSelectProps<Value>) => JSX.Element
    Slot: <Name extends string>(props: TuiSlotProps<Name>) => JSX.Element | null
    Prompt: (props: TuiPromptProps) => JSX.Element
    toast: (input: TuiToast) => void
    dialog: TuiDialogStack
  }
  readonly tuiConfig: Frozen<TuiConfigView>
  kv: TuiKV
  state: TuiState
  theme: TuiTheme
  client: OpencodeClient
  event: TuiEventBus
  renderer: CliRenderer
  slots: TuiSlots
  plugins: {
    list: () => ReadonlyArray<TuiPluginStatus>
    activate: (id: string) => Promise<boolean>
    deactivate: (id: string) => Promise<boolean>
    add: (spec: string) => Promise<boolean>
    install: (spec: string, options?: TuiPluginInstallOptions) => Promise<TuiPluginInstallResult>
  }
  lifecycle: TuiLifecycle
}

export type TuiPlugin = (api: TuiPluginApi, options: PluginOptions | undefined, meta: TuiPluginMeta) => Promise<void>

export type TuiPluginModule = {
  id?: string
  tui: TuiPlugin
  server?: never
}
