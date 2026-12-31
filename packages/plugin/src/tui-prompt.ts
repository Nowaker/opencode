import type {
  AgentPartInput,
  AmbiguousSessionAuthorityError,
  ExecutionHomeElsewhereError,
  FilePartInput,
  PromptOptions,
  SubtaskPartInput,
  TextPartInput,
} from "@opencode-ai/sdk/v2"
import type { TuiPromptInfo } from "./tui.js"

export type TuiComposerSnapshot = {
  generation: string
  revision: number
  ready: boolean
  reason: "ready" | "unmounted" | "unsupported" | "syncing" | "hidden" | "disabled" | "dialog" | "shell"
  focused: boolean
  visible: boolean
  disabled: boolean
  dialog: boolean
  sessionID: string | null
  sha256: string
  partsSha256: string
  inputBytes: number
  parts: number
  mode: "normal" | "shell"
  /** Whether composer work is still outstanding. Absent when the host cannot prove either state. */
  readonly busy?: boolean
  /** The mounted composer honors `replace({ promptOptions })` for its next submit. */
  readonly acceptsPromptOptions?: true
  /** The mounted composer has a title field for the session it will start, which `replace({ title, titleModel })` fills. */
  readonly acceptsTitle?: true
}

export type TuiComposerGuard = {
  generation: string
  sha256: string
  partsSha256: string
  correlationId: string
}

export type TuiComposerResult = {
  status: "accepted" | "conflict" | "not-ready" | "mismatch" | "submitted"
  snapshot: TuiComposerSnapshot
}

/** Where the caret sits, as UTF-16 offsets into the composer's `input`. */
export type TuiComposerCaret = {
  offset: number
  selection?: { start: number; end: number }
}

/**
 * One prompt's own priority, auto-switch and auto-return, chosen in the prompt's advanced options
 * (Vibeterm's per-prompt options). `autoSwitch` and `autoReturn` apply to that prompt's turn only: `inherit` follows the
 * session rules and defaults, absent follows the session's saved choice. `priority` is carried for Vibeterm; opencode
 * does not act on it.
 */
export type TuiPromptOptions = Pick<PromptOptions, "priority" | "autoSwitch" | "autoReturn">

/** What the composer holds, for a plugin that keeps or restores drafts. */
export type TuiComposerDraft = Pick<TuiComposerSnapshot, "generation" | "revision" | "ready" | "reason" | "sessionID" | "mode"> & {
  /** Logical draft UUID. Absent on older hosts and custom prompt providers. */
  draftID?: string
  input: string
  parts: TuiPromptInfo["parts"]
  /** The choices made in the composer's prompt-options control; absent when none differs from its default. */
  promptOptions?: TuiPromptOptions
  /** The title for the session the home prompt will start, and the model picked to write it; absent while empty. */
  title?: string
  titleModel?: { providerID: string; modelID: string }
  /** Null when the composer cannot report its caret. Moving the caret does not advance `revision`. */
  caret: TuiComposerCaret | null
}

export type TuiComposerExecutionHomeRefusal = {
  readonly refusal: ExecutionHomeElsewhereError | AmbiguousSessionAuthorityError
  readonly messageID: string
  readonly kind: "prompt" | "command" | "shell"
  /** Original outbound parts, including expanded paste text, attachments and any assigned part IDs. */
  readonly parts: readonly (TextPartInput | FilePartInput | AgentPartInput | SubtaskPartInput)[]
  /** The original editable prompt, before expansion and before any merge with newer input. */
  readonly draft: TuiPromptInfo
  /** The composer after restoring the rejected draft. Recheck it before acting on the draft. */
  readonly snapshot: TuiComposerSnapshot
  /** `merged` preserves newer input; never clear that composer as a whole after forwarding the rejected prompt. */
  readonly restored: "restored" | "merged" | "present"
}

type TuiComposerTypingContext = {
  readonly draftID: string
  readonly sessionID: string | null
  /** Producer Date.now(), shared with the submit gesture clock. */
  readonly timeMs: number
}

