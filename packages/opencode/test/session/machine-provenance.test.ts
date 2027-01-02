import { expect, test } from "bun:test"
import { Cause, Deferred, Effect, Fiber, Exit } from "effect"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { Database } from "@opencode-ai/core/database/database"
import { EventV2 } from "@opencode-ai/core/event"
import { SessionTable } from "@opencode-ai/core/session/sql"
import { eq, sql } from "drizzle-orm"
import { MachineProvenance } from "@opencode-ai/schema/machine-provenance"
import { Session } from "@/session/session"
import { ApprovedCallbackClaim } from "@/session/approved-callback-claim"
import { SessionRunState } from "@/session/run-state"
import { MessageV2 } from "@/session/message-v2"
import { MessageID, PartID, SessionID } from "@/session/schema"
import { awaitWithTimeout, testEffect } from "../lib/effect"

const it = testEffect(LayerNode.compile(LayerNode.group([Session.node, MessageV2.node, SessionProjector.node, SessionRunState.node, EventV2.node, Database.node])))
const model = { providerID: ProviderV2.ID.make("test"), modelID: ModelV2.ID.make("test") }

for (const stamped of [true, false]) {
  it.instance(`preserves ${stamped ? "creator A" : "unknown creator"} when B reuses a message ID`, () => identity(Effect.gen(function* () {
    const sessions = yield* Session.Service
    const session = yield* sessions.create({})
    const input: SessionV1.User = { id: MessageID.ascending(), sessionID: session.id, role: "user", time: { created: 1 }, agent: "build", model }
    const original = yield* (stamped ? sessions.createMessage(structuredClone(input)) : sessions.updateMessage(input))
    const creator = structuredClone(original.vibeterm?.creator)
    process.env.VIBETERM_MACHINE_ID = "machine-B"

    const replayed = yield* sessions.createMessage({ ...input, agent: "plan", time: { created: 2 } })

    const stored = yield* MessageV2.get({ sessionID: session.id, messageID: input.id })
    expect(stored.info.vibeterm?.creator).toEqual(creator)
    expect(replayed.vibeterm?.creator).toEqual(creator)
    expect(stored.info.agent).toBe("plan")
  })))
}

it.instance("preserves external metadata when a stale engine event projects", () => identity(Effect.gen(function* () {
  const sessions = yield* Session.Service
  const events = yield* EventV2.Service
  const database = yield* Database.Service
  const note = { id: "note", text: "old", author: "human", createdAt: 1, updatedAt: 1 }
  const session = yield* sessions.create({ metadata: { external: { retained: false }, vibeterm: { creator: { machineId: "stale" }, notes: [note], sibling: "old" } } })
  const stale = structuredClone(session)
  const creator = { objectId: session.id, machineId: "external", source: "stamped" }
  const tombstone = { ...note, updatedAt: 2, deletedAt: 2 }
  const added = { ...note, id: "added", text: "new", updatedAt: 3 }
  yield* database.db.update(SessionTable).set({ metadata: {
    external: { retained: true },
    vibeterm: { creator, notes: [tombstone, added], sibling: "external", other: true },
  } }).where(eq(SessionTable.id, session.id)).run().pipe(Effect.orDie)

  yield* events.publish(SessionV1.Event.Updated, { sessionID: session.id, info: { ...stale, title: "engine update" } })

  const stored = yield* sessions.get(session.id)
  expect(stored.title).toBe("engine update")
  // Vibeterm owns only the vibeterm key; every other key follows the event.
  expect(stored.metadata).toMatchObject({ external: { retained: false }, vibeterm: { creator, notes: [added, tombstone], sibling: "external", other: true } })
})))

for (const retained of [true, false]) {
  it.instance(`a stale session update ${retained ? "keeps the current source hold" : "does not restore a cleared source hold"}`, () => identity(Effect.gen(function* () {
    const sessions = yield* Session.Service
    const events = yield* EventV2.Service
    const database = yield* Database.Service
    const session = yield* sessions.create({})
    const hold = sourceHold(session.id)
    const current = { ...hold, jobId: "current-job" }
    const write = (vibeterm: Record<string, unknown>) => database.db.update(SessionTable)
      .set({ metadata: { vibeterm } }).where(eq(SessionTable.id, session.id)).run()
    yield* write({ transferSourceHold: hold })
    const stale = { ...session, metadata: { vibeterm: { transferSourceHold: hold } } }
    yield* write(retained ? { transferSourceHold: current } : {})

    yield* events.publish(SessionV1.Event.Updated, {
      sessionID: session.id,
      info: { ...stale, title: "late engine update" },
    })

    const row = yield* database.db.select({
      title: SessionTable.title,
      hold: sql<string | null>`json_type(${SessionTable.metadata}, '$.vibeterm.transferSourceHold')`,
      metadata: SessionTable.metadata,
    })
      .from(SessionTable).where(eq(SessionTable.id, session.id)).get()
    expect(row?.title).toBe("late engine update")
    if (retained) expect(row?.metadata).toMatchObject({ vibeterm: { transferSourceHold: current } })
    else expect(row?.hold).toBeNull()
  })))
}

