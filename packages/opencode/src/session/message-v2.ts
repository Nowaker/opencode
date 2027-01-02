import { SessionID, MessageID, PartID } from "./schema"
import { Busy } from "@/busy"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { ProviderV2 } from "@opencode-ai/core/provider"
import {
  APIError,
  AbortedError,
  Assistant,
  AuthError,
  CompactionPart,
  ContextOverflowError,
  Info,
  OutputLengthError,
  Part,
  SubtaskPart,
  User,
  WithParts,
} from "@opencode-ai/core/v1/session"

import { NamedError } from "@opencode-ai/core/util/error"
import { APICallError, convertToModelMessages, LoadAPIKeyError, type ModelMessage, type UIMessage } from "ai"
import { Database } from "@opencode-ai/core/database/database"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { NotFoundError } from "@/storage/storage"
import { and } from "drizzle-orm"
import { desc } from "drizzle-orm"
import { eq } from "drizzle-orm"
import { inArray } from "drizzle-orm"
import { lt } from "drizzle-orm"
import { gt } from "drizzle-orm"
import { asc } from "drizzle-orm"
import { count } from "drizzle-orm"
import { getColumns } from "drizzle-orm"
import { or } from "drizzle-orm"
import { sql } from "drizzle-orm"
import { MessageTable, PartTable, SessionTable } from "@opencode-ai/core/session/sql"
import { ProviderError } from "@/provider/error"
import { upstreamProvider } from "@/provider/meridian-endpoints"
import { iife } from "@/util/iife"
import { errorMessage } from "@/util/error"
import { isMedia, isTextAttachment } from "@/util/media"
import { decodeDataUrl } from "@/util/data-url"
import { heifPixelsUnavailable, isHeifMime, projectHeif } from "@/image/heif"
import type { SystemError } from "bun"
import type { Provider } from "@/provider/provider"
import { Effect, Option, Schema } from "effect"
import { SqlErrorMessage } from "./sql-error"
import { SessionAbort } from "./abort"
import { hostedToolSearchOutputIds } from "./llm/hosted-tool-search"
import { createPartCache, type Admission, type Reading } from "./message-part-cache"

/** Error shape thrown by Bun's fetch() when gzip/br decompression fails mid-stream */
interface FetchDecompressionError extends Error {
  code: "ZlibError"
  errno: number
  path: string
}

export const SYNTHETIC_ATTACHMENT_PROMPT = "Attached media from tool result:"
export { isMedia }

const IMAGE_BYTES_TRIGGER = 25 * 1024 * 1024 // 25 MiB
const IMAGE_BYTES_TARGET = 15 * 1024 * 1024 // 15 MiB
const IMAGE_REMOVED =
  "[This image was removed to reduce the request size and is no longer visible. Do not make claims about its contents from memory. If needed, retrieve it again with an available tool or ask the user to attach it again.]"

function truncateToolOutput(text: string, maxChars?: number) {
  if (!maxChars || text.length <= maxChars) return text
  const omitted = text.length - maxChars
  return `${text.slice(0, maxChars)}\n[Tool output truncated for compaction: omitted ${omitted} chars]`
}

export const Event = {
  Updated: SessionV1.Event.MessageUpdated,
  Removed: SessionV1.Event.MessageRemoved,
  PartUpdated: SessionV1.Event.PartUpdated,
  PartDelta: SessionV1.Event.PartDelta,
  PartRemoved: SessionV1.Event.PartRemoved,
}

const Cursor = Schema.Struct({
  id: MessageID,
  time: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
})
type Cursor = typeof Cursor.Type

const decodeCursor = Schema.decodeUnknownSync(Cursor)
const decodeMessageID = Schema.decodeUnknownSync(MessageID)
const decodePromptOrigin = Schema.decodeUnknownOption(SessionV1.PromptOrigin)

export const cursor = {
  encode(input: Cursor) {
    return Buffer.from(JSON.stringify(input)).toString("base64url")
  },
  decode(input: string) {
    return decodeCursor(JSON.parse(Buffer.from(input, "base64url").toString("utf8")))
  },
}

// Shape-stable row -> info/part constructors. session.prompt.runLoop calls
// MessageV2.filterCompactedEffect on every iteration, which can hydrate the
// session's full message history if it has no completed compaction; for long sessions
// the pre-existing spread-based `{...row.data, id, sessionID}` produced
// objects whose hidden-class (JSC `Structure`) varied based on which
// optional keys row.data happened to contain. With dozens of optional
// fields combined across thousands of rows, JSStructureHeap accumulated
// 50k+ distinct Structures; JSC's inline caches went megamorphic and every
// `.role`, `.parts`, `.id` access fell to the slow path. JSC::Heap GC
// then walked this shape-diverse graph and ran at 35-78% of CPU.
//
// Fix: build each output object with an EXPLICIT, FIXED key list per
// discriminator (`role` for Info, `type` for Part). Every Assistant info
// has the same Structure; every TextPart has the same Structure; etc.
// Total Structure count drops from 50k+ to ~15.
//
// A row-level cache layered on top still saves the object allocation
// itself when `(id, time_updated)` is unchanged - cached objects are
// returned by reference. Callers mutate `parts` arrays (reminders.ts
// pushes synthetic parts) but never mutate the cached Info / Part
// objects themselves; confirmed via grep.
const INFO_CACHE_MAX = 200_000
const infoCache = new Map<MessageID, { time_updated: number; info: Info }>()
const partCache = createPartCache(buildPart)
// Hooks receive mutable history; keep the admitted origin separate from the object they can edit.
const promptOrigins = new WeakMap<User, SessionV1.PromptOrigin>()

export function storedPromptOrigin(user: User): SessionV1.PromptOrigin | undefined {
  return promptOrigins.get(user)
}

// time_updated has millisecond resolution, so a second write within the millisecond of a cached read would be
// served stale. Every write from this process drops its row from the cache.
export function forgetPart(id: PartID) {
  partCache.forget(id)
}

export function forgetMessageParts(messageID: MessageID) {
  partCache.forgetMessage(messageID)
}

export function forgetSessionParts(sessionIDs: ReadonlySet<SessionID>) {
  partCache.forgetSessions(sessionIDs)
}

export function forgetInfo(id: MessageID) {
  infoCache.delete(id)
}

function evictOldest<K, V>(cache: Map<K, V>, cap: number): void {
  if (cache.size <= cap) return
  const toDelete = Math.floor(cap * 0.1)
  let i = 0
  for (const key of cache.keys()) {
    cache.delete(key)
    if (++i >= toDelete) break
  }
}

function buildAssistantInfo(row: typeof MessageTable.$inferSelect): Info {
  const d = row.data as Partial<Assistant>
  return {
    role: "assistant",
    vibeterm: d.vibeterm,
    time: d.time,
    error: d.error,
    parentID: d.parentID,
    modelID: d.modelID,
    providerID: d.providerID,
    mode: d.mode,
    agent: d.agent,
    path: d.path,
    summary: d.summary,
    cost: d.cost,
    tokens: d.tokens,
    structured: d.structured,
    variant: d.variant,
    finish: d.finish,
    ...(d.ended !== undefined && { ended: d.ended }),
    ...(d.effectiveModelID !== undefined && { effectiveModelID: d.effectiveModelID }),
    ...(d.historyOmitted !== undefined && { historyOmitted: d.historyOmitted }),
    ...(d.meridianRequestIDs !== undefined && { meridianRequestIDs: d.meridianRequestIDs }),
    id: row.id,
    sessionID: row.session_id,
  } as Info
}

function buildUserInfo(row: typeof MessageTable.$inferSelect): Info {
  const d = row.data as Partial<User>
  const promptOrigin = d.promptOrigin === undefined ? undefined : Option.getOrUndefined(decodePromptOrigin(d.promptOrigin))
  const user = {
    role: "user" as const,
    vibeterm: d.vibeterm,
    promptOrigin,
    ...(d.promptOptions === undefined ? {} : { promptOptions: d.promptOptions }),
    resubmittedFrom: d.resubmittedFrom,
    ...(typeof d.noReply === "boolean" && { noReply: d.noReply }),
    ...(d.profileChosen && { profileChosen: d.profileChosen }),
    time: d.time,
    format: d.format,
    summary: d.summary,
    agent: d.agent,
    model: d.model,
    system: d.system,
    tools: d.tools,
    id: row.id,
    sessionID: row.session_id,
  } as User
  if (promptOrigin) promptOrigins.set(user, Object.freeze({ ...promptOrigin }))
  return user
}

const cachedInfo = (row: { id: MessageID; time_updated: number }) => {
  const cached = infoCache.get(row.id)
  return cached && cached.time_updated === row.time_updated ? cached.info : undefined
}

const info = (row: typeof MessageTable.$inferSelect, includeDiffBodies: boolean): Info => {
  const role = row.data.role
  // Exact summaries must neither consume projected cache entries nor retain diff bodies globally.
  if (includeDiffBodies && role !== "assistant" && row.data.summary !== undefined) return buildUserInfo(row)
  const cached = cachedInfo(row)
  if (cached) return cached
  const fresh = role === "assistant" ? buildAssistantInfo(row) : buildUserInfo(row)
  infoCache.set(row.id, { time_updated: row.time_updated, info: fresh })
  evictOldest(infoCache, INFO_CACHE_MAX)
  return fresh
}

