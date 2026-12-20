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
type Attempt = { readonly request: ChatVisibilitySave; readonly snapshot: Snapshot }
type Outcome =
  | { readonly status: "saving" | "conflict"; readonly scope: ChatVisibilityScope }
  | { readonly status: "unavailable"; readonly scope: ChatVisibilityScope; readonly reason: string }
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
    const result: ChatVisibilitySaveResult = await saveChatVisibilitySettings(request).catch(() => ({
      status: "uncertain",
      requestId: request.requestId,
      reason: "process_error",
    }))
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
        // Failure to start a retry does not settle the first attempt.
        update(id, { outcome: retrying
          ? { status: "uncertain", attempt, reason: result.reason }
          : { status: "unavailable", scope, reason: result.reason } })
        return
      case "uncertain":
        update(id, { outcome: { status: "uncertain", attempt, reason: result.reason } })
        return
      default:
        result satisfies never
    }
  }

  function actions(): readonly Action[] {
    const read = options.read()
    const current = state()
    const outcome = current?.outcome
    const id = options.sessionId()
    if (outcome?.status === "saving" || current?.refresh === "pending") return []

    const refreshAction: Action = {
      id: "chat-visibility-refresh",
      label: "Refresh settings",
      async run() {
        if (options.sessionId() !== id || state() !== current) return
        await refresh(id, outcome)
      },
    }
    if (outcome?.status === "uncertain") {
      const scope = outcome.attempt.request.scope
      if (read?.status !== "ok" || "reason" in read.scopes[scope]) return [refreshAction]
      return [{
        id: `chat-visibility-save-${scope}`,
        label: `Retry ${labels[scope]} save`,
        async run() {
          const latest = options.read()
          if (options.sessionId() !== id || state() !== current || latest?.status !== "ok" || "reason" in latest.scopes[scope]) return
          await send(outcome.attempt, true)
        },
      }]
    }
    if (read === undefined) return []
    if (read.status === "unavailable" || current?.refresh === "failed" ||
        (outcome?.status === "unavailable" && current?.refresh !== "ok")) return [refreshAction]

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
          await send({ request, snapshot }, false)
        },
      }]
    })
  }

  return { state, actions, read: options.read, dirty }
}

function reasonText(reason: string) {
  switch (reason) {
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
      case "saving": return [`Saving to ${labels[outcome.scope]}…`]
      case "saved": return [`Saved to ${labels[outcome.scope]}.`, current?.refresh === "pending" ? "Refreshing settings…"
        : current?.refresh === "failed" ? "Settings not refreshed. Try Refresh settings."
        : props.controller.dirty() ? "Newer view changes are not saved." : missing.slice(0, 2).join("; ")]
      case "conflict": return [`${labels[outcome.scope]} changed. Your edits are kept.`, current?.refresh === "pending" ? "Refreshing settings…"
        : current?.refresh === "failed" ? "Refresh settings before saving again." : "Review your edits, then save again."]
      case "uncertain": return [`${labels[outcome.attempt.request.scope]} save not confirmed.`, current?.refresh === "pending" ? "Refreshing settings…"
        : reasonText(outcome.reason)]
      case "unavailable":
        if (current?.refresh !== "ok") return [`${labels[outcome.scope]} was not saved.`, current?.refresh === "pending" ? "Refreshing settings…"
          : reasonText(outcome.reason)]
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
