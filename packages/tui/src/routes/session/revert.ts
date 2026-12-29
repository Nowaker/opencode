import type { Part, Session } from "@opencode-ai/sdk/v2"
import type { useSync } from "../../context/sync"
import type { useSDK } from "../../context/sdk"
import type { useToast } from "../../ui/toast"
import type { PromptInfo } from "../../component/prompt/history"
import { displaySlice, promptOffsetWidth } from "../../prompt/display"
import { freePlaceholder, stripPromptPartIDs } from "../../prompt/part"
import { errorMessage } from "../../util/error"
import { requireMessageCut } from "./compact-cut"
import { AutomaticInput } from "./automatic-input"
import { produce, unwrap } from "solid-js/store"

type Sync = ReturnType<typeof useSync>
type SDK = ReturnType<typeof useSDK>
type Toast = ReturnType<typeof useToast>
const pendingReverts = new WeakMap<Sync, Map<string, Promise<boolean>>>()

/** The two revert actions, the configured default first. */
export function revertChoices(filesByDefault: boolean) {
  const messages = {
    files: false,
    title: "Revert messages",
    description: "undo messages, keep file changes",
    value: "session.revert.messages",
  }
  const files = {
    files: true,
    title: "Revert messages and files",
    description: "undo messages and their file changes",
    value: "session.revert.files",
  }
  return filesByDefault ? [files, messages] : [messages, files]
}

/**
 * A message as a prompt the composer can take back: what the user wrote and the files. Automatic input stays out, as
 * the next submit would send it as if the user had typed it. A file sent without a placeholder in the text, as Portal
 * and API clients send one, gets one after it: the composer keeps an attachment only while its placeholder is there.
 * The place of one it has is looked up in the text, as a stored position is off once a pasted text was expanded.
 */
export function messagePrompt(parts: readonly Part[]) {
  let input = AutomaticInput.typedText(parts)
  const taken = new Set<number>()
  const files = parts.flatMap((part) => {
    if (part.type !== "file") return []
    const file = stripPromptPartIDs(part)
    const own = file.source?.text
    const at = own?.value ? placeOf(own, input, taken) : -1
    if (file.source && own && at !== -1) {
      taken.add(at)
      const start = promptOffsetWidth(input.slice(0, at))
      return [{ ...file, source: { ...file.source, text: { ...own, start, end: start + promptOffsetWidth(own.value) } } }]
    }
    const value = freePlaceholder(input, file.mime)
    if (input && !/\s$/.test(input)) input += " "
    const start = promptOffsetWidth(input)
    taken.add(input.length)
    input += `${value} `
    const text = { start, end: start + promptOffsetWidth(value), value }
    return [{ ...file, source: file.source ? { ...file.source, text } : { type: "file" as const, path: file.filename ?? "", text } }]
  })
  return { input, parts: files as PromptInfo["parts"] }
}

// Where a file's label stands in the text: at its stored position when it is there, else the next place after it that no
// other file has, as an expanded paste moves a label to the right, else the first such place.
function placeOf(label: { start: number; end: number; value: string }, text: string, taken: ReadonlySet<number>) {
  const stored = displaySlice(text, 0, label.start).length
  if (!taken.has(stored) && text.startsWith(label.value, stored)) return stored
  const next = (from: number) => {
    let at = text.indexOf(label.value, from)
    while (at !== -1 && (taken.has(at) || continues(label.value, text, at))) at = text.indexOf(label.value, at + 1)
    return at
  }
  const after = next(stored)
  return after === -1 ? next(0) : after
}

