export type Wire = "anthropic" | "openai" | "availability"
export type ToolReply = { readonly name: string; readonly input: unknown; readonly id?: string }
export type Reply = string | boolean | {
  readonly text?: string
  readonly reasoning?: string | { readonly text: string; readonly signature?: string; readonly encryptedContent?: string }
  readonly tool?: ToolReply
  readonly inputTokens?: number
  /** Refuse the request as too large for the model. */
  readonly tooLarge?: boolean
  readonly refusal?: boolean | "quota_exhausted" | "reserve_held" | "managed_pool_blocked"
  readonly ordinaryRefusal?: boolean
  /** Refuse as Meridian does when a loaner tier has no eligible profile. Tier requests come to `/loaner-tiers/v1` + the wire's path. */
  readonly tierEmpty?: boolean
  readonly claudeFailure?: "missing-proof" | "wrong-request" | "retryable" | "invalid-request" | "too-large"
  readonly omitResponseMarker?: boolean
  /** Fail as a provider that is down does, to be tried again at once. */
  readonly down?: boolean
  /** Break off after the text, before the answer is complete. */
  readonly brokenOff?: boolean
  readonly available?: boolean
  readonly routableAllotment?: number
  readonly observedAt?: number
  readonly wait?: Promise<void>
  /** An Anthropic stop_reason in place of the one the reply implies, such as one the SDK does not know. */
  readonly stopReason?: string
  /** Anthropic only: the stream stops after its tool call and, once `wait` resolves, ends with this error instead. */
  readonly breakAfterTool?: { readonly error: "refusal" | "overloaded"; readonly wait?: Promise<void> }
  /** OpenAI only: ChatGPT's safety filter refuses the request in this event, after the reply's tool call and once `wait` resolves. */
  readonly filtered?: { readonly event: "error" | "response.failed"; readonly wait?: Promise<void> }
  /** Anthropic only: the stream stands still in the middle of this call, which follows its tool call, and never ends. */
  readonly stallsInCall?: string
}
export type Captured = {
  readonly wire: Wire
  readonly method: string
  readonly path: string
  readonly query: Readonly<Record<string, string>>
  readonly headers: Readonly<Record<string, string | string[] | undefined>>
  readonly body: Record<string, unknown>
}

type StreamReply = Exclude<Reply, boolean | string>
const uuid = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i

function normalize(reply: Reply): StreamReply {
  if (typeof reply === "string") return { text: reply }
  if (typeof reply === "boolean") return { available: reply }
  return reply
}

function anthropic(reply: StreamReply, id: number) {
  const events: Record<string, unknown>[] = [
    { type: "message_start", message: { id: `msg_${id}`, type: "message", role: "assistant", model: "claude-fixture", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: reply.inputTokens ?? 3, output_tokens: 0 } } },
  ]
  let index = 0
  if (reply.reasoning) {
    const reasoning = typeof reply.reasoning === "string" ? { text: reply.reasoning } : reply.reasoning
    events.push(
      { type: "content_block_start", index, content_block: { type: "thinking", thinking: "" } },
      { type: "content_block_delta", index, delta: { type: "thinking_delta", thinking: reasoning.text } },
      { type: "content_block_delta", index, delta: { type: "signature_delta", signature: reasoning.signature ?? `fixture-signature-${id}` } },
      { type: "content_block_stop", index },
    )
    index++
  }
  if (reply.tool) {
    events.push(
      { type: "content_block_start", index, content_block: { type: "tool_use", id: reply.tool.id ?? `toolu_${id}`, name: reply.tool.name, input: {} } },
      { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: JSON.stringify(reply.tool.input) } },
      { type: "content_block_stop", index },
    )
    index++
  }
  if (reply.breakAfterTool) return events
  if (reply.stallsInCall) {
    events.push(
      { type: "content_block_start", index, content_block: { type: "tool_use", id: `toolu_${id}_half`, name: reply.stallsInCall, input: {} } },
      { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: '{"half":' } },
    )
    return events
  }
  if (reply.text !== undefined) {
    events.push(
      { type: "content_block_start", index, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index, delta: { type: "text_delta", text: reply.text } },
      { type: "content_block_stop", index },
    )
  }
  events.push(
    { type: "message_delta", delta: { stop_reason: reply.stopReason ?? (reply.tool ? "tool_use" : "end_turn"), stop_sequence: null }, usage: { output_tokens: 2 } },
    { type: "message_stop" },
  )
  return events
}

