import { createStore, produce, unwrap } from "solid-js/store"
import { createComputed, createSignal, onCleanup, untrack } from "solid-js"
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
import type { FilePartInput } from "@opencode-ai/sdk/v2"
import type { TuiComposerAdmissionRequest, TuiTurnErrorInput } from "@opencode-ai/plugin/tui"
import { isRecord } from "../util/record"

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
 *  - missing, after OpenCode itself answered: definitely not stored, since it
 *    answers once its handler is over. The entry becomes "rejected" and the
 *    composer takes the draft back.
 *  - anything else: the server may have stored it, or still will. That is a
 *    lookup that failed, one that misses after a transport or proxy error (a
 *    408 included, whatever its body), and one that finds the message without
 *    the text part, which a hook can have replaced. The entry becomes "unknown"
 *    and is looked up again periodically. It can be resent until the message is
 *    found (`stored`); a resend looks it up first and reuses the same IDs, so it
 *    cannot create a second message.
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
  /** The server's own answer, when it gave one. */
  answer?: ServerAnswer
  /** With "unknown": the message is in the session, only not with the text part it was sent with. */
  stored?: boolean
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
}

/** What OpenCode's server said when it turned something down, held the way a failed turn stores its error. */
export type ServerAnswer = {
  error: TuiTurnErrorInput["error"]
  /** Turned down on purpose, in words meant for the sender. Otherwise the server hit a fault it did not expect. */
  deliberate: boolean
  /** One of the refusals the server gives only before it stores anything, so no lookup is needed to know. */
  refused: boolean
}

export type SubmittedProfile = {
  agent?: string
  model?: { providerID: string; modelID: string; variant?: string }
  variant?: string
}

/** Something a person sent that the server did not store, kept so the chat still says why after the draft went back. */
export type Refusal = ServerAnswer & {
  messageID: string
  sessionID: string
  time: { created: number; refused: number }
  /** The route sent with the submission, not the current composer selection. */
  profile?: SubmittedProfile
  /** Where the draft went. */
  returned: "restored" | "merged" | "below" | "present"
}

/**
 * A command or shell run that ended in an error. Its answer can come minutes later, when the prompt it was sent from is
 * gone, so it waits here for the prompt of its session.
 */
export type FailedRun = {
  messageID: string
  sessionID: string
  created: number
  kind: "command" | "shell"
  profile?: SubmittedProfile
  typed: boolean
  parts: readonly FilePartInput[]
  draft: PromptInfo
  error: unknown
  /** What the server answered with; undefined when no answer came. */
  status: number | undefined
  /** Sends it again and takes the session out of the archive with it. */
  unarchive(): void
}

// Enough for every recent refusal of a long session, without a list that grows for as long as the TUI runs.
const REFUSALS_KEPT = 20

const MESSAGE_LIMIT = 4_000
const FIELD_LIMIT = 200

// How OpenCode's server says no to a prompt, command or shell run: by which name, and with which status. The status
// is part of it, since what stands between can answer with a body that looks alike.
const REFUSALS: Readonly<Record<string, number>> = {
  PromptAdmissionError: 400,
  InvalidRequestError: 400,
  SessionBusyError: 409,
  "execution-home-elsewhere": 409,
  "ambiguous-session-authority": 409,
}
const ANSWERS: Readonly<Record<string, number>> = {
  ...REFUSALS,
  BadRequest: 400,
  ConfigJsonError: 400,
  ConfigInvalidError: 400,
  ConfigFrontmatterError: 400,
  ConfigDirectoryTypoError: 400,
  ConfigRemoteAuthError: 400,
  NotFoundError: 404,
  ConflictError: 409,
  OwnerSealed: 409,
  ProtectedMessageHistoryError: 409,
  SessionArchivedError: 409,
  SessionTransferPendingError: 409,
  InternalServerError: 500,
  UnknownError: 500,
}
// All a kept answer holds beside its message: what finds the error in the log, and what it is about.
const FIELDS = ["ref", "code", "kind", "field", "resource"] as const

