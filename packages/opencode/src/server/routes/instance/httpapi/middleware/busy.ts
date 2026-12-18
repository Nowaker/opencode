import { Effect } from "effect"
import { HttpRouter, HttpServerRequest } from "effect/unstable/http"
import { Busy } from "@/busy"

// Event streams stay open for a client's whole connection; as spans they would read as a request that never ends.
const STREAMING_PATHS = new Set(["/event", "/global/event", "/api/event"])
const SESSION_PATH = /^\/session\/(ses_[A-Za-z0-9]+)/
const ID_SEGMENT = /\/(ses|msg|prt|per|que|wrk|job|dlv)_[A-Za-z0-9]+/g

/*
 * Every HTTP request this process serves is busy work with an owner: the route (IDs folded so requests group), the
 * caller's user agent, and the session its path names. Plugins reading history through the SDK client and Vibeterm's
 * deliveries show up here.
 */
export const busyLayer = HttpRouter.middleware<{ handles: unknown }>()((effect) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const queryIndex = request.url.indexOf("?")
    const path = queryIndex === -1 ? request.url : request.url.slice(0, queryIndex)
    if (STREAMING_PATHS.has(path)) return yield* effect
    const agent = request.headers[Busy.CALLER_HEADER] ?? request.headers["user-agent"]
    return yield* effect.pipe(
      // Beside a session's own work, never its stage: a client polling a busy session would otherwise replace it.
      Busy.track("http.request", {
        root: true,
        background: true,
        quiet: true,
        session: SESSION_PATH.exec(path)?.[1],
        detail: `${request.method} ${path.replace(ID_SEGMENT, "/:$1")}${agent ? ` · ${agent.slice(0, 40)}` : ""}`,
      }),
    )
  }),
).layer