function openai(reply: StreamReply, id: number) {
  const events: Record<string, unknown>[] = [
    { type: "response.created", response: { id: `resp_${id}`, created_at: id, model: "gpt-fixture", status: "in_progress" } },
  ]
  let index = 0
  if (reply.reasoning) {
    const reasoning = typeof reply.reasoning === "string" ? { text: reply.reasoning } : reply.reasoning
    const itemID = `rs_${id}`
    const encryptedContent = reasoning.encryptedContent ?? `fixture-encrypted-${id}`
    events.push(
      { type: "response.output_item.added", output_index: index, item: { type: "reasoning", id: itemID, encrypted_content: encryptedContent } },
      { type: "response.reasoning_summary_part.added", item_id: itemID, summary_index: 0 },
      { type: "response.reasoning_summary_text.delta", item_id: itemID, summary_index: 0, delta: reasoning.text },
      { type: "response.reasoning_summary_part.done", item_id: itemID, summary_index: 0 },
      { type: "response.output_item.done", output_index: index, item: { type: "reasoning", id: itemID, encrypted_content: encryptedContent, summary: [{ type: "summary_text", text: reasoning.text }] } },
    )
    index++
  }
  if (reply.tool) {
    const itemID = `fc_${id}`
    const callID = reply.tool.id ?? `call_${id}`
    const args = JSON.stringify(reply.tool.input)
    events.push(
      { type: "response.output_item.added", output_index: index, item: { type: "function_call", id: itemID, call_id: callID, name: reply.tool.name, arguments: "" } },
      { type: "response.function_call_arguments.delta", item_id: itemID, output_index: index, delta: args },
      { type: "response.output_item.done", output_index: index, item: { type: "function_call", id: itemID, call_id: callID, name: reply.tool.name, arguments: args, status: "completed" } },
    )
    index++
  }
  if (reply.filtered) return events
  if (reply.text !== undefined) {
    const itemID = `msg_${id}`
    events.push(
      { type: "response.output_item.added", output_index: index, item: { type: "message", id: itemID, phase: "final_answer" } },
      { type: "response.output_text.delta", item_id: itemID, delta: reply.text },
      { type: "response.output_item.done", output_index: index, item: { type: "message", id: itemID, phase: "final_answer", content: [{ type: "output_text", text: reply.text, annotations: [] }] } },
    )
  }
  events.push({ type: "response.completed", response: { usage: { input_tokens: reply.inputTokens ?? 3, output_tokens: 2, output_tokens_details: { reasoning_tokens: 0 } } } })
  return events
}

const streamHeaders = { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" }

function eventStream(events: ReadonlyArray<Record<string, unknown>>) {
  return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), { headers: streamHeaders })
}

