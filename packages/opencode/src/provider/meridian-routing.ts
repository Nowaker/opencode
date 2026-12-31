import { APICallError } from "ai"
import { Clock, Context, Effect, Option, Schema } from "effect"
import path from "node:path"
import { pathToFileURL } from "node:url"
import type { CybersecPreservation } from "@/session/cybersec-preservation"
import { loanerTier, matchesProvider, routeProvider, routeURLs, type Model, type RouteProvider } from "./meridian-endpoints"
import { MeridianRefusal } from "./meridian-refusal"
import { MeridianAttribution } from "./meridian-attribution"
import { decodeWireBody, withDecodedWireBody } from "./wire-dispatch"

export type TrustConfig = {
  readonly claudeInferenceURL?: string
  readonly chatgptAvailabilityURL?: string
  readonly availabilityAPIKey?: string
  /** How long a route may take to say whether it is available before it counts as unavailable. */
  readonly availabilityTimeoutMs?: number
  /** How long to wait before a route that said no is asked once more. */
  readonly availabilityRereadMs?: number
  readonly dataProxy?: typeof dataProxy.Type
  readonly claudeBaseURL?: string
  readonly chatgptBaseURL?: string
}

const startup: TrustConfig = {
  claudeInferenceURL: process.env.VIBETERM_AUTO_SWITCH_CLAUDE_INFERENCE_URL,
  chatgptAvailabilityURL: process.env.VIBETERM_AUTO_SWITCH_CHATGPT_AVAILABILITY_URL,
  availabilityAPIKey: process.env.MERIDIAN_API_KEY,
}

export const Trust = Context.Reference<TrustConfig>("~opencode/MeridianRouting/Trust", { defaultValue: () => startup })

const policyModule = process.env.VIBETERM_AUTO_SWITCH_POLICY_MODULE
const managementBases = Schema.Struct({
  claudeBaseURL: Schema.NullOr(Schema.String),
  chatgptBaseURL: Schema.NullOr(Schema.String),
  dataProxy: Schema.optionalKey(Schema.Unknown),
})
const dataProxy = Schema.Struct({
  version: Schema.Literal(1),
  origin: Schema.String,
  inferencePaths: Schema.Struct({
    anthropic: Schema.optionalKey(Schema.Unknown),
    "anthropic-meridian": Schema.optionalKey(Schema.Unknown),
    "anthropic-restricted": Schema.optionalKey(Schema.Unknown),
    openai: Schema.optionalKey(Schema.Unknown),
    "openai-meridian": Schema.optionalKey(Schema.Unknown),
  }),
})
const AVAILABILITY_MAX_AGE_MS = 30_000
const AVAILABILITY_TIMEOUT_MS = 1_500
const AVAILABILITY_REREAD_MS = 2_000

const managedTrust = Effect.runSync(Effect.cached(Effect.gen(function* () {
  if (!policyModule || !path.isAbsolute(policyModule)) return startup
  const bases = yield* Effect.tryPromise(async () => {
    const mod: { readonly readAutoSwitchMeridianTrust?: () => unknown } = await import(pathToFileURL(policyModule).href)
    return Option.getOrUndefined(Schema.decodeUnknownOption(managementBases)(await mod.readAutoSwitchMeridianTrust?.()))
  }).pipe(Effect.orElseSucceed(() => undefined))
  if (!bases) return startup
  return {
    ...startup,
    claudeBaseURL: bases.claudeBaseURL ?? undefined,
    chatgptBaseURL: bases.chatgptBaseURL ?? undefined,
    dataProxy: Option.getOrUndefined(Schema.decodeUnknownOption(dataProxy)(bases.dataProxy)),
  }
})))

export const resolvedTrust = Effect.fnUntraced(function* () {
  const trust = yield* Trust
  return trust === startup ? yield* managedTrust : trust
})

export type Refusal = MeridianRefusal.Proof
export const refusalOf = MeridianRefusal.proofOf

export class DispatchBlocked extends Error {
  override readonly name = "MeridianDispatchBlocked"
  constructor() {
    super("Meridian request did not pass the dispatch fence")
  }
}

type Target = { readonly provider: RouteProvider; readonly model: Model; readonly variant: string | null }

