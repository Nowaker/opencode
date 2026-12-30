import { createAnthropic } from "@ai-sdk/anthropic"
import { createOpenAI } from "@ai-sdk/openai"
import type { LanguageModelV3StreamPart } from "@ai-sdk/provider"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { expect, test } from "bun:test"
import { MessageV2 } from "../../src/session/message-v2"
import { SessionRetry } from "../../src/session/retry"

// What Meridian says ends a refusal has to get through the SDKs, which read a stream's error by a fixed list of fields.
const recovery = { kind: "wait", retry_at: "2030-01-01T00:00:00.000Z", reason: "account_spent" }
const said = { kind: "wait" as const, retryAt: Date.parse(recovery.retry_at), message: "Refused." }

const streamed = (events: readonly { type: string }[]) => Object.assign(
  async () => new Response(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  }), { preconnect: () => {} })
const models = {
  anthropic: (events: readonly { type: string }[]) => createAnthropic({ apiKey: "test", fetch: streamed(events) })("claude-opus-5-6"),
  openai: (events: readonly { type: string }[]) => createOpenAI({ apiKey: "test", fetch: streamed(events) }).responses("gpt-6.3-sol"),
}
const started = {
  anthropic: [
    { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-6", content: [],
      stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "half an ans" } },
  ],
  openai: [
    { type: "response.created", sequence_number: 0, response: { id: "resp_1", created_at: 1, model: "gpt-6.3-sol" } },
    { type: "response.output_item.added", sequence_number: 1, output_index: 0, item: { type: "message", id: "item_1" } },
    { type: "response.output_text.delta", sequence_number: 2, item_id: "item_1", delta: "half an ans" },
  ],
}
const failed = {
  anthropic: { type: "error", error: { type: "api_error", message: "Refused.", recovery } },
  openai: { type: "response.failed", sequence_number: 9, response: { id: "resp_1", error: { code: "server_error", message: "Refused.", recovery } } },
}

async function errorOf(provider: keyof typeof models, events: readonly { type: string }[]) {
  try {
    const { stream } = await models[provider](events).doStream({ prompt: [{ role: "user", content: [{ type: "text", text: "hi" }] }] })
    const parts = await Bun.readableStreamToArray<LanguageModelV3StreamPart>(stream)
    return parts.flatMap((part) => (part.type === "error" ? [part.error] : []))[0]
  } catch (error) {
    return error
  }
}

for (const provider of ["anthropic", "openai"] as const) {
  for (const [when, before] of [["before the answer", []], ["inside the answer", started[provider]]] as const) {
    test(`${provider}: a refusal ${when} says what ends it`, async () => {
      const error = await errorOf(provider, [...before, failed[provider]])
      expect(SessionRetry.recovery(MessageV2.fromError(error, { providerID: ProviderV2.ID.make(provider) }))).toEqual(said)
    })
  }
}