function stalledStream(events: ReadonlyArray<Record<string, unknown>>) {
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`))
    },
  }), { headers: streamHeaders })
}

function breakAfterTool(kind: NonNullable<StreamReply["breakAfterTool"]>["error"]) {
  return { type: "error", error: kind === "refusal"
    ? { type: "rate_limit_error", message: "No routable Claude account: 3 accounts spent (incident inc_1763330000000_7)" }
    : { type: "overloaded_error", message: "Overloaded" } }
}

function filterRefusal(event: NonNullable<StreamReply["filtered"]>["event"], id: number) {
  // The number looks like a server error, which would be worth another try.
  const refused = { code: "cyber_policy", message: "Flagged by the fixture's safety filter" }
  return event === "error"
    ? { type: event, sequence_number: 500, error: { type: "invalid_request", ...refused, param: null } }
    : { type: event, sequence_number: 500, response: { id: `resp_${id}`, status: "failed", error: refused } }
}

function brokenStream(events: ReadonlyArray<Record<string, unknown>>, last: Record<string, unknown>, wait?: Promise<void>) {
  const encoder = new TextEncoder()
  const line = (event: Record<string, unknown>) => encoder.encode(`data: ${JSON.stringify(event)}\n\n`)
  return new Response(new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const event of events) controller.enqueue(line(event))
      await wait
      controller.enqueue(line(last))
      controller.close()
    },
  }), { headers: streamHeaders })
}

async function requestBody(request: Request) {
  const value: unknown = await request.json()
  if (value === null || Array.isArray(value) || typeof value !== "object") throw new Error("Expected JSON object request body")
  return value as Record<string, unknown>
}

export function createProviderFixture(gptModel = "gpt-6.2-sol", port = 0, moreGptModels: readonly string[] = []) {
  const captured: Captured[] = []
  const unexpected: string[] = []
  const queues: Record<Wire, Reply[]> = { anthropic: [], openai: [], availability: [] }
  let id = 0
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    async fetch(request) {
      const url = new URL(request.url)
      const path = url.pathname.replace(/^\/loaner-tiers\/v1(?=\/)/, "")
      const query = Object.fromEntries(url.searchParams)
      if (request.method === "GET" && path === "/v1/models") return Response.json({ data: [gptModel, ...moreGptModels].map((id) => ({ id })) })
      if (request.method === "GET" && path === "/profiles/route-availability") {
        const capturedRequest: Captured = { wire: "availability", method: request.method, path, query, headers: Object.fromEntries(request.headers), body: {} }
        captured.push(capturedRequest)
        const queued = queues.availability.shift()
        const scripted = queued === undefined ? undefined : normalize(queued)
        return Response.json({
          version: 1,
          provider: query.provider ?? "chatgpt",
          model: query.model ?? "gpt-fixture",
          variant: query.variant ?? "high",
          available: scripted?.available ?? true,
          observed_at: scripted?.observedAt ?? Date.now(),
          routable_allotment: scripted?.routableAllotment ?? (scripted?.available === false ? 0 : 1),
        })
      }
      const wire: Wire | undefined = request.method === "POST" && path === "/v1/messages"
        ? "anthropic"
        : request.method === "POST" && path === "/v1/responses"
          ? "openai"
          : undefined
      if (!wire) {
        unexpected.push(`${request.method} ${url.pathname}${url.search}`)
        return Response.json({ error: "Unexpected fixture request" }, { status: 404 })
      }
      try {
        const body = await requestBody(request)
        captured.push({ wire, method: request.method, path, query, headers: Object.fromEntries(request.headers), body })
        const queued = queues[wire].shift()
        if (queued === undefined) return Response.json({ error: `No ${wire} fixture reply queued` }, { status: 409 })
        const reply = normalize(queued)
        if (reply.wait) await reply.wait
        id++
        if (wire === "anthropic" && reply.claudeFailure === "retryable") {
          return Response.json({ type: "error", error: { type: "api_error", message: "Inference outcome unknown" } }, { status: 500 })
        }
        if (wire === "anthropic" && reply.claudeFailure === "too-large") {
          return Response.json({ type: "error", error: { type: "invalid_request_error", message: "prompt is too long: 210000 tokens > 200000 maximum" } }, { status: 400 })
        }
        if (wire === "anthropic" && reply.claudeFailure === "invalid-request") {
          return Response.json({ type: "error", error: { type: "invalid_request_error", message: "Fixture rejected the request" } }, { status: 400 })
        }
        if (wire === "openai" && reply.ordinaryRefusal) {
          return Response.json({
            error: {
              type: "rate_limit_error",
              code: "no_routable_account",
              message: "No routable GPT account: pinned fixture",
            },
          }, { status: 429 })
        }

        if (reply.tierEmpty) return Response.json({ error: { code: "loaner_tier_unavailable", reason: "tier_empty", message: "No eligible profile" } },
          { status: 503, headers: { "x-meridian-loaner-tier-refusal": "tier_empty" } })
        if (reply.down) {
          return Response.json({ type: "error", error: { type: "api_error", message: "Service unavailable" } }, { status: 503, headers: { "retry-after-ms": "1" } })
        }
        if (reply.tooLarge) return Response.json({ error: { type: "invalid_request_error", message: "request entity too large" } }, { status: 413 })
        if (reply.refusal) {
          const requestID = request.headers.get("x-request-id")
          if (!requestID || !uuid.test(requestID)) return Response.json({ error: "Refusal requires the exact request UUID" }, { status: 409 })
          const reason = reply.refusal === true ? "quota_exhausted" : reply.refusal
          if (wire === "anthropic") {
            return Response.json({
              type: "error",
              error: {
                type: "rate_limit_error",
                code: "no_routable_account",
                request_id: reply.claudeFailure === "wrong-request" ? crypto.randomUUID() : requestID,
                route_refusal: reply.claudeFailure === "missing-proof" ? undefined :
                  { version: 1, phase: "before_inference", sent: false, provider: "claude", model: body.model, reason },
              },
            }, { status: 429, headers: reason === "managed_pool_blocked" && !reply.omitResponseMarker ? { "x-meridian-route-refusal": "1" } : {} })
          }
          const effort = (body.reasoning as { effort?: unknown } | undefined)?.effort
          if (request.headers.get("x-meridian-route-refusal") !== "1" || typeof effort !== "string") {
            return Response.json({ error: "GPT refusal requires its request fence and reasoning effort" }, { status: 409 })
          }
          return Response.json({
            error: {
              type: "rate_limit_error",
              code: "no_routable_account",
              request_id: requestID,
              route_refusal: { version: 1, phase: "before_inference", sent: false, provider: "chatgpt", model: body.model, variant: effort, reason },
            },
          }, { status: 429, headers: reply.omitResponseMarker ? {} : { "x-meridian-route-refusal": "1" } })
        }
        if (wire === "anthropic" && reply.breakAfterTool)
          return brokenStream(anthropic(reply, id), breakAfterTool(reply.breakAfterTool.error), reply.breakAfterTool.wait)
        if (wire === "openai" && reply.filtered)
          return brokenStream(openai(reply, id), filterRefusal(reply.filtered.event, id), reply.filtered.wait)
        if (wire === "anthropic" && reply.stallsInCall) return stalledStream(anthropic(reply, id))
        const events = wire === "anthropic" ? anthropic(reply, id) : openai(reply, id)
        if (!reply.brokenOff) return eventStream(events)
        const end = events.findIndex(({ type }) => type === "content_block_stop" || type === "response.output_item.done")
        return eventStream([...events.slice(0, end), {
          type: "error", sequence_number: end, error: { type: "overloaded_error", code: "server_is_overloaded", message: "Overloaded" },
        }])
      } catch (error) {
        return Response.json({ error: String(error) }, { status: 400 })
      }
    },
  })
  return {
    url: server.url,
    captured,
    unexpected,
    enqueue(wire: Wire, ...replies: Reply[]) { queues[wire].push(...replies) },
    async close() { await server.stop(true) },
  }
}