/** The answer in `error`, if OpenCode's server gave it. What a proxy answers says nothing about the prompt. */
export function serverAnswer(error: unknown, status: number | undefined): ServerAnswer | undefined {
  if (!isRecord(error)) return
  const data = isRecord(error.data) ? error.data : error
  const name = [isRecord(error.data) ? error.name : undefined, error._tag, executionHomeDivergence(error)?.code].find(
    (item) => typeof item === "string",
  )
  if (status === undefined || typeof name !== "string" || !Object.hasOwn(ANSWERS, name) || ANSWERS[name] !== status) return
  const fields = FIELDS.flatMap((key) => {
    const value = data[key]
    return typeof value === "string" ? [[key, cut(value, FIELD_LIMIT)]] : []
  })
  return {
    error: { name, data: { ...Object.fromEntries(fields), message: cut(errorMessage(error), MESSAGE_LIMIT) } },
    deliberate: status < 500,
    refused: Object.hasOwn(REFUSALS, name) && (name !== "PromptAdmissionError" || data.possiblyAccepted === false),
  }
}

function cut(text: string, limit: number) {
  return text.length > limit ? `${text.slice(0, limit)}… [cut at ${limit.toLocaleString("en-US")} characters]` : text
}

export type AdmissionSend =
  | { type: "ok" }
  | {
      type: "rejected"
      message: string
      answer: ServerAnswer
      archive?: SessionArchive.Details
      divergence?: ExecutionHomeDivergence
    }
  | { type: "ambiguous"; message: string }

export type AdmissionLookup =
  | { type: "found"; partIDs: string[] }
  | { type: "visible" | "paged-out" | "stored" }
  | { type: "missing" }
  | { type: "superseded" }
  | { type: "error"; message: string }

export type AdmissionIO<Body> = {
  hold?(sessionID: string): () => void
  /** `key` comes with a submission's first send only; a later send of the same prompt was not that key. */
  send(body: Body, key?: SubmitKey): Promise<AdmissionSend>
  lookup(sessionID: string, messageID: string, entry: Admission<Body>): Promise<AdmissionLookup>
  pollMs?: number
  pollLimit?: number
  slowMs?: number
}

