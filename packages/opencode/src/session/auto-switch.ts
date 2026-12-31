import { Context, Effect, Schema } from "effect"
import { KeyedMutex } from "@opencode-ai/core/effect/keyed-mutex"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { OwnerQuiescence } from "@/owner/quiescence"
import type { Session } from "./session"
import type { SessionID } from "./schema"
import { AutoSwitchSchema } from "./auto-switch-schema"
import { CybersecPreservation } from "./cybersec-preservation"
import type { Plugin } from "@/plugin"
import type { Agent } from "@/agent/agent"
import { MeridianRouting } from "@/provider/meridian-routing"
import type { Provider } from "@/provider/provider"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import type { SessionV1 } from "@opencode-ai/core/v1/session"

const PolicyDecision = Schema.Struct({
  enabled: Schema.Boolean,
  reason: AutoSwitchSchema.Reason,
  alternates: Schema.Array(AutoSwitchSchema.Route),
  policyRevision: Schema.String,
  returnEnabled: Schema.optionalKey(Schema.Boolean),
  /** The strategy; only with "low" may the session leave its side early. */
  when: Schema.optionalKey(Schema.String),
})

type PolicyInput = {
  readonly sessionID: SessionID
  readonly title: string
  readonly projectDirectory: string
  readonly parentID: SessionID | null
  readonly agent: string
  readonly source: AutoSwitchSchema.Route | null
  readonly preference: typeof AutoSwitchSchema.Preference.Type
  readonly returnPreference: typeof AutoSwitchSchema.Preference.Type
  readonly catalog?: readonly { readonly providerID: string; readonly modelID: string; readonly variants: readonly (string | null)[] }[]
  readonly pins: { readonly provider: boolean; readonly account: boolean; readonly security: boolean }
  readonly phase2Capability: "reverse-routing-v1"
}

type PolicyReader = (input: PolicyInput) => unknown
export type EarlyFacts = {
  /** No prompt cache holds the history: it was just compacted, or nothing was ever sent. */
  readonly compacted: boolean
  /** When the session's last request started. */
  readonly lastRequestAt?: number
}
type EarlyInput = PolicyInput & EarlyFacts & {
  readonly move: "leave" | "return"
  /** When the session last came home from another provider. */
  readonly returnedAt?: number
}
type EarlyReader = (input: EarlyInput) => unknown
const EarlyMove = Schema.Struct({ cause: Schema.String, validUntil: Schema.Number })

const policyModule = process.env.VIBETERM_AUTO_SWITCH_POLICY_MODULE
const startupPolicy = async (input: PolicyInput) => {
  if (!policyModule || !path.isAbsolute(policyModule)) return undefined
  const mod: { readonly readAutoSwitchPolicy?: PolicyReader } = await import(pathToFileURL(policyModule).href)
  return mod.readAutoSwitchPolicy?.(input)
}

const startupEarly = async (input: EarlyInput) => {
  if (!policyModule || !path.isAbsolute(policyModule)) return undefined
  const mod: { readonly readAutoSwitchEarlyMove?: EarlyReader } = await import(pathToFileURL(policyModule).href)
  return mod.readAutoSwitchEarlyMove?.(input)
}

/** Whether a session moves before a turn although neither side is out; a policy module without it never says so. */
export const EarlyPolicy = Context.Reference<EarlyReader>("AutoSwitch.EarlyPolicy", { defaultValue: () => startupEarly })
export const Policy = Context.Reference<PolicyReader>("AutoSwitch.Policy", { defaultValue: () => startupPolicy })
export const Providers = Context.Reference<Provider.Interface | undefined>("AutoSwitch.Providers", { defaultValue: () => undefined })

let root: SessionID | undefined
const serving = new Map<SessionID, AutoSwitchSchema.Episode>()
// One lock per session: what it orders is one session's switch state, and a dispatch can hold it for as long as it waits
// for SQLite's writer.
export const withOwnerDispatch = KeyedMutex.makeUnsafe<SessionID>().withLock
const cleanEnds = new Set<SessionID>()
const idleSince = new Map<SessionID, number>()

