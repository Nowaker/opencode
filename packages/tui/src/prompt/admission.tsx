import { createStore, produce, unwrap } from "solid-js/store"
import { onCleanup } from "solid-js"
import { createSimpleContext } from "../context/helper"
import { useSDK } from "../context/sdk"
import { useEvent } from "../context/event"
import { useSync } from "../context/sync"
import type { Message, Part } from "@opencode-ai/sdk/v2"
import { errorMessage } from "../util/error"
import type { PromptInfo } from "./history"
import type { SessionArchive } from "@opencode-ai/schema/session-archive"
import { archiveError } from "./archive"
import { executionHomeDivergence, type ExecutionHomeDivergence } from "./execution-home"
import type { TuiComposerAdmissionRequest } from "@opencode-ai/plugin/tui"

/*
 * A submitted prompt is held here, with the draft it came from, until the
 * server has stored it. The composer clears at once, as before, but nothing is
 * lost if admission fails.
 *
 * Every submission carries a client-generated message ID, and its leading text
 * parts carry client-generated part IDs. The server upserts messages and parts
 * by ID, so sending the same submission twice stores it once. Admission is
 * acknowledged by the message's text part arriving over the event stream, or
 * by finding it with a lookup by ID; the prompt request itself only returns
 * when the whole turn ends. A lookup that finds it enters the stored message
 * into the transcript, in case its events were missed.
 *
 * When the request fails, the message is looked up by ID before anything else:
 *  - found with its text part: it was stored, so the error is not a send
 *    failure and the entry is dropped.
 *  - missing, after the server itself answered: definitely not stored. The
 *    entry becomes "rejected" and the composer takes the draft back.
 *  - missing after a transport or gateway error, or the lookup failed: the
 *    server may still store it. The entry becomes "unknown", is looked up
 *    again periodically, and can be resent; a resend looks it up first and
 *    reuses the same IDs, so it cannot create a second message.
 */

export type Admission<Body> = {
  messageID: string
  sessionID: string
  textPartID: string
  prompt: PromptInfo
  body: Body
  state: "sending" | "checking" | "unknown" | "rejected"
  slow: boolean
  error?: string
  archive?: SessionArchive.Details
  /** The engine refused it because sending here would make the session's history diverge from its execution home. */
  divergence?: ExecutionHomeDivergence
  /** Sent by a person's own gesture in this composer. It changes only what a refusal tells them, never admission. */
  typed?: boolean
  /**
   * Sent past the composer by `api.prompt.deliver`. Its sender looks the message up by ID and sends again with the
   * same IDs, so a delivery that is not known to be stored is dropped here rather than handed back to the composer.
   */
  delivery?: boolean
  /** What the admission guard claimed for this submission; released only when the entry is definitely not stored. */
  claim?: TuiComposerAdmissionRequest
  /** The message was found without its text part: rejected, but stored in part, so its claim is kept. */
  partial?: boolean
}

export type AdmissionSend =
  | { type: "ok" }
  | { type: "rejected"; message: string; archive?: SessionArchive.Details; divergence?: ExecutionHomeDivergence }
  | { type: "ambiguous"; message: string }

export type AdmissionLookup =
  | { type: "found"; partIDs: string[] }
  | { type: "missing" }
  | { type: "error"; message: string }

export type AdmissionIO<Body> = {
  send(body: Body): Promise<AdmissionSend>
  lookup(sessionID: string, messageID: string): Promise<AdmissionLookup>
  pollMs?: number
  pollLimit?: number
  slowMs?: number
}