/** Count-only observations from the standard interactive composer, never the CLI run footer. */
export type TuiComposerTypingEvent = TuiComposerTypingContext & (
  | { readonly kind: "started" | "focus_gained" | "focus_lost" | "cleared" | "restored" }
  | { readonly kind: "abandoned"; readonly reason: string }
  | {
      readonly kind: "edit"
      readonly insertedChars: number
      readonly deletedChars: number
      readonly isPaste: boolean
      readonly pasteChars: number
    }
)

export type TuiComposerTypingSubmit = {
  readonly draftID: string
  readonly sessionID: string
  readonly messageID: string
  readonly timeMs: number
}

/** What goes out without a `beforeSubmit`, and the prompt it came from: the composer may hold another one by then. */
export type TuiComposerTypingDispatch = TuiComposerTypingSubmit & {
  readonly kind: "prompt" | "command" | "shell"
  /** A frozen copy, attachments included. */
  readonly draft: TuiPromptInfo
}

export type TuiComposerTypingObserver = {
  /** Runs on the input thread: enqueue only, with no disk or process I/O. No text is exposed. */
  event(event: TuiComposerTypingEvent): void
  /** Resolve only once the intent is durable. Rejection preserves the composer and prevents dispatch. */
  beforeSubmit(event: TuiComposerTypingSubmit): Promise<void>
  /**
   * Before a shell command, and before a prompt, command or shell command that an archived session refused goes out
   * again under the same message ID once the person unarchives it. Resolve only once it is durable: a rejection
   * prevents the dispatch and leaves the draft in the composer.
   */
  beforeDispatch?(event: TuiComposerTypingDispatch): Promise<void>
}

/**
 * One outgoing part, in send order, without its part ID. Typed text has pastes expanded inline, exactly as sent.
 * Editor context is the leading text part with `synthetic: true` and `metadata.kind === "editor_context"`.
 */
export type TuiComposerAdmissionPart = Omit<TextPartInput, "id"> | Omit<FilePartInput, "id"> | Omit<AgentPartInput, "id">

export type TuiComposerAdmissionRequest = {
  readonly sessionID: string
  /** The exact ID the prompt is dispatched under. Check, claim, release and a "Send anyway" retry all reuse it. */
  readonly messageID: string
  readonly draftID: string
  /** A frozen copy. */
  readonly parts: readonly TuiComposerAdmissionPart[]
  /** `true` only on the one retry after the person chose "Send anyway". */
  readonly allowDuplicate: boolean
}

/**
 * `duplicate`: the same prompt is already known for this session; `detail` is shown in the dialog.
 * `unavailable`: the guard cannot decide (store or fence unavailable); nothing is sent and no "Send anyway" is offered.
 * A guard that throws counts as `unavailable`.
 */
export type TuiComposerAdmissionVerdict =
  | { readonly status: "allow" }
  | { readonly status: "duplicate"; readonly detail?: string }
  | { readonly status: "unavailable"; readonly detail?: string }

export type TuiComposerAdmissionRelease = {
  readonly sessionID: string
  readonly messageID: string
  /**
   * `not_dispatched`: claimed, then stopped before it was handed to the server (the claim threw).
   * `rejected`: the server answered with a refusal and a lookup by ID found no such message, or it refused the
   * session as archived; the draft went back to the composer. An archived refusal the person then unarchives is
   * claimed again under the same `messageID` before it is resent.
   */
  readonly reason: "not_dispatched" | "rejected"
}

/**
 * Guards the standard interactive composer's plain prompts: Enter or `prompt.submit` in normal mode, including a
 * prompt that creates its session and the instant-startup send the person typed. Shell, server slash commands,
 * `deliver()`, `submit()` and the CLI startup prompt are not guarded. Every callback runs synchronously on the
 * input thread.
 */
