/*
 * Meridian reports where a request spent its time before the model answered in a `Server-Timing` response header:
 * `meridian.<stage>;dur=<ms>` entries are disjoint and listed in the order they happened, so they may be laid end to
 * end and summed; `meridian-info.<name>` entries are totals or overlapping figures that are shown, never summed.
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

export interface Observer {
  /** The request carrying the watched id is going out. */
  readonly sent: () => void
  /** Its response arrived; its body has not been read yet. */
  readonly received: (response: Response) => void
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

/** Tells the attempt that owns a request's `x-request-id` when the request is sent and when its headers arrive. */
export function observe(fetch: Fetch): Fetch {
  return async (input, init) => {
    const requestID = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)).get("x-request-id")
    const observer = requestID ? observers.get(requestID) : undefined
    if (!observer) return fetch(input, init)
    observer.sent()
    const response = await fetch(input, init)
    observer.received(response)
    return response
  }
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