export function wireEffort(input: Target): string | undefined {
  if (!matchesProvider(input.provider, input.model) || !input.variant) return undefined
  const variants = input.model.variants
  if (!variants || !Object.hasOwn(variants, input.variant)) return undefined
  const effort: unknown = variants[input.variant][input.provider === "claude" ? "effort" : "reasoningEffort"]
  return typeof effort === "string" && effort.length > 0 ? effort : undefined
}

/** What Claude counts for the switch when a session names no effort, which is the default of its current models. */
export const CLAUDE_DEFAULT_EFFORT = "medium"

const namesNoEffort = (input: Target) =>
  input.provider === "claude" && matchesProvider(input.provider, input.model) && (!input.variant || input.variant === "default")

/**
 * What the request of a route states as its effort, or undefined for a route that can't be checked. Claude's may state
 * none. ChatGPT's must, as Meridian proves a refusal only for a stated one.
 */
export function requestEffort(input: Target): { readonly effort: string | undefined } | undefined {
  const effort = wireEffort(input)
  return effort !== undefined || namesNoEffort(input) ? { effort } : undefined
}

export function supports(input: Target) {
  return wireEffort(input) !== undefined
}

const availabilityBody = Schema.fromJsonString(Schema.Struct({
  version: Schema.Literal(1),
  provider: Schema.Literals(["claude", "chatgpt"]),
  model: Schema.String,
  variant: Schema.String,
  available: Schema.Literal(true),
  routable_allotment: Schema.Finite,
  observed_at: Schema.Int,
}))

export const probe = Effect.fn("MeridianRouting.probe")(function* (input: Omit<Target, "provider"> & {
  readonly provider?: RouteProvider
  readonly cybersecPreservation?: CybersecPreservation.Preference
  readonly configuredBase?: unknown
}) {
  const provider = input.provider ?? "chatgpt"
  const variant = wireEffort({ ...input, provider }) ??
    (namesNoEffort({ ...input, provider }) ? wireEffort({ ...input, provider, variant: CLAUDE_DEFAULT_EFFORT }) : undefined)
  if (variant === undefined) return undefined
  const trust = yield* resolvedTrust()
  if (loanerTier(input.model.providerID)) {
    const endpoint = routeURLs(trust, provider, input)?.inference
    if (!endpoint || !directIngress(endpoint) || !policyModule || !path.isAbsolute(policyModule)) return undefined
    const requested = { providerID: input.model.providerID, modelID: input.model.api.id, variant }
    const evidence = yield* Effect.tryPromise(async () => {
      const mod: { readonly readAutoSwitchMeridianTierReadiness?: (input: typeof requested) => Promise<unknown> } =
        await import(pathToFileURL(policyModule).href)
      return Option.getOrUndefined(Schema.decodeUnknownOption(Schema.Struct({ validUntil: Schema.Int }))(
        await mod.readAutoSwitchMeridianTierReadiness?.(requested),
      ))
    }).pipe(Effect.timeoutOption(AVAILABILITY_TIMEOUT_MS), Effect.orElseSucceed(Option.none))
    const now = yield* Clock.currentTimeMillis
    const result = Option.getOrUndefined(evidence)
    return result && result.validUntil >= now ? Math.min(now + AVAILABILITY_MAX_AGE_MS, result.validUntil) : undefined
  }
  const url = routeURLs(trust, provider, input)?.availability
  if (!url || !directIngress(url)) return undefined
  const model = input.model.api.id
  url.search = new URLSearchParams({ provider, model, variant }).toString()
  const headers = new Headers()
  if (trust.availabilityAPIKey) headers.set("x-api-key", trust.availabilityAPIKey)
  if (input.model.providerID === "anthropic-restricted") headers.set("x-meridian-require", "restricted")
  const preservation = input.cybersecPreservation
  if (
    provider === "claude" && input.model.providerID === "anthropic" &&
    (preservation === "on" || preservation === "off")
  ) {
    if (!directPreservation(url)) return undefined
    MeridianAttribution.setPreservation(headers, preservation)
  }

  const result = yield* Effect.tryPromise({
    try: async (signal) => {
      const response = await fetch(url, {
        method: "GET",
        headers,
        cache: "no-store",
        credentials: "omit",
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(trust.availabilityTimeoutMs ?? AVAILABILITY_TIMEOUT_MS)]),
      })
      if (!isJSONResponse(response, url, 200)) {
        await response.body?.cancel()
        return undefined
      }
      return Option.getOrUndefined(Schema.decodeUnknownOption(availabilityBody)(await response.text()))
    },
    catch: (error) => error,
  }).pipe(Effect.orElseSucceed(() => undefined))
  const now = yield* Clock.currentTimeMillis
  if (!result || result.provider !== provider || result.model !== model || result.variant !== variant) return undefined
  const validUntil = result.observed_at + AVAILABILITY_MAX_AGE_MS
  if (result.routable_allotment <= 0 || result.observed_at > now || validUntil < now) return undefined
  return validUntil
})