function buildPart(row: typeof PartTable.$inferSelect): Part {
  const d = row.data as { type: string; [k: string]: unknown }
  const id = row.id
  const sessionID = row.session_id
  const messageID = row.message_id
  switch (d.type) {
    case "text":
      return {
        type: "text",
        text: d.text,
        synthetic: d.synthetic,
        ignored: d.ignored,
        time: d.time,
        metadata: d.metadata,
        id,
        sessionID,
        messageID,
      } as unknown as Part
    case "reasoning":
      return {
        type: "reasoning",
        text: d.text,
        metadata: d.metadata,
        time: d.time,
        id,
        sessionID,
        messageID,
      } as unknown as Part
    case "tool":
      return {
        type: "tool",
        callID: d.callID,
        tool: d.tool,
        state: d.state,
        metadata: d.metadata,
        id,
        sessionID,
        messageID,
      } as unknown as Part
    case "file":
      return {
        type: "file",
        mime: d.mime,
        filename: d.filename,
        url: d.url,
        source: d.source,
        id,
        sessionID,
        messageID,
      } as unknown as Part
    case "compaction":
      return {
        type: "compaction",
        auto: d.auto,
        overflow: d.overflow,
        tail_start_id: d.tail_start_id,
        cut: d.cut,
        continuation_message_id: d.continuation_message_id,
        id,
        sessionID,
        messageID,
      } as unknown as Part
    case "subtask":
      return {
        type: "subtask",
        prompt: d.prompt,
        description: d.description,
        agent: d.agent,
        model: d.model,
        command: d.command,
        id,
        sessionID,
        messageID,
      } as unknown as Part
    case "step-start":
      return {
        type: "step-start",
        snapshot: d.snapshot,
        id,
        sessionID,
        messageID,
      } as unknown as Part
    case "step-finish":
      return {
        type: "step-finish",
        reason: d.reason,
        snapshot: d.snapshot,
        cost: d.cost,
        tokens: d.tokens,
        ...(d.effectiveModelID !== undefined && { effectiveModelID: d.effectiveModelID }),
        id,
        sessionID,
        messageID,
      } as unknown as Part
    case "snapshot":
      return {
        type: "snapshot",
        snapshot: d.snapshot,
        id,
        sessionID,
        messageID,
      } as unknown as Part
    case "patch":
      return {
        type: "patch",
        hash: d.hash,
        files: d.files,
        id,
        sessionID,
        messageID,
      } as unknown as Part
    case "agent":
      return {
        type: "agent",
        name: d.name,
        source: d.source,
        id,
        sessionID,
        messageID,
      } as unknown as Part
    case "retry":
      return {
        type: "retry",
        attempt: d.attempt,
        error: d.error,
        time: d.time,
        id,
        sessionID,
        messageID,
      } as unknown as Part
    default:
      return {
        ...d,
        id,
        sessionID,
        messageID,
      } as unknown as Part
  }
}

const older = (row: Cursor) =>
  or(lt(MessageTable.time_created, row.time), and(eq(MessageTable.time_created, row.time), lt(MessageTable.id, row.id)))

const newer = (row: Cursor) =>
  or(gt(MessageTable.time_created, row.time), and(eq(MessageTable.time_created, row.time), gt(MessageTable.id, row.id)))

const messageColumns = getColumns(MessageTable)
const partColumns = {
  ...getColumns(PartTable),
  dataBytes: sql<number>`length(cast(${PartTable.data} as blob))`,
}
// Strip diff bodies before decoding. The scalar subquery can lose its JSON subtype; json() restores it before json_set().
const projectedMessageColumns = {
  ...messageColumns,
  data: sql`case
    when not json_valid(${MessageTable.data}) then ${MessageTable.data}
    when json_extract(${MessageTable.data}, '$.role') = 'user'
      and json_type(${MessageTable.data}, '$.summary.diffs') = 'array'
    then json_set(${MessageTable.data}, '$.summary.diffs', json((
      select json_group_array(json(entry.value)) from (
        select case when diff.type = 'object'
          then json_remove(diff.value, '$.patch', '$.before', '$.after')
          else (${MessageTable.data} -> '$.summary.diffs') -> diff.key
        end as value
        from json_each(${MessageTable.data}, '$.summary.diffs') as diff
        order by diff.key
      ) as entry
    )))
    else ${MessageTable.data}
  end`.mapWith(MessageTable.data),
  dataBytes: sql<number>`length(cast(${MessageTable.data} as blob))`,
}
/*
 * A message's columns without its JSON. `data` is the row's last column, so these come from the index and the row's
 * header and never touch the overflow pages of a large row. A long session's user messages can carry megabytes of
 * diff bodies each (ses_db3847fb5ffejnoEK26vSvBe4c: 175 rows held 684 of its 698 MB, 2026-12-18), and the projection
 * above parses all of it on every read; `hydrate` reads `data` only for rows the info cache does not already hold.
 */
const keyColumns = {
  id: MessageTable.id,
  session_id: MessageTable.session_id,
  time_created: MessageTable.time_created,
  time_updated: MessageTable.time_updated,
  // octet_length reads a text value's size from the record header; length(cast(... as blob)) loads the whole value.
  dataBytes: sql<number>`octet_length(${MessageTable.data})`,
}

// The same for parts: a 512-message page of that session has 6.2 MB of part JSON, mostly already in the part cache.
const partKeyColumns = {
  id: PartTable.id,
  message_id: PartTable.message_id,
  time_updated: PartTable.time_updated,
  dataBytes: sql<number>`octet_length(${PartTable.data})`,
}
// Part ids per statement, well under SQLite's variable limit however large a page is.
const PART_FETCH = 2000

type MessageRow = typeof MessageTable.$inferSelect & { dataBytes?: number }
type MessageKey = Omit<MessageRow, "data">

// What a history read cost, for the span that names its caller: message rows and their stored JSON, the rows whose
// JSON had to be read (the rest came from the cache), and the same for parts.
type ReadCost = {
  rows: number
  bytes: number
  read: number
  readBytes: number
  parts: number
  partBytes: number
  partsRead: number
  partReadBytes: number
  /** Parts read but not let into the full cache, so the next read of them goes to the database again. */
  partsRefused: number
}

const readCost = (): ReadCost => ({
  rows: 0,
  bytes: 0,
  read: 0,
  readBytes: 0,
  parts: 0,
  partBytes: 0,
  partsRead: 0,
  partReadBytes: 0,
  partsRefused: 0,
})

function describeRead(cost: ReadCost) {
  const mb = (bytes: number) => `${(bytes / 1_048_576).toFixed(1)} MB`
  return `${cost.rows} rows ${mb(cost.bytes)} (${cost.read} read ${mb(cost.readBytes)}) · ${cost.parts} parts ${mb(cost.partBytes)} (${cost.partsRead} read ${mb(cost.partReadBytes)}${cost.partsRefused ? `, ${cost.partsRefused} not cached` : ""})`
}

/** Hands on each row of a query with the read it belongs to, so that one invalidated meanwhile stays out of the cache. */
const readParts = <Row, E, R>(query: Effect.Effect<Row[], E, R>, each: (row: Row, reading: Reading) => void) =>
  Effect.acquireUseRelease(
    Effect.sync(partCache.begin),
    (reading) => query.pipe(Effect.orDie, Effect.map((rows) => rows.forEach((row) => each(row, reading)))),
    (reading) => Effect.sync(() => partCache.end(reading)),
  )

// Rows without `data` are answered from the info cache, or read with one statement; one removed in between is left out.
function hydrate(
  db: Database.Interface["db"],
  keys: (MessageKey | MessageRow)[],
  includeDiffBodies = false,
  cost?: ReadCost,
  admission: Admission = "evict",
  parts = true,
) {
  const partByMessage = new Map<string, Part[]>()
  return Effect.gen(function* () {
    // Taken once: building info for fetched rows below can evict entries a second lookup would miss.
    const cached = new Map(keys.flatMap((row) => {
      const hit = "data" in row ? undefined : cachedInfo(row)
      return hit ? [[row.id, hit] as const] : []
    }))
    const missing = keys.filter((row) => !("data" in row) && !cached.has(row.id)).map((row) => row.id)
    const fetched =
      missing.length === 0
        ? []
        : yield* db
            .select(projectedMessageColumns)
            .from(MessageTable)
            .where(inArray(MessageTable.id, missing))
            .all()
            .pipe(Effect.orDie)
    const byID = new Map(fetched.map((row) => [row.id, row]))
    const rows = keys.flatMap((row) => {
      if ("data" in row) return [{ row, info: info(row, includeDiffBodies) }]
      const hit = cached.get(row.id)
      if (hit) return [{ row, info: hit }]
      const full = byID.get(row.id)
      return full ? [{ row: full, info: info(full, false) }] : []
    })
    const ids = rows.map((item) => item.row.id)
    if (cost) {
      cost.rows += rows.length
      for (const item of rows) cost.bytes += item.row.dataBytes ?? 0
      for (const row of keys) if ("data" in row) (cost.read++, (cost.readBytes += row.dataBytes ?? 0))
      for (const row of fetched) (cost.read++, (cost.readBytes += row.dataBytes))
    }
    if (parts && ids.length > 0) {
      const partKeys = yield* db
        .select(partKeyColumns)
        .from(PartTable)
        .where(inArray(PartTable.message_id, ids))
        .orderBy(PartTable.message_id, PartTable.id)
        .all()
        .pipe(Effect.orDie)
      const partHits = new Map(partKeys.flatMap((row) => {
        const hit = partCache.cached(row)
        return hit ? [[row.id, hit] as const] : []
      }))
      const partMissing = partKeys.filter((row) => !partHits.has(row.id)).map((row) => row.id)
      const partFetched: Part[] = []
      for (let i = 0; i < partMissing.length; i += PART_FETCH) {
        yield* readParts(
          db.select(partColumns).from(PartTable).where(inArray(PartTable.id, partMissing.slice(i, i + PART_FETCH))).all(),
          (row, reading) => {
            partFetched.push(partCache.read(row, admission, reading))
            if (!cost) return
            cost.partsRead++
            cost.partReadBytes += row.dataBytes
            if (!partCache.has(row.id)) cost.partsRefused++
          },
        )
      }
      const partByID = new Map(partFetched.map((part) => [part.id, part]))
      if (cost) {
        cost.parts += partKeys.length
        for (const row of partKeys) cost.partBytes += row.dataBytes
      }
      for (const row of partKeys) {
        const next = partHits.get(row.id) ?? partByID.get(row.id)
        if (!next) continue
        const list = partByMessage.get(row.message_id)
        if (list) list.push(next)
        else partByMessage.set(row.message_id, [next])
      }
    }

    return rows.map((item) => ({
      info: item.info,
      parts: partByMessage.get(item.row.id) ?? [],
    }))
  })
}

