import type { Part } from "@opencode-ai/sdk/v2"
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

/** The owner's report for one session; `ownerEpoch` and `revision` are what a write must name to replace it. */
export type NextTurnState = {
  readonly sessionID: string
  readonly ownerEpoch: string
  readonly revision: number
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
    readonly revision: number
    readonly profile: NextTurnProfile | null
  }) => Promise<NextTurnState>
  readonly subscribe: (handler: (state: NextTurnState) => void) => () => void
  /**
   * The profile a turn used, when this message is the owner's own authenticated record of using it for this
   * session. The source verifies that against its canonical receipt; a text marker or any ignored message is not one.
   */
  readonly applied: (input: { sessionID: string; messageID: string; parts: readonly Part[] }) => NextTurnProfile | undefined
}

export function createNextTurn(source: NextTurnSource) {
  const [states, setStates] = createSignal<ReadonlyMap<string, NextTurnState>>(new Map())
  // The newest read per session; a read that answers after a newer one was sent is dropped.
  const reads = new Map<string, number>()
  let sequence = 0
  const apply = (state: NextTurnState, from: NextTurnFrom): NextTurnMerge => {
    const merged = mergeNextTurn(states(), state, from)
    if (merged.verdict === "taken") setStates(merged.states)
    return merged.verdict
  }
  function refresh(sessionID: string) {
    const read = ++sequence
    reads.set(sessionID, read)
    void source
      .read(sessionID)
      .then((state) => {
        if (reads.get(sessionID) !== read || state?.sessionID !== sessionID) return
        apply(state, "read")
      })
      .catch(() => {})
  }
  // An event can only advance the owner the TUI already holds; anything else is settled by asking the owner.
  onCleanup(source.subscribe((state) => apply(state, "event") === "ask" && refresh(state.sessionID)))
  return {
    get: (sessionID: string) => states().get(sessionID),
    // The subscription is open before this runs, so an event and the snapshot can only race, never leave a gap.
    refresh,
    write: async (sessionID: string, profile: NextTurnProfile | null) => {
      const current = states().get(sessionID)
      if (!current) throw new Error("The next-turn override is not available for this session yet.")
      const replaces = { sessionID, ownerEpoch: current.ownerEpoch, revision: current.revision }
      const state = await source.write({ ...replaces, profile }).catch((error: unknown) => {
        // A refused write changed nothing on the owner; show what it holds now.
        refresh(sessionID)
        throw error
      })
      if (state.sessionID !== sessionID || apply(state, { write: replaces }) === "ask") refresh(sessionID)
      return state
    },
    applied: (input: { sessionID: string; messageID: string; parts: readonly Part[] }) => source.applied(input),
  }
}

export type NextTurn = ReturnType<typeof createNextTurn>

/**
 * Where a state came from. An owner epoch is an opaque token, so a different one proves nothing about which owner
 * is current: only a read (the newest one sent) or the answer to our own write against the state we held may
 * replace the epoch. A pushed event only advances the revision within the epoch already held.
 */
export type NextTurnFrom = "read" | "event" | { readonly write: Pick<NextTurnState, "sessionID" | "ownerEpoch" | "revision"> }
/** `taken`: the state is now shown; `kept`: it was older than what is shown; `ask`: only a read can settle it. */
export type NextTurnMerge = "taken" | "kept" | "ask"

export function mergeNextTurn(
  states: ReadonlyMap<string, NextTurnState>,
  state: NextTurnState,
  from: NextTurnFrom,
): { states: ReadonlyMap<string, NextTurnState>; verdict: NextTurnMerge } {
  const current = states.get(state.sessionID)
  const take = () => ({ states: new Map(states).set(state.sessionID, state), verdict: "taken" as const })
  if (from === "read") {
    if (current && current.ownerEpoch === state.ownerEpoch && current.revision > state.revision) return { states, verdict: "kept" }
    return take()
  }
  if (from !== "event") {
    // The owner answered the write we made against `from.write`; it may move the epoch only from that state.
    const held = current && current.ownerEpoch === from.write.ownerEpoch && current.revision === from.write.revision
    if (current && current.ownerEpoch === state.ownerEpoch && current.revision >= state.revision) return { states, verdict: "kept" }
    return held || (current?.ownerEpoch === state.ownerEpoch) ? take() : { states, verdict: "ask" }
  }
  if (!current || current.ownerEpoch !== state.ownerEpoch) return { states, verdict: "ask" }
  return current.revision >= state.revision ? { states, verdict: "kept" } : take()
}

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

/** The modal row's value: `Session's choice`, or the override and that it lasts until a turn uses it. */
export function nextTurnFooter(state: NextTurnState, agentTitle: (name: string) => string) {
  return hasProfile(state.pending) ? `${profileLabel(state.pending, agentTitle)} · until used` : "Session's choice"
}

/** As the advanced options summary names it: `next turn Plan · test/other max`. */
export function changedNextTurn(state: NextTurnState | undefined, agentTitle: (name: string) => string) {
  return state && hasProfile(state.pending) ? [`next turn ${profileLabel(state.pending, agentTitle)}`] : []
}