it.instance("a runner admitted before the source hold can finish writing its message and part", () => identity(Effect.gen(function* () {
  const sessions = yield* Session.Service
  const runners = yield* SessionRunState.Service
  const database = yield* Database.Service
  const session = yield* sessions.create({})
  const user = yield* sessions.createMessage({ id: MessageID.ascending(), sessionID: session.id, role: "user", time: { created: 1 }, agent: "build", model })
  const assistant: SessionV1.Assistant = yield* sessions.createMessage({
    id: MessageID.ascending(), sessionID: session.id, role: "assistant", time: { created: 2 }, agent: "build",
    parentID: user.id, modelID: model.modelID, providerID: model.providerID, mode: "build",
    path: { cwd: "/fixture", root: "/fixture" }, cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  })
  const part = {
    id: PartID.ascending(), sessionID: session.id, messageID: assistant.id, type: "text", text: "partial",
  } as const
  yield* sessions.updatePart(part)
  const started = yield* Deferred.make<void>()
  const release = yield* Deferred.make<void>()
  const work = Effect.gen(function* () {
    yield* Deferred.succeed(started, undefined)
    yield* Deferred.await(release)
    const info = yield* sessions.updateMessage({ ...assistant, time: { created: 2, completed: 3 } })
    const finalPart = { ...part, text: "complete" }
    yield* sessions.updatePart(finalPart)
    return { info, parts: [finalPart] }
  })
  const run = yield* runners.ensureRunning(session.id, Effect.succeed({ info: assistant, parts: [part] }), work)
    .pipe(Effect.forkChild)
  yield* awaitWithTimeout(Deferred.await(started), "runner did not start before the source hold")
  const hold = sourceHold(session.id)
  const metadata = (yield* sessions.get(session.id)).metadata
  yield* database.db.update(SessionTable).set({ metadata: {
    ...metadata, vibeterm: { ...metadata?.vibeterm, transferSourceHold: hold },
  } }).where(eq(SessionTable.id, session.id)).run()

  yield* Deferred.succeed(release, undefined)
  yield* Fiber.join(run)

  expect((yield* sessions.get(session.id)).metadata).toMatchObject({ vibeterm: { transferSourceHold: hold } })
  const stored = yield* MessageV2.get({ sessionID: session.id, messageID: assistant.id })
  expect(stored.info.time).toMatchObject({ completed: 3 })
  expect(stored.parts).toMatchObject([{ id: part.id, type: "text", text: "complete" }])
})))

function sourceHold(sessionId: SessionID) {
  return { sessionId, root: sessionId, jobId: "fixture-job", machineId: "machine-A", target: "B", targetMachineId: "machine-B" }
}

for (const scenario of ["plant", "replace", "revive"] as const) {
  it.instance(`generic metadata cannot ${scenario} a transfer source hold`, () => identity(Effect.gen(function* () {
    const sessions = yield* Session.Service
    const database = yield* Database.Service
    const session = yield* sessions.create({})
    const hold = sourceHold(session.id)
    if (scenario !== "plant") {
      yield* database.db.update(SessionTable).set({ metadata: { vibeterm: { transferSourceHold: hold } } })
        .where(eq(SessionTable.id, session.id)).run()
    }
    const incoming = scenario === "revive" ? hold : { ...hold, jobId: "caller-job" }
    if (scenario === "revive") {
      yield* database.db.update(SessionTable).set({
        metadata: sql`json_remove(${SessionTable.metadata}, '$.vibeterm.transferSourceHold')`,
      }).where(eq(SessionTable.id, session.id)).run()
    }

    yield* sessions.setMetadata({
      sessionID: session.id,
      metadata: { trace: "ordinary write", vibeterm: { transferSourceHold: incoming } },
    })

    const row = yield* database.db.select({ metadata: SessionTable.metadata }).from(SessionTable)
      .where(eq(SessionTable.id, session.id)).get()
    expect(row?.metadata).toMatchObject({ trace: "ordinary write" })
    if (scenario === "replace") expect(row?.metadata).toMatchObject({ vibeterm: { transferSourceHold: hold } })
    else expect(row?.metadata?.vibeterm ?? {}).not.toHaveProperty("transferSourceHold")
  })))
}

