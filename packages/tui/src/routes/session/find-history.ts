import { Buffer } from "node:buffer"
import type { OpencodeClient } from "@opencode-ai/sdk/v2"
import { SessionV1 } from "@opencode-ai/schema/v1/session"
import { Schema } from "effect"

const pageSize = 25
const readTimeoutMs = 5_000
const validRecords = Schema.is(Schema.Array(SessionV1.WithParts))
const validBoundary = Schema.is(Schema.Struct({ id: Schema.String, time: Schema.Finite }))

export type FindHistoryBoundary = { readonly id: string; readonly time: number }

type Options = {
  readonly session: Pick<OpencodeClient["session"], "messages">
  readonly sessionID: string
  readonly before: FindHistoryBoundary | string
  readonly signal: AbortSignal
  readonly timeoutMs?: number
}

type Response = Awaited<ReturnType<Options["session"]["messages"]>>
type Record = NonNullable<Response["data"]>[number]

export type FindHistoryPage =
  | { readonly type: "page"; readonly records: readonly Record[]; readonly next: string | null; readonly total?: number }
  | { readonly type: "cancelled" }
  | { readonly type: "failed"; readonly reason: "request" | "timeout" | "invalid-page" | "incomplete" }

export async function readFindHistoryPage(options: Options): Promise<FindHistoryPage> {
  if (options.signal.aborted) return { type: "cancelled" }
  const anchor = typeof options.before === "string" ? decodeCursor(options.before) : options.before
  if (!anchor || !isBoundary(anchor)) return { type: "failed", reason: "invalid-page" }

  const read = await beforeDeadline(options, (signal) => options.session.messages(
    { sessionID: options.sessionID, before: typeof options.before === "string" ? options.before : anchor.id, limit: pageSize },
    { signal },
  ))
  if (read.type !== "answer") return read
  if (!read.response.response?.ok) return { type: "failed", reason: "request" }
  return parsePage(read.response.data, read.response.response.headers, options.sessionID, anchor)
}

/** Ends a read at its deadline or when cancelled, though its transport may ignore the signal, as the TUI's worker does. */
async function beforeDeadline<T>(
  options: { readonly signal: AbortSignal; readonly timeoutMs?: number },
  request: (signal: AbortSignal) => Promise<T>,
): Promise<
  | { readonly type: "answer"; readonly response: T }
  | { readonly type: "cancelled" }
  | { readonly type: "failed"; readonly reason: "request" | "timeout" }
> {
  if (options.signal.aborted) return { type: "cancelled" }
  const controller = new AbortController()
  const stopped = Promise.withResolvers<undefined>()
  const stop = () => {
    stopped.resolve(undefined)
    controller.abort()
  }
  options.signal.addEventListener("abort", stop, { once: true })
  const timer = setTimeout(stop, options.timeoutMs ?? readTimeoutMs)
  try {
    const response = await Promise.race([stopped.promise, request(controller.signal)])
    if (options.signal.aborted) return { type: "cancelled" }
    if (controller.signal.aborted) return { type: "failed", reason: "timeout" }
    return response === undefined ? { type: "failed", reason: "request" } : { type: "answer", response }
  } catch {
    if (options.signal.aborted) return { type: "cancelled" }
    return { type: "failed", reason: controller.signal.aborted ? "timeout" : "request" }
  } finally {
    clearTimeout(timer)
    options.signal.removeEventListener("abort", stop)
  }
}

/** One message by its ID, wherever in the history it is; nothing when the session has none or the read was cancelled. */
export async function readFindMessage(options: {
  readonly session: Pick<OpencodeClient["session"], "message">
  readonly sessionID: string
  readonly messageID: string
  readonly signal: AbortSignal
  readonly timeoutMs?: number
}): Promise<Record | "request" | "timeout" | undefined> {
  const { sessionID, messageID } = options
  const read = await beforeDeadline(options, (signal) => options.session.message({ sessionID, messageID }, { signal }))
  if (read.type === "cancelled") return
  if (read.type === "failed") return read.reason
  const response = read.response
  if (response.response?.status === 404) return
  if (!response.data?.info || !Array.isArray(response.data.parts)) return "request"
  const record = readRecord(response.data)
  return validRecords([record]) && belongs(record, sessionID) && record.info.id === messageID ? record : "request"
}

function readRecord({ info, parts }: Record): Record {
  return { info: omitWireNulls(info), parts: parts.map(omitWireNulls) }
}

function belongs({ info, parts }: Record, sessionID: string) {
  return info.sessionID === sessionID && parts.every((part) => part.sessionID === sessionID && part.messageID === info.id)
}

function parsePage(wire: Response["data"], headers: Headers, sessionID: string, anchor: FindHistoryBoundary): FindHistoryPage {
  const invalid = { type: "failed", reason: "invalid-page" } as const
  if (!Array.isArray(wire) || wire.length > pageSize || wire.some((row) => !row?.info || !Array.isArray(row.parts))) return invalid
  const records = wire.map(readRecord)
  if (!validRecords(records)) return invalid
  const boundaries = records.map(({ info }) => ({ id: info.id, time: info.time.created }))
  if (new Set(boundaries.map((item) => item.id)).size !== records.length) return invalid
  if (records.some((record) => record.info.id === anchor.id || !belongs(record, sessionID))) return invalid
  if (boundaries.some((item, index) => !isBoundary(item) || !older(item, boundaries[index + 1] ?? anchor))) return invalid

  const count = headers.get("x-total-count")
  const total = count === null ? undefined : Number(count)
  const next = headers.get("x-next-cursor")
  if (count !== null && (!/^\d+$/.test(count) || !Number.isSafeInteger(total) || Number(count) < records.length + Number(next !== null))) return invalid
  if (next !== null) {
    const cursor = decodeCursor(next)
    const oldest = boundaries[0]
    if (records.length !== pageSize || !cursor || cursor.id !== oldest?.id || cursor.time !== oldest.time) return invalid
  }
  // The current server sets total on both branches and Link only when there is more.
  if (next === null && (total === undefined || headers.has("link"))) {
    return { type: "failed", reason: "incomplete" }
  }
  return { type: "page", records, next, ...(total === undefined ? {} : { total }) }
}

// The typed HTTP success path encodes absent fields as null; raw cursor pages can omit them.
function omitWireNulls<T extends object>(value: T): T {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return value
  const omitted = Object.keys(value).filter((key) => Reflect.get(value, key) === null)
  if (!omitted.length) return value
  const copy = { ...value }
  for (const key of omitted) Reflect.deleteProperty(copy, key)
  return copy
}

// MessageV2 pages strictly before (creation timestamp, ID), but returns rows
// oldest first. For backward paging X-Next-Cursor encodes that first row.
function older(left: FindHistoryBoundary, right: FindHistoryBoundary) {
  return left.time < right.time || (left.time === right.time && left.id < right.id)
}

function isBoundary(value: FindHistoryBoundary) {
  return value.id.startsWith("msg") && Number.isFinite(value.time) && value.time >= 0
}

function decodeCursor(value: string): FindHistoryBoundary | undefined {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return
  try {
    const decoded: unknown = JSON.parse(Buffer.from(value, "base64url").toString("utf8"))
    if (validBoundary(decoded) && isBoundary(decoded)) return decoded
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
  }
}
