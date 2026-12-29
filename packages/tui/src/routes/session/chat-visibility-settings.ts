import { spawn } from "node:child_process"
import path from "node:path"

export const chatVisibilityScopes = ["session", "project", "category", "global"] as const
export type ChatVisibilityScope = (typeof chatVisibilityScopes)[number]

const booleanFields = [
  "prompts",
  "forwarded_prompts",
  "machine_prompts",
  "question_answers",
  "answers",
  "notes",
  "questions",
  "errors",
  "notices",
  "todos",
  "subagents",
  "file_actions",
  "tools",
  "tool_outputs",
  "compaction",
  "footers",
  "tools.other",
  "file_actions.other",
  "file_actions.only.edits",
  "file_actions.only.reads",
  "file_actions.only.searches",
] as const
type BooleanField = (typeof booleanFields)[number] | `tools.only.${string}`
type FieldValues = { thinking: "stream" | "header" | "compact"; tools_mode: "all" | "important" | "compact" } & Record<
  BooleanField,
  boolean
>
export type ChatVisibilityField = keyof FieldValues
type Leaves = {
  readonly [K in ChatVisibilityField]?: { readonly value: FieldValues[K] | null; readonly revision: number }
}
type Fields = {
  readonly [K in ChatVisibilityField]?: { readonly value: FieldValues[K]; readonly source: ChatVisibilityScope }
}
type Scope = { readonly label: string; readonly token: string; readonly leaves: Leaves } | { readonly reason: string }
export type ChatVisibilitySave = {
  readonly sessionId: string
  readonly scope: ChatVisibilityScope
  readonly token: string
  readonly requestId: string
  readonly changes: Leaves
}
type Unavailable = { readonly status: "unavailable"; readonly reason: string; readonly machine?: string }
export type ChatVisibilityReadResult =
  | {
      readonly status: "ok"
      readonly fields: Fields
      readonly scopes: Readonly<Record<ChatVisibilityScope, Scope>>
      /** How long Vibeterm itself takes for a save at most. */
      readonly saveLimitMs?: number
    }
  | Unavailable
export type ChatVisibilitySaveResult =
  | { readonly status: "saved"; readonly requestId: string }
  | { readonly status: "conflict"; readonly fields: readonly ChatVisibilityField[] }
  | Unavailable
  | { readonly status: "uncertain"; readonly reason: string; readonly requestId: string }

const sessionIdPattern = /^ses_[A-Za-z0-9_-]{1,128}$/u
const requestIdPattern = /^[A-Za-z0-9_-]{1,128}$/u
const booleanFieldSet = new Set<string>(booleanFields)
const scopeSet = new Set<string>(chatVisibilityScopes)
const outputLimit = 1024 * 1024
const timeoutMs = 2000
// A save can go to another machine over ssh, and Vibeterm ends it at its own limit, which it tells in the read. Waiting a
// little longer gets its answer instead of cutting it off. The default is for Tools that don't tell.
const saveLimitDefaultMs = 13_000
const saveGraceMs = 2_000

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function validField(field: unknown): field is ChatVisibilityField {
  if (typeof field !== "string") return false
  if (field === "thinking" || field === "tools_mode" || booleanFieldSet.has(field)) return true
  if (!field.startsWith("tools.only.")) return false
  const suffix = field.slice("tools.only.".length)
  return suffix.length > 0 && !/[\p{Cc}\p{Cs}]/u.test(suffix) && Buffer.byteLength(suffix) <= 256
}

function validValue(field: ChatVisibilityField, value: unknown) {
  if (field === "thinking") return value === "stream" || value === "header" || value === "compact"
  if (field === "tools_mode") return value === "all" || value === "important" || value === "compact"
  return typeof value === "boolean"
}