it.instance("preserves persisted creator when a streamed update omits provenance", () => identity(Effect.gen(function* () {
  const sessions = yield* Session.Service
  const session = yield* sessions.create({})
  const input: SessionV1.User = { id: MessageID.ascending(), sessionID: session.id, role: "user", time: { created: 1 }, agent: "build", model }
  const original = yield* sessions.createMessage(structuredClone(input))
  const creator = structuredClone(original.vibeterm?.creator)
  process.env.VIBETERM_MACHINE_ID = "machine-B"

  yield* sessions.updateMessage({ ...input, agent: "plan" })

  expect((yield* MessageV2.get({ sessionID: session.id, messageID: input.id })).info.vibeterm?.creator).toEqual(creator)
})))

test("merges incoming newer notes while retaining local ties and tombstones", () => {
  const note = { id: "one", createdAt: 1, updatedAt: 1, text: "old" }
  const deleted = { ...note, updatedAt: 2, deletedAt: 2 }
  const incoming = { vibeterm: { notes: [{ ...note, updatedAt: 2, text: "tie" }, { ...note, id: "two", updatedAt: 3, text: "new" }] } }
  const current = { vibeterm: { notes: [deleted, { ...note, id: "two" }] } }

  const merged = MachineProvenance.mergeMetadata("session", incoming, current)

  expect(merged?.vibeterm).toMatchObject({ notes: [deleted, { ...note, id: "two", updatedAt: 3, text: "new" }] })
})

function identity<A, E, R>(work: Effect.Effect<A, E, R>) {
  return Effect.acquireUseRelease(
    Effect.sync(() => {
      const previous = process.env.VIBETERM_MACHINE_ID
      process.env.VIBETERM_MACHINE_ID = "machine-A"
      return previous
    }),
    () => work,
    (previous) => Effect.sync(() => {
      if (previous === undefined) delete process.env.VIBETERM_MACHINE_ID
      else process.env.VIBETERM_MACHINE_ID = previous
    }),
  )
}

function transferredToB(sessionId: SessionID) {
  return { sessionId, jobId: "job", at: 1, machineId: "machine-B", machine: "B", sourceMachineId: "machine-A", source: "A" }
}

function executedOnB(sessionId: SessionID) {
  return { sessionId, executionId: "run-B", machineId: "machine-B", machine: "B", hostname: "host-b", platform: "linux", at: 2.5 }
}

it.instance("a bound execution stamp refuses a user message and leaves the replica unchanged", () => identity(Effect.gen(function* () {
  const sessions = yield* Session.Service
  const { db } = yield* Database.Service
  const session = yield* sessions.create()
  const lastExecution = executedOnB(session.id)
  yield* db.update(SessionTable).set({ metadata: { vibeterm: { lastExecution } } }).where(eq(SessionTable.id, session.id)).run()

  const result = yield* sessions.createMessage({
    id: MessageID.ascending(), sessionID: session.id, role: "user", time: { created: 1 }, agent: "build", model,
  }).pipe(Effect.result)

  expect(result).toMatchObject({
    _tag: "Failure",
    failure: { _tag: "WrongExecutionHome", sessionId: session.id, machineId: "machine-B", machine: "B", hostname: "host-b" },
  })
  expect(yield* sessions.messages({ sessionID: session.id })).toEqual([])
  expect((yield* sessions.get(session.id)).metadata?.vibeterm.lastExecution).toEqual(lastExecution)
})))