function providerMeta(metadata: Record<string, any> | undefined) {
  if (!metadata) return undefined
  const { providerExecuted: _, ...rest } = metadata
  return Object.keys(rest).length > 0 ? rest : undefined
}

/** What the model reads of a call that was stopped after it had started. Calls stored before 2026-12-23 say less. */
export const INTERRUPTED_CALL = "Tool execution aborted. It may have run: check before repeating it."

/** The outcomes of tasks an older engine dropped (`lostTasks`), for the model and for the person. */
export const NEVER_RUN_COMMAND = "Never run: an older OpenCode dropped this command. It has to be sent again to run."
export const MAYBE_RUN_COMMAND = "An older OpenCode started this command and lost track of it. It may have run: check before sending it again."
export const NEVER_RUN_COMPACTION = "Not run: an older OpenCode dropped this compaction."

function stillRunning(metadata: Record<string, any> | undefined) {
  if (metadata?.background !== true || typeof metadata.jobId !== "string") return
  // A subagent's job is named after its session, and ends with the turn that is stopped.
  if (!/^(bash|job)_/.test(metadata.jobId)) return
  const output = typeof metadata.outputPath === "string" ? ` Output is being written to: ${metadata.outputPath}` : ""
  return `Tool execution aborted, but its work is still running in the background as ${metadata.jobId}: do not start it again. You will be notified when it ends.${output}`
}

/**
 * What the model reads of a call the end of its step cut off. Work that had already moved to the background goes on
 * without the call, unless the whole engine is going away.
 */
export const interruptedCall = Effect.fnUntraced(function* (part: SessionV1.ToolPart | undefined) {
  const run = yield* SessionAbort.Current
  if (!part || part.state.status === "pending" || run?.metadata?.cause === "dispose")
    return INTERRUPTED_CALL
  return stillRunning(part.state.metadata) ?? INTERRUPTED_CALL
})

/** What an interrupted call had put out so far, which alone would look like its whole result. */
export function interruptedOutput(state: SessionV1.ToolStateError) {
  const output: unknown = state.metadata?.interrupted === true ? state.metadata.output : undefined
  if (typeof output !== "string") return
  return [INTERRUPTED_CALL, stillRunning(state.metadata)].includes(state.error) ? `${output}\n\n${state.error}` : output
}

/** Whether the step ended before the model had finished it: the step itself, or a call that it never finished sending. */
export function brokeOff({ info, parts }: WithParts) {
  return info.role === "assistant" && (!info.finish || !!info.error || isRetried({ info, parts }) || parts.some(isHalfReceived))
}

const isHalfReceived = (part: Part) =>
  part.type === "tool" && part.state.status === "error" && part.state.metadata?.incomplete === true

/** Whether the step's stream broke after a tool was called, so that a new step went on instead of a second request. */
export function isRetried({ parts }: WithParts) {
  return parts.some((part) => part.type === "retry")
}

/*
 * What the model still gets of a step that ended with an error. A tool that ran has done its work, whatever became of
 * the step: without its call the model did not know and nearly sent two prompts to other sessions a second time
 * (ses_db3847fb5ffejnoEK26vSvBe4c, 2026-12-23). A step without one stays out, so that a request the provider refused
 * is not sent again with every later one. An aborted step also keeps its text, and so does one a killed engine left or
 * whose stream broke after its tools were called.
 *
 * A call the model had not finished sending stays out. Its input is lost, so it would read as a call without one, which
 * the model never made. That can also happen to a step that otherwise ended well. Calls stored before 2026-12-26 are not
 * marked and are sent as before.
 *
 * Reasoning with nothing after it was cut off or lost what it led to. Claude refuses it as the end of a message, and
 * OpenAI refuses it without the item that followed.
 */
export function replayable({ info, parts }: WithParts) {
  if (info.role !== "assistant" || !brokeOff({ info, parts })) return parts
  const refused = info.error && !AbortedError.isInstance(info.error)
  if (refused && !parts.some(mayHaveRun)) return []
  const whole = parts.filter((part) => !isHalfReceived(part))
  const end = whole.findLastIndex((part) => part.type === "tool" || (part.type === "text" && part.text.trim() !== ""))
  return whole.slice(0, end + 1)
}

// The processor settles a call whose input never arrived in full like one it interrupted, with no time between start
// and end. One that was running had at least the grace period to finish in. A tool that may write notes when it starts,
// which tells even when the stream broke before the processor got to its call.
export function mayHaveRun(part: Part) {
  if (part.type !== "tool") return false
  if (part.state.status !== "completed" && part.state.metadata?.engine?.phase === "running") return true
  if (part.state.status === "pending") return false
  return !(part.state.status === "error" && part.state.metadata?.interrupted === true &&
    part.state.time.start === part.state.time.end)
}

