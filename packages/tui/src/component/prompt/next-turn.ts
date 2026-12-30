import type { GlobalEvent, OpencodeClient, Part } from "@opencode-ai/sdk/v2"
import { Option, Schema } from "effect"
import { createSignal, onCleanup } from "solid-js"

// The session's next-turn override: an agent, model and variant the session's owner holds for the next turn it
// runs, then drops. The owner keeps it, decides when a turn used it and writes the immutable "used" event; the TUI
// only shows the state it reports, edits it through the owner, and draws the event. Without a source (an engine or
// host that does not offer the override) the modal has no row and the transcript shows nothing.

export type NextTurnProfile = {
  readonly agent?: string
  readonly model?: { readonly providerID: string; readonly modelID: string }
  readonly variant?: string
}

/** A used override, with what the owner's record adds: the input that used it and the agent that input asked for. */
export type AppliedNextTurn = { readonly profile: NextTurnProfile; readonly inputID?: string; readonly requested?: string }
type AppliedInput = { sessionID: string; messageID: string; parts: readonly Part[] }

/** The owner's report for one session; `ownerEpoch` and `revision` are what a write must name to replace it. */
export type NextTurnState = {
  readonly sessionID: string
  readonly ownerEpoch: string
  /** Opaque: compared only for equality. */
  readonly revision: string
  /** Set and not used yet. */
  readonly pending?: NextTurnProfile
}

/** The embedded owner's channel for the override. */
export type NextTurnSource = {
  readonly read: (sessionID: string) => Promise<NextTurnState | undefined>
  /** Sets (`profile`) or clears (`null`) the override against the state it replaces; rejects with a message to show. */
  readonly write: (input: {
    readonly sessionID: string
    readonly ownerEpoch: string
    readonly revision: string
    readonly profile: NextTurnProfile | null
  }) => Promise<NextTurnState>
  /** The owner's state for this session may have changed; the handler asks the owner again. */
  readonly subscribe: (handler: (sessionID: string) => void) => () => void
  /**
   * The profile a turn used, when this message is the owner's own authenticated record of using it for this
   * session. The source verifies that against its canonical receipt; a text marker or any ignored message is not one.
   */
  readonly applied: (input: AppliedInput) => AppliedNextTurn | undefined
}

export function createNextTurn(source: NextTurnSource) {
  const [states, setStates] = createSignal<ReadonlyMap<string, NextTurnState>>(new Map())
  // The newest read per session; a read that answers after a newer one was sent is dropped. A session is in it once
  // this TUI asked about it, so only those follow the owner's changes.
  const reads = new Map<string, number>()
  // The read still out for each session, by its sequence number.
  const inFlight = new Map<string, number>()
  let sequence = 0
  const apply = (state: NextTurnState, from: NextTurnFrom): NextTurnMerge => {
    const merged = mergeNextTurn(states(), state, from)
    if (merged.verdict === "taken") setStates(merged.states)
    return merged.verdict
  }
  function refresh(sessionID: string) {
    const read = ++sequence
    reads.set(sessionID, read)
    inFlight.set(sessionID, read)
    void source
      .read(sessionID)
      .then((state) => {
        if (reads.get(sessionID) !== read || state?.sessionID !== sessionID) return
        apply(state, "read")
      })
      .catch(() => {})
      .finally(() => inFlight.get(sessionID) === read && inFlight.delete(sessionID))
  }
  // A change is settled by asking the owner, never by a pushed state the TUI cannot order against its own. Changes to
  // sessions this TUI never asked about are not its business.
  onCleanup(source.subscribe((sessionID) => reads.has(sessionID) && refresh(sessionID)))
  return {
    get: (sessionID: string) => states().get(sessionID),
    // The subscription is open before this runs, so an event and the snapshot can only race, never leave a gap.
    refresh,
    /** Reads a session the TUI starts showing, unless its state is held (and followed) already or being read. */
    watch: (sessionID: string) => {
      if (!states().has(sessionID) && !inFlight.has(sessionID)) refresh(sessionID)
    },
    write: async (sessionID: string, profile: NextTurnProfile | null) => {
      const current = states().get(sessionID)
      if (!current) throw new Error("The next-turn override is not available for this session yet.")
      const replaces = { sessionID, ownerEpoch: current.ownerEpoch, revision: current.revision }
      // A read sent before this write could answer after it with the state it replaced.
      reads.set(sessionID, ++sequence)
      const state = await source.write({ ...replaces, profile }).catch((error: unknown) => {
        // A refused write changed nothing on the owner; show what it holds now.
        refresh(sessionID)
        throw error
      })
      if (state.sessionID !== sessionID || apply(state, { write: replaces }) === "ask") refresh(sessionID)
      return state
    },
    applied: (input: AppliedInput) => source.applied(input),
  }
}

