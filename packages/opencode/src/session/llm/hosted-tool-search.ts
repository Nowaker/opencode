import type { LanguageModelV3CallOptions, LanguageModelV3FunctionTool, LanguageModelV3ToolResultPart } from "@ai-sdk/provider"
import type { ModelMessage } from "ai"
import { isDeepStrictEqual } from "node:util"
import { isRecord } from "@/util/record"
import { Option, Schema } from "effect"
import { z } from "zod"

const decodeJson = Schema.decodeUnknownOption(Schema.UnknownFromJsonString)
const storedTools = z.strictObject({ tools: z.array(z.record(z.string(), z.json())).min(1) })
const providerItemId = /^[A-Za-z0-9_-]+(?![\s\S])/

// Keep provenance out of provider metadata so native requests and SDK fallbacks retain their original shape.
export const hostedToolSearchOutputIds = new WeakMap<object, { readonly id: string; readonly text: string }>()

export function replayHostedToolSearch(params: LanguageModelV3CallOptions, history: readonly ModelMessage[]): LanguageModelV3CallOptions {
  const options = params.providerOptions?.openai
  if (options?.store !== false || options.conversation != null || options.previousResponseId != null) return params
  if (!params.tools?.some((tool) =>
    tool.type === "provider" && tool.id === "openai.tool_search" && tool.name === "tool_search" && tool.args.execution !== "client",
  )) return params

  const known = new Map<string, { readonly id: string; readonly text: string } | null>()
  const ids = new Map<string, number>()
  const count = (id: unknown) => {
    if (typeof id === "string") ids.set(id, (ids.get(id) ?? 0) + 1)
  }
  for (const message of history) {
    if (message.role !== "assistant" || !Array.isArray(message.content)) continue
    for (const part of message.content) {
      if (part.type !== "tool-result" || part.toolName !== "tool_search") continue
      const result = hostedToolSearchOutputIds.get(part)
      if (!result) continue
      count(result.id)
      known.set(part.toolCallId, known.has(part.toolCallId) ? null : result)
    }
  }
  if (!known.size) return params

  const calls = new Map<string, number>()
  for (const message of params.prompt) {
    if (!Array.isArray(message.content)) continue
    for (const part of message.content) {
      if ("providerOptions" in part) count(part.providerOptions?.openai?.itemId)
      if ("toolCallId" in part) count(part.toolCallId)
      if (part.type === "tool-call") calls.set(part.toolCallId, (calls.get(part.toolCallId) ?? 0) + 1)
      if ("approvalId" in part) count(part.approvalId)
    }
  }

  let live: Map<string, LanguageModelV3FunctionTool> | undefined
  const prompt = params.prompt.map((message) => {
    if (message.role !== "assistant") return message
    const results = new Map<string, LanguageModelV3ToolResultPart | null>()
    for (const part of message.content) {
      if (part.type !== "tool-result" || part.toolName !== "tool_search" || !known.has(part.toolCallId)) continue
      results.set(part.toolCallId, results.has(part.toolCallId) ? null : part)
    }
    if (!results.size) return message
    const hostedCalls = message.content.filter((part) => part.type === "tool-call" && part.toolName === "tool_search" && part.providerExecuted === true)
    if (hostedCalls.length !== results.size) return message
    const replacements = new Map<LanguageModelV3ToolResultPart, LanguageModelV3ToolResultPart>()
    for (const part of hostedCalls) {
      if (part.type !== "tool-call" || part.toolName !== "tool_search" || part.providerExecuted !== true ||
        calls.get(part.toolCallId) !== 1 || !part.toolCallId.startsWith("tsc_") || !providerItemId.test(part.toolCallId.slice(4)) ||
        !isRecord(part.input) || part.input.call_id !== null || !isRecord(part.input.arguments)) continue
      const result = results.get(part.toolCallId)
      const saved = known.get(part.toolCallId)
      if (!saved || !providerItemId.test(saved.id) || ids.get(saved.id) !== 1 ||
        result?.output.type !== "text" || result.output.value !== saved.text) continue
      const decoded = Option.getOrUndefined(decodeJson(saved.text))
      const stored = storedTools.safeParse(decoded)
      if (!stored.success || !isDeepStrictEqual(decoded, stored.data)) continue

      live ??= new Map(params.tools?.flatMap((tool) =>
        tool.type === "function" && tool.providerOptions?.openai?.deferLoading === true && tool.providerOptions.openai.namespace == null
          ? [[tool.name, tool] as const]
          : [],
      ))
      const names = new Set<string>()
      if (!stored.data.tools.every((definition) => {
        if (typeof definition.name !== "string" || names.has(definition.name)) return false
        names.add(definition.name)
        const tool = live?.get(definition.name)
        if (!tool) return false
        const expected = {
          type: "function",
          name: tool.name,
          ...(tool.description === undefined ? {} : { description: tool.description }),
          parameters: tool.inputSchema,
          ...(tool.strict === undefined && definition.strict === undefined ? {} : { strict: tool.strict ?? false }),
          ...(definition.output_schema === null ? { output_schema: null } : {}),
          defer_loading: true,
        }
        return isDeepStrictEqual(definition, expected)
      })) continue

      replacements.set(result, {
        ...result,
        output: { type: "json", value: stored.data },
        providerOptions: { ...result.providerOptions, openai: { ...result.providerOptions?.openai, itemId: saved.id } },
      })
    }
    return replacements.size === hostedCalls.length
      ? { ...message, content: message.content.map((part) => part.type === "tool-result" ? replacements.get(part) ?? part : part) }
      : message
  })
  return { ...params, prompt }
}