export function createPromptAdmission<Body>(io: AdmissionIO<Body>) {
  const [store, setStore] = createStore({ entries: [] as Admission<Body>[], refusals: [] as Refusal[] })
  const [failedRuns, setFailedRuns] = createSignal<readonly FailedRun[]>([])
  const timers = new Set<ReturnType<typeof setTimeout>>()
  // Each send or ambiguous outcome starts a fresh lookup chain and retires the previous one.
  const chains = new Map<string, number>()
  const reads = new Map<Admission<Body>, Promise<AdmissionLookup>>()
  const holds = new Map<string, () => void>()
  const sends = new Map<string, Promise<AdmissionSend>>()
  let generation = 0
  let disposed = false

  const find = (messageID: string) => disposed ? undefined : store.entries.find((entry) => entry.messageID === messageID)
  const releaseHold = (messageID: string) => {
    const release = holds.get(messageID)
    holds.delete(messageID)
    release?.()
  }
  const update = (messageID: string, patch: Partial<Admission<Body>>) => {
    setStore("entries", (entry) => entry.messageID === messageID, patch)
    if (patch.state === "rejected") releaseHold(messageID)
  }
  const remove = (messageID: string) => {
    chains.delete(messageID)
    setStore("entries", (entries) => entries.filter((entry) => entry.messageID !== messageID))
    releaseHold(messageID)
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
    const sent = io.send(entry.body, key)
    sends.set(messageID, sent)
    const result = await sent.finally(() => sends.delete(messageID))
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
        state: "rejected", error: result.message, answer: result.answer, archive: result.archive, divergence: result.divergence,
      })
    }
    await reconcile(messageID, result)
  }

  async function reconcile(messageID: string, cause: Exclude<AdmissionSend, { type: "ok" }>) {
    const entry = find(messageID)
    if (!entry) return
    update(messageID, {
      state: "checking", error: cause.message, answer: cause.type === "rejected" ? cause.answer : undefined,
    })
    const found = await lookup(entry)
    if (find(messageID) !== entry) return
    if (settled(entry, found)) return remove(messageID)
    if (found.type === "stored") return confirm(messageID, false)
    if (entry.delivery) return remove(messageID)
    if (cause.type === "rejected" && (cause.answer.refused ? found.type !== "found" : found.type === "missing"))
      return update(messageID, { state: "rejected" })
    update(messageID, { state: "unknown", stored: found.type === "found" })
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
    if (found.type === "found" && entry.state === "unknown") update(messageID, { stored: true })
    watch(messageID, count + 1, chain)
  }

  onCleanup(() => {
    disposed = true
    chains.clear()
    timers.forEach((timer) => clearTimeout(timer))
    for (const messageID of holds.keys()) releaseHold(messageID)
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
      if (disposed || find(entry.messageID)) return
      const release = io.hold?.(entry.sessionID)
      if (release) holds.set(entry.messageID, release)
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
    refusals(sessionID: string) {
      return store.refusals.filter((refusal) => refusal.sessionID === sessionID)
    },
    refuse(refusal: Omit<Refusal, "time"> & { created: number }) {
      const { created, ...rest } = refusal
      const kept = { ...rest, time: { created, refused: Date.now() } }
      setStore("refusals", (refusals) => [...refusals, kept].slice(-REFUSALS_KEPT))
    },
    failRun(run: FailedRun) {
      if (!disposed) setFailedRuns((runs) => [...runs, run])
    },
    /** The failed runs of a session, for its prompt to give back; each is handed out once. */
    takeFailedRuns(sessionID: string) {
      const taken = failedRuns().filter((run) => run.sessionID === sessionID)
      if (taken.length) setFailedRuns((runs) => runs.filter((run) => run.sessionID !== sessionID))
      return taken
    },
    retireSession(sessionID: string) {
      setFailedRuns((runs) => runs.filter((run) => run.sessionID !== sessionID))
      const retired = store.entries.filter((entry) => entry.sessionID === sessionID)
      for (const entry of retired) chains.delete(entry.messageID)
      setStore("entries", (entries) => entries.filter((entry) => entry.sessionID !== sessionID))
      setStore("refusals", (refusals) => refusals.filter((refusal) => refusal.sessionID !== sessionID))
      for (const entry of retired) releaseHold(entry.messageID)
    },
    /** Look the submission up by ID, and send it again with the same IDs only if it is not there. */
    async resend(messageID: string) {
      const entry = find(messageID)
      if (entry?.state !== "unknown" || entry.stored) return
      update(messageID, { state: "checking" })
      const found = await lookup(entry)
      if (find(messageID) !== entry) return
      if (settled(entry, found)) return remove(messageID)
      if (found.type === "stored") return confirm(messageID, false)
      if (found.type === "error") return update(messageID, { state: "unknown", error: found.message })
      if (found.type === "found") return update(messageID, { state: "unknown", stored: true })
      await attempt(messageID)
    },
    /**
     * For a TUI that is exiting: settles once every prompt still being sent is stored or answered, and after `ms` at the
     * latest. Events and readbacks have stopped by then, so each prompt is looked up through `find` until it is there.
     */
    async stored(find: (entry: Admission<Body>) => Promise<AdmissionLookup>, ms: number) {
      const late = Promise.withResolvers<void>()
      const timer = setTimeout(late.resolve, ms)
      let waiting = true
      const poll = async (entry: Admission<Body>) => {
        while (waiting && !settled(entry, await find(entry))) await new Promise((resolve) => setTimeout(resolve, 25))
      }
      const pending = store.entries.flatMap((entry) => {
        const sent = sends.get(entry.messageID)
        return sent ? [Promise.race([sent, poll(entry)])] : []
      })
      await Promise.race([Promise.all(pending), late.promise]).finally(() => {
        waiting = false
        clearTimeout(timer)
      })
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

const exitWaitMs = 2_000

export const { use: usePromptAdmission, provider: PromptAdmissionProvider } = createSimpleContext({
  name: "PromptAdmission",
  /** `onLeave` gets what an exiting TUI waits for before it shuts the engine down. */
  init: (props: { onLeave?: (stored: Promise<void>) => void }) => {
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
    // The client's own signal aborts as soon as the TUI exits, which would cancel a prompt before it is stored.
    const sending = new AbortController()
    let mounted = true
    onCleanup(() => {
      mounted = false
    })

    const admission = createPromptAdmission<Body>({
      hold: (sessionID) => sync.session.hold(sessionID),
      async send(body, key) {
        // Only an unpause records who made it, so any other prompt goes out without asking tmux.
        const human =
          !!key && !!sync.session.reported(body.sessionID)?.paused && (await humanSubmission.origin(key)) === "human"
        const options = {
          signal: sending.signal,
          fetch:
            human && body.messageID
              ? sdk.humanSubmissionFetch?.({ sessionID: body.sessionID, messageID: body.messageID })
              : undefined,
        }
        const result = await sdk.client.session.prompt(body, options).catch((error: unknown) => ({ thrown: error }))
        if ("thrown" in result) return { type: "ambiguous", message: errorMessage(result.thrown) }
        if (!result.error) return { type: "ok" }
        const message = errorMessage(result.error)
        // Without an answer of OpenCode's own nothing says whether it stored the prompt.
        const answer = serverAnswer(result.error, result.response?.status)
        if (!answer) return { type: "ambiguous", message }
        const archive = archiveError(result.error)
        if (archive) return { type: "rejected", message, answer, archive }
        const divergence = executionHomeDivergence(result.error)
        if (divergence) return { type: "rejected", message, answer, divergence }
        return { type: "rejected", message, answer }
      },
      async lookup(sessionID, messageID, entry): Promise<AdmissionLookup> {
        if (!entry.delivery) return sync.session.readPrompt(entry, () => mounted && admission.entries().includes(entry))
        return byID(sessionID, messageID)
      },
    })
    async function byID(sessionID: string, messageID: string, signal?: AbortSignal): Promise<AdmissionLookup> {
      const result = await sdk.client.session
        .message({ sessionID, messageID }, signal && { signal })
        .catch((error: unknown) => ({ thrown: error }))
      if ("thrown" in result) return { type: "error", message: errorMessage(result.thrown) }
      if (result.data) return { type: "found", partIDs: result.data.parts.map((part) => part.id) }
      if (result.response?.status === 404) return { type: "missing" }
      return { type: "error", message: errorMessage(result.error) }
    }
    onCleanup(() => {
      const stored = admission
        .stored((entry) => byID(entry.sessionID, entry.messageID, sending.signal), exitWaitMs)
        .finally(() => sending.abort())
      props.onLeave?.(stored)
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
    return {
      ...admission,
      submitKey: humanSubmission.key,
      submitClick: humanSubmission.click,
      watchSubmitKeys: humanSubmission.watch,
      /** Options for the request of a pause action. It goes out at once; where the key or click `by` came from follows. */
      pauseOptions(sessionID: string, pauseAction: "pause" | "unpause" | "discard", by: SubmitKey | undefined) {
        const fetch = by && sdk.humanSubmissionFetch?.({ sessionID, pauseAction, origin: humanSubmission.origin(by) })
        return { throwOnError: true as const, ...(fetch && { fetch }) }
      },
    }
  },
})
