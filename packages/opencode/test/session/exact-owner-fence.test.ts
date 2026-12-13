import { expect, test } from "bun:test"
import { join } from "node:path"
import { Cause, Clock, Effect, Exit, Schema } from "effect"
import { sql } from "drizzle-orm"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Database } from "@opencode-ai/core/database/database"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Project } from "@opencode-ai/core/project"
import { ProjectTable } from "@opencode-ai/core/project/sql"
import { AbsolutePath } from "@opencode-ai/core/schema"
import { SessionTable } from "@opencode-ai/core/session/sql"
import { WorkspaceV2 } from "@opencode-ai/core/workspace"
import { claimExactOwner, ExactOwnerFence } from "@/session/exact-owner-fence"
import { SessionID } from "@/session/schema"
import { tmpdirScoped } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const inMemory = testEffect(Database.layerFromPath(":memory:"))
const fileBacked = testEffect(LayerNode.compile(CrossSpawnSpawner.node))
const sessionID = SessionID.make("ses_exact_owner_fence")
const machineId = "machine-a"
const lastExecution = { sessionId: sessionID, machineId, machine: "alpha", hostname: null, platform: "linux", at: 15, executionId: "run-a" }
const home = { sessionId: sessionID, machineId, machine: "alpha", epoch: 2, jobId: "return-a", sourceMachineId: "machine-b", source: "beta", at: 10 }
const otherHome = { ...home, machineId: "machine-b", machine: "beta", sourceMachineId: machineId, source: "alpha", jobId: "move-b" }
const execution = { machineId, authority: { kind: "execution", epoch: 0 }, deadlineMs: Number.MAX_SAFE_INTEGER } as const
const transfer = { ...execution, authority: { kind: "transfer", epoch: home.epoch, jobId: home.jobId } } as const
const raw = (vibeterm: Record<string, unknown>) => JSON.stringify({ vibeterm })

function withMachine<A, E, R>(work: Effect.Effect<A, E, R>, identity: string | null = machineId) {
  return Effect.acquireUseRelease(
    Effect.sync(() => {
      const previous = process.env.VIBETERM_MACHINE_ID
      if (identity === null) delete process.env.VIBETERM_MACHINE_ID
      else process.env.VIBETERM_MACHINE_ID = identity
      return previous
    }),
    () => work,
    (previous) => Effect.sync(() => {
      if (previous === undefined) delete process.env.VIBETERM_MACHINE_ID
      else process.env.VIBETERM_MACHINE_ID = previous
    }),
  )
}

const seed = Effect.fnUntraced(function* (metadata: string | null, options?: { readonly id?: SessionID; readonly archivedAt?: number }) {
  const db = (yield* Database.Service).db
  yield* db.insert(ProjectTable).values({ id: Project.ID.global, worktree: AbsolutePath.make("/fixture"), sandboxes: [] }).run()
  yield* db.insert(SessionTable).values({
    id: options?.id ?? sessionID,
    project_id: Project.ID.global,
    slug: "exact-owner-fence",
    directory: "/fixture",
    title: "Exact owner fixture",
    version: "test",
    metadata: sql`${metadata}`,
    time_archived: options?.archivedAt ?? null,
  }).run()
  return db
})

const unreached = () => Effect.die("A refused fence must not call the CAS")

for (const [name, fence, metadata] of [
  ["bound execution", execution, { lastExecution }],
  ["bound execution with a JSON-null migration marker", execution, { lastExecution, migrated: null }],
  ["committed transfer outranking an older replica and a newer remote runner stamp", transfer, {
    transferHome: home,
    transferReplica: { ...otherHome, epoch: 1, at: 20 },
    homeTransfer: { ...lastExecution, at: home.at, executionId: "transfer:return-a" },
    lastExecution: { ...lastExecution, machineId: "machine-b" },
  }],
  ["pre-epoch committed transfer with a historical title replica", { ...transfer, authority: { ...transfer.authority, epoch: 0 } }, {
    transferHome: { ...home, epoch: undefined },
    transferReplica: { ...otherHome, epoch: undefined, jobId: `title-sync:${sessionID}` },
  }],
] as const) {
  inMemory.live(`claims once for ${name}`, () => withMachine(Effect.gen(function* () {
    const db = yield* seed(raw(metadata))
    const entries = new Set(["entry"])
    const verdict = yield* claimExactOwner(db, sessionID, fence, (checkDeadline) => Effect.sync(() =>
      checkDeadline() ? ({ kind: "claimed", value: entries.delete("entry") } as const) : ({ kind: "expired" } as const),
    ))
    expect(verdict).toEqual({ kind: "claimed", value: true })
    expect(entries.size).toBe(0)
  })))
}

