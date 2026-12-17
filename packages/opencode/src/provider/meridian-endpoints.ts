import type { Provider } from "./provider"
import type { TrustConfig } from "./meridian-routing"

export type RouteProvider = "claude" | "chatgpt"
export type Model = Pick<Provider.Model, "api" | "providerID" | "variants">

const routeIDs = ["anthropic", "anthropic-meridian", "anthropic-restricted", "openai", "openai-meridian"] as const
const availabilityPath = "/profiles/route-availability"
const claudePath = "/v1/messages"
const chatgptPath = "/v1/responses"

// `anthropic-cybersec` stays off auto-switch: security work waits for a CVP account.
export function routeProvider(providerID: string): RouteProvider | undefined {
  if (providerID === "anthropic" || providerID === "anthropic-meridian" || providerID === "anthropic-restricted")
    return "claude"
  if (providerID === "openai" || providerID === "openai-meridian") return "chatgpt"
}

export function matchesProvider(provider: RouteProvider, model: Model) {
  return routeProvider(model.providerID) === provider && model.api.npm === (provider === "claude" ? "@ai-sdk/anthropic" : "@ai-sdk/openai")
}

export function routeURLs(trust: TrustConfig, provider: RouteProvider, input: { readonly model: Model; readonly configuredBase?: unknown }) {
  if (!matchesProvider(provider, input.model)) return undefined
  const binding = trust.dataProxy
  const id = routeIDs.find((id) => id === input.model.providerID)
  const resource = id && binding?.inferencePaths[id]
  const origin = binding?.origin
  const base = typeof input.configuredBase === "string" && input.configuredBase !== "" ? input.configuredBase : input.model.api.url
  const mountedBase = base?.replace(/\/$/, "")
  const managed = origin && /^http:\/\/meridian-proxy\.localhost:[1-9][0-9]{0,4}$/.test(origin) &&
    URL.parse(origin)?.origin === origin && typeof resource === "string" &&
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