export type TuiComposerAdmissionGuard = {
  /**
   * Read-only. Runs before the typing observer's `beforeSubmit` and before the draft clears. `duplicate` opens a
   * dialog focused on Cancel, with "Send anyway"; nothing is recorded or sent until the person chooses.
   */
  check(request: TuiComposerAdmissionRequest): TuiComposerAdmissionVerdict
  /**
   * The atomic claim. Runs after `beforeSubmit` resolves, immediately before the prompt is handed to the server, with
   * no await in between. Anything but `allow` claims nothing and sends nothing; `duplicate` opens the dialog once,
   * and its retry reuses `messageID` without running `beforeSubmit` again.
   */
  claim(request: TuiComposerAdmissionRequest): TuiComposerAdmissionVerdict
  /**
   * Only after `claim` allowed, and only when the message is definitely not stored. Never for a transport error,
   * a timeout, a partly saved message or any other unknown outcome, and never on a timer.
   */
  release(event: TuiComposerAdmissionRelease): void
}

/**
 * Why `seal()` refused; a refused seal changes nothing. `busy` means something already started can still change the
 * composer: a paste or the external editor still running, a prompt not yet admitted by the server, open
 * autocomplete, workspace or directory work, or a queued startup submit.
 */
/** `dialog` is refused only by hosts without `TuiComposerApi.sealsOverDialog`. */
export type TuiComposerSealRefusal = "unmounted" | "unsupported" | "sealed" | "dialog" | "busy"

export type TuiComposerSeal = Disposable & {
  /** Counts the seals this process has granted; never reused. */
  readonly generation: number
  /** Reopens input without replaying blocked attempts. False when this seal had already ended. */
  release(): boolean
}

export type TuiComposerSealResult =
  | { status: "sealed"; seal: TuiComposerSeal; draft: TuiComposerDraft }
  | { status: "refused"; reason: TuiComposerSealRefusal }

/**
 * Text sent to the shown session as a turn of its own, past the composer. `messageID` and `partID` are the IDs the
 * message and its text part are stored under (`msg_…`, `prt_…`); the server stores a message once per ID, so a
 * caller that is unsure whether a delivery landed sends it again with the same IDs. Omitted, the TUI makes them.
 *
 * `metadata` is stored as the text part's `metadata`, as a prompt's text part input `metadata` is: shown by readers
 * such as the TUI, never sent to the model. It must be a plain JSON object (strings, finite numbers, booleans, null,
 * arrays and plain objects, no cycles); it is copied when `deliver()` is called. Omitted, the part has no `metadata`.
 * A repeat with the same `messageID` returns the earlier receipt only when `partID` and `metadata` are the same as the
 * first time (object key order aside); otherwise it is refused `invalid`, since the message is stored only once.
 * Only a host whose `TuiComposerApi.deliveryMetadata` is `true` stores it; an older host drops it silently.
 */
export type TuiComposerDeliverRequest = {
  sessionID: string
  text: string
  messageID?: string
  partID?: string
  metadata?: Record<string, unknown>
}

/**
 * Why `deliver()` refused; a refused delivery sends nothing. `unmounted`: the TUI shows no session prompt (a subagent,
 * or it is still opening). `hidden`: a prompt is mounted but not shown. `disabled`: the composer is sealed or disabled,
 * such as while a revert is applied. `session`: the TUI is not showing `sessionID`. `agent`/`model`/`workspace`: no
 * agent or model is selected, or the session's workspace is not connected. `invalid`: a malformed ID, `metadata` that is not a plain JSON object, or a repeated `messageID` whose
 * `partID` or `metadata` differs from the first delivery.
 */
export type TuiComposerDeliverRefusal =
  | "unmounted"
  | "hidden"
  | "disabled"
  | "syncing"
  | "session"
  | "agent"
  | "model"
  | "workspace"
  | "invalid"

export type TuiComposerDeliverResult =
  | { status: "submitted"; messageID: string; partID: string }
  | { status: "not-ready"; reason: TuiComposerDeliverRefusal }