export const toModelMessagesEffect = Effect.fnUntraced(function* (
  input: WithParts[],
  model: Provider.Model,
  options?: { stripMedia?: boolean; toolOutputMaxChars?: number },
) {
  const result: UIMessage[] = []
  const toolNames = new Set<string>()
  const hostedResults = new Map<string, { id: string; text: string } | null>()
  const cutNotes = new Map<MessageID, string>()
  // Track media from tool results that need to be injected as user messages
  // for providers that don't support that media type in tool results.
  //
  // OpenAI-compatible APIs only support string content in tool results, so we need
  // to extract media and inject as user messages. Some SDKs only support a subset
  // of media in tool results; e.g. Bedrock supports images but not PDFs there.
  //
  // Only apply this workaround if the model actually supports that media input -
  // otherwise unsupportedParts() will turn it into a user-visible error.
  const supportsMediaInToolResult = (attachment: { mime: string }) => {
    if (model.api.npm === "@ai-sdk/anthropic") return true
    if (model.api.npm === "@ai-sdk/openai") return true
    if (model.api.npm === "@ai-sdk/amazon-bedrock/mantle") return true
    if (model.api.npm === "@ai-sdk/amazon-bedrock") {
      if (!attachment.mime.startsWith("image/")) return false
      const id = model.api.id.toLowerCase()
      return id.includes("anthropic.") || id.includes("nova") || id.includes("llama4") || id.includes("llama-4")
    }
    if (model.api.npm === "@ai-sdk/xai") return attachment.mime.startsWith("image/")
    if (model.api.npm === "@ai-sdk/google-vertex/anthropic") return true
    if (model.api.npm === "@ai-sdk/google") {
      const id = model.api.id.toLowerCase()
      return id.includes("gemini-3") && !id.includes("gemini-2")
    }
    return false
  }

  // xAI rejects any other image format (e.g. GIF) with invalid_image, failing the whole request.
  const rejectedByProvider = (attachment: { mime: string }) =>
    model.api.npm === "@ai-sdk/xai" &&
    attachment.mime.startsWith("image/") &&
    !["image/png", "image/jpeg", "image/webp"].includes(attachment.mime)

  const toModelOutput = (options: { toolCallId: string; input: unknown; output: unknown }) => {
    const output = options.output
    if (typeof output === "string") {
      return { type: "text", value: output }
    }

    if (typeof output === "object") {
      const outputObject = output as {
        text: string
        attachments?: Array<{ mime: string; url: string }>
      }
      const attachments = (outputObject.attachments ?? []).filter((attachment) => {
        return attachment.url.startsWith("data:") && attachment.url.includes(",")
      })

      return {
        type: "content",
        value: [
          ...(outputObject.text ? [{ type: "text", text: outputObject.text }] : []),
          ...attachments.map((attachment) => ({
            type: "media",
            mediaType: attachment.mime,
            data: iife(() => {
              const commaIndex = attachment.url.indexOf(",")
              return commaIndex === -1 ? attachment.url : attachment.url.slice(commaIndex + 1)
            }),
          })),
        ],
      }
    }

    return { type: "json", value: output as never }
  }

  const history = withoutFailedCompactions(input)
  const summarized = new Set(history.flatMap((msg) =>
    msg.info.role === "assistant" && isFinishedSummary(msg) ? [msg.info.parentID] : []))
  for (const msg of history) {
    if (msg.parts.length === 0) continue

    if (msg.info.role === "user") {
      const note = msg.parts.find(isCompactionNote)
      if (note?.type === "text") cutNotes.set(msg.info.id, note.text)
      const userMessage: UIMessage = {
        id: msg.info.id,
        role: "user",
        parts: [],
      }
      const texts = new Set(msg.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])))
      for (const part of msg.parts) {
        // User message parts should never be empty
        if (part.type === "text" && !part.ignored && part.text !== "" && !isCompactionNote(part))
          userMessage.parts.push({
            type: "text",
            text: part.text,
          })
        // text/plain and directory files are converted into text parts, ignore them
        if (part.type === "file" && part.mime !== "text/plain" && part.mime !== "application/x-directory") {
          const placeholder = { type: "text" as const, text: `[Attached ${part.mime}: ${part.filename ?? "file"}]` }
          if (isTextAttachment(part.mime)) {
            // Prompts admitted since textual attachments were decoded carry the text already; older ones do not,
            // and sending the file itself makes a provider that rejects its type fail every later turn.
            const text = part.url.startsWith("data:") ? decodeDataUrl(part.url) : undefined
            if (text === undefined) userMessage.parts.push(placeholder)
            else if (!texts.has(text))
              userMessage.parts.push(
                {
                  type: "text",
                  text: `Called the Read tool with the following input: ${JSON.stringify({ filePath: part.filename })}`,
                },
                { type: "text", text },
              )
          } else if (!isMedia(part.mime) && !/^(audio|video)\//.test(part.mime)) {
            userMessage.parts.push(placeholder)
          } else if (options?.stripMedia && isMedia(part.mime)) {
            userMessage.parts.push(placeholder)
          } else if (isHeifMime(part.mime)) {
            const image = model.capabilities.input.image ? yield* projectHeif(part) : undefined
            userMessage.parts.push(
              image
                ? { type: "file", url: image.url, mediaType: image.mime, filename: image.filename }
                : { type: "text", text: heifPixelsUnavailable(part) },
            )
          } else {
            userMessage.parts.push({
              type: "file",
              url: part.url,
              mediaType: part.mime,
              filename: part.filename,
            })
          }
        }

        // Without its summary behind it the model would take this for a question of the person.
        if (part.type === "compaction" && summarized.has(msg.info.id)) {
          userMessage.parts.push({
            type: "text",
            text: "What did we do so far?",
          })
        }
        if (part.type === "subtask") {
          userMessage.parts.push({
            type: "text",
            text: "The following tool was executed by the user",
          })
        }
      }
      if (userMessage.parts.length > 0) result.push(userMessage)
    }

    if (msg.info.role === "assistant") {
      const differentModel =
        model.id !== msg.info.modelID || upstreamProvider(model.providerID) !== upstreamProvider(msg.info.providerID)
      const media: Array<{ mime: string; url: string; filename?: string }> = []

      const parts = replayable(msg)
      if (parts.length === 0) continue
      const confirmedSearches = new Set<string>()
      if (model.api.npm === "@ai-sdk/openai" && !differentModel && !msg.info.summary &&
        msg.info.time.completed !== undefined && !msg.info.error && !msg.info.ended &&
        (msg.info.finish === "stop" || msg.info.finish === "tool-calls") &&
        !msg.parts.some((part) => part.type === "retry")) {
        let searches: string[] | undefined
        for (const part of parts) {
          if (part.type === "step-start") searches = []
          if (part.type === "tool" && part.tool === "tool_search" && part.metadata?.providerExecuted === true) searches?.push(part.id)
          if (part.type !== "step-finish") continue
          if (part.reason === "stop" || part.reason === "tool-calls") {
            for (const id of searches ?? []) confirmedSearches.add(id)
          }
          searches = undefined
        }
      }
      const assistantMessage: UIMessage = {
        id: msg.info.id,
        role: "assistant",
        parts: [],
      }
      // Anthropic adaptive thinking can persist assistant turns like:
      // step-start, reasoning(signature), text(""), step-start,
      // reasoning(signature). The empty text part is a structural separator,
      // but it does not carry the signature metadata itself. Dropping it shifts
      // signed thinking positions after step-start splitting/provider regrouping;
      // keeping it as "" is filtered by the AI SDK and rejected by Anthropic.
      // It is unclear whether this shape originates in our stream processing,
      // a proxy, or a lower-level library, but preserving a non-empty separator
      // here is the only safe replay point we have.
      // Use a single space so the separator survives replay without changing
      // the neighboring signed reasoning blocks.
      const hasSignedReasoning = parts.some((part) => {
        if (part.type !== "reasoning") return false
        return part.metadata?.anthropic?.signature != null
      })
      for (const part of parts) {
        if (part.type === "text") {
          const text = part.text === "" && hasSignedReasoning ? " " : part.text
          assistantMessage.parts.push({
            type: "text",
            text,
            ...(differentModel ? {} : { providerMetadata: part.metadata }),
          })
        }
        if (part.type === "step-start")
          assistantMessage.parts.push({
            type: "step-start",
          })
        if (part.type === "tool") {
          toolNames.add(part.tool)
          if (part.state.status === "completed") {
            const text = part.state.time.compacted
              ? "[Old tool result content cleared]"
              : truncateToolOutput(part.state.output, options?.toolOutputMaxChars)
            const attachments: typeof media = []
            const notes: string[] = []
            if (!part.state.time.compacted && !options?.stripMedia) {
              for (const attachment of part.state.attachments ?? []) {
                const projected = isHeifMime(attachment.mime)
                  ? model.capabilities.input.image
                    ? yield* projectHeif(attachment)
                    : undefined
                  : attachment
                if (!projected) {
                  notes.push(heifPixelsUnavailable(attachment))
                  continue
                }
                if (!rejectedByProvider(projected)) attachments.push(projected)
              }
            }
            const outputText = notes.length ? [text, ...notes].filter(Boolean).join("\n\n") : text

            // For providers that don't support media in tool results, extract media files
            // (images, PDFs) to be sent as a separate user message
            const mediaAttachments = attachments.filter((a) => isMedia(a.mime))
            const extractedMedia = mediaAttachments.filter((a) => !supportsMediaInToolResult(a))
            if (extractedMedia.length > 0) {
              media.push(...extractedMedia)
            }
            const finalAttachments = attachments.filter((a) => !isMedia(a.mime) || supportsMediaInToolResult(a))

            const output =
              finalAttachments.length > 0
                ? {
                    text: outputText,
                    attachments: finalAttachments,
                  }
                : outputText
            if (model.api.npm === "@ai-sdk/openai" && part.tool === "tool_search" && part.metadata?.providerExecuted === true) {
              const id = part.state.metadata.hostedToolSearchOutputId
              hostedResults.set(part.callID,
                !hostedResults.has(part.callID) && confirmedSearches.has(part.id) && typeof id === "string" &&
                  !part.state.time.compacted && output === part.state.output
                  ? { id, text: output }
                  : null,
              )
            }

            assistantMessage.parts.push({
              type: ("tool-" + part.tool) as `tool-${string}`,
              state: "output-available",
              toolCallId: part.callID,
              input: part.state.input,
              output,
              ...(part.metadata?.providerExecuted ? { providerExecuted: true } : {}),
              ...(differentModel ? {} : { callProviderMetadata: providerMeta(part.metadata) }),
            })
          }
          if (part.state.status === "error") {
            const output = interruptedOutput(part.state)
            if (output !== undefined) {
              assistantMessage.parts.push({
                type: ("tool-" + part.tool) as `tool-${string}`,
                state: "output-available",
                toolCallId: part.callID,
                input: part.state.input,
                output,
                ...(part.metadata?.providerExecuted ? { providerExecuted: true } : {}),
                ...(differentModel ? {} : { callProviderMetadata: providerMeta(part.metadata) }),
              })
            } else {
              assistantMessage.parts.push({
                type: ("tool-" + part.tool) as `tool-${string}`,
                state: "output-error",
                toolCallId: part.callID,
                input: part.state.input,
                errorText: part.state.error,
                ...(part.metadata?.providerExecuted ? { providerExecuted: true } : {}),
                ...(differentModel ? {} : { callProviderMetadata: providerMeta(part.metadata) }),
              })
            }
          }
          // Handle pending/running tool calls to prevent dangling tool_use blocks
          // Anthropic/Claude APIs require every tool_use to have a corresponding tool_result
          if (part.state.status === "pending" || part.state.status === "running")
            assistantMessage.parts.push({
              type: ("tool-" + part.tool) as `tool-${string}`,
              state: "output-error",
              toolCallId: part.callID,
              input: part.state.input,
              errorText: "[Tool execution was interrupted]",
              ...(part.metadata?.providerExecuted ? { providerExecuted: true } : {}),
              ...(differentModel ? {} : { callProviderMetadata: providerMeta(part.metadata) }),
            })
        }
        if (part.type === "reasoning") {
          if (differentModel) {
            if (part.text.trim().length > 0)
              assistantMessage.parts.push({
                type: "text",
                text: part.text,
              })
            continue
          }
          assistantMessage.parts.push({
            type: "reasoning",
            text: part.text,
            providerMetadata: part.metadata,
          })
        }
      }
      if (assistantMessage.parts.length > 0) {
        result.push(assistantMessage)
        // Inject pending media as a user message for providers that don't support
        // media (images, PDFs) in tool results
        if (media.length > 0) {
          result.push({
            id: MessageID.ascending(),
            role: "user",
            parts: [
              {
                type: "text" as const,
                text: SYNTHETIC_ATTACHMENT_PROMPT,
              },
              ...media.map((attachment) => ({
                type: "file" as const,
                url: attachment.url,
                mediaType: attachment.mime,
                filename: attachment.filename,
              })),
            ],
          })
        }
        // The note belongs between the summary and the messages held back from it.
        const note = msg.info.summary ? cutNotes.get(msg.info.parentID) : undefined
        if (note) result.push({ id: MessageID.ascending(), role: "user", parts: [{ type: "text", text: note }] })
      }
    }
  }

  const tools = Object.fromEntries(Array.from(toolNames).map((toolName) => [toolName, { toModelOutput }]))

  const messages = boundImages(
    yield* Effect.promise(() =>
      convertToModelMessages(
        result.filter((msg) => msg.parts.some((part) => part.type !== "step-start")),
        {
          //@ts-expect-error (convertToModelMessages expects a ToolSet but only actually needs tools[name]?.toModelOutput)
          tools,
        },
      ),
    ),
  )
  if (hostedResults.size) {
    for (const message of messages) {
      if (message.role !== "assistant" || !Array.isArray(message.content)) continue
      for (const part of message.content) {
        if (part.type !== "tool-result" || part.toolName !== "tool_search" || part.output.type !== "text") continue
        const result = hostedResults.get(part.toolCallId)
        if (result?.text === part.output.value) hostedToolSearchOutputIds.set(part, result)
      }
    }
  }
  return messages
})

export function toModelMessages(
  input: WithParts[],
  model: Provider.Model,
  options?: { stripMedia?: boolean; toolOutputMaxChars?: number },
): Promise<ModelMessage[]> {
  return Effect.runPromise(toModelMessagesEffect(input, model, options))
}

/**
 * Images stay in history and are re-sent on every request, but cost almost no tokens, so compaction never removes
 * them. Once the inline images pass the trigger, the oldest are replaced with a placeholder until the rest fit the
 * target.
 */
