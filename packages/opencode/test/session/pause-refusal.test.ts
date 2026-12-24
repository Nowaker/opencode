import { describe, expect, test } from "bun:test"
import { Option, Schema } from "effect"
import { SessionPause } from "../../src/session/pause"

const message = "No routable Claude account: 3 accounts spent, 1 reserve held (incident inc_1763330000000_7)"
const inner = {
  type: "rate_limit_error",
  code: "no_routable_account",
  message,
  reset_at: "2026-11-16T23:00:00.000Z",
  incident_id: "inc_1763330000000_7",
  request_id: "req_abc",
  profiles: [{ id: "work", reason: "spent", resets_at: null }],
}

describe("SessionPause.refusal", () => {
  test("a refusal before the stream keeps every Meridian field of the 429 body", () => {
    const error = {
      name: "APIError",
      data: {
        message,
        statusCode: 429,
        isRetryable: true,
        responseHeaders: { "retry-after": "60" },
        responseBody: JSON.stringify({ type: "error", error: inner }),
      },
    }
    expect(SessionPause.refusal(error)).toEqual({
      code: "no_routable_account",
      message,
      incident_id: "inc_1763330000000_7",
      request_id: "req_abc",
      reset_at: "2026-11-16T23:00:00.000Z",
      profiles: [{ id: "work", reason: "spent", resets_at: null }],
      api_error: { name: "APIError", statusCode: 429 },
    })
  })

  test("a refusal as the stream's first chunk, stripped by the Anthropic SDK, matches on the prefix", () => {
    // The shape @ai-sdk/anthropic throws for an SSE error frame before any content, as stored on 2026-11-16.
    const error = {
      name: "APIError",
      data: {
        message,
        statusCode: 500,
        isRetryable: false,
        responseBody: JSON.stringify({ type: "rate_limit_error", message }),
        metadata: { url: "http://meridian-proxy.localhost:3450/messages" },
      },
    }
    expect(SessionPause.refusal(error)).toEqual({
      code: "no_routable_account",
      message,
      incident_id: "inc_1763330000000_7",
      api_error: { name: "APIError", statusCode: 500 },
    })
  })

  test("a refusal later in the stream, recorded as an unknown error, matches on the prefix", () => {
    const error = { name: "UnknownError", data: { message: JSON.stringify({ type: "rate_limit_error", message }) } }
    expect(SessionPause.refusal(error)?.incident_id).toBe("inc_1763330000000_7")
    expect(SessionPause.refusal(error)?.message).toBe(message)
  })

  test("a message that only contains the prefix is a refusal without an incident", () => {
    const error = { name: "APIError", data: { message: "Too Many Requests: No routable Claude account: all spent" } }
    expect(SessionPause.refusal(error)).toEqual({
      code: "no_routable_account",
      message: "No routable Claude account: all spent",
      api_error: { name: "APIError" },
    })
  })

  test("profiles keep only their id, reason and reset, and a profile without an id is left out", () => {
    const error = {
      name: "APIError",
      data: {
        message,
        statusCode: 429,
        responseBody: JSON.stringify({
          type: "error",
          error: {
            ...inner,
            profiles: [{ id: "work", reason: "spent", resets_at: "2026-11-17T00:00:00.000Z", usage: { five_hour: 100 } }, { reason: "spent" }, "work"],
          },
        }),
      },
    }
    expect(SessionPause.refusal(error)?.profiles).toEqual([
      { id: "work", reason: "spent", resets_at: "2026-11-17T00:00:00.000Z" },
    ])
  })

  test("a pause an older build wrote with the whole provider error still decodes", () => {
    const api_error = { name: "APIError", data: { message, statusCode: 429, responseBody: JSON.stringify({ error: inner }) } }
    const refusal = { code: "no_routable_account", message, profiles: [{ id: "work", reason: "spent", resets_at: null, extra: 1 }], api_error }
    const pause = { at: 1, mode: "soft", state: "paused", source: { kind: "api" }, reason: message, error: refusal }
    expect(Option.getOrUndefined(Schema.decodeUnknownOption(SessionPause.Info)(pause))?.error?.api_error).toEqual(api_error)
  })

  test("other errors are not refusals", () => {
    const errors = [
      {
        name: "APIError",
        data: {
          message: "Claude Max rate limit reached. Wait a moment and try again.",
          statusCode: 500,
          isRetryable: false,
          responseBody: JSON.stringify({
            type: "rate_limit_error",
            message: "Claude Max rate limit reached. Wait a moment and try again.",
          }),
        },
      },
      {
        name: "APIError",
        data: {
          message: "Rate limited",
          statusCode: 429,
          responseBody: JSON.stringify({ type: "error", error: { type: "rate_limit_error", code: "rate_limited" } }),
        },
      },
      { name: "UnknownError", data: { message: "boom" } },
      { name: "ContextOverflowError", data: { message: "Input exceeds context window of this model" } },
    ]
    expect(errors.map((error) => SessionPause.refusal(error))).toEqual([undefined, undefined, undefined, undefined])
  })

  test("decodes a persisted tier park without losing its exact attempted variant", () => {
    const code = "loaner_tier_unavailable"
    const model = { providerID: "openai-unrestricted", modelID: "gpt-6.2-sol", variant: "xhigh" }
    const pause = {
      at: 1, mode: "soft", state: "paused", source: { kind: "api", client: code },
      error: { code, model, message: "Tier empty", api_error: { statusCode: 503 } },
    }
    expect(Option.getOrUndefined(Schema.decodeUnknownOption(SessionPause.Info)(pause))?.error).toMatchObject({ code, model })
  })

  test("malformed Meridian fields are left out, so the stored pause stays decodable", () => {
    const error = {
      name: "APIError",
      data: {
        message,
        statusCode: 429,
        responseBody: JSON.stringify({
          type: "error",
          error: { ...inner, incident_id: 7, request_id: null, reset_at: 1763330000000, profiles: "spent" },
        }),
      },
    }
    const refusal = SessionPause.refusal(error)
    expect(refusal?.incident_id).toBe("inc_1763330000000_7")
    expect(refusal && "request_id" in refusal).toBe(false)
    expect(refusal && "reset_at" in refusal).toBe(false)
    expect(refusal && "profiles" in refusal).toBe(false)
    const pause = { at: 1, mode: "soft", state: "paused", source: { kind: "api" }, reason: message, error: refusal }
    expect(Option.isSome(Schema.decodeUnknownOption(SessionPause.Info)(pause))).toBe(true)
  })
})

test("only the TUI, Portal, voice and the pause command outside a session pause for a person", () => {
  const person: SessionPause.Source[] = [
    { kind: "tui" },
    { kind: "api", client: "portal", machine: "mini" },
    { kind: "api", tool: "voice", client: "phone" },
    { kind: "tool", tool: "vibeterm_pause_turn", machine: "mini" },
  ]
  const program: SessionPause.Source[] = [
    { kind: "api" },
    { kind: "api", client: SessionPause.REFUSAL_CODE },
    { kind: "tool", tool: "vibeterm_schedule_meridian_restart", machine: "mini" },
    { kind: "tool", tool: "vibeterm_schedule_tmux_restart", machine: "mini" },
    { kind: "tool", tool: "vibeterm_pause_turn", sessionID: "ses_other" },
    { kind: "tool", tool: "vibeterm_pause_turn", client: "vibeterm.session.transfer:job" },
  ]
  expect(person.filter(SessionPause.byPerson)).toEqual(person)
  expect(program.filter(SessionPause.byPerson)).toEqual([])
})