/** The agent, model and variant the composer's prompts run on, as its footer shows them. */
export type TuiComposerProfile = {
  agent: string | null
  model: { providerID: string; modelID: string } | null
  /** Null: the model's default variant. */
  variant: string | null
  /**
   * The session's pending next-turn override, when its owner holds one: the next prompt runs on it instead (each
   * field it names wins), and the override is then used up and later prompts run on the fields above.
   */
  nextTurn?: TuiComposerNextTurn
}

/** A next-turn override's agent, model and variant; an omitted field is the composer's own. */
export type TuiComposerNextTurn = {
  agent?: string
  model?: { providerID: string; modelID: string }
  variant?: string
}

/**
 * Each field given is set as the agent, model and variant pickers set it; each omitted keeps its value. A new agent
 * brings its own model, as Tab does, unless `model` is given too; a new model brings the variant last chosen for it,
 * unless `variant` is given too. `variant: null` selects the model's default. `sessionID`, when given, must be the
 * session the TUI shows (null: the home screen).
 */
export type TuiComposerProfileRequest = {
  sessionID?: string | null
  agent?: string
  model?: { providerID: string; modelID: string }
  variant?: string | null
}

/**
 * Why `setProfile()` refused; a refusal changes nothing. `syncing`: agents and models are not loaded yet. `session`:
 * the TUI shows another session. `agent`: not a primary agent the agent picker offers. `model`: not in the model
 * catalog. `variant`: the model the profile would end on has no such variant. `invalid`: a malformed request.
 */
export type TuiComposerProfileRefusal = "syncing" | "session" | "agent" | "model" | "variant" | "invalid"

export type TuiComposerProfileResult =
  | { status: "applied"; profile: TuiComposerProfile }
  | { status: "refused"; reason: TuiComposerProfileRefusal; profile: TuiComposerProfile }