export function boundImages(messages: ModelMessage[]) {
  const sizes: number[] = []
  replaceImages(messages, (bytes) => {
    sizes.push(bytes)
    return false
  })
  // Replay the images in order, dropping the oldest down to the target whenever the kept payload passes the trigger.
  // A new image then moves the cut only every (trigger - target) bytes instead of on every request, so the replaced
  // prefix, and with it the provider's prompt cache, stays the same between cuts.
  let cut = 0
  let kept = 0
  for (const size of sizes) {
    kept += size
    if (kept <= IMAGE_BYTES_TRIGGER) continue
    while (kept > IMAGE_BYTES_TARGET) kept -= sizes[cut++]!
  }
  if (cut === 0) return messages

  let index = 0
  return replaceImages(messages, () => index++ < cut)
}

/** Visits inline images in send order and replaces the ones `remove` selects; unchanged messages keep their identity. */
function replaceImages(messages: ModelMessage[], remove: (bytes: number) => boolean) {
  const isImage = (mime: string | undefined) => mime?.toLowerCase().startsWith("image/") ?? false
  const placeholder = () => ({ type: "text" as const, text: IMAGE_REMOVED })
  return messages.map((message) => {
    if (typeof message.content === "string") return message
    const parts: Exclude<ModelMessage["content"], string>[number][] = message.content
    const content = parts.map((part) => {
      if (part.type === "image") return remove(inlineBytes(part.image)) ? placeholder() : part
      if (part.type === "file") return isImage(part.mediaType) && remove(inlineBytes(part.data)) ? placeholder() : part
      if (part.type !== "tool-result" || part.output.type !== "content") return part
      const output = part.output
      const value = output.value.map((item) =>
        "data" in item && isImage(item.mediaType) && remove(item.data.length) ? placeholder() : item,
      )
      return value.every((item, i) => item === output.value[i]) ? part : { ...part, output: { ...output, value } }
    })
    return content.every((part, i) => part === parts[i]) ? message : ({ ...message, content } as ModelMessage)
  })
}

// Base64 and data URLs are ASCII, so a string's length is its size. Remote URLs carry no inline payload.
function inlineBytes(data: string | URL | Uint8Array | ArrayBuffer) {
  if (data instanceof URL) return 0
  if (typeof data === "string") return /^https?:\/\//i.test(data) ? 0 : data.length
  return Math.ceil(data.byteLength / 3) * 4
}

// Pages through a session's messages. Without an anchor the page is the newest
// `limit` messages, or the oldest with `order: "asc"`. `before` and `after` take
// a cursor from a previous page or a message ID, and return the messages strictly
// older or newer than it. Items are always in chronological order; `cursor`
// continues in the same direction.
export const page = Effect.fn("MessageV2.page")(function* (input: {
  sessionID: SessionID
  limit: number
  before?: string
  after?: string
  order?: "asc" | "desc"
  includeDiffBodies?: boolean
  parts?: boolean
}) {
  const { db } = yield* Database.Service
  const ascending = input.after !== undefined || input.order === "asc"
  const anchorValue = input.after ?? input.before
  const anchor = anchorValue ? yield* resolveAnchor(db, input.sessionID, anchorValue) : undefined
  const session = eq(MessageTable.session_id, input.sessionID)
  const rows = yield* db
    .select(input.includeDiffBodies ? messageColumns : keyColumns)
    .from(MessageTable)
    .where(anchor ? and(session, ascending ? newer(anchor) : older(anchor)) : session)
    .orderBy(
      ...(ascending
        ? [asc(MessageTable.time_created), asc(MessageTable.id)]
        : [desc(MessageTable.time_created), desc(MessageTable.id)]),
    )
    .limit(input.limit + 1)
    .all()
    .pipe(Effect.orDie)
  if (rows.length === 0) {
    const row = yield* db
      .select({ id: SessionTable.id })
      .from(SessionTable)
      .where(eq(SessionTable.id, input.sessionID))
      .get()
      .pipe(Effect.orDie)
    if (!row) return yield* new NotFoundError({ message: `Session not found: ${input.sessionID}` })
  }

  const more = rows.length > input.limit
  const slice = more ? rows.slice(0, input.limit) : rows
  const cost = readCost()
  const items = yield* hydrate(db, slice, input.includeDiffBodies, cost, anchor ? "fill" : "evict", input.parts)
  Busy.describe(yield* Busy.Current, describeRead(cost))
  if (!ascending) items.reverse()
  const tail = slice.at(-1)
  return {
    items,
    more,
    cursor: more && tail ? cursor.encode({ id: tail.id, time: tail.time_created }) : undefined,
  }
}, (work, input) => work.pipe(Busy.track("history.page", { session: input.sessionID })))

export const total = Effect.fn("MessageV2.total")(function* (sessionID: SessionID) {
  const { db } = yield* Database.Service
  const row = yield* db
    .select({ value: count() })
    .from(MessageTable)
    .where(eq(MessageTable.session_id, sessionID))
    .get()
    .pipe(Effect.orDie)
  return row?.value ?? 0
})

function resolveAnchor(db: Database.Interface["db"], sessionID: SessionID, value: string) {
  return Effect.gen(function* () {
    if (!value.startsWith("msg")) return cursor.decode(value)
    const id = decodeMessageID(value)
    const row = yield* db
      .select({ time: MessageTable.time_created })
      .from(MessageTable)
      .where(and(eq(MessageTable.session_id, sessionID), eq(MessageTable.id, id)))
      .get()
      .pipe(Effect.orDie)
    if (!row) return yield* new NotFoundError({ message: `Message not found: ${value}` })
    return { id, time: row.time }
  })
}

/** The IDs of the messages after `messageID`, oldest first, from the index alone. */
export const idsAfter = Effect.fnUntraced(function* (input: { sessionID: SessionID; messageID: MessageID }) {
  const { db } = yield* Database.Service
  const rows = yield* db
    .select({ id: MessageTable.id })
    .from(MessageTable)
    .where(
      and(eq(MessageTable.session_id, input.sessionID), newer(yield* resolveAnchor(db, input.sessionID, input.messageID))),
    )
    .orderBy(asc(MessageTable.time_created), asc(MessageTable.id))
    .all()
    .pipe(Effect.orDie)
  return rows.map((row) => row.id)
})

export function stream(sessionID: SessionID) {
  return scanNewest(sessionID)
}

const scanNewest = Effect.fnUntraced(function* (sessionID: SessionID, stop?: (msg: WithParts) => boolean) {
  const { db } = yield* Database.Service
  const size = 50
  const session = eq(MessageTable.session_id, sessionID)
  const result: WithParts[] = []
  const span = yield* Busy.Current
  const cost = readCost()
  let before: Cursor | undefined
  while (true) {
    const rows = yield* db
      .select(keyColumns)
      .from(MessageTable)
      .where(before ? and(session, older(before)) : session)
      .orderBy(desc(MessageTable.time_created), desc(MessageTable.id))
      .limit(size)
      .all()
      .pipe(Effect.orDie)
    const tail = rows.at(-1)
    if (!tail) return result
    const page = yield* hydrate(db, rows, false, cost, before ? "fill" : "evict")
    Busy.describe(span, describeRead(cost))
    for (const msg of page) {
      result.push(msg)
      if (stop?.(msg)) return result
    }
    if (rows.length < size) return result
    before = { id: tail.id, time: tail.time_created }
  }
}, (work, sessionID: SessionID, _stop?: (msg: WithParts) => boolean) =>
  work.pipe(Busy.track("history.scan", { session: sessionID })))

export function parts(messageID: MessageID) {
  return Effect.gen(function* () {
    const { db } = yield* Database.Service
    const result: Part[] = []
    yield* readParts(
      db.select(partColumns).from(PartTable).where(eq(PartTable.message_id, messageID)).orderBy(PartTable.id).all(),
      (row, reading) => result.push(partCache.read(row, "evict", reading)),
    )
    return result
  })
}

export const get = Effect.fn("MessageV2.get")(function* (input: { sessionID: SessionID; messageID: MessageID }) {
  const { db } = yield* Database.Service
  const row = yield* db
    .select()
    .from(MessageTable)
    .where(and(eq(MessageTable.id, input.messageID), eq(MessageTable.session_id, input.sessionID)))
    .get()
    .pipe(Effect.orDie)
  if (!row) return yield* new NotFoundError({ message: `Message not found: ${input.messageID}` })
  return {
    info: info(row, true),
    parts: yield* parts(input.messageID),
  }
})

export const getUserText = Effect.fn("MessageV2.getUserText")(function* (input: { sessionID: SessionID; messageID: MessageID }) {
  const { db } = yield* Database.Service
  const row = yield* db
    .select(projectedMessageColumns)
    .from(MessageTable)
    .where(and(eq(MessageTable.id, input.messageID), eq(MessageTable.session_id, input.sessionID)))
    .get()
    .pipe(Effect.orDie)
  if (!row) return
  const message = info(row, false)
  if (message.role !== "user") return
  const result: Part[] = []
  yield* readParts(
    db
      .select(partColumns)
      .from(PartTable)
      .where(and(
        eq(PartTable.message_id, input.messageID),
        eq(PartTable.session_id, input.sessionID),
        sql`case when json_valid(${PartTable.data}) then json_extract(${PartTable.data}, '$.type') = 'text' end`,
      ))
      .orderBy(PartTable.id)
      .all(),
    (row, reading) => result.push(partCache.read(row, "evict", reading)),
  )
  return { info: message, parts: result }
})

export function ownedCompactionPart(parts: readonly Part[]) {
  return parts.find((part): part is CompactionPart =>
    part.type === "compaction" && part.continuation_message_id !== undefined,
  )
}

function compactionTail(parts: readonly Part[]) {
  const part = ownedCompactionPart(parts) ?? parts.find(
    (item): item is CompactionPart => item.type === "compaction" && item.tail_start_id !== undefined,
  )
  return part?.tail_start_id
}

/** The text a compaction with a chosen cut leaves for the model about the messages it held back. */
export function isCompactionNote(part: Part) {
  return part.type === "text" && part.metadata?.compaction_note === true
}

