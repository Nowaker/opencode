# A request sent while the server starts gets its answer

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch: `first-request`, cut from `after-build-eight` at `0e35059fd7`
- Upstream: the same code is there; nothing filed, needs the user's word

## Release note

- A program that asks a starting OpenCode server too early no longer waits forever: the request is answered as soon as the server is ready.

## Original request

None from a person. Found by `ses_d63614081ffe82fwaUbRl4Y8KI` on 2026-12-31: a script's first request to a new server got no answer until the client gave up after five minutes, while a second request took 65 ms.

## Rationale and constraints

- `NodeHttpServer` opens the port and adds its handler only after all routes are built, about 0.2 seconds later on a quiet machine and longer on a busy one. Node emits a request that comes in between to nobody, so nothing ever answers or ends it.
- The server keeps such requests and websockets and hands them over once the handler is there. Opening the port later would need a change in `effect`.
- A request whose caller hung up in the meantime is dropped (`370ac08452`). A POST would end by itself, but an event stream stayed open and kept the server from stopping. A websocket's caller is not noticed before the route reads the socket.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `55612a2f8f` | 2026-12-31 | see the release note | `holdEarly` in `packages/opencode/src/server/server.ts`; "... before the routes are there" in `packages/opencode/test/server/httpapi-listen.test.ts` |
| `370ac08452` | 2027-01-01 | An early request whose caller has hung up is not handed to the routes | the same function; "does not start an event stream whose caller has hung up" in the same test file |

## Verification

- Real starts of `opencode serve` from source, with a client that asks from the launch on: on `0e35059fd7` the first request that connected was lost in 8 of 8 starts, with the change in 0 of 12, answered after 168 to 218 ms.
- Both new cases fail without `holdEarly`; `httpapi-listen.test.ts` passes whole, 13, three times.
- `370ac08452`: see its [session record](../sessions/2027-01-01-abandoned-early-requests.md).

## Next step

- Open, older than this change, P3: `stop(true)` can hang when a websocket's caller leaves during its upgrade. Seen by `ses_d3a0adb81ffeHTKcNzq6lvIRc6` on m2pro in 1 to 2 of 8 tries, with and without `holdEarly`. A start that fails while a caller waits also hangs until that caller leaves, with and without it.

## Current maintenance notes

- `holdEarly` lets go at the first listener added for `request` or `upgrade`. Another listener added before `NodeHttpServer`'s would take the early requests in its place.
- Drop it when `NodeHttpServer` adds its handler before it listens.
