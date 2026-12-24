import type { Provider } from "./provider"
import type { TrustConfig } from "./meridian-routing"

export type RouteProvider = "claude" | "chatgpt"
export type Model = Pick<Provider.Model, "api" | "providerID" | "variants">

const routeIDs = ["anthropic", "anthropic-meridian", "anthropic-restricted", "openai", "openai-meridian"] as const
const availabilityPath = "/profiles/route-availability"
const claudePath = "/v1/messages"
const chatgptPath = "/v1/responses"

export function loanerTier(providerID: string) {
  switch (providerID) {
    case "anthropic-prioritized":
    case "openai-prioritized": return "prioritized"
    case "anthropic-unrestricted":
    case "openai-unrestricted": return "unrestricted"
  }
}

/**
 * The provider whose upstream these account pools share. A model reached through another pool is the same model, so
 * its reasoning signatures and item IDs stay valid and a session that moves keeps its history, and its cache, unchanged.
 */
export function upstreamProvider(providerID: string) {
  switch (providerID) {
    case "anthropic-prioritized":
    case "anthropic-unrestricted":
    case "anthropic-cybersec":
    case "anthropic-restricted": return "anthropic"
    case "openai-prioritized":
    case "openai-unrestricted": return "openai"
  }
  return providerID
}

// `anthropic-cybersec` stays off auto-switch: security work waits for a CVP account.
export function routeProvider(providerID: string): RouteProvider | undefined {
  if (loanerTier(providerID)) return providerID.startsWith("anthropic-") ? "claude" : "chatgpt"
  if (providerID === "anthropic" || providerID === "anthropic-meridian" || providerID === "anthropic-restricted")
    return "claude"
  if (providerID === "openai" || providerID === "openai-meridian") return "chatgpt"
}

export function matchesProvider(provider: RouteProvider, model: Model) {
  return routeProvider(model.providerID) === provider && model.api.npm === (provider === "claude" ? "@ai-sdk/anthropic" : "@ai-sdk/openai")
}

export function routeURLs(trust: TrustConfig, provider: RouteProvider, input: { readonly model: Model; readonly configuredBase?: unknown }): {
  readonly inference?: URL
  readonly availability?: URL
  readonly restricted: boolean
  readonly tier?: ReturnType<typeof loanerTier>
} | undefined {
  if (!matchesProvider(provider, input.model)) return undefined
  const binding = trust.dataProxy
  const id = routeIDs.find((id) => id === input.model.providerID)
  const resource = id && binding?.inferencePaths[id]
  const origin = binding?.origin
  const base = typeof input.configuredBase === "string" && input.configuredBase !== "" ? input.configuredBase : input.model.api.url
  const mountedBase = base?.replace(/\/$/, "")
  const managedOrigin = origin && /^http:\/\/meridian-proxy\.localhost:[1-9][0-9]{0,4}$/.test(origin) && URL.parse(origin)?.origin === origin
  const tier = loanerTier(input.model.providerID)
  if (tier) {
    const trustedBase = provider === "claude" ? trust.claudeBaseURL : trust.chatgptBaseURL
    const resource = `/loaner-tiers/v1${provider === "claude" ? claudePath : chatgptPath}`
    const managedEndpoint = managedOrigin && origin ? new URL(resource, origin) : undefined
    const trusted = trustedURL(trustedBase)
    const directEndpoint = trusted ? new URL(resource, trusted.origin) : undefined
    const inference = [managedEndpoint, directEndpoint].find(endpoint => endpoint && mountedBase === sdkMount(endpoint))
    return { inference, availability: undefined, restricted: false, tier }
  }
  const managed = origin && managedOrigin && typeof resource === "string" &&
    (provider === "claude" ? resource === "/messages" || resource === claudePath : resource === chatgptPath) &&
    mountedBase === origin + resource.slice(0, resource.lastIndexOf("/"))
    ? new URL(resource, origin)
    : undefined
  if (provider === "claude") {
    const explicit = trust.claudeInferenceURL
    const inference = explicit === undefined
      ? managed ?? mountedURL(trust.claudeBaseURL, claudePath)
      : explicit === managed?.href ? managed : trustedURL(explicit)
    const suffix = inference === managed ? resource : claudePath
    const availability = inference && typeof suffix === "string" && inference.pathname.endsWith(suffix) &&
      mountedBase === sdkMount(inference)
      ? replaceResource(inference, suffix, availabilityPath)
      : undefined
    return { inference, availability, restricted: managed !== undefined && inference === managed && id === "anthropic-restricted" }
  }
  const explicit = trust.chatgptAvailabilityURL
  const managedAvailability = managed && new URL(availabilityPath, managed)
  const availability = explicit === undefined
    ? managedAvailability ?? mountedURL(trust.chatgptBaseURL, availabilityPath)
    : explicit === managedAvailability?.href ? managedAvailability : trustedURL(explicit)
  if (!availability?.pathname.endsWith(availabilityPath)) return undefined
  const inference = replaceResource(availability, availabilityPath, chatgptPath)
  if (mountedBase !== sdkMount(inference)) return undefined
  return { availability, inference, restricted: false }
}

function sdkMount(inference: URL) {
  return inference.origin + inference.pathname.slice(0, inference.pathname.lastIndexOf("/"))
}

function trustedURL(value: string | undefined) {
  const url = value ? URL.parse(value) : null
  if (!url || url.username || url.password || url.hash || url.search) return undefined
  if (url.protocol === "https:") return url
  if (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return url
}

function mountedURL(base: string | undefined, resource: string) {
  const url = trustedURL(base)
  if (!url) return undefined
  url.pathname = url.pathname.replace(/\/+$/, "") + resource
  return url
}

function replaceResource(url: URL, from: string, to: string) {
  const result = new URL(url)
  result.pathname = url.pathname.slice(0, -from.length) + to
  return result
}