for (const raw of [
  '{"vibeterm":{"lastExecution":null},"vibeterm":{}}',
  '{"vibeterm":{"lastExecution":{},"lastExecutio\\u006e":null}}',
  '{"vibeterm":{"successor":null,"successor":null}}',
]) {
  it.instance(`refuses ambiguous raw authority ${raw}`, () => identity(Effect.gen(function* () {
    const sessions = yield* Session.Service
    const { db } = yield* Database.Service
    const session = yield* sessions.create()
    yield* db.update(SessionTable).set({ metadata: sql`${raw}` }).where(eq(SessionTable.id, session.id)).run()

    expect(yield* sessions.requireExecutionHome(session.id).pipe(Effect.result)).toMatchObject({
      _tag: "Failure", failure: { _tag: "AmbiguousExecutionHome", sessionId: session.id },
    })
  })))
}

it.instance("an ambiguous parent and callback claim cannot create new ownership records", () => identity(Effect.gen(function* () {
  const sessions = yield* Session.Service
  const { db } = yield* Database.Service
  const session = yield* sessions.create()
  const raw = '{"vibeterm":{"transferHome":null,"transferHome":null}}'
  yield* db.update(SessionTable).set({ metadata: sql`${raw}` }).where(eq(SessionTable.id, session.id)).run()

  expect(yield* ApprovedCallbackClaim.acquire(db, session.id)).toEqual({ kind: "refused", reason: "stale-owner" })
  expect(yield* sessions.create({ parentID: session.id }).pipe(Effect.result)).toMatchObject({
    _tag: "Failure", failure: { _tag: "AmbiguousExecutionHome", sessionId: session.id },
  })
  expect(yield* sessions.children(session.id)).toEqual([])
  const stored = yield* db.select({ raw: sql<string>`${SessionTable.metadata}` }).from(SessionTable)
    .where(eq(SessionTable.id, session.id)).get()
  expect(stored?.raw).toBe(raw)
})))

it.instance("invalid authority falls through to the next valid bound record", () => identity(Effect.gen(function* () {
  const sessions = yield* Session.Service
  const { db } = yield* Database.Service
  const session = yield* sessions.create()
  const transferReplica = transferredToB(session.id)
  const local = { ...transferReplica, machineId: "machine-A", machine: "A" }
  const rows = [
    { authority: { transferHome: { ...local, epoch: -1 }, transferReplica }, expected: "WrongExecutionHome" },
    { authority: { transferHome: { ...local, at: Number.MAX_SAFE_INTEGER + 1 }, transferReplica }, expected: "WrongExecutionHome" },
    { authority: { transferReplica: { ...local, source: "" }, lastExecution: executedOnB(session.id) }, expected: "WrongExecutionHome" },
    { authority: { transferHome: { ...local, epoch: 2 }, transferReplica, lastExecution: executedOnB(session.id) }, expected: "Success" },
    { authority: { lastExecution: executedOnB(SessionID.descending()) }, expected: "Success" },
    { authority: { lastExecution: { ...executedOnB(session.id), executionId: "" } }, expected: "Success" },
    { authority: { lastExecution: { ...executedOnB(session.id), machineId: "" } }, expected: "Success" },
  ] as const
  for (const { authority, expected } of rows) {
    yield* db.update(SessionTable).set({ metadata: { vibeterm: authority } }).where(eq(SessionTable.id, session.id)).run()
    const result = yield* sessions.requireExecutionHome(session.id).pipe(Effect.result)
    const verdict = result._tag === "Failure" ? result.failure._tag : result._tag
    expect(verdict).toBe(expected)
  }
})))

it.instance("an unbound local engine does not infer a remote home from ordinary execution history", () => identity(Effect.gen(function* () {
  const sessions = yield* Session.Service
  const { db } = yield* Database.Service
  const session = yield* sessions.create()
  const lastExecution = executedOnB(session.id)
  yield* db.update(SessionTable).set({ metadata: { vibeterm: { lastExecution } } }).where(eq(SessionTable.id, session.id)).run()
  delete process.env.VIBETERM_MACHINE_ID

  yield* sessions.recordExecution(session.id)

  expect((yield* sessions.get(session.id)).metadata?.vibeterm.lastExecution).toEqual(lastExecution)
})))

for (const key of ["transferHome", "transferPending", "transferReplica"] as const) {
  it.instance(`child creation refuses a parent fenced by ${key} without inserting a child`, () => identity(Effect.gen(function* () {
    const sessions = yield* Session.Service
    const { db } = yield* Database.Service
    const parent = yield* sessions.create()
    const home = transferredToB(parent.id)
    if (key === "transferPending") process.env.VIBETERM_MACHINE_ID = home.machineId
    yield* db.update(SessionTable).set({ metadata: { vibeterm: { [key]: home } } })
      .where(eq(SessionTable.id, parent.id)).run()

    const result = yield* Effect.exit(sessions.create({ parentID: parent.id }))

    expect(result._tag).toBe("Failure")
    if (Exit.isFailure(result)) {
      expect(Cause.hasFails(result.cause)).toBe(true)
      expect(Cause.squash(result.cause)).toMatchObject({
        _tag: key === "transferPending" ? "TransferPending" : "WrongExecutionHome",
        sessionId: parent.id,
      })
    }
    expect(yield* sessions.children(parent.id)).toEqual([])
  })))
}