export function noteCleanEnd(sessionID: SessionID) {
  cleanEnds.add(sessionID)
}

export function noteIdle(sessionID: SessionID) {
  if (!cleanEnds.delete(sessionID)) return
  idleSince.set(sessionID, Date.now())
  if (idleSince.size > 128) {
    const oldest = idleSince.keys().next()
    if (!oldest.done) idleSince.delete(oldest.value)
  }
}

export function begin(sessionID: SessionID) {
  cleanEnds.delete(sessionID)
  const previous = idleSince.get(sessionID)
  idleSince.delete(sessionID)
  return previous
}
export type BlockedReason = Extract<AutoSwitchSchema.Reason, "unsafe-step" | "stale-evidence" | "route-ineligible" | "attempted">
export type FencePredicate =
  | "history-or-request-projection"
  | "dispatch-guard"
  | "latest-input-before-authorization"
  | "agent-authorization"
  | "owner-or-session-unavailable"
  | "current-revision"
  | "policy-revision"
  | "preservation-revision"
  | "policy-disabled"
  | "route-removed"
  | "latest-input-before-claim"
  | "latest-input-at-claim"
  | "readiness-expired-at-claim"
  | "claim-state-or-revision"
const blocked = new Map<SessionID, { readonly revision: number; readonly reason: BlockedReason; readonly fencePredicate?: FencePredicate }>()

export function noteBlocked(sessionID: SessionID, revision: number, reason: BlockedReason, fencePredicate?: FencePredicate) {
  blocked.delete(sessionID)
  blocked.set(sessionID, { revision, reason, fencePredicate })
  if (blocked.size <= 128) return
  const oldest = blocked.keys().next()
  if (!oldest.done) blocked.delete(oldest.value)
}

export function blockedFencePredicate(sessionID: SessionID) {
  return blocked.get(sessionID)?.fencePredicate
}

export function clearBlocked(sessionID: SessionID) {
  blocked.delete(sessionID)
}

export function markServing(episode: AutoSwitchSchema.Episode) {
  serving.set(episode.sessionId, episode)
}

export function stopServing(sessionID: SessionID) {
  serving.delete(sessionID)
}

export function bindOwner(sessionID: SessionID) {
  if (root === undefined) root = sessionID
  return root === sessionID
}

export const Owner = Context.Reference<() => SessionID | undefined>("AutoSwitch.Owner", {
  defaultValue: () => () => root,
})

export const inScope = Effect.fnUntraced(function* (sessions: Session.Interface, session: Session.Info) {
  const selected = (yield* Owner)()
  if (!selected || OwnerQuiescence.status().sealed) return false
  let current = session
  const visited = new Set([current.id])
  while (current.id !== selected) {
    if (!current.parentID || visited.has(current.parentID) || visited.size >= 100) return false
    const parent = yield* sessions.get(current.parentID).pipe(Effect.option)
    if (parent._tag === "None") return false
    current = parent.value
    visited.add(current.id)
  }
  return !OwnerQuiescence.status().sealed && session.time.archived === undefined
})

export function preferred(session: Session.Info): AutoSwitchSchema.Route | null {
  if (!session.model || !session.agent) return null
  return {
    providerID: session.model.providerID,
    modelID: session.model.id,
    agent: session.agent,
    variant: session.model.variant === "default" ? null : (session.model.variant ?? null),
  }
}

export function same(left: AutoSwitchSchema.Route | null, right: AutoSwitchSchema.Route | null) {
  return (
    left?.agent === right?.agent &&
    left?.providerID === right?.providerID &&
    left?.modelID === right?.modelID &&
    left?.variant === right?.variant
  )
}

export function eligiblePair(source: AutoSwitchSchema.Route, target: AutoSwitchSchema.Route) {
  const from = MeridianRouting.routeProvider(source.providerID)
  const to = MeridianRouting.routeProvider(target.providerID)
  return !!from && !!to && from !== to && (from === "claude" || !!source.variant) && !!target.variant
}