export type NextTurn = ReturnType<typeof createNextTurn>

/**
 * Where a state came from. An owner epoch and a revision are opaque tokens, so neither orders two states: the newest
 * read sent is the owner's word, and the answer to our own write may replace only the state it was written against
 * (or one of the same epoch); anything else asks the owner again.
 */
export type NextTurnFrom = "read" | { readonly write: Pick<NextTurnState, "sessionID" | "ownerEpoch" | "revision"> }
/** `taken`: the state is now shown; `kept`: it is what is shown already; `ask`: only a read can settle it. */
export type NextTurnMerge = "taken" | "kept" | "ask"

export function mergeNextTurn(
  states: ReadonlyMap<string, NextTurnState>,
  state: NextTurnState,
  from: NextTurnFrom,
): { states: ReadonlyMap<string, NextTurnState>; verdict: NextTurnMerge } {
  const current = states.get(state.sessionID)
  const take = () => ({ states: new Map(states).set(state.sessionID, state), verdict: "taken" as const })
  if (from === "read") return take()
  if (current && current.ownerEpoch === state.ownerEpoch && current.revision === state.revision) return { states, verdict: "kept" }
  const held = current && current.ownerEpoch === from.write.ownerEpoch && current.revision === from.write.revision
  return held || current?.ownerEpoch === state.ownerEpoch ? take() : { states, verdict: "ask" }
}

/**
 * The engine's own override, `GET`/`PUT /session/{id}/next-turn`. The engine answers only for a session it owns
 * (503 otherwise) and an older one has no route, so the TUI then shows no row. A change reaches the TUI as the
 * session's update; a used override as the receipt part on the engine's notice, which only the engine can write.
 */
export function engineNextTurn(input: {
  readonly client: () => OpencodeClient
  readonly on: (handler: (event: GlobalEvent) => void) => () => void
}): NextTurnSource {
  // Whether each client's engine serves the route; asked once per client, and only an answer is remembered.
  const serves = new WeakMap<OpencodeClient, boolean>()
  const capable = async (client: OpencodeClient) => {
    const known = serves.get(client)
    if (known !== undefined) return known
    const health = await client.global.health()
    if (!health.data) return false
    const answer = health.data.nextTurnProfile === 1
    serves.set(client, answer)
    return answer
  }
  return {
    read: async (sessionID) => {
      const client = input.client()
      // Without the capability the route is never sent: an older engine can pass it to a catch-all proxy.
      if (!(await capable(client))) return undefined
      const result = await client.session.nextTurn.status({ sessionID })
      return result.data && fromEngine(result.data)
    },
    write: async (request) => {
      const result = await input.client().session.nextTurn.update({
        sessionID: request.sessionID,
        nextTurnUpdate: { ifOwnerEpoch: request.ownerEpoch, ifRevision: request.revision, value: request.profile },
      })
      if (result.data) return fromEngine(result.data)
      const status = result.response?.status
      if (status === 409) throw new Error("The override changed elsewhere; showing the new one.")
      if (status === 400) throw new Error("This session can't run that agent, model or variant.")
      throw new Error("The next-turn override is not available for this session.")
    },
    subscribe: (handler) =>
      input.on((event) => {
        if (event.payload.type === "session.updated") handler(event.payload.properties.info.id)
      }),
    applied: (message) =>
      message.parts.flatMap((part) => {
        const receipt = part.type === "text" && part.ignored
          ? Option.getOrUndefined(decodeReceipt(part.metadata?.vibetermNextTurn))
          : undefined
        if (!receipt || receipt.sessionID !== message.sessionID || part.messageID !== message.messageID) return []
        return [{ profile: receipt.profile, inputID: receipt.inputID, requested: receipt.requested }]
      })[0],
  }
}