it.instance("child creation uses the committed local home over a rollback replica and ignores another row's fence", () => identity(Effect.gen(function* () {
  const sessions = yield* Session.Service
  const { db } = yield* Database.Service
  const moved = yield* sessions.create()
  const unrelated = yield* sessions.create()
  const transferReplica = transferredToB(moved.id)
  const transferHome = { ...transferReplica, machineId: "machine-A", machine: "A" }
  yield* db.update(SessionTable).set({ metadata: { vibeterm: { transferHome, transferReplica } } })
    .where(eq(SessionTable.id, moved.id)).run()
  yield* db.update(SessionTable).set({ metadata: { vibeterm: { transferHome: transferReplica } } })
    .where(eq(SessionTable.id, unrelated.id)).run()

  expect((yield* sessions.create({ parentID: moved.id })).parentID).toBe(moved.id)
  expect((yield* sessions.create({ parentID: unrelated.id })).parentID).toBe(unrelated.id)
})))

it.instance("rollback replica survives metadata replacement, fences execution, and is absent on a native fork", () => identity(Effect.gen(function* () {
  const sessions = yield* Session.Service
  const { db } = yield* Database.Service
  const source = yield* sessions.create()
  const transferReplica = transferredToB(source.id)
  yield* db.update(SessionTable).set({ metadata: { vibeterm: { transferReplica, transferHome: { at: 1 } } } })
    .where(eq(SessionTable.id, source.id)).run()

  yield* sessions.setMetadata({ sessionID: source.id, metadata: { vibeterm: { transferReplica: null } } })
  const execution = yield* sessions.recordExecution(source.id).pipe(Effect.exit)

  expect(execution._tag).toBe("Failure")
  if (Exit.isFailure(execution)) expect(Cause.squash(execution.cause)).toMatchObject({ _tag: "WrongExecutionHome" })
  expect((yield* sessions.get(source.id)).metadata?.vibeterm?.transferReplica).toEqual(transferReplica)
  const fork = yield* sessions.fork({ sessionID: source.id })
  expect(fork.metadata?.vibeterm?.transferReplica).toBeUndefined()
})))

it.instance("transfer home refuses direct runner admission and preserves the last execution", () => identity(Effect.gen(function* () {
  const sessions = yield* Session.Service
  const runners = yield* SessionRunState.Service
  const { db } = yield* Database.Service
  const session = yield* sessions.create({})
  const info = yield* sessions.createMessage({ id: MessageID.ascending(), sessionID: session.id, role: "user", time: { created: 1 }, agent: "build", model })
  yield* sessions.recordExecution(session.id)
  const lastExecution = (yield* sessions.get(session.id)).metadata?.vibeterm.lastExecution
  const transferHome = transferredToB(session.id)
  yield* db.update(SessionTable).set({ metadata: { vibeterm: { transferHome, lastExecution } } })
    .where(eq(SessionTable.id, session.id)).run().pipe(Effect.orDie)
  const message = { info, parts: [] }
  const started = yield* Deferred.make<void>()

  const result = yield* runners.ensureRunning(session.id, Effect.succeed(message),
    Deferred.succeed(started, undefined).pipe(Effect.as(message))).pipe(Effect.exit)

  expect(Exit.isFailure(result)).toBe(true)
  if (Exit.isFailure(result)) expect(Cause.squash(result.cause)).toMatchObject({ _tag: "WrongExecutionHome" })
  expect(yield* Deferred.isDone(started)).toBe(false)
  expect((yield* sessions.get(session.id)).metadata?.vibeterm).toMatchObject({ lastExecution, transferHome })
})))

