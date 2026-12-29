import { expect } from "bun:test"
import { Deferred, Effect, Fiber } from "effect"
import { sql } from "drizzle-orm"
import { Database } from "@opencode-ai/core/database/database"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { LiveEvents } from "@/session/live-events"
import { Session } from "@/session/session"
import { awaitWithTimeout } from "../lib/effect"
import { Feed, it, snapshot } from "./live-events.fixture"

it.instance("a pause metadata patch can leave the session timestamp alone", () =>
  Effect.gen(function* () {
    const session = yield* Session.Service
    const target = yield* session.create({})
    const pause = { at: Date.now(), mode: "soft", state: "paused", source: { kind: "tool" } } as const
    yield* Effect.sleep("5 millis")
    yield* session.setPauseMetadata(target.id, pause, { touch: false })
    expect(yield* session.get(target.id)).toMatchObject({ time: { updated: target.time.updated }, metadata: { pause } })
    yield* session.setPauseMetadata(target.id, null, { touch: false })
    expect(yield* session.get(target.id)).toMatchObject({ time: { updated: target.time.updated }, metadata: { pause: null } })
  }),
)

// Vibeterm's continuation journal has such a trigger. It takes a metadata write that leaves the time alone for one by a
// stranger, and then never applies the claim that waits there.
it.instance("no session update writes the metadata again under an unchanged time", () =>
  Effect.gen(function* () {
    const session = yield* Session.Service
    const { db } = yield* Database.Service
    const { id: sessionID } = yield* session.create({ metadata: { label: "kept" } })
    yield* db.run(sql`create table quiet (n integer)`).pipe(Effect.orDie)
    yield* db.run(sql`create trigger quiet_metadata after update of metadata on session
      when new.time_updated is old.time_updated begin insert into quiet values (1); end`).pipe(Effect.orDie)
    const model = { id: ModelV2.ID.make("model"), providerID: ProviderV2.ID.make("provider") }
    const current = () => Effect.succeed(true)
    const updates = {
      setTitle: session.setTitle({ sessionID, title: "Renamed" }),
      setModel: session.setModel({ sessionID, model }),
      setAgentModel: session.setAgentModel({ sessionID, agent: "build", model }),
      setMetadata: session.setMetadata({ sessionID, metadata: { label: "changed" } }),
      updateAutoSwitch: session.updateAutoSwitch({ sessionID, revision: 0, preference: "on", episode: undefined, current }),
      setCybersecPreservation: session.setCybersecPreservation({ sessionID, preference: "on", current }),
      updateNextTurn: session.updateNextTurn({ sessionID, revision: 0, pending: null, current }),
    }
    const quiet: string[] = []
    for (const [name, update] of Object.entries(updates)) {
      yield* Effect.sleep("2 millis")
      yield* update
      const rows = yield* db.get<{ n: number }>(sql`select count(*) as n from quiet`).pipe(Effect.orDie)
      if (rows?.n) quiet.push(name)
      yield* db.run(sql`delete from quiet`).pipe(Effect.orDie)
    }
    expect(quiet).toEqual([])
    expect(yield* session.get(sessionID)).toMatchObject({
      title: "Renamed",
      agent: "build",
      metadata: { label: "changed", vibeterm: { autoSwitch: { preference: "on" }, cybersecPreservation: { preference: "on" } } },
    })
  }),
)

it.instance("a metadata patch waiting for a live snapshot leaves SQLite available to the snapshot", () =>
  Effect.gen(function* () {
    const session = yield* Session.Service
    const live = yield* LiveEvents.Service
    const feed = yield* Feed
    const target = yield* session.create({ metadata: { label: "before patch" } })
    const sibling = yield* session.create({ title: "before snapshot" })
    const snapshotEntered = yield* Deferred.make<void>()
    const patchAtGate = yield* Deferred.make<void>()

    const capture = yield* live.open({ sessionID: target.id }, Effect.gen(function* () {
      yield* Deferred.succeed(snapshotEntered, undefined)
      yield* awaitWithTimeout(Deferred.await(patchAtGate), "metadata patch did not reach the live gate", "5 seconds")
      // On a lock inversion, fail inside the snapshot so it releases the gate before joining the writer.
      const current = yield* awaitWithTimeout(session.get(target.id), "live snapshot was blocked by the patch's SQLite writer", "5 seconds")
      expect(current.metadata?.label).toBe("before patch")
      yield* session.setTitle({ sessionID: sibling.id, title: "snapshot wrote through SQLite" })
      return yield* snapshot(target.id)
    })).pipe(Effect.tap((attachment) => Effect.sync(attachment.close)), Effect.forkChild)
    yield* awaitWithTimeout(Deferred.await(snapshotEntered), "live snapshot did not enter its read effect", "5 seconds")

    feed.beforeGuard = () => Deferred.succeed(patchAtGate, undefined).pipe(Effect.asVoid)
    const patch = yield* session.setMetadata({ sessionID: target.id, metadata: { label: "after patch" } }).pipe(Effect.forkChild)
    yield* Fiber.join(capture)
    yield* Fiber.join(patch)

    expect((yield* session.get(target.id)).metadata?.label).toBe("after patch")
    expect((yield* session.get(sibling.id)).title).toBe("snapshot wrote through SQLite")
  }),
  20_000,
)
