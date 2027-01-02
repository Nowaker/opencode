import { expect } from "bun:test"
import { Effect } from "effect"
import { Database } from "@opencode-ai/core/database/database"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { SessionPause } from "@/session/pause"
import { Session } from "@/session/session"
import { testEffect } from "../lib/effect"
import { commitHoldWhileWaiting, writerDatabase, writerRoot } from "./transfer-hold-writer.fixture"

const it = testEffect(LayerNode.compile(LayerNode.group([writerRoot, SessionPause.node]), [[Database.node, writerDatabase]]))

it.instance("keeps the stored pause when the source hold lands while the mutation waits for the writer", () =>
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const pauses = yield* SessionPause.Service
    const { id } = yield* sessions.create({})
    const pause: SessionPause.Info = { at: 1, mode: "soft", state: "paused", source: { kind: "tui" } }
    yield* pauses.write(id, pause)

    yield* commitHoldWhileWaiting(id, pauses.mutate({ sessionID: id, expectedPauseAt: pause.at }, () =>
      pauses.write(id, undefined),
    ).pipe(Effect.option))

    expect(yield* pauses.get(id)).toEqual(pause)
  }),
)