it.instance("transfer home refuses direct restamping without local identity", () => identity(Effect.gen(function* () {
  const sessions = yield* Session.Service
  const { db } = yield* Database.Service
  const session = yield* sessions.create({})
  yield* sessions.recordExecution(session.id)
  const lastExecution = (yield* sessions.get(session.id)).metadata?.vibeterm.lastExecution
  const transferHome = transferredToB(session.id)
  yield* db.update(SessionTable).set({ metadata: { vibeterm: { transferHome, lastExecution } } })
    .where(eq(SessionTable.id, session.id)).run().pipe(Effect.orDie)
  delete process.env.VIBETERM_MACHINE_ID

  const result = yield* sessions.recordExecution(session.id).pipe(Effect.exit)

  expect(Exit.isFailure(result)).toBe(true)
  if (Exit.isFailure(result)) {
    expect(Cause.hasFails(result.cause)).toBe(true)
    expect(Cause.squash(result.cause)).toMatchObject({
      _tag: "WrongExecutionHome",
      message: expect.stringContaining("no Vibeterm machine identity"),
    })
  }
  expect((yield* sessions.get(session.id)).metadata?.vibeterm).toMatchObject({ lastExecution, transferHome })
})))

it.instance("transfer home survives ordinary metadata writes on its current home", () => identity(Effect.gen(function* () {
  const sessions = yield* Session.Service
  const { db } = yield* Database.Service
  const session = yield* sessions.create({})
  const transferHome = transferredToB(session.id)
  yield* db.update(SessionTable).set({ metadata: { vibeterm: { transferHome } } })
    .where(eq(SessionTable.id, session.id)).run().pipe(Effect.orDie)
  process.env.VIBETERM_MACHINE_ID = "machine-B"

  yield* sessions.setMetadata({ sessionID: session.id, metadata: { trace: "next", vibeterm: { transferHome: null } } })
  yield* sessions.recordExecution(session.id)

  expect((yield* sessions.get(session.id)).metadata).toMatchObject({
    trace: "next",
    vibeterm: { transferHome, lastExecution: { machineId: "machine-B" } },
  })
})))

it.instance("transfer staging blocks the destination after home is committed until the journal clears it", () => identity(Effect.gen(function* () {
  const sessions = yield* Session.Service
  const { db } = yield* Database.Service
  const session = yield* sessions.create({})
  const transferHome = transferredToB(session.id)
  const { sessionId, jobId, machineId, sourceMachineId } = transferHome
  const transferPending = { sessionId, jobId, machineId, sourceMachineId }
  yield* db.update(SessionTable).set({ metadata: { vibeterm: { transferHome, transferPending } } })
    .where(eq(SessionTable.id, session.id)).run().pipe(Effect.orDie)
  process.env.VIBETERM_MACHINE_ID = machineId
  yield* sessions.setMetadata({ sessionID: session.id, metadata: { vibeterm: { transferPending: null } } })

  const blocked = yield* sessions.recordExecution(session.id).pipe(Effect.exit)
  expect(Exit.isFailure(blocked)).toBe(true)
  if (Exit.isFailure(blocked)) {
    expect(Cause.hasFails(blocked.cause)).toBe(true)
    expect(Cause.squash(blocked.cause)).toMatchObject({ _tag: "TransferPending" })
  }
  const stored = (yield* sessions.get(session.id)).metadata?.vibeterm
  expect(stored).toMatchObject({ transferHome, transferPending })
  expect(stored?.lastExecution).toBeUndefined()

  yield* db.update(SessionTable).set({ metadata: { vibeterm: { transferHome } } })
    .where(eq(SessionTable.id, session.id)).run().pipe(Effect.orDie)
  yield* sessions.recordExecution(session.id)
  expect((yield* sessions.get(session.id)).metadata?.vibeterm.lastExecution).toMatchObject({ sessionId, machineId })
})))

it.instance("transfer staging on another machine and malformed transfer home do not block the source", () => identity(Effect.gen(function* () {
  const sessions = yield* Session.Service
  const { db } = yield* Database.Service
  const session = yield* sessions.create({})
  const { sessionId, jobId, machineId, sourceMachineId } = transferredToB(session.id)
  yield* db.update(SessionTable).set({ metadata: { vibeterm: {
    transferHome: { sessionId, jobId, machineId },
    transferPending: { sessionId, jobId, machineId, sourceMachineId },
  } } }).where(eq(SessionTable.id, session.id)).run().pipe(Effect.orDie)

  yield* sessions.recordExecution(session.id)

  expect((yield* sessions.get(session.id)).metadata?.vibeterm.lastExecution).toMatchObject({ sessionId, machineId: sourceMachineId })
})))