/**
 * Drops every compaction that failed, its request with its attempt: neither says anything about the conversation. So does
 * one without a finish, which another engine may still be writing.
 */
export function withoutFailedCompactions(msgs: WithParts[]) {
  const attempts = msgs.flatMap(({ info }) => (info.role === "assistant" && info.summary ? [info] : []))
  const failed = new Set(attempts.flatMap((info) => (info.error || !info.finish ? [info.id, info.parentID] : [])))
  for (const info of attempts) if (info.finish && !info.error) failed.delete(info.parentID)
  return failed.size === 0 ? msgs : msgs.filter((msg) => !failed.has(msg.info.id))
}

/**
 * Drops every compaction the conversation went on without: its newest attempt failed and is over, having ended with a
 * finish or been followed by a step that did. Left in, its request would read as the newest prompt and the failed attempt
 * as its answer. One whose newest attempt is running or can still be repeated stays, as does one that ever succeeded, and
 * one a person canceled: that one still owes the work it interrupted. A person's request an automatic one's summary served
 * (`servedCompactions`) is dropped too.
 */
export function withoutSettledCompactions(msgs: WithParts[]) {
  let finished: Info | undefined
  const newest = new Map<MessageID, Assistant>()
  const succeeded = new Set<MessageID>()
  for (const { info } of msgs) {
    if (info.role !== "assistant") continue
    if (!info.summary) {
      if (info.finish && isAfter(info, finished)) finished = info
      continue
    }
    if (info.finish && !info.error) succeeded.add(info.parentID)
    if (isAfter(info, newest.get(info.parentID))) newest.set(info.parentID, info)
  }
  const settled = new Set(
    [...newest].flatMap(([request, attempt]) =>
      !succeeded.has(request) && attempt.error && !isCanceled(attempt) &&
      (attempt.finish || (finished && isAfter(finished, attempt)))
        ? [request]
        : [],
    ),
  )
  // A person's request an automatic one's summary served was answered by it: left in, it would read as a question.
  for (const [request, done] of servedCompactions(msgs)) if (done) settled.add(request)
  if (settled.size === 0) return msgs
  return msgs.filter(({ info }) => !settled.has(info.role === "assistant" && info.summary ? info.parentID : info.id))
}

export function isOrphanedInterruptedTool(part: SessionV1.ToolPart) {
  // cleanup() marks abandoned tool_use blocks this way after retries/aborts.
  // They are not pending work and must not trigger an assistant-prefill request.
  return part.state.status === "error" && part.state.metadata?.interrupted === true
}

// A step that finished its turn though it stopped at a tool call: a person ended it there, or the call was the answer.
export function endsTurn(step: SessionV1.Assistant) {
  // A finished summary answers its request, whatever reason the provider gave for the end of its text.
  return !!step.ended || step.structured !== undefined || (step.summary === true && !!step.finish && !step.error)
}

export function hasOutstandingTurn(msg: SessionV1.WithParts) {
  return (
    msg.info.role === "assistant" && !endsTurn(msg.info) &&
    (!msg.info.finish || ["tool-calls", "unknown"].includes(msg.info.finish) || msg.parts.some(
      (part) => part.type === "tool" && !part.metadata?.providerExecuted && !isOrphanedInterruptedTool(part),
    ))
  )
}

/** Whether an engine that shut down cut this step off: its turn is not over. */
export function isShutDown(info: Assistant) {
  return AbortedError.isInstance(info.error) && info.error.data.cause === "dispose"
}

/** Whether a person stopped this step, rather than an engine that shut down or a request that broke off. */
export function isCanceled(info: Assistant) {
  return AbortedError.isInstance(info.error) && info.error.data.cause === "cancel"
}

/**
 * A summary that is over without a result, in the state of one whose engine shut down: by default because its engine died,
 * and then it is made again.
 */
export function cutOffSummary(
  { finish: _, ...info }: Assistant,
  message = "OpenCode stopped before this compaction was complete",
): Assistant {
  return {
    ...info,
    error: new AbortedError({ message }).toObject(),
    time: { ...info.time, completed: info.time.completed ?? Date.now() },
  }
}

export function filterCompacted(msgs: Iterable<WithParts>) {
  const stop = compactionCut()
  const result: WithParts[] = []
  for (const msg of msgs) {
    result.push(msg)
    if (stop(msg)) break
  }
  return orderCompacted(result)
}

export const filterCompactedEffect = Effect.fnUntraced(function* (sessionID: SessionID) {
  const messages = orderCompacted(yield* scanNewest(sessionID, compactionCut()))
  Busy.describe(yield* Busy.Current, `${messages.length} messages`)
  return messages
}, (work, sessionID) => work.pipe(Busy.track("session.history", { session: sessionID })))

function compactionCut() {
  const completed = new Set<MessageID>()
  let retain: MessageID | undefined
  return (msg: WithParts) => {
    if (retain) return msg.info.id === retain
    if (msg.info.role === "user" && completed.has(msg.info.id)) {
      const part = ownedCompactionPart(msg.parts) ?? msg.parts.find((item) => item.type === "compaction")
      if (!part) return false
      retain = part.tail_start_id
      return !retain || msg.info.id === retain
    }
    if (msg.info.role === "assistant" && msg.info.summary && msg.info.finish && !msg.info.error)
      completed.add(msg.info.parentID)
    return false
  }
}

const isSummary = ({ info }: WithParts) => info.role === "assistant" && info.summary === true
const isFinishedSummary = ({ info }: WithParts) =>
  info.role === "assistant" && info.summary === true && !!info.finish && !info.error

/** The newest summary that finished. An older one can be read behind it, so its position does not tell. */
export function newestSummary(msgs: readonly WithParts[]) {
  return msgs.reduce<WithParts | undefined>(
    (newest, msg) => (isFinishedSummary(msg) && isAfter(msg.info, newest?.info) ? msg : newest), undefined)
}

/**
 * What the model is sent of a history that keeps older compactions: not their requests, nor their summaries. The newest
 * summary was written from them, and what they call the next move may be done by now. The loop still needs them, to know
 * that nothing waits.
 */
export function withoutReplacedCompactions(msgs: WithParts[]) {
  const newest = newestSummary(msgs)?.info
  const replaced = new Set(msgs.flatMap((msg) =>
    isFinishedSummary(msg) && msg.info.role === "assistant" && newest?.role === "assistant" && msg.info.parentID !== newest.parentID
      ? [msg.info.parentID] : []))
  if (replaced.size === 0) return msgs
  return msgs.filter(({ info }) => !replaced.has(info.role === "assistant" && info.summary ? info.parentID : info.id))
}

/**
 * The order the model reads: the newest finished compaction's request and its summary, the tail kept from before the
 * request, then everything stored after the request. Some of that is older than the summary: the result of a command that
 * ran ahead of the waiting compaction, or a prompt sent while it summarized. The summary covers none of it. Before the
 * summary it would stand ahead of the tail, and a command kept there would look as if nothing had run it.
 *
 * The summary of an older request stands right behind that request as well. Read later it would take back what came
 * since. When its request is not kept it is left out: the newest summary covers it. A request that is kept needs its
 * summary, or it would count as waiting and run again.
 */
function orderCompacted(result: WithParts[]) {
  result.reverse()
  // The same request the history is cut at: the newest with a finished summary stored behind it.
  const requestIndex = result.findLastIndex(({ info, parts }, index) =>
    info.role === "user" && parts.some((part) => part.type === "compaction") &&
    result.slice(index + 1).some((msg) => isFinishedSummary(msg) && msg.info.role === "assistant" && msg.info.parentID === info.id))
  if (requestIndex === -1) return result
  const request = result[requestIndex]
  const tail = compactionTail(request.parts)
  const tailIndex = tail ? result.findIndex((msg) => msg.info.id === tail) : requestIndex
  // A tail that is gone, or that an older engine started behind the request, was never cut: the history is whole.
  if (tailIndex === -1 || tailIndex > requestIndex) return result
  const summaries = new Map<MessageID, WithParts[]>()
  for (const msg of result)
    if (msg.info.role === "assistant" && isSummary(msg))
      summaries.set(msg.info.parentID, [...(summaries.get(msg.info.parentID) ?? []), msg])
  const later = result.slice(requestIndex + 1)
  const waiting = new Set(later.map((msg) => msg.info.id))
  return [
    ...[request, ...result.slice(tailIndex, requestIndex).filter((msg) => !isSummary(msg))]
      .flatMap((msg) => [msg, ...(summaries.get(msg.info.id) ?? [])]),
    ...later.filter((msg) => !isSummary(msg) || (msg.info.role === "assistant" && waiting.has(msg.info.parentID))),
  ]
}

// filterCompacted reorders messages for model consumption
// ([compaction-user, summary, ...retained tail..., continue-user]), so array
// position is not chronological. IDs are only a deterministic tie-breaker
// because imported messages do not necessarily have monotonic IDs.
export function latest(msgs: WithParts[]) {
  let user: User | undefined
  let assistant: Assistant | undefined
  let finished: Assistant | undefined
  for (const msg of msgs) {
    const info = msg.info
    if (info.role === "user" && isAfter(info, user) && !isNotice(msg)) user = info
    if (info.role === "assistant" && isAfter(info, assistant)) assistant = info
    if (info.role === "assistant" && info.finish && isAfter(info, finished)) finished = info
  }
  return { user, assistant, finished, tasks: waitingTasks(msgs) }
}

/*
 * The stored tasks no step has answered yet, oldest first: a subtask command until a step of its own replies to it (one a
 * killed engine left running too, since it may have done its work), a compaction until a summary of it finished. A summary
 * that failed for good gets its finish when the turn goes on without it; one a shutdown, a cancel or a killed engine cut
 * off has none, so its request is taken up again, as is one that failed at rest. Only tasks stored after the newest
 * finished step that answers no task count, so nothing from before the running turn starts; a summary or a subtask's step
 * does not move that bound, or a task stored beside it would be dropped. A cancelled compaction keeps its stamp, and the
 * stamp keeps it out. A person's request that an automatic one serves (`servedCompactions`) does not run.
 */
