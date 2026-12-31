import { SqliteFailure } from "@opencode-ai/core/database/sqlite-error"
import type { NamedError } from "@opencode-ai/core/util/error"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { Cause, Clock, Duration, Effect, Schedule } from "effect"
import { ProviderError } from "@/provider/error"
import { MessageV2 } from "./message-v2"
import { SessionPause } from "./pause"
import { iife } from "@/util/iife"
import { isRecord } from "@/util/record"

export type Err = ReturnType<NamedError["toObject"]>

export const GO_UPSELL_MESSAGE = "Free usage exceeded, subscribe to Go"
export const GO_UPSELL_URL = "https://opencode.ai/go"
export type RetryReason = "free_tier_limit" | "account_rate_limit" | (string & {})

export type Retryable = {
  message: string
  action?: {
    reason: RetryReason
    provider: string
    title: string
    message: string
    label: string
    link?: string
  }
}

export const RETRY_INITIAL_DELAY = 2000
export const RETRY_BACKOFF_FACTOR = 2
export const RETRY_JITTER_FACTOR = 0.25
export const RETRY_MAX_DELAY_NO_HEADERS = 30_000 // 30 seconds
export const RETRY_MAX_DELAY = 2_147_483_647 // max 32-bit signed integer for setTimeout
export const RETRY_MAX_RETRIES = 5

const RETRYABLE_MESSAGE_PATTERNS = [
  /429|500|502|503|504|524/i,
  /rate increased too quickly|rate limit|rate-limit|rate_limit|too many requests/i,
  /overloaded|service unavailable|service_unavailable|service-unavailable|internal error|internal_error|internal server error|server error|server_error|server-error|provider returned error|provider_returned_error|provider-returned-error/i,
  /terminated|fetch failed|failed to fetch|network[-_\s]error|upstream connect|connection error|connection refused|connection lost|socket connection was closed|socket hang up|reset before headers|getaddrinfo|enotfound|eai_again|econnrefused|econnreset|etimedout/i,
  /^timeout$|\b(?:request|response|connection|network|stream|read) (?:timeout|timed out|time out)\b/i,
  /try your request again|retry your request|resource exhausted|resource_exhausted/i,
  /\btry again (?:later|in\b)|\b(?:currently|temporarily) at capacity\b/i,
]

function cap(ms: number) {
  return Math.min(ms, RETRY_MAX_DELAY)
}

export function delay(attempt: number, error?: SessionV1.APIError, random = Math.random()) {
  if (error) {
    const headers = error.data.responseHeaders
    if (headers) {
      const retryAfterMs = headers["retry-after-ms"]
      if (retryAfterMs) {
        const parsedMs = Number.parseFloat(retryAfterMs)
        if (!Number.isNaN(parsedMs)) {
          return cap(parsedMs)
        }
      }

      const retryAfter = headers["retry-after"]
      if (retryAfter) {
        const parsedSeconds = Number.parseFloat(retryAfter)
        if (!Number.isNaN(parsedSeconds)) {
          // convert seconds to milliseconds
          return cap(Math.ceil(parsedSeconds * 1000))
        }
        // Try parsing as HTTP date format
        const parsed = Date.parse(retryAfter) - Date.now()
        if (!Number.isNaN(parsed) && parsed > 0) {
          return cap(Math.ceil(parsed))
        }
      }

      return cap(exponential(attempt, random))
    }
  }

  return cap(Math.min(exponential(attempt, random), RETRY_MAX_DELAY_NO_HEADERS))
}

function exponential(attempt: number, random: number) {
  const base = RETRY_INITIAL_DELAY * Math.pow(RETRY_BACKOFF_FACTOR, attempt - 1)
  return Math.ceil(base + base * RETRY_JITTER_FACTOR * random)
}

const RECOVERY_KINDS = ["retry", "wait", "person", "request"] as const

/*
 * What Meridian says ends a refusal (`error.recovery`), read from whichever envelope it came in: the body of a refused
 * request, or an error inside a stream, which an SDK hands on as its body or as its message. Nothing for an error
 * without one, or with a kind this opencode does not know.
 */