function identity(name: string) {
  return name.toLowerCase().split(/ \(| - /)[0]
}

function gpt(route: { readonly providerID: string; readonly modelID: string }) {
  return route.providerID === "openai" ||
    (MeridianRouting.routeProvider(route.providerID) === "chatgpt" && /(^|\/)gpt-/.test(route.modelID))
}

export function gptCounterpart(agent: string, route: { readonly providerID: string; readonly modelID: string }) {
  if (!gpt(route)) return
  if (agent.toLowerCase() === "sisyphus" || agent === "Sisyphus - ultraworker") return "Hephaestus - Deep Agent"
}

// Hephaestus runs only on GPT, so a prompt naming another model for a Hephaestus session runs as Sisyphus.
export function claudeCounterpart(agent: string, route: { readonly providerID: string; readonly modelID: string }) {
  if (gpt(route) || /gpt/i.test(route.modelID.split("/").at(-1) ?? "")) return
  if (identity(agent) === "hephaestus") return "Sisyphus - ultraworker"
}

/** Whether the agent never runs on this route: Hephaestus only runs on GPT, Sisyphus only off it. */
export function wrongCompany(agent: string, route: { readonly providerID: string; readonly modelID: string }) {
  return (gptCounterpart(agent, route) ?? claudeCounterpart(agent, route)) !== undefined
}

export function sameCandidate(candidate: AutoSwitchSchema.Route, resolved: AutoSwitchSchema.Route) {
  return (
    same(candidate, resolved) ||
    (["hephaestus", "sisyphus"].includes(candidate.agent) &&
      identity(resolved.agent) === candidate.agent &&
      same({ ...candidate, agent: resolved.agent }, resolved))
  )
}

export const authorizeAgent = Effect.fnUntraced(function* (input: {
  readonly sessionID: SessionID
  readonly source: AutoSwitchSchema.Route
  readonly target: AutoSwitchSchema.Route
  readonly sourceAgent: Agent.Info
  readonly targetAgent: Agent.Info
  readonly plugin: Plugin.Interface
}) {
  if (!eligiblePair(input.source, input.target)) return false
  if (input.source.agent === input.target.agent) {
    if (["sisyphus", "hephaestus"].includes(identity(input.source.agent))) return false
    // The model of a subtask is its caller's choice, not its agent's, so it says nothing about what the agent is made for.
    return input.sourceAgent.mode === "subagent" || !input.sourceAgent.model || (
      input.sourceAgent.model.providerID === input.source.providerID && input.sourceAgent.model.modelID === input.source.modelID &&
      (!input.sourceAgent.variant || input.sourceAgent.variant === input.source.variant)
    )
  }
  const toClaude = MeridianRouting.routeProvider(input.target.providerID) === "claude"
  if (
    identity(input.source.agent) !== (toClaude ? "hephaestus" : "sisyphus") ||
    identity(input.target.agent) !== (toClaude ? "sisyphus" : "hephaestus")
  ) return false
  if (
    input.targetAgent.mode !== "primary" ||
    input.targetAgent.hidden ||
    !input.targetAgent.prompt ||
    input.targetAgent.model?.providerID !== input.target.providerID ||
    input.targetAgent.model.modelID !== input.target.modelID ||
    input.targetAgent.variant !== input.target.variant ||
    input.sourceAgent.model?.providerID !== input.source.providerID ||
    // The effort a session runs at is its own choice, so it may leave from any; it lands exactly on the registered one.
    input.sourceAgent.model.modelID !== input.source.modelID
  )
    return false
  const hooks = (yield* input.plugin.list()).flatMap((entry) => entry["experimental.chat.autoSwitch.prepare"] ?? [])
  const hook = hooks.length === 1 ? hooks[0] : undefined
  if (!hook) return false
  const output: { decision?: "allow" | "deny" } = {}
  const result = yield* Effect.tryPromise(() =>
    hook(
      {
        version: 1,
        sessionID: input.sessionID,
        source: { ...input.source },
        target: { ...input.target },
      },
      output,
    ),
  ).pipe(Effect.option)
  return result._tag === "Some" && output.decision === "allow"
})

export function stored(session: Session.Info) {
  const preference = Schema.decodeUnknownOption(AutoSwitchSchema.StoredPreference)(
    session.metadata?.vibeterm?.autoSwitch,
  )
  const episode = Schema.decodeUnknownOption(AutoSwitchSchema.Episode)(session.metadata?.vibeterm?.autoSwitchEpisode)
  return {
    preference:
      preference._tag === "Some" && preference.value.sessionId === session.id
        ? preference.value.preference
        : ("inherit" as const),
    revision: preference._tag === "Some" && preference.value.sessionId === session.id ? preference.value.revision : 0,
    returnPreference: preference._tag === "Some" && preference.value.sessionId === session.id
      ? preference.value.returnPreference ?? "inherit" : "inherit" as const,
    episode: episode._tag === "Some" && episode.value.sessionId === session.id ? episode.value : undefined,
  }
}

export const inspect = Effect.fnUntraced(function* (
  sessions: Session.Interface,
  sessionID: SessionID,
  options?: SessionV1.PromptOptions,
) {
  const value = yield* sessions.get(sessionID).pipe(Effect.option)
  if (value._tag === "None" || !(yield* inScope(sessions, value.value))) return undefined
  const session = value.value
  const source = preferred(session)
  const state = stored(session)
  const effectiveReturnPreference = options?.autoReturn ?? state.returnPreference
  const policy = yield* Policy
  const providers = yield* Providers
  const catalog = source && MeridianRouting.routeProvider(source.providerID) && providers ? Object.values(yield* providers.list())
    .flatMap((entry) => Object.values(entry.models).flatMap((model) => {
      const provider = MeridianRouting.routeProvider(model.providerID)
      if (!provider || model.id !== model.api.id) return []
      const variants = Object.keys(model.variants ?? {}).filter((variant) => MeridianRouting.supports({ provider, model, variant }))
      return [{ providerID: model.providerID, modelID: model.id, variants }]
    })) : undefined
  const input: PolicyInput = {
    sessionID,
    title: session.title,
    projectDirectory: session.directory,
    parentID: session.parentID ?? null,
    agent: source?.agent ?? session.agent ?? "",
    source: source && !source.variant && MeridianRouting.routeProvider(source.providerID) === "claude"
      ? { ...source, variant: MeridianRouting.CLAUDE_DEFAULT_EFFORT }
      : source,
    phase2Capability: "reverse-routing-v1",
    preference: options?.autoSwitch ?? state.preference,
    returnPreference: effectiveReturnPreference,
    catalog,
    pins: {
      provider: !!source && /(?:^|[-_])(?:pinned|cybersec)(?:[-_]|$)/i.test(source.providerID),
      account: !!source && /(?:^|[-_])(?:pinned|account)(?:[-_]|$)/i.test(source.providerID),
      security: !!source && /(?:^|[-_])cybersec(?:[-_]|$)/i.test(`${source.providerID}-${source.agent}`),
    },
  }
  const decision = yield* Effect.tryPromise(() => Promise.resolve(policy(input))).pipe(Effect.option)
  const parsed = decision._tag === "Some" ? Schema.decodeUnknownOption(PolicyDecision)(decision.value) : undefined
  return { session, source, input, ...state, effectiveReturnPreference, policy: parsed?._tag === "Some" ? parsed.value : undefined }
})

type Inspection = NonNullable<Effect.Success<ReturnType<typeof inspect>>>

/** Until when the session may move now, or undefined when it stays; also when the policy fails or says nothing readable. */
export const earlyMove = Effect.fnUntraced(function* (current: Inspection, move: EarlyInput["move"], facts: EarlyFacts) {
  const policy = yield* EarlyPolicy
  const input = { ...current.input, ...facts, move, returnedAt: current.episode?.returnedAt }
  const answer = yield* Effect.tryPromise(() => Promise.resolve(policy(input))).pipe(Effect.option)
  const parsed = answer._tag === "Some" ? Schema.decodeUnknownOption(EarlyMove)(answer.value) : undefined
  return parsed?._tag === "Some" && parsed.value.validUntil > Date.now() ? parsed.value : undefined
})

export function returnEnabled(current: Pick<Inspection, "policy" | "effectiveReturnPreference">) {
  return current.effectiveReturnPreference === "inherit"
    ? current.policy?.returnEnabled ?? true
    : current.effectiveReturnPreference === "on"
}

function status(sessionID: SessionID, current: Inspection | undefined, returnReady = false): AutoSwitchSchema.Status {
  const episode = current?.episode
  const source = current?.source ?? null
  const active =
    !!episode &&
    (["active", "failed"].includes(episode.state) || serving.get(sessionID)?.at === episode.at) &&
    same(episode.source, source)
  const available =
    !!current?.policy && !["pinned", "global-disabled", "policy-unavailable"].includes(current.policy.reason)
  const rejection = blocked.get(sessionID)
  const blockedReason = available && current?.policy?.enabled && rejection?.revision === current?.revision
    ? rejection?.reason : undefined
  const policyReason = current?.policy?.reason ?? (current ? "policy-unavailable" : "owner-unavailable")
  const eligible = !!current?.policy?.enabled && available
  const autoReturn = eligible && returnEnabled(current)
  const servingAlternate = active && eligible && !episode.returnPending &&
    current?.policy?.alternates.some((route) => sameCandidate(route, episode.target))
  const returnState = !servingAlternate ? "preferred" : !autoReturn ? "return-off" : returnReady ? "returning" : "alternate"
  return {
    version: 1,
    sessionID,
    availability: available ? "available" : "unavailable",
    ownerEpoch: current ? OwnerQuiescence.status().ownerID : null,
    revision: current?.revision ?? null,
    preference: current?.preference ?? "inherit",
    enabled: available && !!current?.policy?.enabled,
    reason: active && episode.returnPending ? "return-pending" :
      blockedReason ?? (active ? (episode.state === "failed" ? "attempted" : "alternate-active") : policyReason),
    preferred: source,
    effective: active ? episode.target : source,
    returnPending: active && episode.returnPending,
    returnPreference: current?.returnPreference ?? "inherit",
    returnEnabled: autoReturn,
    returnState,
    next: returnState === "returning" || !servingAlternate ? source : episode.target,
  }
}

export const read = Effect.fnUntraced(function* (sessions: Session.Interface, sessionID: SessionID) {
  const current = yield* inspect(sessions, sessionID)
  const idle = idleSince.get(sessionID)
  if (idle === undefined || !current?.policy?.enabled || !returnEnabled(current) || !current.source ||
    // Its own side was never out, so finding it available says nothing about a return.
    current.episode?.state !== "active" || current.episode.early || current.episode.returnPending || current.episode.returnCooldown ||
    !same(current.episode.source, current.source)) {
    return status(sessionID, current)
  }
  const providers = yield* Providers
  const model = providers ? yield* providers.getModel(ProviderV2.ID.make(current.source.providerID), ModelV2.ID.make(current.source.modelID)).pipe(Effect.option) : undefined
  const provider = MeridianRouting.routeProvider(current.source.providerID)
  const preservation = CybersecPreservation.stored(current.session)
  const validUntil = providers && model?._tag === "Some" && provider && model.value.id === model.value.api.id
    ? yield* MeridianRouting.probe({
      provider,
      model: model.value,
      configuredBase: (yield* providers.getProvider(model.value.providerID)).options.baseURL,
      variant: current.source.variant,
      cybersecPreservation: preservation.preference,
    }) : undefined
  const latest = yield* inspect(sessions, sessionID)
  return status(sessionID, latest, validUntil !== undefined && validUntil >= Date.now() && idle === idleSince.get(sessionID) &&
    latest?.revision === current.revision && latest.policy?.policyRevision === current.policy.policyRevision &&
    (current.source.providerID !== "anthropic" ||
      CybersecPreservation.stored(latest.session).revision === preservation.revision) &&
    same(latest?.source ?? null, current.source))
})

/** The episode of a session that is back on its own route. */
export function returned(episode: AutoSwitchSchema.Episode): AutoSwitchSchema.Episode {
  return { ...episode, state: "returned", returnPending: false, returnedAt: Date.now() }
}

export function save(
  sessions: Session.Interface,
  current: Inspection,
  change: {
    readonly episode: AutoSwitchSchema.Episode | undefined
    readonly preference?: typeof AutoSwitchSchema.Preference.Type
    readonly returnPreference?: typeof AutoSwitchSchema.Preference.Type
    readonly valid?: () => Effect.Effect<boolean>
  },
) {
  return sessions.updateAutoSwitch({
    sessionID: current.session.id,
    revision: current.revision,
    preference: change.preference ?? current.preference,
    returnPreference: change.returnPreference ?? current.returnPreference,
    episode: change.episode,
    current: (row) =>
      !OwnerQuiescence.status().sealed &&
      row.time.archived === undefined &&
      row.title === current.session.title &&
      row.directory === current.session.directory &&
      row.parentID === current.session.parentID &&
      same(preferred(row), current.source)
        ? (change.valid?.() ?? Effect.succeed(true))
        : Effect.succeed(false),
  })
}

export const settle = Effect.fnUntraced(function* (
  sessions: Session.Interface,
  claim: AutoSwitchSchema.Episode,
  result: "active" | "failed" | "returned",
  options?: SessionV1.PromptOptions,
) {
  for (let retry = 0; retry < 3; retry++) {
    const current = yield* inspect(sessions, claim.sessionId, options)
    const episode = current?.episode
    if (!current || episode?.state !== "claimed" || episode.at !== claim.at) return
    if (
      yield* save(sessions, current, {
        episode: episode.returnPending || result === "returned" ? returned(episode)
          : { ...episode, state: result, returnPending: false },
      })
    )
      return
  }
})

export const finishBoundary = Effect.fnUntraced(function* (
  sessions: Session.Interface,
  active: AutoSwitchSchema.Episode,
  options?: SessionV1.PromptOptions,
) {
  const current = yield* inspect(sessions, active.sessionId, options)
  if (!current?.episode?.returnPending || current.episode.at !== active.at) return
  yield* save(sessions, current, { episode: returned(current.episode) })
})

export const mutate = Effect.fnUntraced(function* (
  sessions: Session.Interface,
  sessionID: SessionID,
  input: AutoSwitchSchema.Mutation,
) {
  const current = yield* inspect(sessions, sessionID)
  const view = status(sessionID, current)
  if (!current || view.availability === "unavailable") {
    return { statusCode: view.reason === "pinned" ? (409 as const) : (503 as const), status: view }
  }
  if (input.ownerEpoch !== view.ownerEpoch || input.revision !== view.revision) {
    return { statusCode: 409 as const, status: yield* read(sessions, sessionID) }
  }
  const returns = input.action === "return-to-preferred" || (input.action === "set-preference" && input.preference === "off")
  const episode = current.episode
  const inFlight = !!episode && serving.get(sessionID)?.at === episode.at
  const saved = yield* withOwnerDispatch(sessionID)(save(sessions, current, {
    preference: input.action === "set-preference" ? input.preference : undefined,
    returnPreference: input.action === "set-return-preference" ? input.preference : undefined,
    episode:
      returns && episode && (episode.state === "active" || episode.state === "failed" || inFlight)
        ? inFlight ? { ...episode, returnPending: true } : returned(episode)
        : episode,
  }))
  return { statusCode: saved ? (200 as const) : (409 as const), status: yield* read(sessions, sessionID) }
})

export * as AutoSwitch from "./auto-switch"