function waitingTasks(msgs: WithParts[]) {
  const byID = new Map<string, WithParts>(msgs.map((msg) => [msg.info.id, msg]))
  const answered = new Set<string>()
  let bound: Assistant | undefined
  for (const { info, parts } of msgs) {
    if (info.role !== "assistant") continue
    const ofSubtask = ranSubtask({ info, parts }, msgs, (id) => byID.get(id))
    if (ofSubtask || (info.summary && info.finish)) answered.add(info.parentID)
    if (info.finish && !info.summary && !ofSubtask && isAfter(info, bound)) bound = info
  }
  const served = servedCompactions(msgs)
  return msgs
    .filter(({ info, parts }) => info.role === "user" && !answered.has(info.id) && !served.has(info.id) &&
      (!bound || isAfter(info, bound)) && !compactionCanceled(parts))
    .toSorted((left, right) => (isAfter(left.info, right.info) ? 1 : -1))
    .flatMap((m) => {
      const owner = ownedCompactionPart(m.parts)
      return m.parts.filter((p): p is CompactionPart | SubtaskPart =>
        p.type === "subtask" || (p.type === "compaction" && (!owner || p === owner)),
      )
    })
}

function compactionCanceled(parts: Part[]) {
  return parts.some((part) => part.type === "text" && part.metadata?.compaction_canceled !== undefined)
}

/*
 * A person's /compact stored while a step ran, directly before the automatic compaction that step asked for: one summary
 * serves both, and the automatic one runs, since it carries the turn's continuation or a refused prompt. "Directly" means
 * no command, no step and no finished summary between them; a plain prompt, a cancelled request and an attempt that was cut
 * off do not part them, and a cancelled request serves nothing. Every other pair runs both, a summary too many rather than
 * a request lost. Maps each served request to whether its automatic one has a summary yet; one whose summary failed for
 * good serves nothing, and the person's request runs on its own.
 */
export function servedCompactions(msgs: readonly WithParts[]) {
  const served = new Map<MessageID, boolean>()
  for (const [request, { attempts }] of pairedCompactions(msgs))
    if (!attempts.some((attempt) => attempt.finish && attempt.error))
      served.set(request, attempts.some((attempt) => attempt.finish && !attempt.error))
  return served
}

/** Each person's request with the automatic one directly behind it, and the summaries that one got. */
function pairedCompactions(msgs: readonly WithParts[]) {
  const summaries = new Map<string, Assistant[]>()
  for (const { info } of msgs)
    if (info.role === "assistant" && info.summary) summaries.set(info.parentID, [...(summaries.get(info.parentID) ?? []), info])
  const pairs = new Map<MessageID, { readonly automatic: MessageID; readonly attempts: readonly Assistant[] }>()
  let waiting: MessageID | undefined
  for (const { info, parts } of msgs.toSorted((left, right) => (isAfter(left.info, right.info) ? 1 : -1))) {
    const request = parts.find((part): part is CompactionPart => part.type === "compaction")
    if (info.role === "user" && request && compactionCanceled(parts)) continue
    if (info.role === "user" && request) {
      if (waiting && request.auto) pairs.set(waiting, { automatic: info.id, attempts: summaries.get(info.id) ?? [] })
      waiting = request.auto ? undefined : info.id
      continue
    }
    if (info.role === "user" && !parts.some((part) => part.type === "subtask")) continue
    if (info.role === "assistant" && info.summary && !info.finish) continue
    waiting = undefined
  }
  return pairs
}

export type LostTask = {
  readonly message: WithParts
  readonly part: CompactionPart | SubtaskPart
  /** The steps an older engine started this command with, one for each time it was killed in it. */
  readonly started: readonly WithParts[]
  /** Whether the person has to hear of it. */
  readonly told: boolean
}

/*
 * The waiting tasks an older engine dropped. It took the newest one first, and its finished step or summary hid what was
 * stored before it. This engine runs the oldest first, so it never leaves a task without an outcome before one that has a
 * final one: finished, or failed for good. The one exception is a person's request whose automatic one, directly behind it,
 * failed for good: that request still runs.
 *
 * An older engine also stored a command's step under the newest prompt. Killed there, the command still looks like one that
 * waits, though it was started. Its step is found by the command it names. Once a summary moved that prompt, the step answers
 * nothing in the history. So does the step of a command a summary cut away, which says nothing about another command, so
 * such a step only counts for a command that is lost anyway.
 *
 * A started step whose message is still there becomes the turn's newest finished step once it is settled, and hides every
 * task stored before it. Those are lost with its command.
 */
export function lostTasks(msgs: WithParts[]): LostTask[] {
  const waiting = waitingTasks(withoutSettledCompactions(msgs))
  if (waiting.length === 0) return []
  const byID = new Map<string, WithParts>(msgs.map((msg) => [msg.info.id, msg]))
  const final = new Set<string>(msgs.flatMap((msg) => msg.info.role === "assistant" && msg.info.finish &&
    (msg.info.summary || ranSubtask(msg, msgs, (id) => byID.get(id))) ? [msg.info.parentID] : []))
  const later = msgs.filter(({ info }) => final.has(info.id))
  const pairs = pairedCompactions(msgs)
  const starts = new Map<string, WithParts[]>()
  for (const part of waiting) {
    const message = byID.get(part.messageID)
    if (part.type !== "subtask" || !message) continue
    const steps = msgs.filter((msg) => isAfter(msg.info, message.info) && startedElsewhere(msg, part, byID))
    starts.set(part.messageID, [...(starts.get(part.messageID) ?? []), ...steps])
  }
  const hiding = [...starts.values()].flat().filter(({ info }) => info.role === "assistant" && byID.has(info.parentID))
  const seen = new Set<string>()
  return waiting.flatMap((part): LostTask[] => {
    const message = byID.get(part.messageID)
    if (!message || seen.has(part.messageID)) return []
    seen.add(part.messageID)
    const after = later.filter(({ info }) => isAfter(info, message.info) && pairs.get(part.messageID)?.automatic !== info.id)
    if (after.length === 0 && !hiding.some((step) => isAfter(step.info, message.info))) return []
    if (part.type === "compaction") {
      const covered = msgs.some(({ info }) => info.role === "assistant" && info.summary && info.finish && !info.error &&
        after.some((task) => task.info.id === info.parentID))
      return [{ message, part, started: [], told: !part.auto && !covered }]
    }
    return [{ message, part, started: starts.get(part.messageID) ?? [], told: true }]
  })
}

/** Whether a step is one an older engine started `command` with, stored under a message that is no command. */
function startedElsewhere({ info, parts }: WithParts, command: SubtaskPart, byID: ReadonlyMap<string, WithParts>) {
  if (info.role !== "assistant" || info.summary || parts.some((part) => part.type === "step-start")) return false
  if (byID.get(info.parentID)?.parts.some((part) => part.type === "subtask")) return false
  const tools = parts.filter((part) => part.type === "tool")
  const input = tools[0]?.state.input
  return tools.length === 1 && tools[0]?.tool === "task" && input?.prompt === command.prompt &&
    input.description === command.description && input.subagent_type === command.agent
}

/*
 * The user messages whose turn is over: their newest reply ended it, by a finished step with nothing outstanding, a cancel or a
 * final error. One with no reply, one whose newest reply a shutdown or a killed engine cut off (an error of cause "dispose",
 * or neither an error nor a finish), and one whose newest step asked for more are still open. A subtask command is over once
 * the step that ran it settled, unless a model step stored under the command since still asks for more. A compaction request
 * is over only once a summary of it has a finish, a person cancelled it (its stamp), or an automatic compaction's finished
 * summary served it: a summary that failed without a finish leaves it waiting, as the loop's task list does.
 */
export function endedInputs(msgs: readonly WithParts[]) {
  const newest = new Map<string, WithParts>()
  for (const msg of msgs) {
    const info = msg.info
    if (info.role === "assistant" && isAfter(info, newest.get(info.parentID)?.info)) newest.set(info.parentID, msg)
  }
  const ended = new Set<string>()
  for (const [request, done] of servedCompactions(msgs)) if (done) ended.add(request)
  const summarized = new Set(msgs.flatMap(({ info }) => info.role === "assistant" && info.summary && info.finish ? [info.parentID] : []))
  for (const msg of msgs) {
    const { info, parts } = msg
    if (info.role !== "user") continue
    if (compactionCanceled(parts) || summarized.has(info.id)) {
      ended.add(info.id)
      continue
    }
    if (parts.some((part) => part.type === "compaction")) continue
    const reply = newest.get(info.id)
    if (reply?.info.role !== "assistant") continue
    const step = reply.info
    if (step.error) {
      if (!isShutDown(step)) ended.add(info.id)
      continue
    }
    if (step.finish && (step.summary || !hasOutstandingTurn(reply) || ranSubtask(reply, msgs, () => msg))) ended.add(info.id)
  }
  return ended
}

/** Whether a step answers a stored subtask command: the step that ran it, stored under the command. */
export function answersSubtask(step: WithParts, msgs: readonly WithParts[]) {
  return ranSubtask(step, msgs, (id) => msgs.find((msg) => msg.info.id === id))
}

/*
 * The loop stores the step that runs a command under it, with the `task` call as its one tool part and no step-start, which
 * a model step writes before any call. A model step can be stored under a command too: the newest input its run sees can be
 * a command that has run. While the answered message is in the history it has to be a command; a summary that kept no tail
 * cuts one out while its step, stored later, stays, and then the parts alone tell. A step killed before its tool part was
 * stored has none: it is the command's when it is the first one under it, since nothing else is stored there before that.
 */