export function createPromptAdmission<Body>(io: AdmissionIO<Body>) {
  const [store, setStore] = createStore({ entries: [] as Admission<Body>[] })
  const timers = new Set<ReturnType<typeof setTimeout>>()
  // Each send or ambiguous outcome starts a fresh lookup chain and retires the previous one.
  const chains = new Map<string, number>()

  const find = (messageID: string) => store.entries.find((entry) => entry.messageID === messageID)
  const update = (messageID: string, patch: Partial<Admission<Body>>) =>
    setStore("entries", (entry) => entry.messageID === messageID, patch)
  const remove = (messageID: string) => {
    chains.delete(messageID)
    setStore("entries", (entries) => entries.filter((entry) => entry.messageID !== messageID))
  }
  const later = (ms: number, fn: () => void) => {
    const timer = setTimeout(() => {
      timers.delete(timer)
      fn()
    }, ms)
    timers.add(timer)
  }

  async function attempt(messageID: string) {
    const entry = find(messageID)
    if (!entry) return
    update(messageID, { state: "sending", slow: false, error: undefined })
    later(io.slowMs ?? 400, () => {
      if (find(messageID)?.state === "sending") update(messageID, { slow: true })
    })
    watch(messageID, 0)
    const result = await io.send(entry.body)
    if (!find(messageID)) return
    if (result.type === "ok") return remove(messageID)
    // Both refusals are the server's final answer, so the message is not looked up. A delivery's sender finds it
    // missing by ID and reports it.
    if (result.type === "rejected" && (result.archive || result.divergence)) {
      if (entry.delivery) return remove(messageID)
      return update(messageID, {
        state: "rejected", error: result.message, archive: result.archive, divergence: result.divergence,
      })
    }
    await reconcile(messageID, result)
  }

  async function reconcile(messageID: string, cause: Exclude<AdmissionSend, { type: "ok" }>) {
    const entry = find(messageID)
    if (!entry) return
    update(messageID, { state: "checking", error: cause.message })
    const found = await io.lookup(entry.sessionID, messageID)
    if (!find(messageID)) return
    if (found.type === "found" && found.partIDs.includes(entry.textPartID)) return remove(messageID)
    if (entry.delivery) return remove(messageID)
    if (found.type === "found")
      return update(messageID, { state: "rejected", error: `${cause.message} (only partly saved)`, partial: true })
    if (found.type === "missing" && cause.type === "rejected") return update(messageID, { state: "rejected" })
    update(messageID, { state: "unknown" })
    watch(messageID, 0)
  }

  // Looks a pending submission up by ID now and then. While it is sending this
  // covers a missed event; once it is unknown, the server can still store it
  // for as long as its database write keeps retrying.
  function watch(messageID: string, count: number, chain = (chains.get(messageID) ?? 0) + 1) {
    chains.set(messageID, chain)
    if (count >= (io.pollLimit ?? 24)) return
    later(io.pollMs ?? 5000, async () => {
      const current = () => chains.get(messageID) === chain && find(messageID)
      const entry = current()
      if (!entry || (entry.state !== "unknown" && entry.state !== "sending")) return
      const found = await io.lookup(entry.sessionID, messageID)
      if (!current()) return
      if (found.type === "found" && found.partIDs.includes(entry.textPartID)) return remove(messageID)
      watch(messageID, count + 1, chain)
    })
  }

  onCleanup(() => timers.forEach((timer) => clearTimeout(timer)))

  return {
    entries(sessionID?: string) {
      if (!sessionID) return store.entries
      return store.entries.filter((entry) => entry.sessionID === sessionID)
    },
    submit(entry: Pick<Admission<Body>, "messageID" | "sessionID" | "textPartID" | "prompt" | "body" | "delivery" | "claim" | "typed">) {
      if (find(entry.messageID)) return
      setStore(
        produce((draft) => {
          draft.entries.push({ ...entry, state: "sending", slow: false })
        }),
      )
      void attempt(entry.messageID)
    },
    /** The server published the message's text part: it is stored. */
    acknowledge(messageID: string, partID: string) {
      if (find(messageID)?.textPartID === partID) remove(messageID)
    },
    /** Look the submission up by ID, and send it again with the same IDs only if it is not there. */
    async resend(messageID: string) {
      const entry = find(messageID)
      if (entry?.state !== "unknown") return
      update(messageID, { state: "checking" })
      const found = await io.lookup(entry.sessionID, messageID)
      if (!find(messageID)) return
      if (found.type === "found" && found.partIDs.includes(entry.textPartID)) return remove(messageID)
      if (found.type === "error") return update(messageID, { state: "unknown", error: found.message })
      await attempt(messageID)
    },
    /** Stop tracking a submission and hand its draft back. */
    release(messageID: string) {
      const entry = find(messageID)
      if (!entry) return
      const prompt = structuredClone(unwrap(entry.prompt))
      remove(messageID)
      return prompt
    },
  }
}

