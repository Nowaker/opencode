import type { Part, Session } from "@opencode-ai/sdk/v2"
import { splitVibetermHead } from "@opencode-ai/core/util/vibeterm-head"
import type { useSync } from "../../context/sync"
import type { useSDK } from "../../context/sdk"
import type { useToast } from "../../ui/toast"
import type { PromptInfo } from "../../component/prompt/history"
import { promptOffsetWidth } from "../../prompt/display"
import { freePlaceholder, placePart, stripPromptPartIDs } from "../../prompt/part"
import { errorMessage } from "../../util/error"
import { requireMessageCut } from "./compact-cut"
import { readPartProvenance } from "../../util/vibeterm-provenance"
import { deliveredBody } from "./prompt-delivery"
import type { RevertLifetime } from "./revert-queue"
import { produce, unwrap } from "solid-js/store"

type Sync = ReturnType<typeof useSync>
type SDK = ReturnType<typeof useSDK>
type Toast = ReturnType<typeof useToast>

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
 * A message as a prompt the composer can take back: what the user wrote, the files and the mentioned agents. Automatic
 * input stays out, as the next submit would send it as if the user had typed it, and so does the block that says who sent
 * a delivery: what goes out next is the user's own prompt. A file or agent sent without a label in the text, as Portal
 * and API clients send one, gets one after it: the composer keeps either only while its label is there. The place of one
 * it has is looked up in the text, as a stored position is off once a pasted text was expanded.
 */
export function messagePrompt(parts: readonly Part[]) {
  let input = sentText(parts)
  const taken = new Set<number>()
  const append = (value: string) => {
    if (input && !/\s$/.test(input)) input += " "
    const start = promptOffsetWidth(input)
    taken.add(input.length)
    input += `${value} `
    return { start, end: start + promptOffsetWidth(value), value }
  }
  const labelled = parts.flatMap((part): PromptInfo["parts"] => {
    if (part.type === "agent") {
      const agent = stripPromptPartIDs(part)
      const source = agent.source ?? { value: `@${agent.name}`, start: 0, end: 0 }
      return [placePart({ ...agent, source }, input, taken) ?? { ...agent, source: append(source.value) }]
    }
    if (part.type !== "file") return []
    const file = stripPromptPartIDs(part)
    const placed = placePart(file, input, taken)
    if (placed) return [placed]
    const text = append(freePlaceholder(input, file.mime))
    return [{ ...file, source: file.source ? { ...file.source, text } : { type: "file", path: file.filename ?? "", text } }]
  })
  return { input, parts: labelled }
}