type Refusal = readonly [label: string, fence: ExactOwnerFence, metadata: string | null]
const refused: readonly Refusal[] = [
  ["missing proof", execution, null],
  ["malformed metadata", execution, "{not JSON"],
  ["a copied lastExecution", execution, raw({ lastExecution: { ...lastExecution, sessionId: "ses_other" } })],
  ["a remote lastExecution", execution, raw({ lastExecution: { ...lastExecution, machineId: "machine-b" } })],
  ["a duplicate authority key", execution, `{"vibeterm":{"lastExecution":{},"lastExecution":${JSON.stringify(lastExecution)}}}`],
  ["a duplicate machine inside a proof", execution, `{"vibeterm":{"lastExecution":{"machineId":"machine-b",${JSON.stringify(lastExecution).slice(1)}}}`],
  ["a migrated row with otherwise valid authority", execution, raw({ lastExecution, migrated: { at: 30 } })],
  ["a false migration marker because it is non-null", execution, raw({ lastExecution, migrated: false })],
  ["a duplicate null migration marker", execution, `{"vibeterm":{"migrated":null,"migrated":null,"lastExecution":${JSON.stringify(lastExecution)}}}`],
  ["a successor on an otherwise active row", execution, raw({ lastExecution, successor: { sessionId: sessionID, successorId: "ses_next", at: 20 } })],
  ["an outgoing transfer hold on the exact row", execution, raw({ lastExecution, transferPending: otherHome })],
  ["a committed target not yet released", transfer, raw({ transferHome: home, transferPending: home })],
  ["only a replica, even if it names this machine", transfer, raw({ transferReplica: home })],
  ["a malformed transfer record beside an otherwise valid execution", execution, raw({ lastExecution, transferHome: null })],
  ["a copied replica beside a valid local transfer", transfer, raw({ transferHome: home, transferReplica: { ...home, sessionId: "ses_other" } })],
  ["a newer replica with an older timestamp", transfer, raw({ transferHome: home, transferReplica: { ...otherHome, epoch: 3, at: 2 } })],
  ["conflicting machines at the same epoch", transfer, raw({ transferHome: home, transferReplica: { ...otherHome, at: 1 } })],
  ["conflicting jobs at the same epoch on the same machine", transfer, raw({ transferHome: home, transferReplica: { ...home, jobId: "another-job", at: 1 } })],
  ["the wrong job at the right epoch", transfer, raw({ transferHome: { ...home, jobId: "another-job" } })],
  ["execution binding after transfer to the same machine", execution, raw({ transferHome: home, lastExecution })],
  ["a legacy-only handoff", execution, raw({ lastExecution, homeTransfer: { ...lastExecution, executionId: "transfer:old" } })],
  ["a synthetic transfer execution without committed authority", execution, raw({ lastExecution: { ...lastExecution, executionId: "transfer:old" } })],
]

for (const [name, fence, metadata] of refused) {
  inMemory.live(`refuses ${name} without a CAS`, () => withMachine(Effect.gen(function* () {
    const db = yield* seed(metadata)
    expect(yield* claimExactOwner(db, sessionID, fence, unreached)).toEqual({ kind: "wrong-home" })
  })))
}

for (const [name, identity, options] of [
  ["a different request machine", "machine-b", undefined],
  ["an engine with no machine identity", null, undefined],
  ["archived rows", machineId, { archivedAt: 20 }],
  ["a missing exact row even when a longer ID matches", machineId, { id: SessionID.make(`${sessionID}_other`) }],
] as const) {
  inMemory.live(`refuses ${name} without a CAS`, () => withMachine(Effect.gen(function* () {
    const db = yield* seed(raw({ lastExecution }), options)
    expect(yield* claimExactOwner(db, sessionID, execution, unreached)).toEqual({ kind: "wrong-home" })
  }), identity))
}

