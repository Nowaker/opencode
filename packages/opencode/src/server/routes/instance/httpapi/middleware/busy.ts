import { Effect } from "effect"
import { HttpRouter, HttpServerRequest } from "effect/unstable/http"
import { Busy } from "@/busy"

// Event streams stay open for a client's whole connection; as spans they would read as a request that never ends.
const STREAMING_PATHS = new Set(["/event", "/global/event", "/api/event"])
const SESSION_PATH = /^\/session\/(ses_[A-Za-z0-9]+)/
const ID_SEGMENT = /\/(ses|msg|prt|per|que|wrk|job|dlv)_[A-Za-z0-9]+/g

/*
 * Every HTTP request this process serves is busy work with an owner: the route (IDs folded so requests group), the
 * caller, and the session its path names. Plugins reading history through the SDK client and Vibeterm's deliveries show
 * up here. A request made inside the process has no user agent: the TUI's names itself in `x-opencode-client`, and one
 * that names nobody came through the client all plugins share.
 */
export function requestDetail(method: string, path: string, headers: Readonly<Record<string, string | undefined>>) {
  const caller = [headers["x-opencode-client"], headers["user-agent"]].filter(Boolean).join(" ")
  return `${method} ${path.replace(ID_SEGMENT, "/:$1")}${caller ? ` · ${caller.slice(0, 40)}` : ""}`
}

export const busyLayer = HttpRouter.middleware<{ handles: unknown }>()((effect) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const queryIndex = request.url.indexOf("?")
    const path = queryIndex === -1 ? request.url : request.url.slice(0, queryIndex)
    if (STREAMING_PATHS.has(path)) return yield* effect
    return yield* effect.pipe(
      // Beside a session's own work, never its stage: a client polling a busy session would otherwise replace it.
      Busy.track("http.request", {
        root: true,
        background: true,
        quiet: true,
        session: SESSION_PATH.exec(path)?.[1],
        detail: requestDetail(request.method, path, request.headers),
      }),
    )
  }),
).layer
