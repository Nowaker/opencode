import { Context } from "effect"
import type { SessionAbort } from "./abort"
import type { SessionID } from "./schema"

/** How long a request can take to arrive behind the Stop that names it. */
const ARRIVES_MS = 60_000

/** The name a client gives a request that starts work, so that its Stop can say what it is for. */
export const Header = "x-opencode-request-id"

/** The name of the request that is being served. */
export const Current = Context.Reference<string | undefined>("@opencode/RequestStop.Current", { defaultValue: () => undefined })

/*
 * Stops for requests that had not started anything yet. A person can press ESC before the engine has the request, and it
 * can overtake one that still reads the session. The request then finds its Stop here as it starts, and no other work does.
 */
export function make(now: () => number = () => performance.now()) {
  const stops = new Map<string, { readonly sessionID: SessionID; readonly at: number; readonly options: SessionAbort.CancelOptions }>()
  return {
    remember(sessionID: SessionID, requests: readonly string[], options: SessionAbort.CancelOptions) {
      const at = now()
      for (const [request, stop] of stops) if (at - stop.at > ARRIVES_MS) stops.delete(request)
      for (const request of requests) stops.set(request, { sessionID, at, options })
    },
    of(sessionID: SessionID, request: string | undefined) {
      const stop = request === undefined ? undefined : stops.get(request)
      return stop?.sessionID === sessionID && now() - stop.at <= ARRIVES_MS ? stop.options : undefined
    },
  }
}

export * as RequestStop from "./request-stop"