/**
 * Asks a route that said no once more. Meridian also says no when its reading is only old, as on an instance that had
 * nothing to do, and being asked is what makes it read again.
 */
export const probeAgain = Effect.fn("MeridianRouting.probeAgain")(function* (input: Parameters<typeof probe>[0]) {
  const freshUntil = yield* probe(input)
  if (freshUntil !== undefined) return freshUntil
  yield* Effect.sleep((yield* resolvedTrust()).availabilityRereadMs ?? AVAILABILITY_REREAD_MS)
  return yield* probe(input)
})

type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>
type Fence = {
  readonly effort: string | undefined
  readonly singleDispatch: boolean
  readonly dispatch: (send: () => Promise<Response>) => Promise<Response>
}

export type Transport = { readonly endpoint: URL; readonly wireModel: string; readonly restricted?: boolean; readonly tier?: ReturnType<typeof loanerTier> } & (
  | { readonly type: "claude"; readonly fence?: Fence }
  | { readonly type: "chatgpt"; readonly fence?: Fence }
)

export function transportFor(trust: TrustConfig, model: Model, fence?: Fence, configuredBase?: unknown) {
  const type = routeProvider(model.providerID)
  if (!type) return undefined
  const route = routeURLs(trust, type, { model, configuredBase })
  if (!route?.inference || (fence && !route.availability && !route.tier)) return undefined
  return { type, endpoint: route.inference, wireModel: model.api.id, fence, restricted: route.restricted, tier: route.tier } satisfies Transport
}

const tierEmptyBody = Schema.fromJsonString(Schema.Struct({ error: Schema.Struct({
  code: Schema.Literal("loaner_tier_unavailable"), reason: Schema.Literal("tier_empty"), message: Schema.String,
}) }))

export class TierEmpty extends APICallError {}

const requestBody = Schema.Struct({
  model: Schema.String,
  reasoning: Schema.optionalKey(Schema.Struct({ effort: Schema.optionalKey(Schema.String) })),
  output_config: Schema.optionalKey(Schema.Struct({ effort: Schema.optionalKey(Schema.String) })),
})

/** Whether a request goes to the transport's own endpoint, which `wrapFetch` alone governs. */
export function targets(transport: Transport, input: Parameters<Fetch>[0], init?: Parameters<Fetch>[1]) {
  const url = URL.parse(typeof input === "string" || input instanceof URL ? input : input.url)
  return url?.href === transport.endpoint.href && init?.method === "POST"
}

/*
 * The fetch a model request is sent through. A request to the transport endpoint gets its preservation header from
 * `wrapFetch` alone, under its restricted, fence and direct-ingress gates. Every other request to an
 * attribution-allowlisted Meridian base still carries the session's preference: Meridian uses it to keep a turn on or
 * off the accounts held for cybersec work, whatever endpoint a routing transport names (70670dfde3 dropped it).
 */
export function dispatchFetch(
  fetch: Fetch,
  input: {
    readonly transport?: Transport
    readonly attribution?: MeridianAttribution.RequestAttribution
    readonly preservation?: CybersecPreservation.Preference
  },
): Fetch {
  const attributed = (preservation?: CybersecPreservation.Preference) =>
    input.attribution || preservation ? MeridianAttribution.wrapFetch(fetch, input.attribution, preservation) : fetch
  const elsewhere = attributed(input.preservation)
  const transport = input.transport
  if (!transport) return elsewhere
  const endpoint = attributed()
  return wrapFetch(
    (request, init) => (targets(transport, request, init) ? endpoint : elsewhere)(request, init),
    transport,
    input.preservation,
  )
}

