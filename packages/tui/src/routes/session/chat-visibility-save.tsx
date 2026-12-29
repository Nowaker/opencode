import { createMemo, createSignal } from "solid-js"
import { useTheme } from "../../context/theme"
import { chatVisibilityScopes, saveChatVisibilitySettings } from "./chat-visibility-settings"
import type {
  ChatVisibilityField,
  ChatVisibilityReadResult,
  ChatVisibilitySave,
  ChatVisibilitySaveResult,
  ChatVisibilityScope,
} from "./chat-visibility-settings"

type Read = Extract<ChatVisibilityReadResult, { status: "ok" }>
type Leaves = ChatVisibilitySave["changes"]
export type ChatVisibilityChanges = { readonly [K in ChatVisibilityField]?: NonNullable<Leaves[K]>["value"] }
type Snapshot = {
  readonly fields: ChatVisibilityChanges
  acknowledge(fields: Read["fields"]): void
}
// The limit is the one read with the settings this attempt was made from; a retry keeps it when they can't be read any more.
type Attempt = { readonly request: ChatVisibilitySave; readonly snapshot: Snapshot; readonly limitMs?: number }
type Outcome =
  | { readonly status: "saving"; readonly scope: ChatVisibilityScope; readonly slow?: boolean }
  | { readonly status: "conflict"; readonly scope: ChatVisibilityScope }
  | { readonly status: "unavailable"; readonly scope: ChatVisibilityScope; readonly reason: string; readonly machine?: string }
  | { readonly status: "uncertain"; readonly attempt: Attempt; readonly reason: string }
  | { readonly status: "saved"; readonly scope: ChatVisibilityScope; readonly snapshot?: Snapshot }
type State = { readonly outcome?: Outcome; readonly refresh?: "pending" | "failed" | "ok" }
type Action = { readonly id: string; readonly label: string; readonly disabled?: boolean; run(): Promise<void> }
type Lines = readonly [primary: string, secondary?: string]

const labels = { session: "Session", project: "Project", category: "Category", global: "Global" } as const

// Keep this above the modal (and across session switches); callbacks must update the captured session ID.
export function createChatVisibilitySaveController(options: {
  readonly sessionId: () => string
  readonly read: () => ChatVisibilityReadResult | undefined
  readonly changes: () => ChatVisibilityChanges
  readonly snapshot: () => Snapshot
  readonly refresh: (sessionId: string) => Promise<ChatVisibilityReadResult>
  readonly onConfirmed?: (request: ChatVisibilitySave, submitted: ChatVisibilityChanges) => void
  readonly slowAfterMs?: number
}) {
  const [sessions, setSessions] = createSignal<ReadonlyMap<string, State>>(new Map())
  const state = () => sessions().get(options.sessionId())
  const update = (id: string, next: State) => setSessions((all) => new Map(all).set(id, next))
  const dirty = () => Object.values(options.changes()).some((value) => value !== undefined)

  async function refresh(id: string, outcome?: Outcome) {
    update(id, { outcome, refresh: "pending" })
    const result = await Promise.resolve().then(() => options.refresh(id)).catch(() => undefined)
    if (result?.status !== "ok") {
      update(id, { outcome, refresh: "failed" })
      return
    }
    if (outcome?.status === "saved") outcome.snapshot?.acknowledge(result.fields)
    update(id, { outcome: outcome?.status === "saved" ? { status: "saved", scope: outcome.scope } : outcome, refresh: "ok" })
  }

  async function send(attempt: Attempt, retrying: boolean) {
    const request = attempt.request
    const id = request.sessionId
    const scope = request.scope
    update(id, { outcome: { status: "saving", scope } })
    const slow = setTimeout(() => update(id, { outcome: { status: "saving", scope, slow: true } }), options.slowAfterMs ?? 5_000)
    const result: ChatVisibilitySaveResult = await saveChatVisibilitySettings(request, attempt.limitMs).catch(() => ({
      status: "uncertain",
      requestId: request.requestId,
      reason: "process_error",
    }))
    clearTimeout(slow)
    switch (result.status) {
      case "saved": {
        if (result.requestId !== request.requestId) {
          update(id, { outcome: { status: "uncertain", attempt, reason: "invalid_response" } })
          return
        }
        const refreshed = refresh(id, { status: "saved", scope, snapshot: attempt.snapshot })
        options.onConfirmed?.(request, attempt.snapshot.fields)
        return refreshed
      }
      case "conflict":
        return refresh(id, { status: "conflict", scope })
      case "unavailable":
        // A refusal of the retry alone does not settle the first attempt.
        update(id, { outcome: retrying
          ? { status: "uncertain", attempt, reason: result.reason }
          : { status: "unavailable", scope, reason: result.reason, machine: result.machine } })
        return
      case "uncertain":
        update(id, { outcome: { status: "uncertain", attempt, reason: result.reason } })
        return
      default:
        result satisfies never
    }
  }

  function actions(): readonly Action[] {
    const current = state()
    const outcome = current?.outcome
    const id = options.sessionId()
    if (outcome?.status === "saving" || current?.refresh === "pending") return []

    if (outcome?.status === "uncertain") {
      const scope = outcome.attempt.request.scope
      return [{
        id: `chat-visibility-save-${scope}`,
        label: `Retry ${labels[scope]} save`,
        async run() {
          // The stored receipt can be recovered even if this target is no longer writable.
          if (options.sessionId() !== id || state() !== current) return
          await send(outcome.attempt, true)
        },
      }]
    }

    const read = options.read()
    if (read === undefined) return []
    const refreshAction: Action = {
      id: "chat-visibility-refresh",
      label: "Refresh settings",
      async run() {
        if (options.sessionId() !== id || state() !== current) return
        await refresh(id, outcome)
      },
    }
    if (read.status === "unavailable" || current?.refresh === "failed" ||
        (outcome?.status === "unavailable" && outcome.reason !== "master_unreachable" && current?.refresh !== "ok")) return [refreshAction]

    return chatVisibilityScopes.flatMap((scope): Action[] => {
      const target = read.scopes[scope]
      if ("reason" in target) return []
      return [{
        id: `chat-visibility-save-${scope}`,
        label: `Save to ${labels[scope]}`,
        disabled: !dirty(),
        async run() {
          if (options.sessionId() !== id || state() !== current) return
          const latest = options.read()
          if (latest?.status !== "ok") return
          const selected = latest.scopes[scope]
          if ("reason" in selected || selected.token !== target.token) return
          const snapshot = options.snapshot()
          const entries = (Object.keys(snapshot.fields) as ChatVisibilityField[]).flatMap((field) => {
            const value = snapshot.fields[field]
            return value === undefined ? [] : [[field, { value, revision: selected.leaves[field]?.revision ?? 0 }]]
          })
          if (entries.length === 0) return
          const request = { sessionId: id, scope, token: selected.token, requestId: crypto.randomUUID(), changes: Object.fromEntries(entries) }
          await send({ request, snapshot, limitMs: latest.saveLimitMs }, false)
        },
      }]
    })
  }

  // Another session or machine may have saved since the settings were read.
  function reread() {
    const id = options.sessionId()
    const current = state()
    if (current?.outcome?.status === "saving" || current?.refresh === "pending") return
    void options.refresh(id)
  }

  return { state, actions, read: options.read, dirty, reread }
}