export function recovery(error: Err) {
  const data = isRecord(error.data) ? error.data : {}
  for (const value of [data.responseBody, data.message]) {
    const body: unknown = parseJSON(value)
    if (!isRecord(body)) continue
    for (const inner of [body.error, isRecord(body.response) ? body.response.error : undefined, body]) {
      if (!isRecord(inner) || !isRecord(inner.recovery)) continue
      const said = inner.recovery
      const kind = RECOVERY_KINDS.find((known) => known === said.kind)
      if (!kind) return undefined
      const retryAt = typeof said.retry_at === "string" ? Date.parse(said.retry_at) : Number.NaN
      return {
        kind,
        ...(Number.isFinite(retryAt) && { retryAt }),
        message: typeof inner.message === "string" ? inner.message : "Meridian refused the request",
      }
    }
  }
  return undefined
}

export function retryable(error: Err, provider: string) {
  // context overflow errors should not be retried
  if (SessionV1.ContextOverflowError.isInstance(error)) return undefined
  // A refusal is an answer, whatever number in it matches a pattern above.
  if (isRecord(error.data) && [error.data.responseBody, error.data.message].some(ProviderError.refusedByFilter)) return undefined
  const said = recovery(error)
  if (said) {
    // A time further off is waited out with the session paused, not by a request that sleeps.
    return said.kind === "retry" && (said.retryAt ?? 0) - Date.now() <= RETRY_MAX_DELAY_NO_HEADERS
      ? { message: said.message }
      : undefined
  }
  if (SessionV1.APIError.isInstance(error)) {
    const status = error.data.statusCode
    // 5xx errors are transient server failures and should always be retried,
    // even when the provider SDK doesn't explicitly mark them as retryable.
    if (
      !error.data.isRetryable &&
      !(status !== undefined && status >= 500) &&
      !matchesRetryableMessage(error.data.message) &&
      !matchesRetryableMessage(error.data.responseBody)
    )
      return undefined
    if (error.data.responseBody?.includes("FreeUsageLimitError")) {
      return {
        message: GO_UPSELL_MESSAGE,
        action: {
          reason: "free_tier_limit",
          provider,
          title: "Free limit reached",
          message: "Subscribe to OpenCode Go for reliable access to the best open-source models for $10/month.",
          label: "subscribe",
          link: GO_UPSELL_URL,
        },
      }
    }
    if (error.data.responseBody?.includes("GoUsageLimitError")) {
      const body = parseJSON(error.data.responseBody)
      const workspace = str(body?.metadata?.workspace)
      const limitName = str(body?.metadata?.limitName)
      const retryAfter = num(error.data.responseHeaders?.["retry-after"])
      const resetIn = iife(() => {
        if (retryAfter === undefined) return ""
        const seconds = Math.max(0, Math.ceil(retryAfter))
        const days = Math.floor(seconds / 86_400)
        const hours = Math.floor((seconds % 86_400) / 3_600)
        const minutes = Math.ceil((seconds % 3_600) / 60)
        const unit = (value: number, name: string) => `${value} ${name}${value === 1 ? "" : "s"}`

        if (days > 0) return hours > 0 ? `${unit(days, "day")} ${unit(hours, "hour")}` : unit(days, "day")
        if (hours > 0) return minutes > 0 ? `${unit(hours, "hour")} ${unit(minutes, "minute")}` : unit(hours, "hour")
        return minutes > 0 ? unit(minutes, "minute") : "less than a minute"
      })

      const message = `${limitName ? `${limitName} usage limit` : "Usage limit"} reached. It will reset in ${resetIn}. To continue using this model now, enable usage from your available balance`

      const link = `https://opencode.ai/workspace/${workspace}/go`
      return {
        message: `${message} - ${link}`,
        action: {
          reason: "account_rate_limit",
          provider,
          title: "Go limit reached",
          message,
          label: "open settings",
          link,
        },
      }
    }
    return { message: error.data.message.includes("Overloaded") ? "Provider is overloaded" : error.data.message }
  }

  const message = isRecord(error.data) ? error.data.message : undefined
  if (typeof message !== "string") return undefined
  const lower = message.toLowerCase()
  if (lower.includes("too_many_requests")) return { message: "Too Many Requests" }
  if (lower.includes("exhausted") || lower.includes("unavailable")) return { message: "Provider is overloaded" }
  if (matchesRetryableMessage(message)) return { message }
  return undefined
}