export function wrapFetch(fetch: Fetch, transport: Transport, preservation?: CybersecPreservation.Preference): Fetch {
  let requests = 0
  return async (input, init) => {
    const headers = new Headers(init?.headers)
    const matches = targets(transport, input, init) &&
      (!transport.restricted || headers.get("x-meridian-require") === "restricted")
    const text = typeof init?.body === "string" ? init.body : undefined
    const decoded = decodeWireBody(text)
    const body = Option.getOrUndefined(Schema.decodeUnknownOption(requestBody)(decoded))
    const fence = transport.fence
    const effort = transport.type === "claude" ? body?.output_config?.effort : body?.reasoning?.effort
    const pinned = headers.has("x-meridian-profile")
    // The preservation allowlist alone says where the preference may go; matching the transport endpoint is not trust.
    const canPreserve = () => transport.type === "claude" && !transport.tier && !transport.restricted &&
      directPreservation(transport.endpoint, init) && MeridianAttribution.listsTransportEndpoint(transport.endpoint)
    const requiresPreservation = fence && (preservation === "on" || preservation === "off")
    if (requiresPreservation && (!canPreserve() || headers.has("x-meridian-require")))
      throw new DispatchBlocked()
    if (fence && (pinned || !matches || body?.model !== transport.wireModel || effort !== fence.effort || !directIngress(transport.endpoint, init) ||
      (transport.tier && headers.get("x-meridian-loaner-tier") !== transport.tier)))
      throw new DispatchBlocked()

    const send = async () => {
      if (fence?.singleDispatch && requests > 0) throw new DispatchBlocked()
      init?.signal?.throwIfAborted()
      requests++
      if (!matches) return fetch(input, init)
      // Every request to Meridian carries an id, the caller's when it set one: it joins opencode's busy log to
      // Meridian's telemetry, and a refusal must name it.
      const requestID = headers.get("x-request-id") ?? crypto.randomUUID()
      headers.set("x-request-id", requestID)
      if (!directIngress(transport.endpoint, init)) {
        if (fence) throw new DispatchBlocked()
        return fetch(input, { ...init, headers })
      }
      if (canPreserve()) MeridianAttribution.setPreservation(headers, preservation)
      else if (requiresPreservation) throw new DispatchBlocked()
      const refusable = !pinned && (transport.type === "claude" || (effort && body?.model === transport.wireModel))
      if (refusable) headers.set(MeridianRefusal.header, "1")
      const response = await fetch(input, { ...init, headers, redirect: "manual" })
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel()
        throw new APICallError({
          message: "Meridian inference endpoint returned a redirect",
          url: transport.endpoint.href,
          requestBodyValues: undefined,
          statusCode: response.status,
          isRetryable: false,
        })
      }
      if (transport.tier) {
        if (requests !== 1 || pinned || headers.get("x-meridian-loaner-tier") !== transport.tier ||
          body?.model !== transport.wireModel || !isJSONResponse(response, transport.endpoint, 503) ||
          response.headers.get("x-meridian-loaner-tier-refusal") !== "tier_empty") return response
        const text = await response.clone().text().catch(() => undefined)
        const parsed = Option.getOrUndefined(Schema.decodeUnknownOption(tierEmptyBody)(text))
        if (!parsed) return response
        await response.body?.cancel()
        throw new TierEmpty({ message: parsed.error.message, url: response.url, statusCode: 503,
          requestBodyValues: undefined, isRetryable: false })
      }
      if (!refusable || requests !== 1 || body?.model !== transport.wireModel || !isJSONResponse(response, transport.endpoint, 429)) {
        return response
      }

      const request = { requestID, wireModel: transport.wireModel }
      const error = transport.type === "claude"
        ? await MeridianRefusal.attest(response, { ...request, type: "claude", variant: effort }, transport.restricted || headers.has("x-meridian-require"))
        : effort && await MeridianRefusal.attest(response, { ...request, type: "chatgpt", variant: effort })
      if (!error) return response
      await response.body?.cancel()
      throw error
    }
    const dispatch = () => text === undefined ? send() : withDecodedWireBody(text, decoded, send)
    return fence ? fence.dispatch(dispatch) : dispatch()
  }
}

function directIngress(url: URL, init?: RequestInit) {
  return url.hostname !== "meridian-proxy.localhost" || directPreservation(url, init)
}

function directPreservation(url: URL, init?: RequestInit) {
  return url.protocol !== "http:" || MeridianAttribution.directCleartext(url, init)
}

function isJSONResponse(response: Response, endpoint: URL, status: number) {
  const mime = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase()
  return response.status === status && !response.redirected && response.url === endpoint.href && mime === "application/json"
}

export * as MeridianRouting from "./meridian-routing"
export { loanerTier, routeProvider } from "./meridian-endpoints"