function validLeaves(value: unknown, minRevision: number): value is Leaves {
  return (
    object(value) &&
    Object.entries(value).every(
      ([field, leaf]) =>
        validField(field) &&
        object(leaf) &&
        Object.keys(leaf).length === 2 &&
        Object.hasOwn(leaf, "value") &&
        Object.hasOwn(leaf, "revision") &&
        (leaf.value === null || validValue(field, leaf.value)) &&
        typeof leaf.revision === "number" &&
        Number.isSafeInteger(leaf.revision) &&
        leaf.revision >= minRevision,
    )
  )
}

function validFields(value: unknown): value is Fields {
  return (
    object(value) &&
    Object.entries(value).every(
      ([field, leaf]) =>
        validField(field) &&
        object(leaf) &&
        validValue(field, leaf.value) &&
        typeof leaf.source === "string" &&
        scopeSet.has(leaf.source),
    )
  )
}

function validToken(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 4096
}

function parseScope(value: unknown): Scope | undefined {
  if (!object(value)) return
  if (typeof value.reason === "string" && value.reason && !("token" in value) && !("leaves" in value)) {
    return { reason: value.reason }
  }
  if (
    !("reason" in value) &&
    typeof value.label === "string" &&
    value.label &&
    validToken(value.token) &&
    validLeaves(value.leaves, 1)
  ) {
    return { label: value.label, token: value.token, leaves: value.leaves }
  }
}

function unavailable(reason: string, machine?: unknown): Unavailable {
  return { status: "unavailable", reason, ...(typeof machine === "string" && machine ? { machine } : {}) }
}

type Transport =
  | { readonly status: "response"; readonly value: unknown }
  | {
      readonly status: "not-started" | "failed"
      readonly reason: string
    }

function invoke(input: string, limitMs = timeoutMs): Promise<Transport> {
  if (Buffer.byteLength(input) > 128 * 1024)
    return Promise.resolve({ status: "not-started", reason: "invalid_request" })
  const override = process.env.VIBETERM_CHAT_VISIBILITY_COMMAND
  if (override !== undefined && (!path.isAbsolute(override) || override.includes("\0"))) {
    return Promise.resolve({ status: "not-started", reason: "invalid_command" })
  }
  return new Promise<Transport>((resolve) => {
    const env = Object.fromEntries(
      (
        "PATH HOME USERPROFILE SystemRoot TMPDIR TMP TEMP XDG_DATA_HOME XDG_CONFIG_HOME XDG_STATE_HOME XDG_RUNTIME_DIR " +
        "OPENCODE_DB OPENCODE_TOOLS_DATA_DIR OPENCODE_PLUGINS_DATA_DIR VIBETERM_HOST_SHARED_DIR VIBETERM_SETTINGS " +
        "VIBETERM_SHARED_SETTINGS VIBETERM_SYNCED_SETTINGS VIBETERM_FAILOVER_EPOCH VIBETERM_SYSTEMD VIBETERM_PROFILE_ID " +
        "VIBETERM_OPENCODE_ENGINE VIBETERM_OPENCODE_V1_DATABASE SSH_AUTH_SOCK"
      )
        .split(" ")
        .map((key) => [key, process.env[key]]),
    )
    const child = spawn(override ?? "vibeterm-chat-visibility", [], {
      env,
      stdio: ["pipe", "pipe", "ignore"],
      shell: false,
    })
    const output: Buffer[] = []
    let bytes = 0
    let started = false
    let failure: string | undefined
    const stop = (reason: string) => {
      failure ??= reason
      child.kill("SIGKILL")
      child.stdin.destroy()
      child.stdout.destroy()
    }
    const timer = setTimeout(() => stop("timeout"), limitMs)
    child.on("spawn", () => {
      started = true
    })
    child.on("error", () => {
      failure ??= started ? "process_error" : "command_unavailable"
    })
    child.stdin.on("error", () => {
      failure ??= "process_error"
    })
    child.stdout.on("error", () => stop("process_error"))
    child.stdout.on("data", (chunk: Buffer) => {
      bytes += chunk.length
      if (bytes > outputLimit) return stop("output_limit")
      output.push(chunk)
    })
    child.on("close", (code) => {
      clearTimeout(timer)
      if (!started) return resolve({ status: "not-started", reason: failure ?? "command_unavailable" })
      if (failure || code !== 0) return resolve({ status: "failed", reason: failure ?? "process_error" })
      try {
        const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(output)))
        resolve({ status: "response", value })
      } catch (error) {
        if (error instanceof SyntaxError || error instanceof TypeError) {
          return resolve({ status: "failed", reason: "invalid_response" })
        }
        return resolve({ status: "failed", reason: "process_error" })
      }
    })
    child.stdin.end(input)
  })
}

