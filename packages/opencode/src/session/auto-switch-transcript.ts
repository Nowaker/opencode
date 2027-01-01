import type { SessionV1 } from "@opencode-ai/core/v1/session"
import { asSchema, type ModelMessage, type Tool } from "ai"
import type { Provider } from "@/provider/provider"
import { isRecord } from "@/util/record"
import { MeridianRouting } from "@/provider/meridian-routing"
import { upstreamProvider } from "@/provider/meridian-endpoints"
import { MessageV2 } from "./message-v2"

export type BlockReason =
  | "context-budget"
  | "hosted-tool"
  | "incomplete-tool"
  | "unsafe-history"
  | "unsupported-media"
  | "unsupported-output"
  | "unsupported-tool"
type Blocked = { readonly kind: "blocked"; readonly reason: BlockReason }

type ProjectionInput = {
  readonly messages: SessionV1.WithParts[]
  readonly model: Pick<Provider.Model, "providerID"> & {
    readonly api: Pick<Provider.Model["api"], "npm">
    readonly capabilities: {
      readonly input: Pick<Provider.Model["capabilities"]["input"], "text"> & { readonly image?: boolean; readonly pdf?: boolean }
      readonly output: Pick<Provider.Model["capabilities"]["output"], "text">
      readonly toolcall: boolean
    }
  }
}

type BudgetInput = {
  readonly messages: readonly ModelMessage[]
  readonly system: readonly string[]
  readonly tools: Readonly<Record<string, Tool>>
  readonly model: Pick<Provider.Model, "limit"> & {
    readonly api: Pick<Provider.Model["api"], "npm">
    readonly capabilities: Pick<Provider.Model["capabilities"], "toolcall">
  }
  readonly maxOutputTokens: number | undefined
  readonly options?: Readonly<Record<string, unknown>>
}

const blocked = (reason: BlockReason): Blocked => ({ kind: "blocked", reason })
const toolName = /^[A-Za-z0-9_-]{1,64}$/

/**
 * What a session that has switched sends, at home and away: all it holds but what the respective other provider
 * thought, and its searches for tools, which only loaded definitions there.
 */
export function withoutForeignReasoning(messages: SessionV1.WithParts[], model: ProjectionInput["model"]) {
  const destination = MeridianRouting.routeProvider(model.providerID)
  if (!destination) return messages
  return messages.map((message) => {
    const origin = message.info.role === "assistant" && MeridianRouting.routeProvider(message.info.providerID)
    if (!origin || origin === destination) return message
    return { ...message, parts: message.parts.filter((part) => part.type !== "reasoning" && !isToolSearch(part)) }
  })
}

/**
 * Whether this is the first request to Claude behind a step of the other provider. Meridian goes on from its own copy
 * of a session it knows and sends only what the user added, so it has to be told to take the whole history. It holds for
 * pools that never switch by themselves too, as a person can change the model. What the other provider only thought is
 * not sent, so nothing is missing then.
 */
export function claudeMissesStep(messages: SessionV1.WithParts[], model: ProjectionInput["model"]) {
  if (servedBy(model.providerID) !== "claude") return false
  const last = messages.findLast((message) => {
    if (message.info.role !== "assistant") return false
    const parts = MessageV2.replayable(message)
    return servedBy(message.info.providerID) === "chatgpt"
      ? parts.some((part) => part.type === "tool" || (part.type === "text" && part.text.trim() !== ""))
      : parts.length > 0
  })
  return last?.info.role === "assistant" && servedBy(last.info.providerID) === "chatgpt"
}

const servedBy = (providerID: string) => MeridianRouting.routeProvider(upstreamProvider(providerID))

/**
 * Whether the turn goes on from tool calls that the other provider began and that no reasoning has followed since. A
 * model with manual thinking refuses to think on from there.
 */
export function continuesForeignCalls(messages: SessionV1.WithParts[], model: ProjectionInput["model"]) {
  const destination = MeridianRouting.routeProvider(model.providerID)
  for (const { info, parts } of messages.toReversed()) {
    if (info.role !== "assistant") continue
    if (!parts.some((part) => part.type === "tool")) return false
    const origin = MeridianRouting.routeProvider(info.providerID)
    if (origin && origin !== destination) return true
    if (parts.some((part) => part.type === "reasoning")) return false
  }
  return false
}