function sentText(parts: readonly Part[]) {
  const texts = parts.flatMap((part) => {
    if (part.type !== "text" || part.synthetic) return []
    // Without a record that fits it, a block is a text someone pasted.
    const split = readPartProvenance(part) && splitVibetermHead(part.text)
    return [{ delivered: !!split, text: split ? (deliveredBody(part.text, split) ?? split.body) : part.text }]
  })
  return texts.reduce((all, item, index) => {
    const apart = index > 0 && (item.delivered || texts[index - 1].delivered)
    return all + (apart ? "\n\n" : "") + item.text
  }, "")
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
 * The result says whether the request went through. `confirmed` is called only when the session the server answered with
 * has the message reverted, as it can also answer with one it changed nothing in.
 */
export function revertSession(input: {
  sync: Sync
  sdk: SDK
  toast: Toast
  sessionID: string
  messageID: string
  files: boolean
  exact?: boolean
  confirmed?: () => void
  lifetime?: RevertLifetime
}) {
  const kept = input.sync.data.session.find((session) => session.id === input.sessionID)?.revert?.kept
  const wasKept = kept?.includes(input.messageID)
  const reverted = (revert: Session["revert"]) =>
    revert?.messageID === input.messageID || (wasKept && revert && !revert.kept?.includes(input.messageID))
  const update = showRevert(input.sync, input.sessionID, { messageID: input.messageID })
  const request = async () => {
    if (input.exact) {
      const check = requireMessageCut(input.sdk.client)
      await (input.lifetime?.wait(check) ?? check)
    }
    const pending = input.sdk.client.session.revert({
      sessionID: input.sessionID,
      messageID: input.messageID,
      files: input.files,
      ...(input.exact ? { exact: true } : {}),
    })
    const result = await (input.lifetime?.wait(pending) ?? pending)
    if (result.data?.id && result.data.id !== input.sessionID) return { error: "The undo response named another session." }
    if (result.data && !result.error && update(result.data) && reverted(result.data.revert)) {
      input.confirmed?.()
    }
    return result
  }
  return settle(
    request(),
    update,
    input.toast,
    "Failed to revert",
    input.lifetime,
  )
}

/**
 * Restores every reverted message, showing it at once like `revertSession`. `confirmed` is not called when the server
 * answers with a session that is still reverted, as it does when it could not put the files back.
 */
export function unrevertSession(input: {
  sync: Sync
  sdk: SDK
  toast: Toast
  sessionID: string
  confirmed?: () => void
  lifetime?: RevertLifetime
}) {
  const update = showRevert(input.sync, input.sessionID, undefined)
  const request = async () => {
    const pending = input.sdk.client.session.unrevert({ sessionID: input.sessionID })
    const result = await (input.lifetime?.wait(pending) ?? pending)
    if (result.data?.id && result.data.id !== input.sessionID) return { error: "The redo response named another session." }
    if (result.data && !result.error && update(result.data) && !result.data.revert) {
      input.confirmed?.()
    }
    return result
  }
  return settle(request(), update, input.toast, "Failed to redo", input.lifetime)
}

/**
 * Makes the pending revert permanent. The transcript follows only the server's events. `confirmed` is called before the
 * result is known, and only when the server answered that nothing in this session is reverted any more.
 */
export async function applyRevertSession(input: {
  sync: Sync
  sdk: SDK
  toast: Toast
  sessionID: string
  confirmed: () => void
  lifetime?: RevertLifetime
}) {
  if (!input.sync.data.session.find((session) => session.id === input.sessionID)?.revert) return false
  if ((input.sync.data.session_status[input.sessionID]?.type ?? "idle") !== "idle") {
    input.toast.show({ variant: "error", message: "Cannot apply revert while the session is busy" })
    return false
  }
  const request = async () => {
    const pending = input.sdk.client.session.applyRevert({ sessionID: input.sessionID })
    const result = await (input.lifetime?.wait(pending) ?? pending)
    if (result.data?.id === input.sessionID && !result.data.revert) input.confirmed()
    return result
  }
  return settle(
    request(),
    () => {},
    input.toast,
    "Failed to apply revert",
    input.lifetime,
  )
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
  const updated = sync.data.session[index].time.updated
  const assign = (at: number, value: Session["revert"]) =>
    sync.set(
      "session",
      at,
      produce((draft) => {
        draft.revert = value && { ...value }
      }),
    )
  assign(index, next)
  const shown = sync.data.session[index].revert
  const shownState = JSON.stringify(shown)
  return (confirmed?: Session) => {
    if (confirmed && confirmed.id !== sessionID) return false
    const at = find()
    if (at === -1) return false
    const current = sync.data.session[at]
    if (current.revert !== shown || current.time.updated !== updated || JSON.stringify(current.revert) !== shownState) {
      const live = unwrap(current.revert)
      if (!confirmed) return false
      if (Bun.deepEquals(live, confirmed.revert)) return true
      if (confirmed.time.updated <= current.time.updated || !Bun.deepEquals(live, previous)) return false
    }
    assign(at, confirmed ? confirmed.revert : previous)
    return true
  }
}

async function settle(
  request: Promise<{ error?: unknown }>,
  rollback: () => void,
  toast: Toast,
  fallback: string,
  lifetime?: RevertLifetime,
) {
  const failure = await request.then(
    (result) => result.error,
    (error: unknown) => {
      if (lifetime && !lifetime.active()) throw error
      return error ?? fallback
    },
  )
  if (failure === undefined) return true
  rollback()
  toast.show({ variant: "error", message: failureMessage(failure, fallback) })
  return false
}

function failureMessage(failure: unknown, fallback: string) {
  if (typeof failure === "string") return failure
  if (failure && typeof failure === "object" && "message" in failure && typeof failure.message === "string")
    return failure.message
  if (failure instanceof Error) return errorMessage(failure)
  return fallback
}