function reasonText(reason: string, machine?: string) {
  switch (reason) {
    case "session_elsewhere": return `This session lives on ${machine ?? "another machine"}. Save it there.`
    case "session_home_unverified": return "This session is being moved. Save again later."
    case "capacity_exhausted": return "There is no room for more saved choices."
    case "retired-machine": return `This machine was retired. ${machine ?? "The settings master"} refuses it.`
    case "replaced-machine-unfenced": return `This machine was replaced. ${machine ?? "The settings master"} refuses it.`
    case "scope_changed": return "Its settings changed. Refresh them, then save again."
    case "master_unreachable": return `${machine ?? "The settings master"} can't be reached. Try again.`
    case "command_unavailable": return "Vibeterm Tools capability not installed."
    case "unsupported_version": return "Incompatible Vibeterm Tools version."
    case "invalid_command": return "Vibeterm Tools command is misconfigured."
    case "invalid_request": return "Vibeterm Tools refused the request."
    case "timeout": return "Vibeterm Tools did not respond in time."
    case "invalid_response":
    case "output_limit": return "Vibeterm Tools returned an invalid reply."
    default: return "Vibeterm Tools could not complete the request."
  }
}

function unavailableScopes(read: ChatVisibilityReadResult | undefined) {
  if (read?.status !== "ok") return []
  return chatVisibilityScopes.flatMap((scope) => {
    const target = read.scopes[scope]
    if (!("reason" in target)) return []
    const why = target.reason === "no_verified_catalog_project" ? "not verified"
      : target.reason === "directory_not_on_master" ? "not shared"
      : target.reason === "no_enclosing_workspace_category" ? "no match" : "not writable"
    return [`${labels[scope]}: ${why}`]
  })
}

export function ChatVisibilitySaveControls(props: { readonly controller: ReturnType<typeof createChatVisibilitySaveController> }) {
  const { theme } = useTheme()
  const status = createMemo((): Lines => {
    const current = props.controller.state()
    const outcome = current?.outcome
    const read = props.controller.read()
    const missing = unavailableScopes(read)
    switch (outcome?.status) {
      case "saving": return [`Saving to ${labels[outcome.scope]}…`, outcome.slow ? "Still saving…" : undefined]
      case "saved": return [`Saved to ${labels[outcome.scope]}.`, current?.refresh === "pending" ? "Refreshing settings…"
        : current?.refresh === "failed" ? "Settings not refreshed. Try Refresh settings."
        : props.controller.dirty() ? "Newer view changes are not saved." : missing.slice(0, 2).join("; ")]
      case "conflict": return [`${labels[outcome.scope]} changed. Your edits are kept.`, current?.refresh === "pending" ? "Refreshing settings…"
        : current?.refresh === "failed" ? "Refresh settings before saving again." : "Review your edits, then save again."]
      case "uncertain": return [`${labels[outcome.attempt.request.scope]} save not confirmed.`,
        outcome.reason === "unknown_outcome" ? "Retry to check the original request." : reasonText(outcome.reason)]
      case "unavailable":
        if (current?.refresh !== "ok") return [`${labels[outcome.scope]} was not saved.`, current?.refresh === "pending" ? "Refreshing settings…"
          : reasonText(outcome.reason, outcome.machine)]
        break
      case undefined: break
      default: outcome satisfies never
    }
    if (current?.refresh === "pending" || read === undefined) return ["Checking where you can save…"]
    if (read.status === "unavailable") return ["Saving unavailable. View changes still work.", reasonText(read.reason)]
    if (current?.refresh === "failed") return ["Settings not refreshed. Try Refresh settings."]
    const reasons = missing.join("; ")
    if (reasons.length > 54) return [missing.slice(0, 2).join("; "), missing.slice(2).join("; ")]
    return [props.controller.dirty() ? "View changes not yet saved." : "No changes to save.", reasons]
  })
  return (
    <box flexDirection="column" flexShrink={0} height={2}>
      <text fg={theme.text} wrapMode="none">{status()[0]}</text>
      <text fg={theme.textMuted} wrapMode="none">{status()[1] ?? ""}</text>
    </box>
  )
}
