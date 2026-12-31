import { AsyncLocalStorage } from "node:async_hooks"
import { Option, Schema } from "effect"
import { isRecord } from "@/util/record"

export type DispatchObserver = (longRunningHostedWorkPossible: boolean) => void
type Fetch = typeof globalThis.fetch
type FetchCall = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
type Protocol = "messages" | "responses" | "chat/completions"
const decode = Schema.decodeUnknownOption(Schema.UnknownFromJsonString)
const current = new AsyncLocalStorage<DispatchObserver>()
const owned = new WeakSet<FetchCall>()

function protocol(url: RequestInfo | URL, adapter: string): Protocol | undefined {
  const value = url instanceof Request ? url.url : url.toString()
  if (!URL.canParse(value)) return undefined
  const path = new URL(value).pathname
  if (adapter === "@ai-sdk/anthropic" && path.endsWith("/messages")) return "messages"
  if (adapter === "@ai-sdk/openai" && path.endsWith("/responses")) return "responses"
  if ((adapter === "@ai-sdk/openai" || adapter === "@ai-sdk/openai-compatible") && path.endsWith("/chat/completions"))
    return "chat/completions"
}

function possible(protocol: Protocol | undefined, text: unknown): boolean {
  if (!protocol) return true
  const value = Option.getOrUndefined(decode(text instanceof Uint8Array ? new TextDecoder().decode(text) : text))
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

export function observeFetch<F extends FetchCall>(fetch: F, input: { observer?: DispatchObserver; adapter: string; custom?: boolean }): F {
  if (!input.observer) return fetch
  const observer = input.observer
  return Object.assign((url: RequestInfo | URL, init?: RequestInit) => {
    const signal = init?.signal ?? (url instanceof Request ? url.signal : undefined)
    if (signal?.aborted) return Promise.reject(signal.reason)
    if (input.custom && owned.has(fetch)) return current.run(observer, () => fetch(url, init))
    observer(possible(input.custom ? undefined : protocol(url, input.adapter), init?.body))
    return fetch(url, init)
  }, fetch)
}

export function codexFetch(fetch: Fetch): Fetch {
  return Object.assign((url: RequestInfo | URL, init?: RequestInit) => {
    const signal = init?.signal ?? (url instanceof Request ? url.signal : undefined)
    if (signal?.aborted) return Promise.reject(signal.reason)
    const observer = current.getStore()
    observer?.(possible(protocol(url, "@ai-sdk/openai"), init?.body))
    return fetch(url, init)
  }, fetch)
}

export function codexFrame(text: string) {
  current.getStore()?.(possible("responses", text))
}