export const { use: usePromptAdmission, provider: PromptAdmissionProvider } = createSimpleContext({
  name: "PromptAdmission",
  init: () => {
    const sdk = useSDK()
    const event = useEvent()
    const sync = useSync()
    type Body = Parameters<typeof sdk.client.session.prompt>[0]
    const composerTextPart = (sessionID: string, messageID: string) =>
      admission.entries(sessionID).find((entry) => !entry.delivery && entry.messageID === messageID)?.textPartID

    async function lookup(sessionID: string, messageID: string): Promise<AdmissionLookup> {
      const result = await sdk.client.session
        .message({ sessionID, messageID })
        .catch((error: unknown) => ({ thrown: error }))
      if ("thrown" in result) return { type: "error", message: errorMessage(result.thrown) }
      if (result.data) {
        adopt(sessionID, messageID, result.data)
        return { type: "found", partIDs: result.data.parts.map((part) => part.id) }
      }
      if (result.response?.status === 404) return { type: "missing" }
      return { type: "error", message: errorMessage(result.error) }
    }

    // A submission found stored enters the transcript as the server stored it, so a missed event leaves no gap
    // between its preview and its row. Only the exact message, with the text part it was sent with, is taken.
    function adopt(sessionID: string, messageID: string, message: { info: Message; parts: Part[] }) {
      const textPartID = composerTextPart(sessionID, messageID)
      if (message.info.role !== "user" || message.info.sessionID !== sessionID || message.info.id !== messageID) return
      if (!message.parts.some((part) => part.id === textPartID && part.type === "text" && !part.synthetic)) return
      sync.session.adopt(message)
    }

    const admission = createPromptAdmission<Body>({
      async send(body) {
        const result = await sdk.client.session.prompt(body).catch((error: unknown) => ({ thrown: error }))
        if ("thrown" in result) return { type: "ambiguous", message: errorMessage(result.thrown) }
        if (!result.error) {
          // The request returns only when the turn ends. A stream that missed the prompt's own events never drew
          // it, so it is read back once; a failed read changes nothing, since the prompt was received.
          const messageID = body.messageID
          const textPartID = messageID ? composerTextPart(body.sessionID, messageID) : undefined
          if (!messageID || !textPartID) return { type: "ok" }
          const drawn =
            sync.data.message[body.sessionID]?.some((message) => message.id === messageID) &&
            (sync.data.part[messageID] ?? []).some((part) => part.id === textPartID)
          if (!drawn) await lookup(body.sessionID, messageID)
          return { type: "ok" }
        }
        const message = errorMessage(result.error)
        const archive = archiveError(result.error)
        if (archive) return { type: "rejected", message, archive }
        const divergence = executionHomeDivergence(result.error)
        if (divergence) return { type: "rejected", message, divergence }
        // A gateway error or a missing response says nothing about whether the
        // server stored the prompt; any other status is the server's own answer.
        const status = result.response?.status
        if (!status || status === 502 || status === 503 || status === 504) return { type: "ambiguous", message }
        return { type: "rejected", message }
      },
      lookup,
    })
    onCleanup(
      event.on("message.part.updated", (evt) => {
        const part = evt.properties.part
        // A late subscription may have missed message.updated before seeing its part. Keep the preview
        // tracked so the existing exact lookup can supply the missing persisted row.
        if (
          composerTextPart(part.sessionID, part.messageID) === part.id &&
          !sync.data.message[part.sessionID]?.some((message) => message.id === part.messageID)
        ) return
        admission.acknowledge(part.messageID, part.id)
      }),
    )
    return admission
  },
})