type EngineState = {
  readonly sessionID: string
  readonly ownerEpoch: string
  readonly revision: string
  readonly pending: { readonly profile: NextTurnProfile } | null
}

function fromEngine(state: EngineState): NextTurnState {
  return {
    sessionID: state.sessionID,
    ownerEpoch: state.ownerEpoch,
    revision: state.revision,
    ...(state.pending ? { pending: state.pending.profile } : {}),
  }
}

const EngineReceipt = Schema.Struct({
  version: Schema.Literal(1),
  sessionID: Schema.String,
  inputID: Schema.String,
  requested: Schema.optionalKey(Schema.String),
  profile: Schema.Struct({
    agent: Schema.optionalKey(Schema.String),
    model: Schema.optionalKey(Schema.Struct({ providerID: Schema.String, modelID: Schema.String })),
    variant: Schema.optionalKey(Schema.String),
  }),
})
const decodeReceipt = Schema.decodeUnknownOption(EngineReceipt)

export function hasProfile(profile: NextTurnProfile | undefined): profile is NextTurnProfile {
  return !!profile && (profile.agent !== undefined || profile.model !== undefined || profile.variant !== undefined)
}

export function modelLabel(profile: NextTurnProfile) {
  const model = profile.model ? `${profile.model.providerID}/${profile.model.modelID}` : undefined
  if (model && profile.variant) return `${model} ${profile.variant}`
  return model ?? (profile.variant ? `${profile.variant} variant` : undefined)
}

/** `Plan · test/other max`: the agent as the prompt names it, then the model and variant. */
export function profileParts(profile: NextTurnProfile, agentTitle: (name: string) => string) {
  return { agent: profile.agent === undefined ? undefined : agentTitle(profile.agent), model: modelLabel(profile) }
}

export function profileLabel(profile: NextTurnProfile, agentTitle: (name: string) => string) {
  const parts = profileParts(profile, agentTitle)
  return [parts.agent, parts.model].filter(Boolean).join(" · ")
}

/**
 * The agent a used override ran on: that of the step that read its input, as in the prompt's footer. Until one has, it
 * is the receipt's own agent, picked when the prompt was stored; auto-switch or an unpause can still change it. A
 * subtask is answered by its subagent, which says nothing about the override.
 */
export function ranAgent(
  applied: AppliedNextTurn,
  receipt: { readonly agent: string },
  input: { readonly step?: { readonly agent: string }; readonly parts: readonly Part[] },
) {
  if (applied.inputID === undefined) return
  if (input.parts.some((part) => part.type === "subtask")) return receipt.agent
  return (input.step ?? receipt).agent
}

/** The modal row's value: `Session's choice`, or the override and that it lasts until a turn uses it. */
export function nextTurnFooter(state: NextTurnState, agentTitle: (name: string) => string) {
  return hasProfile(state.pending) ? `${profileLabel(state.pending, agentTitle)} · until used` : "Session's choice"
}

/** As the advanced options summary names it: `next turn Plan · test/other max`. */
export function changedNextTurn(state: NextTurnState | undefined, agentTitle: (name: string) => string) {
  return state && hasProfile(state.pending) ? [`next turn ${profileLabel(state.pending, agentTitle)}`] : []
}