it.instance("transfer home does not follow a native fork or constrain copied metadata on another row", () => identity(Effect.gen(function* () {
  const sessions = yield* Session.Service
  const { db } = yield* Database.Service
  const session = yield* sessions.create({})
  const transferHome = transferredToB(session.id)
  yield* db.update(SessionTable).set({ metadata: { vibeterm: { transferHome } } })
    .where(eq(SessionTable.id, session.id)).run().pipe(Effect.orDie)

  const fork = yield* sessions.fork({ sessionID: session.id })
  expect(fork.metadata?.vibeterm?.transferHome).toBeUndefined()
  yield* db.update(SessionTable).set({ metadata: { vibeterm: { transferHome } } })
    .where(eq(SessionTable.id, fork.id)).run().pipe(Effect.orDie)
  yield* sessions.recordExecution(fork.id)

  expect((yield* sessions.get(fork.id)).metadata?.vibeterm.lastExecution).toMatchObject({ sessionId: fork.id, machineId: "machine-A" })
})))

it.instance("preserves creator A through assistant streaming, import and fork on B", () => identity(Effect.gen(function* () {
  const sessions = yield* Session.Service
  const session = yield* sessions.create({})
  const user = yield* sessions.createMessage({ id: MessageID.ascending(), sessionID: session.id, role: "user", time: { created: 1 }, agent: "build", model })
  const assistant: SessionV1.Assistant = yield* sessions.createMessage({
    id: MessageID.ascending(), sessionID: session.id, role: "assistant", time: { created: 2 }, agent: "build",
    parentID: user.id, modelID: model.modelID, providerID: model.providerID, mode: "build",
    path: { cwd: "/fixture", root: "/fixture" }, cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  })
  const creator = structuredClone(assistant.vibeterm?.creator)
  process.env.VIBETERM_MACHINE_ID = "machine-B"
  assistant.tokens.output = 42
  assistant.time.completed = 3
  yield* sessions.updateMessage(assistant)
  const imported = yield* sessions.updateMessage({ ...user, id: MessageID.ascending(), vibeterm: undefined })
  const fork = yield* sessions.fork({ sessionID: session.id })
  const stored = yield* MessageV2.get({ sessionID: session.id, messageID: assistant.id })
  const copies = yield* sessions.messages({ sessionID: fork.id })
  const copiedAssistant = copies.find((message) => message.info.role === "assistant")
  expect(stored.info.vibeterm?.creator).toEqual(creator)
  expect(imported.vibeterm).toBeUndefined()
  expect(copiedAssistant?.info.vibeterm?.creator).toMatchObject({ machineId: "machine-A", objectId: copiedAssistant?.info.id, originalObjectId: assistant.id, at: 2 })
})))

it.instance("stamps only admitted work, keeps joined runner execution and clears fork execution", () => identity(Effect.gen(function* () {
  const sessions = yield* Session.Service
  const runners = yield* SessionRunState.Service
  const session = yield* sessions.create({})
  const message = { info: yield* sessions.createMessage({ id: MessageID.ascending(), sessionID: session.id, role: "user", time: { created: 1 }, agent: "build", model }), parts: [] }
  const started = yield* Deferred.make<void>()
  const release = yield* Deferred.make<void>()
  const work = Effect.gen(function* () {
    yield* Deferred.succeed(started, undefined)
    yield* Deferred.await(release)
    return message
  })
  const first = yield* runners.ensureRunning(session.id, Effect.succeed(message), work).pipe(Effect.forkChild)
  yield* Deferred.await(started)
  const stamp = (yield* sessions.get(session.id)).metadata?.vibeterm.lastExecution
  const joined = yield* runners.ensureRunning(session.id, Effect.succeed(message), Effect.die("joined work must not run")).pipe(Effect.forkChild)
  yield* Effect.yieldNow
  yield* Deferred.succeed(release, undefined)
  yield* Fiber.join(first)
  yield* Fiber.join(joined)
  expect((yield* sessions.get(session.id)).metadata?.vibeterm.lastExecution).toEqual(stamp)
  expect(stamp).toMatchObject({ sessionId: session.id, machineId: "machine-A" })
  const fork = yield* sessions.fork({ sessionID: session.id })
  expect(fork.metadata?.vibeterm.lastExecution).toBeUndefined()
  process.env.VIBETERM_MACHINE_ID = "machine-B"
  yield* runners.ensureRunning(fork.id, Effect.succeed(message), Effect.succeed(message))
  expect((yield* sessions.get(fork.id)).metadata?.vibeterm.lastExecution.machineId).toBe("machine-B")
})))