inMemory.live("refuses an otherwise valid claim in an outer transaction", () => withMachine(Effect.gen(function* () {
  const db = yield* seed(raw({ lastExecution }))
  const verdict = yield* db.transaction(() => claimExactOwner(db, sessionID, execution, unreached))
  expect(verdict).toEqual({ kind: "wrong-home" })
})))

for (const [name, replace, defect] of [
  ["an active replacement", sql`INSERT INTO session_maintenance_fence VALUES(${sessionID}, 'fixture', 'replacement')`, "session_under_maintenance"],
  ["a generation advanced since startup without an active fence", sql`INSERT INTO session_maintenance_generation VALUES(${sessionID}, 1)`, "session_identity_changed"],
] as const) {
  inMemory.live(`fails closed before the CAS for ${name}`, () => withMachine(Effect.gen(function* () {
    const db = yield* seed(raw({ lastExecution }))
    yield* db.transaction((tx) => tx.run(replace), { behavior: "immediate" })

    const verdict = yield* claimExactOwner(db, sessionID, execution, unreached).pipe(Effect.exit)

    expect(Exit.isFailure(verdict) && Cause.hasDies(verdict.cause) && Cause.squash(verdict.cause)).toMatchObject({
      message: expect.stringContaining(defect),
    })
  })))
}

test("accepts 512-character fence IDs and rejects each overlong field independently", () => {
  const accepts = Schema.is(ExactOwnerFence)
  const limit = "x".repeat(512)
  const fence = { ...transfer, machineId: limit, authority: { ...transfer.authority, jobId: limit } }

  expect(accepts(fence)).toBe(true)
  expect(accepts({ ...fence, machineId: `${limit}x` })).toBe(false)
  expect(accepts({ ...fence, authority: { ...fence.authority, jobId: `${limit}x` } })).toBe(false)
})

inMemory.effect("refuses an already expired deadline without invoking the CAS", () => withMachine(Effect.gen(function* () {
  const db = yield* seed(raw({ lastExecution }))
  const deadlineMs = yield* Clock.currentTimeMillis
  const verdict = yield* claimExactOwner(db, sessionID, { ...execution, deadlineMs }, unreached)
  expect(verdict).toEqual({ kind: "expired" })
})))

function deadlineClock(clock: Clock.Clock, currentTimeMillisUnsafe: () => number): Clock.Clock {
  return {
    currentTimeMillisUnsafe,
    currentTimeMillis: clock.currentTimeMillis,
    currentTimeNanosUnsafe: () => clock.currentTimeNanosUnsafe(),
    currentTimeNanos: clock.currentTimeNanos,
    sleep: (duration) => clock.sleep(duration),
  }
}

inMemory.live("checks expiry again after obtaining the authority row", () => withMachine(Effect.gen(function* () {
  const db = yield* seed(raw({ lastExecution }))
  const clock = yield* Clock.Clock
  const deadlineMs = 100
  let now = deadlineMs - 1
  const verdict = yield* claimExactOwner(db, sessionID, { ...execution, deadlineMs }, unreached)
    .pipe(Effect.provideService(Clock.Clock, deadlineClock(clock, () => now++)))
  expect(verdict).toEqual({ kind: "expired" })
})))

inMemory.live("passes a live deadline check to the decisive CAS", () => withMachine(Effect.gen(function* () {
  const db = yield* seed(raw({ lastExecution }))
  const clock = yield* Clock.Clock
  const deadlineMs = 100
  let now = deadlineMs - 1
  const verdict = yield* claimExactOwner(db, sessionID, { ...execution, deadlineMs }, (checkDeadline) => Effect.sync(() => {
    now = deadlineMs
    return checkDeadline() ? ({ kind: "claimed", value: "entry" } as const) : ({ kind: "expired" } as const)
  })).pipe(Effect.provideService(Clock.Clock, deadlineClock(clock, () => now)))
  expect(verdict).toEqual({ kind: "expired" })
})))

