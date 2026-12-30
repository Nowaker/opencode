/*
 * Meridian reports where a request spent its time before the model answered in a `Server-Timing` response header:
 * `meridian.<stage>;dur=<ms>` entries are disjoint and listed in the order they happened, so they may be laid end to
 * end and summed; `meridian-info.<name>` entries are totals or overlapping figures that are shown, never summed.
 * A Claude stream flushes its headers before Meridian starts the model, so the stages after the flush follow in the
 * body as an SSE comment line, `: meridian-server-timing <entries>`, which every SSE parser skips.
 *
 * It says the same way when it left old messages out of a conversation to make it fit the model: in the header
 * `x-meridian-history-omitted`, and for a Claude stream, where a later try may leave out more, in a comment before
 * `message_start`, which is final.
 *
 * A model request's attempt watches its own `x-request-id` here; the fetch the provider sends through tells it when
 * the request left and when its response headers arrived.
 */

type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

export type Stage = {
  readonly name: string
  readonly ms: number
}

export type Info = {
  readonly name: string
  readonly ms?: number
  readonly desc?: string
}

export type Timing = {
  readonly stages: readonly Stage[]
  readonly info: readonly Info[]
  /** Entries left out: not Meridian's, or a stage without a usable duration. */
  readonly ignored: readonly string[]
}

/** `messages` of the `of` messages that were sent did not reach the model, about `tokens` tokens by Meridian's estimate. */
export type Omitted = {
  readonly messages: number
  readonly of: number
  readonly tokens?: number
}

export interface Observer {
  /** The request carrying the watched id is going out. */
  readonly sent: () => void
  /** Its response arrived; its body has not been read yet. */
  readonly received: (response: Response) => void
  /** A `: meridian-server-timing` comment came through the body, ahead of the events after it. */
  readonly comment: (timing: Timing) => void
  /** A `: meridian-history-omitted` comment came through the body before the message started. It replaces what the header said. */
  readonly omitted?: (omitted: Omitted) => void
}

/** The ids Meridian accepts from a caller and echoes back; anything else it replaces with its own. */
export const REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/

const observers = new Map<string, Observer>()

export function watch(requestID: string, observer: Observer) {
  observers.set(requestID, observer)
  return () => {
    if (observers.get(requestID) === observer) observers.delete(requestID)
  }
}

/**
 * Tells the attempt that owns a request's `x-request-id` when the request is sent, when its headers arrive and what
 * timing comments its event stream carries. The body's bytes reach the caller unchanged.
 */
export function observe(fetch: Fetch): Fetch {
  return async (input, init) => {
    const requestID = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)).get("x-request-id")
    const observer = requestID ? observers.get(requestID) : undefined
    if (!observer) return fetch(input, init)
    observer.sent()
    const response = await fetch(input, init)
    observer.received(response)
    const mime = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase()
    if (!response.body || mime !== "text/event-stream") return response
    return new Response(response.body.pipeThrough(comments(observer)), {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    })
  }
}

const COMMENT = ": meridian-server-timing "
const OMITTED_COMMENT = ": meridian-history-omitted "
export const OMITTED_HEADER = "x-meridian-history-omitted"
// Meridian writes its comments before message_start and, optionally, before the first content delta; the scan ends at
// the first event past those, so a long stream is not decoded twice.
const BEFORE_CONTENT = /"type"\s*:\s*"(?:message_start|ping|content_block_start)"/
const PING = /"type"\s*:\s*"ping"/

function comments(observer: Observer) {
  const decoder = new TextDecoder()
  let pending = ""
  let scanning = true
  let started = false
  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      controller.enqueue(chunk)
      if (!scanning) return
      const lines = (pending + decoder.decode(chunk, { stream: true })).split(/\r\n|\r|\n/)
      pending = lines.pop() ?? ""
      for (const line of lines) {
        if (line.startsWith(COMMENT)) observer.comment(parse(line.slice(COMMENT.length)))
        const omitted = !started && line.startsWith(OMITTED_COMMENT) ? parseOmitted(line.slice(OMITTED_COMMENT.length)) : undefined
        if (omitted) observer.omitted?.(omitted)
        started ||= line.startsWith("data:") && !PING.test(line)
        if (line.startsWith("data:") && !BEFORE_CONTENT.test(line)) {
          scanning = false
          pending = ""
          return
        }
      }
    },
  })
}

/** Reads `messages=2460;of=2770;tokens=1890000`. Keys it does not know are skipped. The newest message is never left out. */
export function parseOmitted(value: string | null): Omitted | undefined {
  const values = new Map((value ?? "").split(";").flatMap((entry) => {
    const [key, count] = entry.split("=").map((piece) => piece.trim())
    return count && /^\d{1,15}$/.test(count) ? [[key, Number(count)] as const] : []
  }))
  const messages = values.get("messages")
  const of = values.get("of")
  const tokens = values.get("tokens")
  if (!messages || !of || messages >= of) return
  return { messages, of, ...(tokens !== undefined && { tokens }) }
}

export function parse(header: string | null): Timing {
  const stages: Stage[] = []
  const info: Info[] = []
  const ignored: string[] = []
  for (const entry of split(header ?? "", ",")) {
    const [name = "", ...params] = split(entry, ";")
    const values = new Map(params.flatMap((param) => {
      const at = param.indexOf("=")
      if (at < 0) return []
      return [[param.slice(0, at).trim().toLowerCase(), unquote(param.slice(at + 1).trim())] as const]
    }))
    const raw = values.get("dur")
    const ms = raw !== undefined && /^\d+(?:\.\d+)?$/.test(raw) ? Number(raw) : undefined
    if (name.startsWith("meridian.") && ms !== undefined) {
      stages.push({ name, ms })
      continue
    }
    if (name.startsWith("meridian-info.")) {
      const desc = values.get("desc")
      info.push({ name, ...(ms !== undefined && { ms }), ...(desc !== undefined && { desc }) })
      continue
    }
    ignored.push(entry)
  }
  return { stages, info, ignored }
}

// Splits on `separator` outside double-quoted strings, trimming each piece; a desc may hold either separator.
function split(text: string, separator: string) {
  const pieces: string[] = []
  let current = ""
  let quoted = false
  for (let index = 0; index < text.length; index++) {
    const char = text[index]
    if (quoted && char === "\\" && index + 1 < text.length) {
      current += char + text[++index]
      continue
    }
    if (char === '"') quoted = !quoted
    if (char === separator && !quoted) {
      pieces.push(current.trim())
      current = ""
      continue
    }
    current += char
  }
  pieces.push(current.trim())
  return pieces.filter(Boolean)
}

function unquote(value: string) {
  if (value.length < 2 || !value.startsWith('"') || !value.endsWith('"')) return value
  return value.slice(1, -1).replace(/\\(.)/g, "$1")
}

export * as MeridianTiming from "./meridian-timing"