/**
 * Why the history can't be sent to the other provider, if it can't. Apart from this, a session sends there what it
 * sends at home: all but what the respective other provider thought.
 */
export function cannotCross(input: ProjectionInput): BlockReason | undefined {
  const capabilities = input.model.capabilities
  if (input.model.api.npm !== "@ai-sdk/anthropic" && input.model.api.npm !== "@ai-sdk/openai") return "unsafe-history"
  if (!capabilities.input.text || !capabilities.output.text) return "unsupported-output"

  const destination = MeridianRouting.routeProvider(input.model.providerID)
  const takes = (mime: string) => mime.startsWith("image/") ? !!capabilities.input.image
    : mime === "application/pdf" ? !!capabilities.input.pdf : !/^(audio|video)\//.test(mime)
  for (const message of MessageV2.withoutFailedCompactions(input.messages)) {
    const info = message.info
    // A step that provider made itself goes back to it as it was.
    const own = info.role === "assistant" && !!destination && MeridianRouting.routeProvider(info.providerID) === destination
    const assistant = info.role === "assistant" ? info : undefined
    if (info.role === "user" && info.format?.type === "json_schema") return "unsupported-output"
    if (assistant?.structured !== undefined) return "unsupported-output"

    const seen = new Set<string>()
    for (const part of MessageV2.replayable(message)) {
      switch (part.type) {
        case "text":
          if ((!assistant && part.ignored) || part.text === "") continue
          if (hasEvidence(part.metadata?.openai?.annotations) || hasEvidence(part.metadata?.anthropic?.citations)) {
            return "unsafe-history"
          }
          continue
        case "tool": {
          if (!assistant) return "unsafe-history"
          if (own) continue
          if (isToolSearch(part)) continue
          const caller: unknown = part.metadata?.anthropic?.caller?.type
          if (
            part.metadata?.providerExecuted ||
            (caller != null && caller !== "direct")
          ) {
            return "hosted-tool"
          }
          if (!capabilities.toolcall || !toolName.test(part.tool)) {
            return "unsupported-tool"
          }
          if (typeof part.callID !== "string" || !part.callID || seen.has(part.callID)) return "incomplete-tool"
          seen.add(part.callID)
          // A call that failed or was interrupted is over and stays so. One that is pending or running has no outcome yet.
          if (part.state.status !== "completed" && part.state.status !== "error") return "incomplete-tool"
          if (!isRecord(part.state.input) || !isPortableJson(part.state.input)) return "incomplete-tool"
          if (part.state.status === "completed" && !part.state.time.compacted &&
            part.state.attachments?.some((attachment) => !takes(attachment.mime))) return "unsupported-media"
          continue
        }
        case "reasoning":
        case "step-finish":
        case "patch":
        case "snapshot":
        case "retry":
          continue
        case "file":
          if (!assistant && !takes(part.mime)) return "unsupported-media"
          continue
        case "step-start":
        case "compaction":
        case "agent":
        case "subtask":
          continue
        default:
          return unknownPart(part)
      }
    }
  }
}

// How many bytes of a request make one token, at least. In 95% of about a thousand real sessions, Claude counted one
// for 1.7 bytes or more, GPT for 3.4 or more (2026-12-23); these leave some margin. An estimate too low costs one refused request, one too high
// keeps the session from switching.
const bytesPerToken = { claude: 1.5, gpt: 3 }
// A picture costs by its size on screen, not by the bytes it is sent as. A PDF costs by its pages, so its bytes count.
const PICTURE_TOKENS = 4096