function ranSubtask({ info, parts }: WithParts, msgs: readonly WithParts[], find: (id: MessageID) => WithParts | undefined) {
  // Nearly every step of a long history ends here, before the lookup.
  if (info.role !== "assistant" || info.summary || parts.some((part) => part.type === "step-start")) return false
  const answered = find(info.parentID)
  if (answered && !answered.parts.some((part) => part.type === "subtask")) return false
  const tools = parts.filter((part) => part.type === "tool")
  if (tools.length > 0) return tools.length === 1 && tools[0]?.tool === "task"
  return answered !== undefined && !msgs.some((msg) =>
    msg.info.role === "assistant" && msg.info.parentID === info.parentID && isAfter(info, msg.info))
}

/** The time for a row stored behind one from `newest`: this machine's clock, or just after that row once the clock was set back. */
export function timeAfter(newest = 0) {
  return Math.max(Date.now(), newest + 1)
}

/** The same behind everything the session has stored, for a compaction's rows: rare, and stored without a history at hand. */
export const nextTime = (sessionID: SessionID) => newestTime(sessionID).pipe(Effect.map(timeAfter))

/**
 * The time for input that is stored now: when it `arrived` by this machine's clock, or just behind the newest row if that
 * is no earlier. The row can be from the future, or have come in while the input was prepared. Input stored before a prompt that
 * already has its answer counts as read, and is never answered.
 */
export function arrivesAfter(newest = 0, arrived = Date.now()) {
  return newest >= arrived ? newest + 1 : arrived
}

export const arrivalTime = (sessionID: SessionID, arrived?: number) =>
  newestTime(sessionID).pipe(Effect.map((newest) => arrivesAfter(newest, arrived)))

const newestTime = Effect.fnUntraced(function* (sessionID: SessionID) {
  const { db } = yield* Database.Service
  const row = yield* db.select({ created: MessageTable.time_created }).from(MessageTable).where(eq(MessageTable.session_id, sessionID))
    .orderBy(desc(MessageTable.time_created)).limit(1).get().pipe(Effect.orDie)
  return row?.created
})

// The user messages after the newest assistant message a model wrote: prompts and notes no step has read yet. Notices are left
// out, since the model never sees them.
export function unread(msgs: WithParts[]) {
  // A record no model wrote reads nothing, and the message it belongs to asks nothing.
  const recorded = new Set(
    msgs.flatMap((msg) => (msg.info.role === "assistant" && isRecord(msg, msgs) ? [msg.info.id, msg.info.parentID] : [])),
  )
  const reader = msgs.findLastIndex(
    ({ info }) => info.role === "assistant" && (!info.summary || info.finish || info.error) && !recorded.has(info.id),
  )
  return msgs.slice(reader + 1).filter((msg) => msg.info.role === "user" && !isNotice(msg) && !recorded.has(msg.info.id))
}

// Whether a step has read the message: an assistant message answers it or a newer user message, the rule the TUI's
// delivery badges use. A turn can hold a prompt back (another profile's cohort, a pinned input) while its own steps
// answer older ones, so this is not "older than the running turn". A message compacted out of `msgs` was read, and
// an assistant message whose parent is not in `msgs` counts as answering everything older than itself. So does a
// summary: its parent is the compaction marker, yet it summarized every prompt stored before it, and compaction
// stores the prompts it held back again after the summary.
export function answered(msgs: WithParts[], messageID: string) {
  const target = msgs.find((msg) => msg.info.id === messageID)?.info
  if (!target) return true
  const byID = new Map(msgs.map((msg) => [msg.info.id, msg.info]))
  return msgs.some(({ info }) => {
    if (info.role !== "assistant") return false
    if (info.summary && !info.finish && !info.error) return false
    const reads = (!info.summary && byID.get(info.parentID)) || info
    return reads.id === target.id || isAfter(reads, target)
  })
}

// Whether the model has the message: `answered`, but not by a summary that failed or is still being written, nor by a
// record no model wrote. Such a summary can hold a message back, and leaves the history as it was when it fails.
export function isRead(msgs: WithParts[], messageID: string) {
  return answered(
    msgs.filter((msg) =>
      !(msg.info.role === "assistant" && msg.info.summary && (msg.info.error || !msg.info.finish)) && !isRecord(msg, msgs)),
    messageID,
  )
}

/** Whether an assistant message only records what a person ran, a shell command or a stored subtask command. */
export function isRecord(msg: WithParts, msgs: readonly WithParts[]) {
  // A model step stores its step-start before any call.
  if (msg.info.role !== "assistant" || msg.parts.some((part) => part.type === "step-start")) return false
  return msg.parts.some((part) => part.type === "tool") || answersSubtask(msg, msgs)
}

/**
 * Differs once a message from this one on was stored, updated or removed. Whatever reads a message is stored after it, so
 * as long as this stays the same, so does the answer of `isRead`.
 */
export const revisionFrom = Effect.fnUntraced(function* (input: { sessionID: SessionID; messageID: MessageID }) {
  const { db } = yield* Database.Service
  const row = yield* db
    .select({
      messages: count(),
      newest: sql<string | null>`max(${MessageTable.id})`,
      updated: sql<number | null>`max(${MessageTable.time_updated})`,
      // For a second update within one millisecond. SQLite takes the size from the row's header, without loading the data.
      size: sql<number | null>`sum(octet_length(${MessageTable.data}))`,
    })
    .from(MessageTable)
    .where(and(
      eq(MessageTable.session_id, input.sessionID),
      sql`${MessageTable.time_created} >= (select time_created from ${MessageTable} as target where target.id = ${input.messageID})`,
    ))
    .get()
    .pipe(Effect.orDie)
  return Object.values(row ?? {}).join(":")
})

// A user message whose every part is an ignored text is a notice for the reader (a background fork's
// receipt, Vibeterm's user_message): the model never sees it, so it must not count as the prompt a turn answers.
export function isNotice(msg: WithParts) {
  return msg.parts.length > 0 && msg.parts.every((part) => part.type === "text" && part.ignored)
}

/**
 * A user message that named an agent, model or variant for its own turn only (`promptOptions`). Its `agent` and
 * `model` are what that turn ran on, not the session's choice: readers of the session's current selection skip it.
 */
export function isOneTurn(info: { readonly role: string; readonly promptOptions?: SessionV1.PromptOptions | undefined }) {
  const options = info.role === "user" ? info.promptOptions : undefined
  return options !== undefined && (options.agent !== undefined || options.model !== undefined || options.variant !== undefined)
}

export function isAfter(info: Info, other?: Info) {
  if (!other) return true
  if (info.time.created !== other.time.created) return info.time.created > other.time.created
  return info.id > other.id
}

export function fromError(
  e: unknown,
  ctx: { providerID: ProviderV2.ID; aborted?: boolean; abort?: SessionAbort.Metadata },
): NonNullable<Assistant["error"]> {
  const sql = SqlErrorMessage.message(e)
  if (sql !== undefined) return new NamedError.Unknown({ message: sql }, { cause: e }).toObject()
  switch (true) {
    case e instanceof DOMException && e.name === "AbortError":
      return new AbortedError(
        { message: e.message, ...ctx.abort },
        {
          cause: e,
        },
      ).toObject()
    case OutputLengthError.isInstance(e):
      return e
    case LoadAPIKeyError.isInstance(e):
      return new AuthError(
        {
          providerID: ctx.providerID,
          message: e.message,
        },
        { cause: e },
      ).toObject()
    case (e as SystemError)?.code === "ECONNRESET":
      return new APIError(
        {
          message: "Connection reset by server",
          isRetryable: true,
          metadata: {
            code: (e as SystemError).code ?? "",
            syscall: (e as SystemError).syscall ?? "",
            message: (e as SystemError).message ?? "",
          },
        },
        { cause: e },
      ).toObject()
    case e instanceof Error && (e as FetchDecompressionError).code === "ZlibError":
      if (ctx.aborted) {
        return new AbortedError({ message: e.message, ...ctx.abort }, { cause: e }).toObject()
      }
      return new APIError(
        {
          message: "Response decompression failed",
          isRetryable: true,
          metadata: {
            code: (e as FetchDecompressionError).code,
            message: e.message,
          },
        },
        { cause: e },
      ).toObject()
    case e instanceof ProviderError.HeaderTimeoutError:
      return new APIError(
        {
          message: e.message,
          isRetryable: true,
          metadata: {
            code: e.name,
            timeoutMs: String(e.ms),
          },
        },
        { cause: e },
      ).toObject()
    case e instanceof ProviderError.ResponseStreamError:
      return new APIError(
        {
          message: e.message,
          isRetryable: true,
          metadata: {
            code: e.name,
          },
        },
        { cause: e },
      ).toObject()
    case APICallError.isInstance(e):
      const parsed = ProviderError.parseAPICallError({
        providerID: ctx.providerID,
        error: e,
      })
      if (parsed.type === "context_overflow") {
        return new ContextOverflowError(
          {
            message: parsed.message,
            responseBody: parsed.responseBody,
          },
          { cause: e },
        ).toObject()
      }

      return new APIError(
        {
          message: parsed.message,
          statusCode: parsed.statusCode,
          isRetryable: parsed.isRetryable,
          responseHeaders: parsed.responseHeaders,
          responseBody: parsed.responseBody,
          metadata: parsed.metadata,
        },
        { cause: e },
      ).toObject()
    case e instanceof Error:
      return new NamedError.Unknown({ message: errorMessage(e) }, { cause: e }).toObject()
    default:
      try {
        const parsed = ProviderError.parseStreamError(e)
        if (parsed) {
          if (parsed.type === "context_overflow") {
            return new ContextOverflowError(
              {
                message: parsed.message,
                responseBody: parsed.responseBody,
              },
              { cause: e },
            ).toObject()
          }
          return new APIError(
            {
              message: parsed.message,
              isRetryable: parsed.isRetryable,
              responseBody: parsed.responseBody,
            },
            {
              cause: e,
            },
          ).toObject()
        }
      } catch {}
      return new NamedError.Unknown({ message: JSON.stringify(e) }, { cause: e }).toObject()
  }
}

export * as MessageV2 from "./message-v2"
export const node = LayerNode.group([Database.node])