// Whether the mention found here is only the start of a longer one, as `@a.ts` is in `@a.tsx`.
function continues(value: string, text: string, at: number) {
  return value.startsWith("@") && /^(?:[\w/\\#-]|\.\w)/.test(text.slice(at + value.length, at + value.length + 2))
}

/** A message's prompt on one line, for a list. One that is only files goes by their names, which their labels hide. */
export function promptTitle(parts: readonly Part[]) {
  const prompt = messagePrompt(parts)
  const files = prompt.parts.flatMap((part) => (part.type === "file" ? [part] : []))
  const rest = files.reduce((text, file) => text.replace(file.source?.text.value ?? "", ""), prompt.input)
  if (rest.trim() || files.length === 0) return prompt.input.replace(/\n/g, " ")
  // The composer names a picture from the clipboard "clipboard", which says less than its label.
  return files
    .map((file) => (file.filename && file.filename !== "clipboard" ? file.filename : file.source?.text.value))
    .join(", ")
}

/** Whether a user message asks for something: a text its author typed, or a file. */
export function holdsPrompt(parts: readonly Part[]) {
  return parts.some((part) => part.type === "file" || (part.type === "text" && !part.synthetic && !part.ignored))
}

/**
 * Reverts a session to `messageID`. The transcript shows the revert at once, without waiting for the server,
 * whose `session.updated` then replaces it with the stored state; a failed request puts the old state back.
 */
export function revertSession(input: {
  sync: Sync
  sdk: SDK
  toast: Toast
  sessionID: string
  messageID: string
  files: boolean
  exact?: boolean
}) {
  const rollback = showRevert(input.sync, input.sessionID, { messageID: input.messageID })
  const request = () =>
    input.sdk.client.session.revert({
      sessionID: input.sessionID,
      messageID: input.messageID,
      files: input.files,
      ...(input.exact ? { exact: true } : {}),
    })
  return trackRevert(
    input.sync,
    input.sessionID,
    settle(
      input.exact ? requireMessageCut(input.sdk.client).then(request) : request(),
      rollback,
      input.toast,
      "Failed to revert",
    ),
  )
}

/** Restores every reverted message, showing it at once like `revertSession`. */
export function unrevertSession(input: { sync: Sync; sdk: SDK; toast: Toast; sessionID: string }) {
  const rollback = showRevert(input.sync, input.sessionID, undefined)
  return trackRevert(
    input.sync,
    input.sessionID,
    settle(input.sdk.client.session.unrevert({ sessionID: input.sessionID }), rollback, input.toast, "Failed to redo"),
  )
}

export async function applyRevertSession(input: { sync: Sync; sdk: SDK; toast: Toast; sessionID: string }) {
  const staged = pendingReverts.get(input.sync)?.get(input.sessionID)
  if (staged && !(await staged)) return false
  if (!input.sync.data.session.find((session) => session.id === input.sessionID)?.revert) return false
  if ((input.sync.data.session_status[input.sessionID]?.type ?? "idle") !== "idle") {
    input.toast.show({ variant: "error", message: "Cannot apply revert while the session is busy" })
    return false
  }
  return settle(
    input.sdk.client.session.applyRevert({ sessionID: input.sessionID }),
    () => {},
    input.toast,
    "Failed to apply revert",
  )
}

function trackRevert(sync: Sync, sessionID: string, request: Promise<boolean>) {
  const requests = pendingReverts.get(sync) ?? new Map<string, Promise<boolean>>()
  pendingReverts.set(sync, requests)
  const result = request.finally(() => {
    if (requests.get(sessionID) === result) requests.delete(sessionID)
    if (requests.size === 0) pendingReverts.delete(sync)
  })
  requests.set(sessionID, result)
  return result
}

function showRevert(sync: Sync, sessionID: string, revert: Session["revert"]) {
  const find = () => sync.data.session.findIndex((session) => session.id === sessionID)
  const index = find()
  if (index === -1) return () => {}
  // Stores merge an object set over another and keep the raw object, so both sides are copies, set by assignment.
  const current = sync.data.session[index].revert
  const previous = current && structuredClone(unwrap(current))
  // What was stored since the undo stays outside a further one, unless that takes such a message back itself.
  const at = (revert && previous?.kept?.indexOf(revert.messageID)) ?? -1
  const next =
    previous && at >= 0
      ? { ...previous, kept: previous.kept?.slice(0, at) }
      : revert && { ...revert, kept: previous?.kept }
  const shown = next?.messageID
  const assign = (at: number, value: Session["revert"]) =>
    sync.set(
      "session",
      at,
      produce((draft) => {
        draft.revert = value && { ...value }
      }),
    )
  assign(index, next)
  return () => {
    const at = find()
    if (at === -1 || sync.data.session[at].revert?.messageID !== shown) return
    assign(at, previous)
  }
}

async function settle(
  request: Promise<{ error?: unknown }>,
  rollback: () => void,
  toast: Toast,
  fallback: string,
) {
  const failure = await request.then(
    (result) => result.error,
    (error: unknown) => error ?? fallback,
  )
  if (failure === undefined) return true
  rollback()
  toast.show({ variant: "error", message: failureMessage(failure, fallback) })
  return false
}

function failureMessage(failure: unknown, fallback: string) {
  if (failure && typeof failure === "object" && "message" in failure && typeof failure.message === "string")
    return failure.message
  if (failure instanceof Error) return errorMessage(failure)
  return fallback
}