export type TuiComposerApi = {
  /**
   * Observes standard native composers, including Unicode code point edit counts and terminal focus reports
   * when the terminal/tmux forwards them. Draft activity begins on an edit, explicit restore or submit intent;
   * empty mounts, clears and sends do not start another record. A subscription receives active draft identity and focus;
   * earlier edits are not replayed. Programmatic writes and external editors do not count as typing.
   * beforeSubmit gates interactive prompt and server slash command dispatch with their exact message ID.
   * Shell dispatch ends the draft with abandoned/sent_to_shell, since its user message is synthetic; beforeDispatch
   * gates it, and whatever is sent again after an unarchive.
   * It records an intent, not admission: only a persisted user message proves acceptance.
   */
  observeTyping?(observer: TuiComposerTypingObserver): () => void
  /** One guard per TUI; a later registration replaces it, and each disposer removes only its own guard. */
  registerAdmissionGuard?(guard: TuiComposerAdmissionGuard): () => void
  /** Observes a definitive execution-home refusal of an interactive submit after its draft is restored. No replay or automatic retry. */
  onExecutionHomeRefusal?(listener: (event: TuiComposerExecutionHomeRefusal) => void): () => void
  /**
    * Pauses composer input synchronously until release. Keys, pastes, mouse input, navigation and legacy prompt
    * mutations are blocked, not queued or accepted; the TUI shows persistent paused feedback. `replace()`/`submit()`
    * answer `not-ready` (`reason: "disabled"`). Release accepts fresh input only; blocked attempts must be retried.
    * `draft` is what the composer holds under the seal. The caller must persist it before stopping this process
    * and keep this exact seal held through termination. Releasing before killing reopens an input-loss race.
    * This API neither persists the draft nor authorizes a parent kill; no final snapshot closes that race.
   */
  seal(): TuiComposerSealResult
  snapshot(): TuiComposerSnapshot
  /**
   * The composer's text and parts. Nothing is hashed, so it is cheap to poll by revision. While plugins shut down with
   * the TUI, it is what the composer held as the TUI closed, with `reason: "unmounted"`.
   */
  read(): TuiComposerDraft
  /**
   * `promptParts` defaults to none; given, they must describe ranges of `text`.
   * `caret` defaults to the end of `text`; offsets past it are clamped.
   * `mode` puts the composer in that mode with the text, and is part of the exact readback; omitted, the mode stays
   * `normal`. Only a host whose `replacesMode` is `true` applies it; an older host ignores it.
   * `promptOptions` sets the composer's prompt-options control to exactly these choices (`{}` resets it to the
   * defaults), which its next submit sends; omitted, the control keeps its choices. A composer whose snapshot lacks
   * `acceptsPromptOptions` answers `not-ready` to a request that has them.
   * `title` and `titleModel` fill the title field of a composer whose snapshot has `acceptsTitle`; any other, and an
   * older host, ignores them. Omitted, the field keeps its text and model; a `title`, even an empty one, without a
   * `titleModel` goes back to the configured model.
   */
  replace(request: TuiComposerGuard & {
    text: string
    promptParts?: TuiPromptInfo["parts"]
    caret?: TuiComposerCaret
    draftID?: string
    mode?: "normal" | "shell"
    promptOptions?: TuiPromptOptions
    title?: string
    titleModel?: { providerID: string; modelID: string }
  }): TuiComposerResult
  /** A submitted receipt acknowledges invocation, not server admission. */
  /**
   * Sends what the composer holds. `typed` says that a person pressed Enter on this text elsewhere, as on Vibeterm's
   * loading screen: a slash command then runs. Without it `/abort` is sent as text, whoever wrote it.
   */
  submit(request: TuiComposerGuard & { typed?: true }): TuiComposerResult
  /**
   * Sends `text` to the shown session as its own turn, with the agent, model and variant the composer would use,
   * without touching the composer: its text, caret, focus and undo history stay as they are, and an open dialog
   * (command palette, agent or model list, paste editor) stays open with its filter and selection. A permission or
   * question prompt shown in the composer's place stays on screen, unanswered: the server stores the text and the
   * turn waiting on that prompt reads it once the person answered. It is refused only where the composer itself could
   * not submit: no session prompt, sealed, disabled, still syncing. A submitted
   * receipt acknowledges that the TUI sent it, not that the server stored it; a server that refuses it does not put
   * the text in the composer.
   */
  deliver(request: TuiComposerDeliverRequest): TuiComposerDeliverResult
  /** `true` when `deliver()` stores `request.metadata` on the delivered text part. Absent on hosts that drop it. */
  readonly deliveryMetadata?: true
  /**
   * `true` when `seal()` seals with a dialog open instead of refusing `dialog`. The dialog stays open and is never
   * closed by the seal, so nothing its close would commit happens; the seal blocks every input that could act in it.
   */
  readonly sealsOverDialog?: true
  /** `true` when `replace()` applies `request.mode`. */
  readonly replacesMode?: true
  /** The composer's agent, model and variant. Present when `setsProfile` is `true`. */
  profile?(): TuiComposerProfile
  /**
   * Sets the composer's agent, model and variant, any subset, with the same effect as choosing them in the TUI's
   * pickers: the next prompt runs on them, and a chosen model and variant are remembered as the pickers remember them.
   * A pending next-turn override is left alone and still wins for the next prompt; the result's `profile.nextTurn`
   * names it. It does not touch the draft. Present when `setsProfile` is `true`.
   */
  setProfile?(request: TuiComposerProfileRequest): TuiComposerProfileResult
  /** `true` when `profile()` and `setProfile()` are available. */
  readonly setsProfile?: true
  /**
   * How this TUI draws agent names (tui.json `agent_display`, unset fields resolved to their defaults). Present only
   * on hosts that implement the setting. Presentation only: `profile()` and `setProfile()` keep exact agent names, so
   * a shortened, square-only or hidden label on screen is never a reliable read of the agent.
   */
  readonly agentDisplay?: TuiComposerAgentDisplay
}

export type TuiAgentDisplayName = "full" | "shortened" | "none"
export type TuiComposerAgentDisplay = {
  readonly prompt: { readonly name: TuiAgentDisplayName; readonly square: boolean }
  readonly footer: { readonly name: TuiAgentDisplayName; readonly square: boolean }
  readonly notices: { readonly name: TuiAgentDisplayName }
}
