import { AsyncLocalStorage } from "node:async_hooks"
import { Option, Schema } from "effect"
import { isRecord } from "@/util/record"
import type { MeridianRouting } from "./meridian-routing"
import { MeridianAttribution } from "./meridian-attribution"

export type DispatchObserver = (longRunningHostedWorkPossible: boolean) => void
type Fetch = typeof globalThis.fetch
type FetchCall = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
type Protocol = "messages" | "responses" | "chat/completions"
const decode = Schema.decodeUnknownOption(Schema.UnknownFromJsonString)
const current = new AsyncLocalStorage<DispatchObserver>()
const decoded = new AsyncLocalStorage<{ text: string; value: unknown }>()
const owned = new WeakSet<FetchCall>()

export const CODEX_API_ENDPOINT = "https://chatgpt.com/backend-api/codex/responses"

function protocol(input: RequestInfo | URL, init?: RequestInit, transport?: MeridianRouting.Transport): Protocol | undefined {
  const url = URL.parse(input instanceof Request ? input.url : input.toString())
  if (!url) return
  if (transport && url.href === transport.endpoint.href &&
    (url.protocol !== "http:" || MeridianAttribution.directCleartext(url, init)))
    return transport.type === "claude" ? "messages" : "responses"
  if (url.href === "https://api.anthropic.com/v1/messages") return "messages"
  if (url.href === "https://api.openai.com/v1/chat/completions") return "chat/completions"
  if (url.href === "https://api.openai.com/v1/responses" || url.href === CODEX_API_ENDPOINT) return "responses"
  if (MeridianAttribution.allowsInference(url, init)) {
    if (url.pathname.endsWith("/messages")) return "messages"
    if (url.pathname.endsWith("/responses")) return "responses"
    if (url.pathname.endsWith("/chat/completions")) return "chat/completions"
  }
}

export function decodeWireBody(text: unknown): unknown {
  return Option.getOrUndefined(decode(text instanceof Uint8Array ? new TextDecoder().decode(text) : text))
}

export function withDecodedWireBody<T>(text: string, value: unknown, send: () => T): T {
  return decoded.run({ text, value }, send)
}

export function hostedWorkPossible(protocol: Protocol | undefined, value: unknown): boolean {
  if (!protocol) return true
  if (!isRecord(value) || typeof value.model !== "string") return true
  if (protocol === "responses" ? !(Array.isArray(value.input) || typeof value.input === "string") : !Array.isArray(value.messages)) return true
  if (protocol === "messages" && value.mcp_servers !== undefined &&
    (!Array.isArray(value.mcp_servers) || value.mcp_servers.length > 0)) return true
  const tools = (items: unknown) => Array.isArray(items) && items.every((tool: unknown) => {
    if (!isRecord(tool)) return false
    switch (protocol) {
      case "messages":
        if (tool.type === "tool_search_tool_regex_20251119" || tool.type === "tool_search_tool_bm25_20251119") return true
        return (tool.type === undefined || tool.type === "custom") && typeof tool.name === "string" && isRecord(tool.input_schema)
      case "responses":
        if (tool.type === "tool_search") return true
        return tool.type === "function" && typeof tool.name === "string" && isRecord(tool.parameters)
      case "chat/completions":
        return tool.type === "function" && isRecord(tool.function) && typeof tool.function.name === "string" && isRecord(tool.function.parameters)
    }
  })
  if (value.tools !== undefined && !tools(value.tools)) return true
  return protocol === "responses" && Array.isArray(value.input) && value.input.some((item: unknown) =>
    isRecord(item) && item.type === "tool_search_output" && !tools(item.tools),
  )
}

export function ownedFetch<F extends FetchCall>(fetch: F): F {
  owned.add(fetch)
  return fetch
}

function revokeOnRedirect(pending: Promise<Response>, observer: DispatchObserver, possible: boolean) {
  if (possible) return pending
  return pending.then((response) => {
    if (response.redirected) observer(true)
    return response
  })
}

export function observeFetch<F extends FetchCall>(fetch: F, input: { observer?: DispatchObserver; transport?: MeridianRouting.Transport; custom?: boolean }): F {
  if (!input.observer) return fetch
  const observer = input.observer
  return Object.assign((url: RequestInfo | URL, init?: RequestInit) => {
    const signal = init?.signal ?? (url instanceof Request ? url.signal : undefined)
    if (signal?.aborted) return Promise.reject(signal.reason)
    if (input.custom && owned.has(fetch)) return current.run(observer, () => fetch(url, init))
    const known = !input.custom && init?.method === "POST" ? protocol(url, init, input.transport) : undefined
    const body = decoded.getStore()
    const possible = !known || hostedWorkPossible(known, body && body.text === init?.body ? body.value : decodeWireBody(init?.body))
    observer(possible)
    return revokeOnRedirect(fetch(url, init), observer, possible)
  }, fetch)
}

export function codexFetch(fetch: Fetch) {
  return Object.assign((url: RequestInfo | URL, init?: RequestInit, decoded?: { value: unknown }) => {
    const observer = current.getStore()
    const signal = init?.signal ?? (url instanceof Request ? url.signal : undefined)
    if (signal?.aborted) return Promise.reject(signal.reason)
    if (!observer) return fetch(url, init)
    const known = init?.method === "POST" ? protocol(url, init) : undefined
    const possible = !known || hostedWorkPossible(known, decoded ? decoded.value : decodeWireBody(init?.body))
    observer(possible)
    return revokeOnRedirect(fetch(url, init), observer, possible)
  }, fetch)
}

export function codexFrame(url: string, value: unknown) {
  const observer = current.getStore()
  if (!observer) return
  const endpoint = URL.parse(url)
  const secure = endpoint?.protocol === "wss:"
  if (secure) endpoint.protocol = "https:"
  observer(hostedWorkPossible(secure && protocol(endpoint) === "responses" && isRecord(value) && value.type === "response.create" ? "responses" : undefined, value))
}
