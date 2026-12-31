import type { PromptInput } from "@opencode/schema/prompt-input"

/**
 * A detached, deeply readonly snapshot of the final native composer's draft.
 * All caret, selection, mention and pasted-source ranges use native edit-buffer
 * display offsets: cells under the renderer's width method, tab width and
 * control notation, plus one per line break. They are not UTF-16 string indices
 * or UTF-8 byte offsets. Wide graphemes, tabs and controls can span several cells.
 */
export type ComposerDraft = Pick<PromptInput.Prompt, "text" | "agents" | "skills"> & {
  readonly files?: readonly (PromptInput.FileAttachment & { readonly path?: string })[]
  readonly pasted: readonly {
    readonly text: string
    readonly source: { readonly start: number; readonly end: number; readonly text: string }
  }[]
  readonly mode: "normal" | "shell"
  /** Native edit-buffer display offset; see ComposerDraft. */
  readonly caret: number
  /** Direction is retained. A collapsed selection has anchor = focus = caret. */
  readonly selection: {
    /** Native edit-buffer display offset of the fixed selection endpoint. */
    readonly anchor: number
    /** Native edit-buffer display offset of the moving selection endpoint. */
    readonly focus: number
  }
}

/** An unanswered permission or form, and what the person has put into it so far. */
export type ComposerRequest = {
  readonly kind: "permission" | "form"
  readonly id: string
  /** Text typed and not sent: a form's answers one per line, or the reason for a rejection. Defaults are not in it. */
  readonly text: string
  /** Something differs from how the request opened: typed text, a cleared default or a picked option. */
  readonly edited: boolean
}

/** The actual selected, mounted final composer, independently of keyboard focus. */
export type ComposerObservation =
  | {
      readonly status: "unavailable"
      readonly reason: "unsupported" | "not-mounted" | "not-selected" | "disposed"
    }
  | {
      /** A request waits for the person in the composer's place, whatever draft is kept for when it is answered. */
      readonly status: "unavailable"
      readonly reason: "request"
      /** The selected session; null on Home. A subagent's request shows in its parent. */
      readonly sessionID: string | null
      readonly request: ComposerRequest
    }
  | {
      readonly status: "ready"
      readonly kind: "final"
      /** Null identifies the final Home composer. */
      readonly sessionID: string | null
      readonly draft: ComposerDraft
    }

/**
 * Why {@link Composer.seal} refused; a refused seal changes nothing. `not-mounted`: neither a composer nor a request is
 * shown. `busy`: something already started can still change the text or lose it, such as a paste being read, the
 * external editor, an undo, or a prompt the server has not taken yet.
 */
export type ComposerSealRefusal = "disposed" | "not-mounted" | "sealed" | "dialog" | "busy"

export type ComposerSealResult =
  | {
      readonly status: "sealed"
      /** What the person had entered at that moment, which nothing they do can change until the release. */
      readonly observation: Extract<ComposerObservation, { status: "ready" } | { reason: "request" }>
      /** Unsent input is also kept elsewhere in this TUI: in another tab, or in the composer behind a request. */
      readonly otherDrafts: boolean
      /** Lets input through again and hands on, in order, what was typed and pasted meanwhile. False when already ended. */
      release(): boolean
    }
  | { readonly status: "refused"; readonly reason: ComposerSealRefusal }

/** Access to native composer state; never sends, edits or focuses input. */
export interface Composer {
  /** Reactive in Solid. Returns explicit unavailability while no selected final composer is ready. */
  current(): ComposerObservation
  /**
   * Emits current state synchronously, then changes. The idempotent disposer ends
   * delivery; component cleanup, plugin deactivation and TUI cleanup also dispose
   * the subscription. A retained API reports disposed after its lifetime ends.
   */
  subscribe(listener: (observation: ComposerObservation) => void): () => void
  /**
   * Guards the plain prompts a person sends from the final composer (Enter or submit, steer or queue), including the
   * first prompt of a new session. Shell mode, slash commands and blank Enter are not guarded. One guard per TUI: a
   * later registration replaces it, and each idempotent disposer removes only its own guard. Plugin deactivation
   * disposes it too. Optional on older hosts.
   */
  registerAdmissionGuard?(guard: ComposerAdmissionGuard): () => void
  /**
   * Holds keys, pastes, mouse input and text other programs append, for a plugin about to stop this TUI that must not
   * lose a draft. `onInput` runs once, at the first key or paste held: someone is here. One seal per TUI. It ends with
   * its release, and with the calling component, the plugin's activation or the TUI. Optional on older hosts.
   */
  seal?(onInput?: () => void): ComposerSealResult
}

/**
 * One outgoing part, in send order: an optional leading editor-context text part (`synthetic: true`), the typed text
 * with pastes expanded exactly as sent, then files, agents and skills. A file's `url` is the uri it is sent with;
 * `mime` is present only for `data:` URLs.
 */
export type ComposerAdmissionPart =
  | { readonly type: "text"; readonly text: string; readonly synthetic?: true }
  | { readonly type: "file"; readonly url: string; readonly filename?: string; readonly mime?: string }
  | { readonly type: "agent"; readonly name: string }
  | { readonly type: "skill"; readonly id: string }

export type ComposerAdmissionRequest = {
  readonly sessionID: string
  /** The exact ID the prompt is sent under. Check, claim, release and the "Send anyway" retry all reuse it. */
  readonly messageID: string
  /** A frozen copy. */
  readonly parts: readonly ComposerAdmissionPart[]
  /** `true` only on the one retry after the person chose "Send anyway". */
  readonly allowDuplicate: boolean
  /**
   * Present only when this prompt creates `sessionID`: the host minted that ID and creates the session under it only
   * after `claim` allows, so it is not stored during `check` or `claim`. A refusal creates no session.
   */
  readonly newSession?: true
}

/**
 * `duplicate`: the same prompt is already known for this session; `detail` is shown in the dialog.
 * `unavailable`: the guard cannot decide; nothing is sent and no "Send anyway" is offered.
 * A guard that throws or answers with anything else (a Promise included) counts as `unavailable`.
 */
export type ComposerAdmissionVerdict =
  | { readonly status: "allow" }
  | { readonly status: "duplicate"; readonly detail?: string }
  | { readonly status: "unavailable"; readonly detail?: string }

export type ComposerAdmissionRelease = {
  readonly sessionID: string
  readonly messageID: string
  /**
   * `not_dispatched`: claimed, but the prompt request never ran (preparation or session creation failed, or the
   * claim threw). `rejected`: the server answered the prompt request with a declared error. A transport error or
   * any other unknown outcome is never released.
   */
  readonly reason: "not_dispatched" | "rejected"
}

/** Every callback runs synchronously on the input thread. */
export type ComposerAdmissionGuard = {
  /**
   * Read-only. Runs before the draft clears and before any request. `duplicate` opens a dialog focused on Cancel,
   * with "Send anyway"; nothing is sent until the person chooses.
   */
  check(request: ComposerAdmissionRequest): ComposerAdmissionVerdict
  /**
   * The atomic claim, immediately before the prompt (and its editor context) is handed to the transport. Anything
   * but `allow` sends nothing; `duplicate` opens the dialog once, and its retry reuses `messageID`.
   */
  claim(request: ComposerAdmissionRequest): ComposerAdmissionVerdict
  /** Only after `claim` allowed, and only with definite evidence the message was not stored. */
  release(event: ComposerAdmissionRelease): void
}