export async function readChatVisibilitySettings(sessionId: string): Promise<ChatVisibilityReadResult> {
  if (!sessionIdPattern.test(sessionId)) return unavailable("invalid_request")
  const result = await invoke(JSON.stringify({ version: 1, op: "read", sessionId }))
  if (result.status !== "response") return unavailable(result.reason)
  const reply = result.value
  if (!object(reply)) return unavailable("invalid_response")
  if (reply.version !== 1) return unavailable("unsupported_version")
  if (reply.status === "unavailable" && typeof reply.reason === "string" && reply.reason)
    return unavailable(reply.reason)
  if (reply.status !== "ok" || !validFields(reply.fields) || !object(reply.scopes))
    return unavailable("invalid_response")
  const session = parseScope(reply.scopes.session)
  const project = parseScope(reply.scopes.project)
  const category = parseScope(reply.scopes.category)
  const global = parseScope(reply.scopes.global)
  if (!session || !project || !category || !global) return unavailable("invalid_response")
  return {
    status: "ok",
    fields: reply.fields,
    scopes: { session, project, category, global },
    ...(typeof reply.saveLimitMs === "number" && reply.saveLimitMs > 0 ? { saveLimitMs: reply.saveLimitMs } : {}),
  }
}

// After an uncertain result, retry the same request without changing its ID or leaves.
export async function saveChatVisibilitySettings(
  request: ChatVisibilitySave,
  limitMs = saveLimitDefaultMs,
): Promise<ChatVisibilitySaveResult> {
  if (
    !sessionIdPattern.test(request.sessionId) ||
    !requestIdPattern.test(request.requestId) ||
    !scopeSet.has(request.scope) ||
    !validToken(request.token) ||
    !validLeaves(request.changes, 0)
  ) {
    return unavailable("invalid_request")
  }
  const fields = new Set(Object.keys(request.changes))
  if (fields.size < 1 || fields.size > 128) return unavailable("invalid_request")
  const requestId = request.requestId
  const result = await invoke(
    JSON.stringify({
      version: 1,
      op: "save",
      sessionId: request.sessionId,
      scope: request.scope,
      token: request.token,
      requestId,
      changes: request.changes,
    }),
    limitMs + saveGraceMs,
  )
  const uncertain = (reason: string): ChatVisibilitySaveResult => ({ status: "uncertain", reason, requestId })
  if (result.status === "not-started") return unavailable(result.reason)
  if (result.status !== "response") return uncertain(result.reason)
  const reply = result.value
  if (!object(reply)) return uncertain("invalid_response")
  if (reply.version !== 1) return uncertain("unsupported_version")
  if (reply.status === "saved" && reply.requestId === requestId) return { status: "saved", requestId }
  if (
    reply.status === "conflict" &&
    Array.isArray(reply.fields) &&
    reply.fields.length > 0 &&
    reply.fields.every((field): field is ChatVisibilityField => validField(field) && fields.has(field))
  ) {
    return { status: "conflict", fields: reply.fields }
  }
  if (reply.status === "unavailable" && typeof reply.reason === "string" && reply.reason)
    return reply.reason === "unknown_outcome" ? uncertain(reply.reason) : unavailable(reply.reason, reply.machine)
  return uncertain("invalid_response")
}