fileBacked.live("refuses a pinned job after a second connection moves A to B and back to A", () => withMachine(Effect.gen(function* () {
  const filename = join(yield* tmpdirScoped(), "authority.sqlite")
  const { Database: SqliteDatabase } = yield* Effect.promise(() => import("bun:sqlite"))
  yield* Effect.gen(function* () {
    const oldHome = { ...home, epoch: 1, jobId: "first-a" }
    const db = yield* seed(raw({ transferHome: oldHome }))
    using writer = new SqliteDatabase(filename, { create: false })
    const stale = claimExactOwner(db, sessionID, { ...transfer, authority: { kind: "transfer", epoch: 1, jobId: "first-a" } }, unreached)
    const replace = writer.query("UPDATE session SET metadata = ? WHERE id = ?")
    writer.transaction(() => replace.run(raw({ transferHome: { ...otherHome, epoch: 2 } }), sessionID)).immediate()
    writer.transaction(() => replace.run(raw({ transferHome: { ...home, epoch: 3 } }), sessionID)).immediate()

    expect(yield* stale).toEqual({ kind: "wrong-home" })
  }).pipe(Effect.provide(Database.layerFromPath(filename)))
})))

fileBacked.live("rechecks local workspace ownership under the writer reservation before calling the CAS", () => withMachine(Effect.gen(function* () {
  const filename = join(yield* tmpdirScoped(), "authority.sqlite")
  const { Database: SqliteDatabase } = yield* Effect.promise(() => import("bun:sqlite"))
  yield* Effect.gen(function* () {
    const db = yield* seed(raw({ lastExecution }))
    using writer = new SqliteDatabase(filename, { create: false })
    const workspaceID = WorkspaceV2.ID.ascending()
    const claim = claimExactOwner(db, sessionID, execution, unreached)
    writer.transaction(() => writer.run("UPDATE session SET workspace_id = ? WHERE id = ?", [workspaceID, sessionID])).immediate()

    expect(yield* claim).toEqual({ kind: "wrong-home" })
  }).pipe(Effect.provide(Database.layerFromPath(filename)))
})))

fileBacked.live("holds SQLite's writer reservation during the CAS and releases it on return", () => withMachine(Effect.gen(function* () {
  const filename = join(yield* tmpdirScoped(), "authority.sqlite")
  const { Database: SqliteDatabase, SQLiteError } = yield* Effect.promise(() => import("bun:sqlite"))
  yield* Effect.gen(function* () {
    const db = yield* seed(raw({ lastExecution }))
    using writer = new SqliteDatabase(filename, { create: false })
    writer.run("PRAGMA busy_timeout = 0")
    const flip = writer.transaction(() => {
      writer.run("UPDATE session SET metadata = ? WHERE id = ?", [raw({ transferHome: otherHome }), sessionID])
    })
    const verdict = yield* claimExactOwner(db, sessionID, execution, () => Effect.sync(() => {
      try {
        flip.immediate()
        return { kind: "claimed", value: "writer slipped through" } as const
      } catch (error) {
        if (error instanceof SQLiteError && error.code === "SQLITE_BUSY") return { kind: "claimed", value: "fenced" } as const
        throw error
      }
    }))

    expect(verdict).toEqual({ kind: "claimed", value: "fenced" })
    expect(() => flip.immediate()).not.toThrow()
  }).pipe(Effect.provide(Database.layerFromPath(filename)))
})))

fileBacked.live("propagates an unavailable writer reservation as a SQL failure, not a refusal", () => withMachine(Effect.gen(function* () {
  const filename = join(yield* tmpdirScoped(), "authority.sqlite")
  const { Database: SqliteDatabase } = yield* Effect.promise(() => import("bun:sqlite"))
  yield* Effect.gen(function* () {
    const db = yield* seed(raw({ lastExecution }))
    yield* db.run("PRAGMA busy_timeout = 0")
    using writer = new SqliteDatabase(filename, { create: false })
    yield* Effect.acquireUseRelease(
      Effect.sync(() => writer.run("BEGIN IMMEDIATE")),
      () => Effect.gen(function* () {
        const verdict = yield* claimExactOwner(db, sessionID, execution, unreached).pipe(Effect.result)
        expect(verdict).toMatchObject({ _tag: "Failure", failure: { _tag: "SqlError" } })
      }),
      () => Effect.sync(() => {
        writer.run("ROLLBACK")
      }),
    )
  }).pipe(Effect.provide(Database.layerFromPath(filename)))
})))
