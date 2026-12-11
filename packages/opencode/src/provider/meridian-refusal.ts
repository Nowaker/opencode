import { APICallError } from "ai"
import { Option, Schema } from "effect"

const fields = {
  version: Schema.Literal(1),
  phase: Schema.Literal("before_inference"),
  sent: Schema.Literal(false),
  model: Schema.String,
}
const quotaReason = Schema.Literals(["quota_exhausted", "reserve_held"])
const errorFields = {
  type: Schema.Literal("rate_limit_error"),
  code: Schema.Literal("no_routable_account"),
  request_id: Schema.String,
  message: Schema.optionalKey(Schema.Unknown),
}
const claude = Schema.fromJsonString(
  Schema.Struct({
    type: Schema.Literal("error"),
    error: Schema.Struct({ ...errorFields, route_refusal: Schema.Struct({ ...fields, provider: Schema.Literal("claude"), reason: quotaReason }) }),
  }),
)
const chatgpt = Schema.fromJsonString(
  Schema.Struct({
    error: Schema.Struct({
      ...errorFields,
      route_refusal: Schema.Struct({ ...fields, provider: Schema.Literal("chatgpt"), variant: Schema.String, reason: quotaReason }),
    }),
  }),
)
const chatgptUnavailable = Schema.fromJsonString(
  Schema.Struct({
    error: Schema.Struct({
      type: Schema.Literal("overloaded_error"),
      code: Schema.Literal("chatgpt_route_unavailable"),
      request_id: Schema.String,
      message: Schema.String,
      route_refusal: Schema.Struct({ ...fields, provider: Schema.Literal("chatgpt"), variant: Schema.String, reason: Schema.Literal("pool_unavailable") }),
    }),
  }),
)
const quotaEcho = Schema.Struct({
  code: errorFields.code,
  request_id: errorFields.request_id,
  route_refusal: Schema.optionalKey(Schema.Unknown),
})
const chatgptQuotaEcho = Schema.fromJsonString(Schema.Union([Schema.Struct({ error: quotaEcho }), quotaEcho]))

export const header = "x-meridian-route-refusal"
type Route =
  | { readonly type: "claude"; readonly wireModel: string; readonly variant?: string }
  | { readonly type: "chatgpt"; readonly wireModel: string; readonly variant: string }
export type Proof = Route & { readonly requestID: string; readonly reason: typeof quotaReason.Type }
export type ChatgptPark = {
  readonly requestID: string
  readonly message: string
  readonly route: { readonly endpoint: string; readonly model: string; readonly effort: string }
}

class AttestedError extends APICallError {
  constructor(response: Response, evidence: {
    readonly body: string
    readonly message: string
    readonly proof?: Proof
    readonly park?: ChatgptPark
  }) {
    super({
      message: evidence.message,
      url: response.url,
      statusCode: response.status,
      responseHeaders: Object.fromEntries(response.headers),
      responseBody: evidence.body,
      requestBodyValues: undefined,
      isRetryable: response.status === 503,
    })
    this.proof = evidence.proof
    this.park = evidence.park
  }

  readonly proof: Proof | undefined
  readonly park: ChatgptPark | undefined
}

export function proofOf(error: unknown) {
  return error instanceof AttestedError ? error.proof : undefined
}

export function chatgptParkOf(error: unknown) {
  return error instanceof AttestedError ? error.park : undefined
}

class UnverifiedChatgptRefusal extends APICallError {
  constructor(url: string, statusCode: 429 | 503) {
    super({ message: "Unverified ChatGPT route refusal", url, statusCode, requestBodyValues: undefined, isRetryable: false })
  }
}

export function isUnverifiedChatgptRefusal(error: unknown) {
  return error instanceof UnverifiedChatgptRefusal
}

// The SDK drops the sent headers. An exact echo of the opt-in ID is enough to deny legacy parking, never to grant proof.
export async function unmarkedChatgptQuota(response: Response, requestID: string) {
  const text = await response.clone().text().catch(() => undefined)
  const decoded = Option.getOrUndefined(Schema.decodeUnknownOption(chatgptQuotaEcho)(text))
  if (!decoded) return
  const inner = "error" in decoded ? decoded.error : decoded
  if (inner.request_id === requestID && !Object.hasOwn(inner, "route_refusal")) {
    return new UnverifiedChatgptRefusal(response.url, 429)
  }
}

export function unverifiedMarkedChatgptRefusal(response: Response) {
  const status = response.status
  if ((status === 429 || status === 503) && response.headers.get(header) === "1") {
    return new UnverifiedChatgptRefusal(response.url, status)
  }
}

export async function attest(response: Response, request: Route & { readonly requestID: string }, managedProxy: boolean) {
  // GPT's upstream can see a request ID; only Meridian may emit this response marker.
  if (request.type === "chatgpt" && response.headers.get(header) !== "1") return
  const text = await response.clone().text().catch(() => undefined)
  if (text === undefined) return
  const decoded = request.type === "claude"
    ? Option.getOrUndefined(Schema.decodeUnknownOption(claude)(text))
    : response.status === 503
      ? Option.getOrUndefined(Schema.decodeUnknownOption(chatgptUnavailable)(text))
      : Option.getOrUndefined(Schema.decodeUnknownOption(chatgpt)(text))
  const route = decoded?.error.route_refusal
  if (!decoded || !route || decoded.error.request_id !== request.requestID || route.model !== request.wireModel) return
  if (request.type === "chatgpt" && (route.provider !== "chatgpt" || route.variant !== request.variant)) return
  const message = typeof decoded.error.message === "string" ? decoded.error.message : "No routable account"
  return new AttestedError(response, {
    body: text,
    message,
    // The implicit managed proxy can attest a park, but never grant an alternate dispatch.
    proof: managedProxy || route.reason === "pool_unavailable" ? undefined : { ...request, reason: route.reason },
    park: request.type === "chatgpt" ? {
      requestID: request.requestID,
      message,
      route: { endpoint: response.url, model: request.wireModel, effort: request.variant },
    } : undefined,
  })
}

export * as MeridianRefusal from "./meridian-refusal"
