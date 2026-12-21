import { AnthropicMessages } from "../protocols/anthropic-messages.js"
import { Provider } from "../provider.js"
import { ToolDefinition } from "../schema/index.js"
import catalog from "./catalog/anthropic.json" with { type: "json" }

export type AnthropicOptionsInput = AnthropicMessages.OptionsInput
export type AnthropicNativeOptionsInput = AnthropicMessages.NativeOptionsInput
export type AnthropicThinkingInput = AnthropicMessages.ThinkingInput

/** Anthropic, authenticated by an `x-api-key` (`ANTHROPIC_API_KEY`) or a bearer `authToken`. */
export const anthropic = (
  settings: Provider.Settings<AnthropicMessages.NativeOptionsInput> & Provider.AuthTokenSettings = {},
) =>
  Provider.make({
    id: "anthropic",
    name: "Anthropic",
    baseURL: AnthropicMessages.DEFAULT_BASE_URL,
    auth: Provider.apiKey("ANTHROPIC_API_KEY", { header: "x-api-key", authToken: true }),
    catalog,
    apis: { language: AnthropicMessages.api.with<AnthropicMessages.NativeOptionsInput>({}) },
  })(settings)

export type Settings = Provider.SettingsOf<typeof anthropic>

export const toolSearch = (options: { readonly variant?: "regex" | "bm25" } = {}) => {
  const name = `tool_search_tool_${options.variant ?? "regex"}`
  return ToolDefinition.make({
    name,
    description: "Search deferred tools using Anthropic's hosted tool search.",
    inputSchema: { type: "object", properties: {} },
    native: { anthropic: { type: `${name}_20251119`, name } },
  })
}

export const model = Provider.entrypoint(anthropic)

export * as Anthropic from "./anthropic.js"
