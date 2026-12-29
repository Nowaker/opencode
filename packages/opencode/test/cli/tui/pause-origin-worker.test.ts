import { SessionV1 } from "@opencode-ai/core/v1/session"
import { expect } from "bun:test"
import { Effect } from "effect"
import path from "node:path"
import { createWorkerFetch } from "@/cli/cmd/tui"
import type { rpc } from "@/cli/tui/worker"
import { Rpc } from "@/util/rpc"
import { tmpdir } from "../../fixture/fixture"
import { it, pollWithTimeout } from "../../lib/effect"

it.live(
  "the TUI sends a pause at once, and what it measured of the key after it",
  () =>
    Effect.gen(function* () {
      const tmp = yield* Effect.acquireRelease(
        Effect.promise(() => tmpdir({ git: true, config: { formatter: false, lsp: false } })),
        (dir) => Effect.promise(() => dir[Symbol.asyncDispose]()),
      )
      const worker = yield* Effect.acquireRelease(
        Effect.sync(() => new Worker(new URL("../../../src/cli/tui/worker.ts", import.meta.url), {
          env: { ...process.env, OPENCODE_DB: path.join(tmp.path, "sessions.db") },
        })),
        (worker) => Effect.sync(() => worker.terminate()),
      )
      const client = Rpc.client<typeof rpc>(worker)
      const call = (pathname: string, body?: object, send = createWorkerFetch(client)) =>
        Effect.promise(async () => {
          const headers = { "x-opencode-directory": tmp.path, "content-type": "application/json" }
          const init = body ? { method: "POST", headers, body: JSON.stringify(body) } : { headers }
          const response = await send(`http://opencode.internal${pathname}`, init)
          expect(response.status).toBe(200)
          return response.json()
        })
      const { id: sessionID } = yield* call("/session", {})
      const origins = call(`/session/${sessionID}/message`).pipe(
        Effect.map((messages: SessionV1.WithParts[]) =>
          messages.flatMap((message) => message.parts).flatMap((part) =>
            part.type === "text" && part.metadata?.pause ? [part.metadata.pause.source.origin] : [],
          ),
        ),
      )
      const act = (action: "pause" | "unpause", origin: Promise<"human" | "untrusted" | undefined>) =>
        call(
          `/session/${sessionID}/${action}`,
          { source: { kind: "tui" } },
          createWorkerFetch(client, { sessionID, pauseAction: action, origin }),
        )

      const first = Promise.withResolvers<"human" | undefined>()
      const second = Promise.withResolvers<"untrusted" | undefined>()
      yield* act("pause", first.promise)
      yield* act("unpause", second.promise)
      expect(yield* origins).toEqual(["unknown", "unknown"])

      const recorded = (expected: readonly string[]) =>
        pollWithTimeout(
          origins.pipe(Effect.map((found) => (Bun.deepEquals(found, expected) ? true : undefined))),
          `the notices never read ${expected.join(", ")}`,
          "15 seconds",
        )
      second.resolve("untrusted")
      yield* recorded(["unknown", "untrusted"])
      first.resolve("human")
      yield* recorded(["human", "untrusted"])
    }),
  60_000,
)
