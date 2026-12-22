import { createStore, produce, unwrap } from "solid-js/store"
import { createComputed, onCleanup, untrack } from "solid-js"
import { createSimpleContext } from "../context/helper"
import { useSDK } from "../context/sdk"
import { useRenderer } from "@opentui/solid"
import { createHumanSubmission, paneCoverage, type SubmitKey } from "./human-submission"
import { useEvent } from "../context/event"
import { isPromptText, useSync } from "../context/sync"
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
 * visible when sync has both the message and its exact text part, whether from
 * events, history, or a read by ID. A successful POST (which may wait for the
 * whole turn) confirms admission even if the row is still missing. In that
 * case only the read is retried; the accepted prompt is not resendable.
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
  time: { created: number }
  prompt: PromptInfo
  body: Body
  state: "sending" | "checking" | "unknown" | "confirmed" | "readback-exhausted" | "rejected"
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
  | { type: "visible" | "paged-out" | "stored" }
  | { type: "missing" }
  | { type: "superseded" }
  | { type: "error"; message: string }

export type AdmissionIO<Body> = {
  /** `key` comes with a submission's first send only; a later send of the same prompt was not that key. */
  send(body: Body, key?: SubmitKey): Promise<AdmissionSend>
  lookup(sessionID: string, messageID: string, entry: Admission<Body>): Promise<AdmissionLookup>
  pollMs?: number
  pollLimit?: number
  slowMs?: number
}

