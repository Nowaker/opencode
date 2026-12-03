import { expect, spyOn } from "bun:test"
import { isDeepStrictEqual } from "node:util"
import { and, eq, sql } from "drizzle-orm"
import { Deferred, Effect, Fiber } from "effect"
import { Database } from "@opencode-ai/core/database/database"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import type { EventV2 } from "@opencode-ai/core/event"
import { EventTable } from "@opencode-ai/core/event/sql"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { EventV2Bridge } from "@/event-v2-bridge"
import { MessageV2 } from "@/session/message-v2"
import { MessageID, PartID } from "@/session/schema"
import { Session } from "@/session/session"
import { SessionSummary } from "@/session/summary"
import { Snapshot } from "@/snapshot"
import { isRecord } from "@/util/record"
import { TestInstance } from "../fixture/fixture"
import { awaitWithTimeout, testEffect } from "../lib/effect"

const it = testEffect(
  LayerNode.compile(
    LayerNode.group([
      Session.node,
      SessionSummary.node,
      Snapshot.node,
      SessionProjector.node,
      Database.node,
      EventV2Bridge.node,
    ]),
  ),
)

it.instance(
  "keeps the full newer turn diff without republishing it when an older snapshot diff finishes late",
  () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const summary = yield* SessionSummary.Service
      const snapshot = yield* Snapshot.Service
      const database = yield* Database.Service
      const events = yield* EventV2Bridge.Service
      const instance = yield* TestInstance
      const session = yield* sessions.create({})
      const model = { providerID: ProviderV2.ID.make("test"), modelID: ModelV2.ID.make("test") }
      const tokens = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
      const user = yield* sessions.updateMessage({
        id: MessageID.ascending(),
        sessionID: session.id,
        role: "user",
        time: { created: 1 },
        agent: "build",
        model,
      })
      const assistant = yield* sessions.updateMessage({
        ...model,
        id: MessageID.ascending(),
        sessionID: session.id,
        parentID: user.id,
        role: "assistant",
        time: { created: 2 },
        agent: "build",
        mode: "build",
        path: { cwd: instance.directory, root: instance.directory },
        tokens,
        cost: 0,
      })
      const input = { sessionID: session.id, messageID: user.id }
      const file = `${instance.directory}/large.txt`
      const startBody = "a".repeat(600_000) + "\n"
      const newerBody = "c".repeat(600_002) + "\n"
      yield* Effect.promise(() => Bun.write(file, startBody))
      const start = yield* snapshot.track()
      yield* Effect.promise(() => Bun.write(file, "b".repeat(600_001) + "\n"))
      const olderEnd = yield* snapshot.track()
      if (!start || !olderEnd || start === olderEnd) {
        return yield* Effect.die(new Error("Expected distinct start and older Git snapshots"))
      }

      const part = { sessionID: session.id, messageID: assistant.id }
      yield* sessions.updatePart({ ...part, id: PartID.ascending(), type: "step-start", snapshot: start })
      const finish = yield* sessions.updatePart({
        ...part,
        id: PartID.ascending(),
        type: "step-finish",
        snapshot: olderEnd,
        reason: "stop",
        cost: 0,
        tokens,
      })

      const readJournal = () =>
        database.db
          .select()
          .from(EventTable)
          .where(
            and(
              eq(EventTable.aggregate_id, session.id),
              eq(EventTable.type, "message.updated.1"),
              sql`json_extract(${EventTable.data}, '$.info.id') = ${user.id}`,
            ),
          )
          .orderBy(EventTable.seq)
          .all()
          .pipe(Effect.orDie)
      const originalJournal = yield* readJournal()
      const emitted: EventV2.Payload[] = []
      yield* Effect.acquireRelease(
        events.listen((event) =>
          Effect.sync(() => {
            if (
              event.type === MessageV2.Event.Updated.type &&
              isRecord(event.data) &&
              event.data.sessionID === session.id &&
              isRecord(event.data.info) &&
              event.data.info.id === user.id
            ) {
              emitted.push(event)
            }
          }),
        ),
        (unsubscribe) => unsubscribe,
      )
      const observe = Effect.fnUntraced(function* () {
        const diffs = yield* summary.diff(input)
        const journal = (yield* readJournal()).slice(originalJournal.length)
        return { diffs, journal, emitted: [...emitted] }
      })

      const olderEntered = yield* Deferred.make<void>()
      const releaseOlder = yield* Deferred.make<void>()
      const diffFull = snapshot.diffFull
      yield* Effect.acquireRelease(
        Effect.sync(() =>
          spyOn(snapshot, "diffFull").mockImplementation((from, to) => {
            if (from !== start || to !== olderEnd) return diffFull(from, to)
            return Effect.gen(function* () {
              const diffs = yield* diffFull(from, to)
              // Release the Git lock before delaying this result's publication.
              yield* Deferred.succeed(olderEntered, undefined)
              yield* Deferred.await(releaseOlder)
              return diffs
            })
          }),
        ),
        (spy) => Effect.sync(() => spy.mockRestore()),
      )

      const older = yield* summary.summarize(input).pipe(Effect.forkScoped)
      yield* awaitWithTimeout(Deferred.await(olderEntered), "older summary never reached its snapshot diff")
      yield* Effect.promise(() => Bun.write(file, newerBody))
      const newerEnd = yield* snapshot.track()
      if (!newerEnd || newerEnd === start || newerEnd === olderEnd) {
        return yield* Effect.die(new Error("Expected a distinct newer Git snapshot"))
      }
      yield* sessions.updatePart({ ...finish, snapshot: newerEnd })
      yield* summary.summarize(input)
      const afterNewer = yield* observe()

      yield* Deferred.succeed(releaseOlder, undefined)
      yield* Fiber.join(older)
      const afterOlder = yield* observe()

      yield* summary.summarize(input)
      const afterRetry = yield* observe()

      const expected = yield* diffFull(start, newerEnd)
      const patch = expected[0]?.patch
      const eventDiffs = (data: unknown) => {
        if (isRecord(data) && isRecord(data.info) && isRecord(data.info.summary)) return data.info.summary.diffs
      }
      const outcome = (phase: typeof afterNewer) => ({
        storedLatest: isDeepStrictEqual(phase.diffs, expected),
        journalHasLatest: phase.journal.map((row) => isDeepStrictEqual(eventDiffs(row.data), expected)),
        emittedHasLatest: phase.emitted.map((event) => isDeepStrictEqual(eventDiffs(event.data), expected)),
      })
      const newerOnly = { storedLatest: true, journalHasLatest: [true], emittedHasLatest: [true] }
      expect({
        fixtureHasFullPatch:
          expected.length === 1 && patch?.includes(`-${startBody}`) && patch.includes(`+${newerBody}`),
        afterNewer: outcome(afterNewer),
        afterOlder: outcome(afterOlder),
        afterRetry: outcome(afterRetry),
      }).toEqual({ fixtureHasFullPatch: true, afterNewer: newerOnly, afterOlder: newerOnly, afterRetry: newerOnly })
    }),
  { git: true },
)