test("merges by total execution order and ignores foreign session projections", () => {
  const base = { sessionId: "s", machineId: "A", machine: null, hostname: null, platform: "linux", at: 10, executionId: "a" }
  expect(MachineProvenance.latest("s", base, { ...base, machineId: "B" })?.machineId).toBe("B")
  expect(MachineProvenance.latest("s", { ...base, executionId: "b" }, { ...base, at: 9, executionId: "z" })?.executionId).toBe("b")
  expect(MachineProvenance.mergeMetadata("s", { vibeterm: { lastExecution: { ...base, sessionId: "other", at: 99 } } }, { vibeterm: { lastExecution: base } })?.vibeterm).toEqual({ lastExecution: base })
})

it.instance("retains newer execution through stale and foreign metadata projection", () => identity(Effect.gen(function* () {
  const sessions = yield* Session.Service
  const session = yield* sessions.create({})
  yield* sessions.recordExecution(session.id)
  const stamp = (yield* sessions.get(session.id)).metadata?.vibeterm.lastExecution
  yield* sessions.setMetadata({ sessionID: session.id, metadata: { unrelated: true, vibeterm: { lastExecution: { ...stamp, sessionId: "foreign", at: stamp.at + 100 } } } })
  expect((yield* sessions.get(session.id)).metadata).toMatchObject({ unrelated: true, vibeterm: { lastExecution: stamp } })
})))

it.instance("records execution without dropping other metadata, and a metadata update replaces it", () => identity(Effect.gen(function* () {
  const sessions = yield* Session.Service
  const note = { id: "note", createdAt: 1, updatedAt: 1 }
  const session = yield* sessions.create({ metadata: { source: "sdk", vibeterm: { notes: [note] } } })
  yield* sessions.recordExecution(session.id)
  const recorded = (yield* sessions.get(session.id)).metadata
  expect(recorded).toMatchObject({ source: "sdk", vibeterm: { notes: [note], lastExecution: { machineId: "machine-A" } } })

  yield* sessions.setMetadata({ sessionID: session.id, metadata: { trace: "next" } })
  expect((yield* sessions.get(session.id)).metadata).toEqual({ trace: "next", vibeterm: recorded?.vibeterm })
})))

it.instance("stays inert without persistent identity even on new creation and execution", () => identity(Effect.gen(function* () {
  delete process.env.VIBETERM_MACHINE_ID
  const sessions = yield* Session.Service
  const session = yield* sessions.create({})
  yield* sessions.createMessage({ id: MessageID.ascending(), sessionID: session.id, role: "user", time: { created: 1 }, agent: "build", model })
  yield* sessions.recordExecution(session.id)
  expect((yield* sessions.messages({ sessionID: session.id }))[0]?.info.vibeterm).toBeUndefined()
  expect((yield* sessions.get(session.id)).metadata).toBeUndefined()
})))

it.instance("stamps admitted shell once and refuses busy shell without stamping", () => identity(Effect.gen(function* () {
  const sessions = yield* Session.Service
  const runners = yield* SessionRunState.Service
  const session = yield* sessions.create({})
  const message = { info: yield* sessions.createMessage({ id: MessageID.ascending(), sessionID: session.id, role: "user", time: { created: 1 }, agent: "build", model }), parts: [] }
  const started = yield* Deferred.make<void>()
  const release = yield* Deferred.make<void>()
  const shell = yield* runners.startShell(session.id, Effect.succeed(message), Effect.gen(function* () {
    yield* Deferred.succeed(started, undefined)
    yield* Deferred.await(release)
    return message
  })).pipe(Effect.forkChild)
  yield* Deferred.await(started)
  const stamp = (yield* sessions.get(session.id)).metadata?.vibeterm.lastExecution
  process.env.VIBETERM_MACHINE_ID = "machine-B"
  const rejected = yield* runners.startShell(session.id, Effect.succeed(message), Effect.succeed(message)).pipe(Effect.result)
  expect(rejected._tag).toBe("Failure")
  expect((yield* sessions.get(session.id)).metadata?.vibeterm.lastExecution).toEqual(stamp)
  yield* Deferred.succeed(release, undefined)
  yield* Fiber.join(shell)
})))