function matchesRetryableMessage(value: unknown) {
  if (typeof value !== "string") return false
  // An event's place in its stream is no status code.
  const text = value.replace(/"sequence_number":\s*\d+/g, "")
  return RETRYABLE_MESSAGE_PATTERNS.some((pattern) => pattern.test(text))
}

function str(value: unknown) {
  if (value === undefined || value === null) return ""
  return String(value)
}

function num(value: unknown) {
  const parsed = Number.parseFloat(str(value))
  if (Number.isNaN(parsed)) return undefined
  return parsed
}

function parseJSON(value: unknown) {
  return iife(() => {
    try {
      if (typeof value !== "string") return undefined
      return JSON.parse(value)
    } catch {
      return undefined
    }
  })
}

/**
 * Whether an error is a fault of the moment - the network, the provider, an account or its login - and says nothing about
 * the request: the same one can work later, and a different one would not work now.
 */
export function isFault(error: Err, provider: string) {
  if (SessionV1.AuthError.isInstance(error) || SessionPause.refusal(error)) return true
  if (SessionV1.APIError.isInstance(error) &&
    ([401, 402, 403].includes(error.data.statusCode ?? 0) || ProviderError.refusedForAccount(error.data.responseBody))) return true
  return retryable(error, provider) !== undefined
}

export type Retry = Retryable & {
  readonly attempt: number
  readonly error: Err
  /** How long to wait before it, in milliseconds. */
  readonly wait: number
}

/** The retry after the `attempt`th failure in a row, or nothing when another try cannot help or there were enough. */
export function next(input: {
  attempt: number
  cause: unknown
  provider: string
  parse: (error: unknown) => Err
}): Retry | undefined {
  // A storage failure may happen after the model or a tool already ran.
  if (SqliteFailure.unwrap(input.cause)) return
  const error = input.parse(input.cause)
  const retry = retryable(error, input.provider)
  if (!retry || input.attempt > RETRY_MAX_RETRIES) return
  const wait = Math.max(
    delay(input.attempt, SessionV1.APIError.isInstance(error) ? error : undefined),
    (recovery(error)?.retryAt ?? 0) - Date.now(),
  )
  return { ...retry, attempt: input.attempt, error, wait }
}

/** What a message stores of a retry, whose error may be one the provider sent without the form of an API error. */
export function stored(retry: Pick<Retry, "attempt" | "error" | "message">): Pick<SessionV1.RetryPart, "type" | "attempt" | "error"> {
  return {
    type: "retry",
    attempt: retry.attempt,
    error: SessionV1.APIError.isInstance(retry.error)
      ? retry.error
      : new SessionV1.APIError({ message: retry.message, isRetryable: true }).toObject(),
  }
}

export function policy(opts: {
  provider: string
  /** Failures in a row before the first one counted here. */
  failures?: number
  /** Whether the request may be sent again. `Effect.retry` asks its own `while` only after `set` announced the retry. */
  while?: (error: unknown) => boolean
  parse: (error: unknown) => Err
  set: (input: { attempt: number; message: string; action?: Retryable["action"]; next: number }) => Effect.Effect<void>
}) {
  return Schedule.fromStepWithMetadata(
    Effect.succeed((meta: Schedule.InputMetadata<unknown>) => {
      if (opts.while && !opts.while(meta.input)) return Cause.done(meta.attempt)
      const attempt = (opts.failures ?? 0) + meta.attempt
      const retry = next({ attempt, cause: meta.input, provider: opts.provider, parse: opts.parse })
      if (!retry) return Cause.done(meta.attempt)
      return Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        yield* opts.set({ attempt, message: retry.message, action: retry.action, next: now + retry.wait })
        return [meta.attempt, Duration.millis(retry.wait)] as [number, Duration.Duration]
      })
    }),
  )
}

export * as SessionRetry from "./retry"