// Budget the prepared request, not the old provider's recorded tokens: the two count the same text differently.
export async function checkBudget(input: BudgetInput): Promise<Blocked | { readonly kind: "fits" }> {
  const limit = input.model.limit
  const output = input.maxOutputTokens
  if (
    !Number.isSafeInteger(limit.context) ||
    !Number.isSafeInteger(limit.output) ||
    (limit.input !== undefined && !Number.isSafeInteger(limit.input)) ||
    output === undefined ||
    !Number.isSafeInteger(output) ||
    output <= 0 ||
    output > limit.output
  ) {
    return blocked("context-budget")
  }
  const capacity = Math.min(limit.context - output, limit.input ?? limit.context)
  if (capacity <= 0) return blocked("context-budget")

  const options = input.options
  if (options?.mcpServers != null || options?.container != null) return blocked("hosted-tool")
  if (
    options?.previousResponseId != null ||
    options?.conversation != null ||
    options?.truncation === "auto" ||
    options?.contextManagement != null ||
    options?.systemMessageMode === "remove"
  ) {
    return blocked("unsafe-history")
  }

  try {
    const density = input.model.api.npm === "@ai-sdk/anthropic" ? bytesPerToken.claude : bytesPerToken.gpt
    const tokens = (value: unknown) => {
      let pictures = 0
      const text = JSON.stringify(value, function (this: unknown, key, item: unknown) {
        if ((key !== "data" && key !== "image") || !isPicture(this)) return item
        pictures++
        return ""
      })
      return Buffer.byteLength(text) / density + pictures * PICTURE_TOKENS
    }
    // The prepared messages or instructions already hold the system text.
    const placed = options?.instructions != null || input.messages.some((message) => message.role === "system")
    let remaining = capacity - 1024 - (placed ? 0 : tokens(input.system)) - tokens(options ?? {})
    for (const message of input.messages) {
      const parts = typeof message.content === "string" ? [message.content] : message.content
      for (const part of parts) {
        remaining -= tokens(part)
      }
      if (remaining < 0) return blocked("context-budget")
    }
    for (const [name, tool] of Object.entries(input.tools)) {
      // The other provider's own tool search comes with it, as when a person picks that model.
      if (tool.type === "provider") continue
      if (!input.model.capabilities.toolcall || !toolName.test(name)) return blocked("unsupported-tool")
      // The schema of a deferred tool stays out of the context until the model searches for it.
      const deferred = Object.values(tool.providerOptions ?? {}).some((value) => value.deferLoading)
      const schema = deferred ? undefined : await asSchema(tool.inputSchema).jsonSchema
      remaining -= tokens({ name, description: tool.description, schema, options: tool.providerOptions })
      if (remaining < 0) return blocked("context-budget")
    }
    return remaining >= 0 ? { kind: "fits" } : blocked("context-budget")
  } catch (error) {
    if (error instanceof Error) return blocked("context-budget")
    throw error
  }
}

function unknownPart(_part: never): BlockReason {
  return "unsafe-history"
}

export async function keepRequestTail(input: BudgetInput, tail: string): Promise<string | undefined> {
  if ((await checkBudget(input)).kind !== "fits") return undefined
  const messages: ModelMessage[] = [...input.messages, { role: "user", content: tail }]
  return (await checkBudget({ ...input, messages })).kind === "fits" ? tail : undefined
}

// The prepared request holds a picture as an image or file part, or inside the output of a tool.
function isPicture(part: unknown) {
  if (!isRecord(part)) return false
  return part.type === "image" || (typeof part.mediaType === "string" && part.mediaType.startsWith("image/"))
}

function isToolSearch(part: SessionV1.Part) {
  return part.type === "tool" && part.tool === "tool_search" && !!part.metadata?.providerExecuted
}

function hasEvidence(value: unknown) {
  return value != null && !(Array.isArray(value) && value.length === 0)
}

function isPortableJson(value: unknown, depth = 0): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true
  if (typeof value === "number") return Number.isFinite(value) && !Object.is(value, -0)
  if (depth > 64 || typeof value !== "object" || value === null) return false
  if (Array.isArray(value)) {
    return (
      Object.keys(value).length === value.length && Array.from(value).every((item) => isPortableJson(item, depth + 1))
    )
  }
  const prototype = Object.getPrototypeOf(value)
  return (
    (prototype === Object.prototype || prototype === null) &&
    Object.values(value).every((item) => isPortableJson(item, depth + 1))
  )
}

export * as AutoSwitchTranscript from "./auto-switch-transcript"