export function createPromptAdmission<Body>(io: AdmissionIO<Body>) {
  const [store, setStore] = createStore({ entries: [] as Admission<Body>[] })
  const timers = new Set<ReturnType<typeof setTimeout>>()
  // Each send or ambiguous outcome starts a fresh lookup chain and retires the previous one.
  const chains = new Map<string, number>()
  const reads = new Map<Admission<Body>, Promise<AdmissionLookup>>()
  let generation = 0
  let disposed = false

  const find = (messageID: string) => store.entries.find((entry) => entry.messageID === messageID)
  const update = (messageID: string, patch: Partial<Admission<Body>>) =>
    setStore("entries", (entry) => entry.messageID === messageID, patch)
  const remove = (messageID: string) => {
    chains.delete(messageID)
    setStore("entries", (entries) => entries.filter((entry) => entry.messageID !== messageID))
  }
  const later = (ms: number, fn: () => void) => {
    if (disposed) return
    const timer = setTimeout(() => {
      timers.delete(timer)
      fn()
    }, ms)
    timers.add(timer)
  }

  function lookup(entry: Admission<Body>) {
    const current = reads.get(entry)
    if (current) return current
    const pending = io.lookup(entry.sessionID, entry.messageID, entry).finally(() => {
      reads.delete(entry)
    })
    reads.set(entry, pending)
    return pending
  }

  async function attempt(messageID: string, key?: SubmitKey) {
    const entry = find(messageID)
    if (!entry) return
    update(messageID, { state: "sending", slow: false, error: undefined })
    later(io.slowMs ?? 400, () => {
      if (find(messageID)?.state === "sending") update(messageID, { slow: true })
    })
    watch(messageID, 0)
    const result = await io.send(entry.body, key)
    // A readback while the request was open may already have proven it stored; its late answer then changes nothing.
    if (find(messageID) !== entry || entry.state !== "sending") return
    if (result.type === "ok") {
      if (entry.delivery) return remove(messageID)
      return confirm(messageID)
    }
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
    const found = await lookup(entry)
    if (find(messageID) !== entry) return
    if (settled(entry, found)) return remove(messageID)
    if (found.type === "stored") return confirm(messageID, false)
    if (entry.delivery) return remove(messageID)
    if (found.type === "found")
      return update(messageID, { state: "rejected", error: `${cause.message} (only partly saved)`, partial: true })
    if (found.type === "missing" && cause.type === "rejected") return update(messageID, { state: "rejected" })
    update(messageID, { state: "unknown" })
    watch(messageID, 0)
  }

  function settled(entry: Admission<Body>, found: AdmissionLookup) {
    return found.type === "visible" || found.type === "paged-out" || found.type === "superseded" ||
      (found.type === "found" && found.partIDs.includes(entry.textPartID))
  }

  function startChain(messageID: string) {
    const chain = ++generation
    chains.set(messageID, chain)
    return chain
  }

  function watch(messageID: string, count: number, chain = startChain(messageID)) {
    if (count >= (io.pollLimit ?? 24)) {
      chains.delete(messageID)
      if (find(messageID)?.state === "confirmed") update(messageID, { state: "readback-exhausted" })
      return
    }
    later(io.pollMs ?? 5000, () => void readback(messageID, count, chain))
  }

  function confirm(messageID: string, readNow = true) {
    update(messageID, { state: "confirmed", slow: false, error: undefined })
    if (readNow) return readback(messageID, 0, startChain(messageID))
    watch(messageID, 0)
  }

  async function readback(messageID: string, count: number, chain: number): Promise<void> {
    const entry = find(messageID)
    if (chains.get(messageID) !== chain || !entry) return
    if (entry.state !== "sending" && entry.state !== "unknown" && entry.state !== "confirmed") return
    const found = await lookup(entry)
    if (chains.get(messageID) !== chain || find(messageID) !== entry) return
    if (settled(entry, found)) return remove(messageID)
    if (found.type === "stored" && entry.state !== "confirmed") return confirm(messageID, false)
    watch(messageID, count + 1, chain)
  }

  onCleanup(() => {
    disposed = true
    chains.clear()
    timers.forEach((timer) => clearTimeout(timer))
  })

  return {
    entries(sessionID?: string) {
      if (!sessionID) return store.entries
      return store.entries.filter((entry) => entry.sessionID === sessionID)
    },
    submit(
      entry: Pick<Admission<Body>, "messageID" | "sessionID" | "textPartID" | "prompt" | "body" | "delivery" | "claim" | "typed">,
      key?: SubmitKey,
    ) {
      if (find(entry.messageID)) return
      setStore(
        produce((draft) => {
          draft.entries.push({ ...entry, time: { created: Date.now() }, state: "sending", slow: false })
        }),
      )
      void attempt(entry.messageID, key)
    },
    /** The server published the message's text part: it is stored. */
    acknowledge(messageID: string, partID: string) {
      if (find(messageID)?.textPartID === partID) remove(messageID)
    },
    retireSession(sessionID: string) {
      for (const entry of store.entries) if (entry.sessionID === sessionID) chains.delete(entry.messageID)
      setStore("entries", (entries) => entries.filter((entry) => entry.sessionID !== sessionID))
    },
    /** Look the submission up by ID, and send it again with the same IDs only if it is not there. */
    async resend(messageID: string) {
      const entry = find(messageID)
      if (entry?.state !== "unknown") return
      update(messageID, { state: "checking" })
      const found = await lookup(entry)
      if (find(messageID) !== entry) return
      if (settled(entry, found)) return remove(messageID)
      if (found.type === "stored") return confirm(messageID, false)
      if (found.type === "error") return update(messageID, { state: "unknown", error: found.message })
      await attempt(messageID)
    },
    /** Stop tracking a submission and hand its draft back. */
    release(messageID: string) {
      const entry = find(messageID)
      if (entry?.state !== "unknown" && entry?.state !== "rejected") return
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
    const renderer = useRenderer()
    const humanSubmission = createHumanSubmission(
      renderer,
      sdk.humanSubmissionFetch && paneCoverage(renderer.stdin),
    )
    onCleanup(humanSubmission.dispose)
    let mounted = true
    onCleanup(() => {
      mounted = false
    })

    const admission = createPromptAdmission<Body>({
      async send(body, key) {
        // Only an unpause records who made it, so any other prompt goes out without asking tmux.
        const human =
          !!key && !!sync.data.session_status[body.sessionID]?.paused && (await humanSubmission.prove(key))
        const options =
          human && body.messageID
            ? { fetch: sdk.humanSubmissionFetch?.({ sessionID: body.sessionID, messageID: body.messageID }) }
            : undefined
        const result = await sdk.client.session.prompt(body, options).catch((error: unknown) => ({ thrown: error }))
        if ("thrown" in result) return { type: "ambiguous", message: errorMessage(result.thrown) }
        if (!result.error) return { type: "ok" }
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
      async lookup(sessionID, messageID, entry): Promise<AdmissionLookup> {
        if (!entry.delivery) return sync.session.readPrompt(entry, () => mounted && admission.entries().includes(entry))
        const result = await sdk.client.session
          .message({ sessionID, messageID })
          .catch((error: unknown) => ({ thrown: error }))
        if ("thrown" in result) return { type: "error", message: errorMessage(result.thrown) }
        if (result.data) return { type: "found", partIDs: result.data.parts.map((part) => part.id) }
        if (result.response?.status === 404) return { type: "missing" }
        return { type: "error", message: errorMessage(result.error) }
      },
    })
    createComputed(() => {
      const stored = admission.entries().filter((entry) =>
        !entry.delivery &&
        sync.data.message[entry.sessionID]?.some((message) => message.id === entry.messageID && message.role === "user") &&
        sync.data.part[entry.messageID]?.some((part) => isPromptText(part, entry.textPartID)),
      )
      untrack(() => stored.forEach((entry) => admission.acknowledge(entry.messageID, entry.textPartID)))
    })
    onCleanup(
      event.on("message.part.updated", (evt) => {
        const part = evt.properties.part
        const entry = admission.entries(part.sessionID).find((item) => item.messageID === part.messageID)
        if (entry?.delivery) admission.acknowledge(part.messageID, part.id)
      }),
    )
    onCleanup(event.on("message.removed", ({ properties }) => {
      const entry = admission.entries(properties.sessionID).find((item) => !item.delivery && item.messageID === properties.messageID)
      if (entry) admission.acknowledge(entry.messageID, entry.textPartID)
    }))
    onCleanup(event.on("message.part.removed", ({ properties }) => {
      const entry = admission.entries(properties.sessionID).find((item) => !item.delivery && item.messageID === properties.messageID)
      if (entry) admission.acknowledge(entry.messageID, properties.partID)
    }))
    onCleanup(event.on("session.deleted", ({ properties }) => admission.retireSession(properties.info.id)))
    return { ...admission, submitKey: humanSubmission.key, watchSubmitKeys: humanSubmission.watch }
  },
})
