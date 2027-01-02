import { afterAll, beforeEach, expect, spyOn, test } from "bun:test"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Database } from "@opencode-ai/core/database/database"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { DatabaseTransaction } from "@opencode-ai/core/database/transaction"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { MessageTable, SessionTable } from "@opencode-ai/core/session/sql"
import { Ripgrep } from "@opencode-ai/core/ripgrep"
import { NamedError } from "@opencode-ai/core/util/error"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import type { ConfigV1 } from "@opencode-ai/core/v1/config/config"
import { eq, sql } from "drizzle-orm"
import { execFileSync } from "node:child_process"
import { closeSync, constants, openSync } from "node:fs"
import { hostname } from "node:os"
import path from "node:path"
import { Cause, Clock, Context, Deferred, Effect, Exit, Fiber, Latch, Layer, Option, Schema } from "effect"
import { TestClock } from "effect/testing"
import { BackgroundJob } from "@/background/job"
import { Config } from "@/config/config"
import { Engine } from "@/owner/engine"
import { OwnerQuiescence } from "@/owner/quiescence"
import { Permission } from "@/permission"
import { InstanceStore } from "@/project/instance-store"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { EventV2Bridge } from "@/event-v2-bridge"
import { MeridianRouting } from "@/provider/meridian-routing"
import { SessionCompaction } from "@/session/compaction"
import { SessionAbort } from "@/session/abort"
import { ParkedChildRecovery } from "@/session/parked-child-recovery"
import { ParkedChildResubmission } from "@/session/parked-child-resubmission"
import { SessionPause } from "@/session/pause"
import { SessionPrompt, type ParkedChildResubmissionInput } from "@/session/prompt"
import { SessionRunState } from "@/session/run-state"
import { ShellAdoption } from "@/tool/shell/adoption"
import { MessageV2 } from "@/session/message-v2"
import { MessageID, PartID } from "@/session/schema"
import { Session } from "@/session/session"
import { SessionStatus } from "@/session/status"
import { TestConfig } from "../fixture/config"
import { TestInstance, tmpdir, tmpdirScoped } from "../fixture/fixture"
import { otherEngine } from "../fixture/other-engine"
import { createProviderFixture } from "../fixture/phase2-provider-fixture"
import { awaitWithTimeout, pollWithTimeout, testEffect } from "../lib/effect"

const FixtureConfig = Context.Reference<ConfigV1.Info>("test/ParkedChildConfig", { defaultValue: () => ({}) })
// Runs whenever the config is read, which a run does right after it has read its history.
const OnConfig = Context.Reference("test/ParkedChildOnConfig", { defaultValue: () => Effect.void })
// Runs before a run is recorded, so a test can put a Stop in there, as pause.test.ts does.
const BeforeRun = Context.Reference("test/ParkedChildBeforeRun", { defaultValue: () => Effect.void })
const heldRun = LayerNode.make({
  service: SessionRunState.Service,
  layer: Layer.effect(
    SessionRunState.Service,
    Effect.gen(function* () {
      const real = yield* SessionRunState.Service
      return SessionRunState.Service.of({
        ...real,
        ensureRunning: (...args) => Effect.flatMap(BeforeRun, (beforeRun) => beforeRun).pipe(Effect.andThen(real.ensureRunning(...args))),
      })
    }),
  ).pipe(Layer.provide(SessionRunState.node.implementation as Layer.Layer<SessionRunState.Service>)),
  deps: [BackgroundJob.node, ShellAdoption.node, SessionStatus.node, Session.node, Database.node],
})
const root = LayerNode.group([SessionPrompt.node, SessionPause.node, Permission.node, SessionCompaction.node, Session.node, SessionProjector.node, Ripgrep.node, EventV2Bridge.node, Database.node,
  SessionStatus.node])
const overrides = [
  [Config.node, TestConfig.layer({ get: () => Effect.flatMap(OnConfig, (onConfig) => onConfig).pipe(Effect.andThen(FixtureConfig)) })],
  [RuntimeFlags.node, RuntimeFlags.layer({ pure: true, disableDefaultPlugins: true, experimentalEventSystem: true })],
  [SessionRunState.node, heldRun],
] as const
const it = testEffect(AppNodeBuilder.build(root, overrides))
const fileBacked = testEffect(AppNodeBuilder.build(root, [
  ...overrides,
  [Database.node, Layer.unwrap(tmpdirScoped().pipe(Effect.map((dir) => Database.layerFromPath(path.join(dir, "parked-child.sqlite"))))).pipe(
    Layer.provide(LayerNode.compile(CrossSpawnSpawner.node)), Layer.orDie,
  )],
]))
const source = { providerID: ProviderV2.ID.make("openai"), modelID: ModelV2.ID.make("gpt-6.2-sol"), variant: "xhigh" } as const
const target = { providerID: ProviderV2.ID.make("anthropic"), modelID: ModelV2.ID.make("claude-opus-5-5"), variant: "high" } as const
// The model of `source` in a loaner tier, whose refusal is another one: the tier has no eligible profile.
const tierSource = { ...source, providerID: ProviderV2.ID.make("openai-unrestricted") } as const
const machineId = "parked-child-fixture"

// Restored once, after the last test: a timed-out test cleans up while the next one runs, which would lose its machine.
const hostMachineId = process.env.VIBETERM_MACHINE_ID
beforeEach(() => { process.env.VIBETERM_MACHINE_ID = machineId })
afterAll(() => {
  if (hostMachineId === undefined) delete process.env.VIBETERM_MACHINE_ID
  else process.env.VIBETERM_MACHINE_ID = hostMachineId
})

const withFixture = <A, E, R>(scenario: (fixture: ReturnType<typeof createProviderFixture>) => Effect.Effect<A, E, R>,
  configure: (config: ConfigV1.Info) => ConfigV1.Info = (config) => config) =>
  Effect.gen(function* () {
    const fixture = yield* Effect.acquireRelease(Effect.sync(() => createProviderFixture(source.modelID)),
      (server) => Effect.promise(() => server.close()))
    const options = { apiKey: "fixture-only", baseURL: new URL("/v1", fixture.url).href }
    const model = { tool_call: true, reasoning: true, limit: { context: 100_000, output: 4096 } }
    const config = {
      snapshot: false,
      compaction: { auto: false },
      enabled_providers: [source.providerID, tierSource.providerID, target.providerID],
      provider: {
        [tierSource.providerID]: { npm: "@ai-sdk/openai",
          options: { ...options, baseURL: new URL("/loaner-tiers/v1/v1", fixture.url).href, headers: { "x-meridian-loaner-tier": "unrestricted" } },
          models: { [tierSource.modelID]: { ...model, options: { store: false }, variants: { xhigh: { reasoningEffort: "xhigh" } } } } },
        [source.providerID]: { npm: "@ai-sdk/openai", options, models: {
          [source.modelID]: { ...model, options: { store: false }, variants: { xhigh: { reasoningEffort: "xhigh" } } },
        } },
        [target.providerID]: { npm: "@ai-sdk/anthropic", options, models: {
          [target.modelID]: { ...model, variants: { high: { effort: "high" } } },
        } },
      },
    } satisfies ConfigV1.Info

    return yield* scenario(fixture).pipe(
      Effect.provideService(FixtureConfig, configure(config)),
      Effect.provideService(MeridianRouting.Trust, {
        claudeInferenceURL: new URL("/v1/messages", fixture.url).href,
        chatgptAvailabilityURL: new URL("/profiles/route-availability", fixture.url).href,
        chatgptBaseURL: fixture.url.origin,
      }),
    )
  })

// The child's park on its exact input. A run that ends first fails this with its own outcome instead of a timeout.
const request = (sessionID: ParkedChildResubmissionInput["sessionID"], retryUserID: MessageID,
  choice: { readonly model: ParkedChildResubmissionInput["selection"]["model"]; readonly operationID: string; readonly agent?: string
    readonly waiter?: Fiber.Fiber<unknown, unknown> }) =>
  Effect.gen(function* () {
    const pauses = yield* SessionPause.Service
    return yield* pollWithTimeout(Effect.gen(function* () {
      const ended = choice.waiter?.pollUnsafe()
      if (ended) return yield* Effect.die(new Error(`the child's run ended before it parked: ${
        Exit.isFailure(ended) ? Cause.pretty(ended.cause) : JSON.stringify(ended.value)}`))
      const pause = yield* pauses.get(sessionID)
      const evidence = pause?.error?.resubmissionEvidence
      if (pause?.state !== "paused" || !pause.waiter || evidence?.retryUserID !== retryUserID) return undefined
      return {
        sessionID, expectedPauseAt: pause.at, expectedPauseSource: pause.source,
        retryUserID, refusedAssistantID: evidence.refusedAssistantID, operationID: choice.operationID, messageID: MessageID.ascending(),
        selection: { agent: choice.agent ?? "general", model: choice.model },
        fence: { machineId, authority: { kind: "execution", epoch: 0 }, deadlineMs: Date.now() + 30_000 },
      } satisfies ParkedChildResubmissionInput
    }), "child never parked on the exact input", "45 seconds")
  })

// A child admitted through a handoff whose loop then stopped before dispatch: a pending receipt and no pause.
const lostBeforeDispatch = Effect.fnUntraced(function* (fixture: ReturnType<typeof createProviderFixture>, operationID: string) {
  const sessions = yield* Session.Service
  const prompts = yield* SessionPrompt.Service
  const parent = yield* sessions.create({ title: "Parent" })
  const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
  const originalID = MessageID.ascending()
  fixture.enqueue("openai", { refusal: "quota_exhausted" })
  const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source,
    variant: source.variant, agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
  const handoff = yield* request(child.id, originalID, { model: target, operationID, waiter })
  const events = yield* EventV2Bridge.Service
  const decode = Schema.decodeUnknownSync(SessionPause.Event.Updated.data)
  const off = yield* events.listen((event) => {
    if (event.type !== SessionPause.Event.Updated.type) return Effect.void
    const update = decode(event.data)
    return update.sessionID === child.id && update.pause === null ? prompts.cancel(child.id) : Effect.void
  })
  expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", dispatch: "pending" })
  yield* Fiber.await(waiter)
  yield* off
  // The cancelled run recovers its own child as it ends; wait for that, then put back the state a crash leaves.
  const pauses = yield* SessionPause.Service
  yield* pollWithTimeout(pauses.get(child.id).pipe(Effect.map((pause) => ParkedChildRecovery.isRecovery(pause) ? pause : undefined)),
    "the cancelled run never recovered its child", "10 seconds")
  const session = yield* sessions.get(child.id)
  yield* ParkedChildResubmission.write(sessions, session, (ParkedChildResubmission.receipts(session) ?? []).map((entry) => {
    if (entry.messageID !== handoff.messageID) return entry
    const { recovery: _recovered, ...pending } = entry
    return { ...pending, state: "pending" as const }
  }))
  yield* pauses.write(child.id, undefined)
  return { child, handoff, originalID }
})

test("a receipt owner is identified by machine and process start, never by hostname", async () => {
  const owner = { owner: "replaced-owner", host: "a-hostname-from-another-boot", machineId }
  const exited = Bun.spawnSync(["true"]).pid
  expect(ParkedChildRecovery.ownerGone({ ...owner, pid: exited, startedAt: Date.now() })).toBe(true)
  expect(ParkedChildRecovery.ownerGone({ ...owner, pid: exited, machineId: "another-machine", startedAt: Date.now() })).toBe(false)
  // Its number has gone to a process that started at another time. On Linux only the boot tells, which this owner lacks.
  expect(ParkedChildRecovery.ownerGone({ ...owner, pid: 1, startedAt: Date.now() })).toBe(process.platform !== "linux")
  const running = Bun.spawn(["sleep", "30"])
  const startedAt = Date.now()
  expect(ParkedChildRecovery.ownerGone({ ...owner, pid: running.pid, startedAt })).toBe(false)
  running.kill()
  await running.exited
  expect(ParkedChildRecovery.ownerGone({ ...owner, pid: running.pid, startedAt })).toBe(true)
  expect(ParkedChildRecovery.ownerGone({ owner: "legacy", host: "a-hostname-from-another-boot", pid: exited })).toBe(false)
})

// An engine started outside Vibeterm has no machine ID, and one that has none left none in the record. Then only the host can
// be compared, and on this host the process tells, wherever the session's home is recorded.
test("a pause's engine on this host is judged by its process when either side has no machine ID", async () => {
  const running = Bun.spawn(["sleep", "30"])
  const boot = Engine.bootOf(running.pid)
  const engine = { owner: "another-engine", pid: running.pid, host: hostname(), startedAt: Date.now(), ...(boot && { boot }) }
  const sides = [[undefined, machineId], [machineId, undefined], [undefined, undefined]] as const
  const judged = () => sides.flatMap(([own, recorded]) => {
    if (own === undefined) delete process.env.VIBETERM_MACHINE_ID
    else process.env.VIBETERM_MACHINE_ID = own
    return [true, false].map((movedHere) => ParkedChildRecovery.pauseEngineGone({ ...engine, ...(recorded && { machineId: recorded }) }, movedHere))
  })
  expect(judged()).toEqual([false, false, false, false, false, false])
  running.kill()
  await running.exited
  expect(judged()).toEqual([true, true, true, true, true, true])

  delete process.env.VIBETERM_MACHINE_ID
  // On another host the recorded home still decides. A receipt is not taken over by a hostname: another machine can have the same.
  for (const movedHere of [true, false])
    expect(ParkedChildRecovery.pauseEngineGone({ ...engine, host: "another-host", machineId }, movedHere)).toBe(movedHere)
  expect(ParkedChildRecovery.ownerGone({ ...engine, machineId })).toBe(false)
  // Two IDs that differ are two machines, whatever they are called.
  process.env.VIBETERM_MACHINE_ID = machineId
  for (const movedHere of [true, false])
    expect(ParkedChildRecovery.pauseEngineGone({ ...engine, machineId: "another-machine" }, movedHere)).toBe(movedHere)
})

test.skipIf(process.platform !== "linux")("on Linux the clock does not decide whether a receipt owner is gone", async () => {
  const running = Bun.spawn(["sleep", "30"])
  const engine = (pid: number) => {
    const boot = Engine.bootOf(pid)
    if (!boot) throw new Error("the kernel did not tell when the process started")
    return { owner: "replaced-owner", host: "a-hostname-from-another-boot", machineId, pid, startedAt: Date.now(), boot }
  }
  const other = engine(running.pid)
  try {
    // Another process, and an earlier engine that had this process's own number.
    for (const owner of [other, engine(process.pid)]) {
      // The clock was set by minutes since the owner was stored.
      for (const minutes of [-10, 10]) {
        const startedAt = owner.startedAt + minutes * 60_000
        expect(ParkedChildRecovery.ownerGone({ ...owner, startedAt })).toBe(false)
        // One stored without the boot may live.
        expect(ParkedChildRecovery.ownerGone({ ...owner, startedAt, boot: undefined })).toBe(false)
      }
      // The number has gone to another process, in this boot or in another one.
      expect(ParkedChildRecovery.ownerGone({ ...owner, boot: { ...owner.boot, startTicks: owner.boot.startTicks - 1 } })).toBe(true)
      expect(ParkedChildRecovery.ownerGone({ ...owner, boot: { ...owner.boot, id: "another-boot" } })).toBe(true)
    }
  } finally {
    running.kill()
    await running.exited
  }
  expect(ParkedChildRecovery.ownerGone(other)).toBe(true)
  expect(ParkedChildRecovery.ownerGone({ ...other, boot: undefined })).toBe(true)
})

for (const state of ["pending", "claimed"] as const) {
  it.instance(`a crashed owner's ${state} receipt ends in a visible recovery pause with no parent call`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const pauses = yield* SessionPause.Service
      const { child, handoff } = yield* lostBeforeDispatch(fixture, "crashed-owner")
      const session = yield* sessions.get(child.id)
      const crashed = { owner: "crashed-owner", pid: Bun.spawnSync(["true"]).pid, host: "previous-boot", machineId, startedAt: Date.now() - 60_000 }
      yield* ParkedChildResubmission.write(sessions, session, (ParkedChildResubmission.receipts(session) ?? []).map((entry) =>
        entry.messageID === handoff.messageID ? { ...entry, state, waiterOwner: crashed } : entry))
      expect(yield* pauses.get(child.id)).toBeUndefined()

      expect(yield* prompts.recoverParkedChildren()).toBe(1)
      const pause = yield* pauses.get(child.id)
      expect(pause?.source).toEqual({ kind: "api", client: "parked-child-recovery" })
      expect(pause?.recovery).toBe(state === "pending" ? "never-dispatched" : "outcome-unknown")
      expect(pause?.error?.resubmissionEvidence?.kind).toBe(state === "pending" ? "never-dispatched" : undefined)
      expect(yield* prompts.recoverParkedChildren()).toBe(0)
      const fence = { ...handoff.fence, deadlineMs: Date.now() + 10_000 }
      if (!pause?.recovery) return yield* Effect.die(new Error("missing recovery pause"))
      const recovered = { kind: "paused", recovery: pause.recovery, pauseAt: pause.at, resendable: state === "pending" } as const
      expect(yield* prompts.recoverParkedChild({ sessionID: child.id, fence })).toEqual(recovered)
      expect(yield* prompts.recoverParkedChild({ sessionID: child.id, fence })).toEqual(recovered)
      expect(yield* prompts.recoverParkedChild({ sessionID: child.id, fence: { ...fence, machineId: "another-machine" } }))
        .toEqual({ kind: "refused", code: "wrong-home" })
      expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)).toEqual(["openai"])
    })),
  )
}

it.instance("explicit recovery leaves an open parked-child receipt alone until its transfer source hold clears", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const pauses = yield* SessionPause.Service
    const { db } = yield* Database.Service
    const { child, handoff } = yield* lostBeforeDispatch(fixture, "transfer-source-hold")
    const session = yield* sessions.get(child.id)
    if (!session.parentID) return yield* Effect.die(new Error("missing parent"))
    const crashed = { owner: "crashed-owner", pid: Bun.spawnSync(["true"]).pid, host: hostname(), machineId, startedAt: Date.now() - 60_000 }
    yield* ParkedChildResubmission.write(sessions, session, (ParkedChildResubmission.receipts(session) ?? []).map((entry) =>
      entry.messageID === handoff.messageID ? { ...entry, waiterOwner: crashed } : entry))
    const receipt = sessions.get(child.id).pipe(Effect.map((current) =>
      ParkedChildResubmission.receipts(current)?.find(({ messageID }) => messageID === handoff.messageID)))
    const before = yield* receipt
    expect(before?.state).toBe("pending")
    expect(yield* pauses.get(child.id)).toBeUndefined()

    const hold = { sessionId: child.id, root: session.parentID, jobId: "transfer-fixture", machineId, target: "mini", targetMachineId: "target-fixture" }
    const recover = { sessionID: child.id, fence: { ...handoff.fence, deadlineMs: Date.now() + 10_000 } }
    yield* Effect.scoped(Effect.gen(function* () {
      yield* Effect.acquireRelease(db.update(SessionTable).set({
        metadata: sql`json_set(${SessionTable.metadata}, '$.vibeterm.transferSourceHold', json(${JSON.stringify(hold)}))`,
      }).where(eq(SessionTable.id, child.id)).run(), () => db.update(SessionTable).set({
        metadata: sql`json_remove(${SessionTable.metadata}, '$.vibeterm.transferSourceHold')`,
      }).where(eq(SessionTable.id, child.id)).run().pipe(Effect.orDie))

      expect(yield* prompts.recoverParkedChild(recover)).toEqual({ kind: "refused", code: "unverified" })
      expect(yield* receipt).toEqual(before)
      expect(yield* pauses.get(child.id)).toBeUndefined()
    }))

    expect(yield* prompts.recoverParkedChild(recover)).toMatchObject({ kind: "paused", recovery: "never-dispatched", resendable: true })
    expect(yield* receipt).toMatchObject({ state: "settled", recovery: "never-dispatched" })
    expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)).toEqual(["openai"])
  })),
)

fileBacked.instance("parked-child admission defers a source hold committed while waiting for the writer", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const pauses = yield* SessionPause.Service
    const { db } = yield* Database.Service
    const parent = yield* sessions.create({ title: "Parent" })
    const child = yield* sessions.create({ parentID: parent.id, title: "Parked child" })
    const originalID = MessageID.ascending()
    fixture.enqueue("openai", { refusal: "quota_exhausted" })
    fixture.enqueue("anthropic", "Answer after the hold clears")
    const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source,
      variant: source.variant, agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkScoped)
    const input = yield* request(child.id, originalID, { model: target, operationID: "hold-before-admission", waiter })
    const pause = yield* pauses.get(child.id)
    const history = yield* sessions.messages({ sessionID: child.id })
    const journal = (yield* sessions.get(child.id)).metadata?.parkedChildResubmissions
    const filename = (yield* db.all<{ name: string; file: string }>(sql`PRAGMA database_list`)).find((entry) => entry.name === "main")?.file
    if (!filename) throw new Error("expected a file-backed fixture")
    const sqlite = yield* Effect.promise(() => import("bun:sqlite"))
    const writer = yield* Effect.acquireRelease(Effect.sync(() => new sqlite.Database(filename, { create: false })),
      (connection) => Effect.sync(() => connection.close()))
    const waiting = yield* Deferred.make<void>()
    const deadline = { until: (started: number) => started + 15_000 }
    const off = DatabaseTransaction.observeWait((context) => {
      if (Context.get(context, DatabaseTransaction.Deadline) === deadline)
        Effect.runSync(Deferred.succeed(waiting, undefined))
      return () => {}
    })
    yield* Effect.addFinalizer(() => Effect.sync(off))

    yield* Effect.gen(function* () {
      writer.run("BEGIN IMMEDIATE")
      const opening = yield* prompts.resubmitParkedChild(input).pipe(
        Effect.provideService(DatabaseTransaction.Deadline, deadline), Effect.forkScoped)
      yield* awaitWithTimeout(Deferred.await(waiting), "admission did not reach BEGIN IMMEDIATE")
      const hold = { sessionId: child.id, root: parent.id, jobId: "transfer-fixture", machineId,
        target: "fixture-target", targetMachineId: "fixture-target-id" }
      writer.run("UPDATE session SET metadata = json_set(metadata, '$.vibeterm.transferSourceHold', json(?)) WHERE id = ?",
        [JSON.stringify(hold), child.id])
      writer.run("COMMIT")

      expect(yield* Fiber.join(opening)).toEqual({ kind: "refused", code: "unverified" })
      expect((yield* sessions.get(child.id)).metadata?.parkedChildResubmissions).toEqual(journal)
      expect(yield* sessions.messages({ sessionID: child.id })).toEqual(history)
      expect(yield* pauses.get(child.id)).toEqual(pause)
    }).pipe(Effect.ensuring(Effect.sync(() => {
      if (writer.inTransaction) writer.run("ROLLBACK")
      writer.run("UPDATE session SET metadata = json_remove(metadata, '$.vibeterm.transferSourceHold') WHERE id = ?", [child.id])
    })))

    expect(yield* prompts.resubmitParkedChild(input)).toMatchObject({ kind: "accepted", dispatch: "pending", messageID: input.messageID })
    yield* awaitWithTimeout(Fiber.join(waiter), "the resumed child did not finish")
    expect((yield* sessions.messages({ sessionID: child.id })).some(({ info }) => info.id === input.messageID)).toBe(true)
  })),
)

it.instance("cancelling a parked child while its owner is sealed ends the run without a defect", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const parent = yield* sessions.create({ title: "Parent" })
    const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
    const originalID = MessageID.ascending()
    fixture.enqueue("openai", { refusal: "quota_exhausted" })
    const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
      agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
    yield* request(child.id, originalID, { model: target, operationID: "sealed-cancel", waiter })
    const lease = OwnerQuiescence.acquire()
    yield* Effect.addFinalizer(() => Effect.sync(() => {
      if (OwnerQuiescence.status().sealed) OwnerQuiescence.release(lease)
    }))
    yield* prompts.cancel(child.id)
    const exit = yield* awaitWithTimeout(Fiber.await(waiter), "the cancelled child never ended", "10 seconds")
    expect(Exit.isFailure(exit) ? Cause.pretty(exit.cause) : "").not.toContain("OwnerSealed")
    OwnerQuiescence.release(lease)
  })),
)

it.instance("recovery leaves a receipt whose owner still runs on this machine alone", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const pauses = yield* SessionPause.Service
    const { child, handoff } = yield* lostBeforeDispatch(fixture, "living-owner")
    const session = yield* sessions.get(child.id)
    const stored = sessions.get(child.id).pipe(Effect.map((session) =>
      ParkedChildResubmission.receipts(session)?.find((entry) => entry.messageID === handoff.messageID)?.waiterOwner))
    // The receipt names the engine as the pause did, on Linux with the boot.
    expect(yield* stored).toEqual(ParkedChildRecovery.localOwner())
    expect((yield* stored)?.boot).toEqual(Engine.bootOf(process.pid))
    const living = Bun.spawn(["sleep", "30"])
    yield* Effect.addFinalizer(() => Effect.sync(() => living.kill()))
    const boot = Engine.bootOf(living.pid)
    // Where the kernel tells the start, the clock was set forward by ten minutes since.
    const owner = { owner: "living-owner", pid: living.pid, host: "this-machine", machineId,
      startedAt: Date.now() - (boot ? 600_000 : 0), ...(boot && { boot }) }
    yield* ParkedChildResubmission.write(sessions, session, (ParkedChildResubmission.receipts(session) ?? []).map((entry) =>
      entry.messageID === handoff.messageID ? { ...entry, waiterOwner: owner } : entry))
    expect(yield* stored).toEqual(owner)
    expect(yield* prompts.recoverParkedChildren()).toBe(0)
    expect(yield* prompts.recoverParkedChild({ sessionID: child.id, fence: { ...handoff.fence, deadlineMs: Date.now() + 10_000 } }))
      .toEqual({ kind: "refused", code: "owner-alive" })
    expect(yield* pauses.get(child.id)).toBeUndefined()
  })),
)

for (const engine of ["still runs", "is gone"] as const) {
  it.instance(`an unpause starts no prompt a child held while the engine of its open receipt ${engine}`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const pauses = yield* SessionPause.Service
      const events = yield* EventV2Bridge.Service
      const { child, handoff } = yield* lostBeforeDispatch(fixture, `held-${engine}`)
      const session = yield* sessions.get(child.id)
      const other = Bun.spawn(engine === "is gone" ? ["true"] : ["sleep", "30"])
      yield* Effect.addFinalizer(() => Effect.sync(() => other.kill()))
      const boot = Engine.bootOf(other.pid)
      if (engine === "is gone") yield* Effect.promise(() => other.exited)
      const owner = { owner: "another-engine", pid: other.pid, host: hostname(), machineId, startedAt: Date.now(), ...(boot && { boot }) }
      yield* ParkedChildResubmission.write(sessions, session, (ParkedChildResubmission.receipts(session) ?? []).map((entry) =>
        entry.messageID === handoff.messageID ? { ...entry, waiterOwner: owner } : entry))
      const active = OwnerQuiescence.status().active
      yield* prompts.pause({ sessionID: session.parentID!, source: { kind: "tui" } })
      const held = yield* prompts.prompt({ sessionID: child.id, model: target, variant: target.variant, agent: "general",
        parts: [{ type: "text", text: "Held meanwhile" }] })
      expect((yield* pauses.get(child.id))?.held?.map(({ messageID }) => messageID)).toEqual([held.info.id])
      const statuses: string[] = []
      const off = yield* events.listen((event) => Effect.sync(() => {
        if (event.type !== SessionStatus.Event.Status.type) return
        const { sessionID, status } = Schema.decodeUnknownSync(SessionStatus.Event.Status.data)(event.data)
        if (sessionID === child.id) statuses.push(status.type)
      }))
      yield* Effect.addFinalizer(() => off)
      yield* prompts.unpause({ sessionID: session.parentID!, source: { kind: "tui" } })
      yield* pollWithTimeout(Effect.sync(() => OwnerQuiescence.status().active <= active || undefined), "the unpause never settled")

      expect(statuses).not.toContain("busy")
      const receipt = ParkedChildResubmission.receipts(yield* sessions.get(child.id))?.find((entry) => entry.messageID === handoff.messageID)
      expect(receipt?.state).toBe(engine === "is gone" ? "settled" : "pending")
      expect((yield* pauses.get(child.id))?.recovery).toBe(engine === "is gone" ? "never-dispatched" : undefined)
      expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)).toEqual(["openai"])
    })),
  )
}

test("an owner started in a worker records its process start, not the worker's", async () => {
  const elapsed = execFileSync("ps", ["-o", "etime=", "-p", String(process.pid)], { encoding: "utf8" }).trim().split(/[-:]/).map(Number)
  const seconds = elapsed.reduce((total, part, index) => total * (elapsed.length === 4 && index === 1 ? 24 : 60) + part, 0)
  const processStart = Date.now() - seconds * 1000
  const worker = new Worker(new URL("../fixture/owner-start-worker.ts", import.meta.url).href)
  try {
    const reported = await new Promise<number>((resolve, reject) => {
      worker.onmessage = (event) => resolve(event.data)
      worker.onerror = reject
    })
    expect(Math.abs(reported - processStart)).toBeLessThan(2_000)
  } finally {
    worker.terminate()
  }
})

test("an owner whose process start `ps` does not tell records none, and off Linux is never judged gone by it", () => {
  const run = (path: string) => {
    const child = Bun.spawnSync([process.execPath, new URL("../fixture/owner-start-cli.ts", import.meta.url).pathname],
      { cwd: new URL("../..", import.meta.url).pathname, env: { ...process.env, PATH: path, VIBETERM_MACHINE_ID: machineId } })
    expect(child.exitCode).toBe(0)
    return JSON.parse(child.stdout.toString().trim().split("\n").at(-1) ?? "{}") as {
      owner: NonNullable<SessionPause.Info["waiter"]>
      replaced: boolean
    }
  }
  const unreadable = run(`${new URL("../fixture/failing-ps", import.meta.url).pathname}:${process.env.PATH ?? ""}`)
  expect(unreadable.owner.startedAt).toBeUndefined()
  // Linux tells the start without `ps`.
  expect(unreadable.replaced).toBe(process.platform === "linux")
  const readable = run(process.env.PATH ?? "")
  expect(readable.owner.startedAt).toEqual(expect.any(Number))
  expect(readable.replaced).toBe(true)
})

// Every opencode process loads this module, and few ever park a child.
test("the process start is read once, when an owner is first named, and ps never writes to the terminal", async () => {
  await using dir = await tmpdir()
  const child = Bun.spawnSync([process.execPath, new URL("../fixture/owner-start-cli.ts", import.meta.url).pathname], {
    cwd: new URL("../..", import.meta.url).pathname,
    env: { ...process.env, VIBETERM_MACHINE_ID: machineId, PS_CALLS: `${dir.path}/calls`,
      PATH: `${new URL("../fixture/counting-ps", import.meta.url).pathname}:${process.env.PATH ?? ""}` },
  })
  expect(child.exitCode).toBe(0)
  const { owner, again, lookups } = JSON.parse(child.stdout.toString().trim().split("\n").at(-1) ?? "{}")
  expect(lookups).toEqual({ loaded: 0, used: 1 })
  expect(owner.startedAt).toEqual(expect.any(Number))
  expect(again).toEqual(owner)
  expect(child.stderr.toString()).not.toContain("ps has something to say")
})

it.instance("settles a receipt fenced by a replaced execution authority as outcome unknown", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const pauses = yield* SessionPause.Service
    const { db } = yield* Database.Service
    const { child, handoff } = yield* lostBeforeDispatch(fixture, "before-takeover")
    const home = { sessionId: child.id, jobId: "takeover-fixture", machineId, machine: "mini", sourceMachineId: "previous-home",
      source: "previous", at: Date.now(), epoch: 1 }
    yield* db.update(SessionTable).set({
      metadata: sql`json_set(${SessionTable.metadata}, '$.vibeterm.transferHome', json(${JSON.stringify(home)}))`,
    }).where(eq(SessionTable.id, child.id)).run()

    expect((yield* prompts.loop({ sessionID: child.id }).pipe(Effect.exit))._tag).toBe("Success")
    const pause = yield* pauses.get(child.id)
    expect(pause?.reason).toContain("may already have run")
    expect(pause).toMatchObject({ recovery: "outcome-unknown" })
    expect(pause?.error).toBeUndefined()
    expect(ParkedChildResubmission.receipts(yield* sessions.get(child.id))?.find(({ messageID }) => messageID === handoff.messageID))
      .toMatchObject({ state: "settled", recovery: "outcome-unknown" })
    expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)).toEqual(["openai"])
  })),
)

it.instance("resubmits a parked child twice through its original waiter and replays the receipt without another send", () =>
  withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const parent = yield* sessions.create({ title: "Parent" })
      const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
      const interveningText = "Preserve this independently answered input."
      fixture.enqueue("openai", "Prior answer", { refusal: "quota_exhausted" }, "Answer from the final explicit route")
      fixture.enqueue("anthropic", { refusal: "quota_exhausted" })
      const earlier = MessageID.ascending()
      yield* prompts.prompt({ sessionID: child.id, messageID: earlier, model: source, variant: source.variant,
        agent: "general", parts: [{ type: "text", text: interveningText }] })
      const content = "The original child input is served through the link."
      const originalID = MessageID.ascending()
      const options = { model: { providerID: source.providerID, modelID: source.modelID }, variant: source.variant,
        priority: "P1", autoSwitch: "off", autoReturn: "off" } as const
      const firstPrompt = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source,
        variant: source.variant, agent: "general", promptOptions: options,
        parts: [{ type: "text", text: content }] }).pipe(Effect.forkChild)

      const first = yield* request(child.id, originalID, { model: target, operationID: "first" })
      expect(yield* prompts.resubmitParkedChild({ ...first, selection: { ...first.selection, agent: "build" } }))
        .toEqual({ kind: "refused", code: "unsupported-route" })
      const noticeID = MessageID.ascending()
      yield* prompts.prompt({ sessionID: child.id, noReply: true, messageID: noticeID, model: source, agent: "general",
        parts: [{ type: "text", ignored: true, text: "A notice arrived after the reserved handoff ID." }] })
      expect(yield* prompts.resubmitParkedChild(first)).toEqual({ kind: "refused", code: "conflict" })
      yield* sessions.removeMessage({ sessionID: child.id, messageID: noticeID })
      expect(yield* prompts.resubmitParkedChild({ ...first, expectedPauseAt: first.expectedPauseAt - 1 }))
        .toEqual({ kind: "refused", code: "stale" })
      expect(yield* prompts.resubmitParkedChild({ ...first, refusedAssistantID: MessageID.ascending() }))
        .toEqual({ kind: "refused", code: "unsafe" })
      expect(yield* prompts.resubmitParkedChild({ ...first, fence: { ...first.fence, machineId: "not-the-owner" } }))
        .toEqual({ kind: "refused", code: "wrong-home" })
      const competing = MessageID.ascending()
      yield* prompts.prompt({ sessionID: child.id, noReply: true, messageID: competing, model: source, agent: "general",
        parts: [{ type: "text", text: "A different input must not ride this handoff." }] })
      expect(yield* prompts.resubmitParkedChild(first)).toEqual({ kind: "refused", code: "competing-input" })
      yield* sessions.removeMessage({ sessionID: child.id, messageID: competing })
      expect(yield* prompts.resubmitParkedChild(first)).toMatchObject({ kind: "accepted", messageID: first.messageID })
      const second = yield* request(child.id, first.messageID, { model: source, operationID: "second" })
      const refusedAgain = yield* (yield* SessionPause.Service).get(child.id)
      expect(refusedAgain).toMatchObject({ source: { kind: "api", client: "parked-child-recovery" }, recovery: "never-dispatched",
        error: { model: { providerID: target.providerID, modelID: target.modelID }, retryMessageID: first.messageID,
          resubmissionEvidence: { kind: "never-dispatched", retryUserID: first.messageID } } })
      expect(ParkedChildResubmission.receipts(yield* sessions.get(child.id))?.find(({ messageID }) => messageID === first.messageID))
        .toMatchObject({ state: "settled", recovery: "never-dispatched" })
      expect(yield* prompts.resubmitParkedChild({ ...second, operationID: "same-route", messageID: MessageID.ascending(),
        selection: { ...second.selection, model: target } })).toEqual({ kind: "refused", code: "unsupported-route" })
      expect(yield* prompts.resubmitParkedChild(second)).toMatchObject({ kind: "accepted", messageID: second.messageID })

      const result = yield* awaitWithTimeout(Fiber.join(firstPrompt), "the original child waiter did not receive the result", "10 seconds")
      expect(result.info).toMatchObject({ role: "assistant", sessionID: child.id, parentID: second.messageID,
        providerID: source.providerID, modelID: source.modelID })
      expect(yield* prompts.resubmitParkedChild({ ...second, fence: { ...second.fence, deadlineMs: Date.now() + 31_000 } }))
        .toEqual({ kind: "accepted", messageID: second.messageID, dispatch: "claimed" })
      expect(yield* prompts.resubmitParkedChild({ ...second, messageID: MessageID.ascending() }))
        .toEqual({ kind: "refused", code: "conflict" })

      const messages = yield* sessions.messages({ sessionID: child.id })
      expect(messages.filter(({ info }) => info.role === "user" && info.resubmittedFrom !== undefined)).toEqual([
        { info: expect.objectContaining({ id: first.messageID, resubmittedFrom: originalID, model: target,
          promptOptions: { ...options, model: { providerID: target.providerID, modelID: target.modelID }, variant: target.variant } }), parts: [] },
        { info: expect.objectContaining({ id: second.messageID, resubmittedFrom: originalID, model: source }), parts: [] },
      ])
      expect(messages.find(({ info }) => info.id === originalID)).toMatchObject({ info: { model: source }, parts: [{ text: content }] })
      const posts = fixture.captured.filter(({ method }) => method === "POST")
      expect(posts.map(({ wire }) => wire)).toEqual(["openai", "openai", "anthropic", "openai"])
      for (const post of posts.slice(2)) {
        expect(JSON.stringify(post.body)).toContain(content)
        expect(JSON.stringify(post.body)).toContain(interveningText)
      }
      fixture.enqueue("openai", "Later answer")
      const later = "A later input should see the settled linked answer in history."
      yield* prompts.prompt({ sessionID: child.id, model: source, variant: source.variant, agent: "general",
        parts: [{ type: "text", text: later }] })
      const last = fixture.captured.filter(({ method }) => method === "POST").at(-1)
      expect(JSON.stringify(last?.body)).toContain("Answer from the final explicit route")
      expect(JSON.stringify(last?.body).split(content)).toHaveLength(2)
      expect(JSON.stringify(last?.body)).toContain(later)
      expect((yield* sessions.children(parent.id)).map(({ id }) => id)).toEqual([child.id])
    })),
)

// opencode parks a step for two refusals, each named by its code. Both prove that nothing was sent, so both can be resubmitted.
const parkCodes = [SessionPause.REFUSAL_CODE, "loaner_tier_unavailable"] as const
for (const code of parkCodes) {
  const tier = code === "loaner_tier_unavailable"
  const model = tier ? tierSource : source
  const refusal = tier ? { tierEmpty: true } : { refusal: "quota_exhausted" as const }
  it.instance(`a child parked by ${code} is resubmitted on another route, and its waiter gets that answer`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const pauses = yield* SessionPause.Service
      const parent = yield* sessions.create({ title: "Parent" })
      const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
      const originalID = MessageID.ascending()
      fixture.enqueue("openai", refusal)
      fixture.enqueue("anthropic", "Linked answer")
      const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model, variant: model.variant,
        agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
      const parked = yield* pollWithTimeout(pauses.get(child.id).pipe(Effect.map((pause) =>
        pause?.state === "paused" && pause.waiter ? pause : undefined)), "the refused step did not park", "10 seconds")
      expect(parked).toMatchObject({ source: { kind: "api", client: code }, reason: expect.stringContaining(tier ? "tier" : "no account"), error: {
        code, model: { providerID: model.providerID, modelID: model.modelID, ...(tier && { variant: model.variant }) },
        resubmissionEvidence: { kind: "first-step-no-effects", retryUserID: originalID } } })
      const handoff = yield* request(child.id, originalID, { model: target, operationID: `parked-by-${code}`, waiter })
      expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
      const result = yield* awaitWithTimeout(Fiber.join(waiter), "the resubmitted child never answered", "10 seconds")
      expect(result.info).toMatchObject({ role: "assistant", parentID: handoff.messageID, providerID: target.providerID })
      expect(yield* linkedReceipt(child.id, handoff.messageID)).toMatchObject({ state: "settled" })
      expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)).toEqual(["openai", "anthropic"])
    })),
  )

  it.instance(`a prompt on another route lifts a park by ${code}`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const pauses = yield* SessionPause.Service
      const session = yield* sessions.create({ title: "Parked" })
      fixture.enqueue("openai", refusal)
      fixture.enqueue("anthropic", "Answer on another route")
      yield* prompts.prompt({ sessionID: session.id, model, variant: model.variant, agent: "general", parts: [{ type: "text", text: "Refused" }] })
      expect(yield* pauses.get(session.id)).toMatchObject({ source: { client: code } })
      const answer = yield* prompts.prompt({ sessionID: session.id, model: target, variant: target.variant, agent: "general",
        parts: [{ type: "text", text: "Ask another model" }] })
      expect(answer.info.role).toBe("assistant")
      expect(answer.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Answer on another route" }))
      expect(yield* pauses.get(session.id)).toBeUndefined()
    })),
  )
}

it.instance("an unpause sends a re-refused linked input once more on the route that refused it", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const pauses = yield* SessionPause.Service
    const parent = yield* sessions.create({ title: "Parent" })
    const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
    const originalID = MessageID.ascending()
    fixture.enqueue("openai", { refusal: "quota_exhausted" })
    fixture.enqueue("anthropic", { refusal: "quota_exhausted" }, "Answer once the route recovered")
    const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
      agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
    const handoff = yield* request(child.id, originalID, { model: target, operationID: "refused-again", waiter })
    expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
    const pause = yield* pollWithTimeout(pauses.get(child.id).pipe(Effect.map((pause) => pause?.waiter && pause.recovery ? pause : undefined)),
      "the re-refused handoff never re-parked", "10 seconds")
    expect(pause).toMatchObject({ recovery: "never-dispatched", error: { model: { providerID: target.providerID } } })

    expect(yield* prompts.unpause({ sessionID: child.id, expectedPauseAt: pause.at, expectedPauseSource: pause.source,
      selection: { agent: "general", model: { providerID: source.providerID, modelID: source.modelID, variant: source.variant } } }))
      .toMatchObject({ changed: true })
    const result = yield* awaitWithTimeout(Fiber.join(waiter), "the unpaused linked input never answered", "10 seconds")
    expect(result.info).toMatchObject({ role: "assistant", parentID: handoff.messageID, providerID: target.providerID })
    expect(result.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Answer once the route recovered" }))
    expect(ParkedChildResubmission.receipts(yield* sessions.get(child.id))?.find(({ messageID }) => messageID === handoff.messageID))
      .toMatchObject({ state: "settled" })
    expect(yield* pauses.get(child.id)).toBeUndefined()
    expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)).toEqual(["openai", "anthropic", "anthropic"])
  })),
)

// A linked first step refused on its chosen route whose recovery write did not settle the receipt: claimed, under a
// park that carries the refusal's proof that nothing was sent.
const refusedUnsettled = Effect.fnUntraced(function* (fixture: ReturnType<typeof createProviderFixture>, operationID: string,
  during: (childID: Session.Info["id"]) => Effect.Effect<void, unknown, SessionPrompt.Service>) {
  const sessions = yield* Session.Service
  const prompts = yield* SessionPrompt.Service
  const parent = yield* sessions.create({ title: "Parent" })
  const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
  const originalID = MessageID.ascending()
  const boundary = yield* Latch.make()
  yield* Effect.addFinalizer(() => boundary.open)
  fixture.enqueue("openai", { refusal: "quota_exhausted" }, "Answer on the source route")
  fixture.enqueue("anthropic", { wait: Effect.runPromise(boundary.await), refusal: "quota_exhausted" }, "Answer on the refusing route")
  const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
    agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
  const handoff = yield* request(child.id, originalID, { model: target, operationID, waiter })
  expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
  yield* pollWithTimeout(Effect.sync(() => fixture.captured.find(({ wire }) => wire === "anthropic")),
    "the provider did not receive the claimed input", "10 seconds")
  yield* during(child.id)
  yield* boundary.open
  const pauses = yield* SessionPause.Service
  const parked = yield* pollWithTimeout(pauses.get(child.id).pipe(Effect.map((pause) =>
    pause?.waiter && pause.state === "paused" && pause.error?.retryMessageID === handoff.messageID ? pause : undefined)),
    "the refused linked step never parked", "10 seconds")
  process.env.VIBETERM_MACHINE_ID = machineId
  expect(parked.error?.resubmissionEvidence).toMatchObject({ kind: "first-step-no-effects", retryUserID: handoff.messageID })
  expect(parked.recovery).toBeUndefined()
  const receipt = () => sessions.get(child.id).pipe(Effect.map((session) =>
    ParkedChildResubmission.receipts(session)?.find(({ messageID }) => messageID === handoff.messageID)))
  expect((yield* receipt())?.state).toBe("claimed")
  return { child, handoff, parked, waiter, receipt }
})

for (const escape of ["guarded unpause", "tui unpause", "resubmit", "unpause racing resubmit", "tampered evidence", "moved authority"] as const) {
  it.instance(`a refused linked first step whose recovery write did not run: ${escape}`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const pauses = yield* SessionPause.Service
      // Without a machine identity the recovery write finds no fence, as an expired or contended one would leave it.
      const { child, handoff, parked, waiter, receipt } = yield* refusedUnsettled(fixture, `fall-through-${escape}`,
        () => Effect.sync(() => { delete process.env.VIBETERM_MACHINE_ID }))
      const posts = () => fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)
      const guarded = { sessionID: child.id, expectedPauseAt: parked.at, expectedPauseSource: parked.source }

      if (escape === "tampered evidence" || escape === "moved authority") {
        if (escape === "tampered evidence") {
          const error = parked.error
          if (!error?.resubmissionEvidence) return yield* Effect.die(new Error("missing park evidence"))
          yield* pauses.write(child.id, { ...parked, error: { ...error, resubmissionEvidence: { ...error.resubmissionEvidence, sourceDigest: "edited" } } })
        } else {
          const { db } = yield* Database.Service
          const home = { sessionId: child.id, jobId: "takeover-fixture", machineId, machine: "mini", sourceMachineId: "previous-home",
            source: "previous", at: Date.now(), epoch: 1 }
          yield* db.update(SessionTable).set({
            metadata: sql`json_set(${SessionTable.metadata}, '$.vibeterm.transferHome', json(${JSON.stringify(home)}))`,
          }).where(eq(SessionTable.id, child.id)).run()
        }
        const current = yield* pauses.get(child.id)
        if (!current) return yield* Effect.die(new Error("missing park"))
        expect(yield* prompts.unpause({ sessionID: child.id, expectedPauseAt: current.at, expectedPauseSource: current.source })
          .pipe(Effect.flip)).toMatchObject({ _tag: "PauseChangedError" })
        expect(yield* prompts.unpause({ sessionID: child.id }).pipe(Effect.flip)).toMatchObject({ _tag: "PauseChangedError" })
        if (escape === "tampered evidence") expect((yield* receipt())?.state).toBe("claimed")
        else {
          expect(yield* receipt()).toMatchObject({ state: "settled", recovery: "outcome-unknown" })
          expect(yield* pauses.get(child.id)).toMatchObject({ source: { kind: "api", client: "parked-child-recovery" }, recovery: "outcome-unknown" })
          yield* expectRelaunchReply(waiter, child.id, handoff.messageID)
        }
        expect(posts()).toEqual(["openai", "anthropic"])
        return
      }

      const next = yield* request(child.id, handoff.messageID, { model: source, operationID: `after-${escape}` })
      if (escape === "resubmit") expect(yield* prompts.resubmitParkedChild(next)).toMatchObject({ kind: "accepted", messageID: next.messageID })
      if (escape === "guarded unpause") expect(yield* prompts.unpause(guarded)).toMatchObject({ changed: true })
      if (escape === "tui unpause") {
        const tui = { agent: "general", model: { providerID: source.providerID, modelID: source.modelID, variant: source.variant } }
        expect(yield* prompts.unpause({ sessionID: child.id, source: { kind: "tui" }, selection: tui })).toMatchObject({ changed: true })
      }
      if (escape === "unpause racing resubmit") {
        const [unpaused, resubmitted] = yield* Effect.all([prompts.unpause(guarded).pipe(Effect.result), prompts.resubmitParkedChild(next)],
          { concurrency: "unbounded" })
        const unpauseWon = unpaused._tag === "Success" && unpaused.success.changed
        expect(unpauseWon !== (resubmitted.kind === "accepted")).toBe(true)
      }

      const result = yield* awaitWithTimeout(Fiber.join(waiter), "the child never answered", "10 seconds")
      const resubmitted = result.info.role === "assistant" && result.info.parentID === next.messageID
      expect(result.info).toMatchObject(resubmitted
        ? { role: "assistant", parentID: next.messageID, providerID: source.providerID }
        : { role: "assistant", parentID: handoff.messageID, providerID: target.providerID })
      if (escape !== "unpause racing resubmit") expect(resubmitted).toBe(escape === "resubmit")
      expect((yield* receipt())?.state).toBe("settled")
      expect(yield* pauses.get(child.id)).toBeUndefined()
      expect(posts()).toEqual(["openai", "anthropic", resubmitted ? "openai" : "anthropic"])
      expect((yield* sessions.messages({ sessionID: child.id })).filter(({ info }) => info.role === "assistant" && info.finish)).toHaveLength(1)
    })),
  )
}

for (const escape of ["unpause", "resubmit"] as const) {
  it.instance(`a linked first step refused while a user pause is pending stays unsent and resubmittable: ${escape}`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const pauses = yield* SessionPause.Service
      const { child, handoff, parked, waiter, receipt } = yield* refusedUnsettled(fixture, `user-pause-${escape}`, (childID) =>
        prompts.pause({ sessionID: childID, source: { kind: "tui" } }).pipe(Effect.asVoid))
      expect(parked.source).toMatchObject({ kind: "tui" })

      if (escape === "resubmit") {
        const next = yield* request(child.id, handoff.messageID, { model: source, operationID: "after-user-pause" })
        expect(yield* prompts.resubmitParkedChild(next)).toMatchObject({ kind: "accepted", messageID: next.messageID })
      } else {
        expect(yield* prompts.unpause({ sessionID: child.id, source: { kind: "tui" } })).toMatchObject({ changed: true })
      }
      const result = yield* awaitWithTimeout(Fiber.join(waiter), "the child never answered", "10 seconds")
      expect(result.info).toMatchObject(escape === "resubmit"
        ? { role: "assistant", providerID: source.providerID }
        : { role: "assistant", parentID: handoff.messageID, providerID: target.providerID })
      expect(yield* receipt()).toMatchObject({ state: "settled" })
      expect((yield* receipt())?.recovery).toBeUndefined()
      expect(yield* pauses.get(child.id)).toBeUndefined()
      expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire))
        .toEqual(["openai", "anthropic", escape === "resubmit" ? "openai" : "anthropic"])
      expect((yield* sessions.messages({ sessionID: child.id })).filter(({ info }) => info.role === "assistant" && info.finish)).toHaveLength(1)
    })),
  )
}

/**
 * Holds the run of a child where it stops for its pause: before that is stored, or once it is stored and before the run goes
 * on. Everyone else can read the pause by then. A pause the run sets itself is told in the chat first (`noticed`), which names it
 * too. After `holdUnpause`, the next unpause of the child is held right after its commit.
 */
const holdAtPause = Effect.fnUntraced(function* (childID: Session.Info["id"], where: "before it is stored" | "once it is stored",
  noticed: boolean) {
  const pauses = yield* SessionPause.Service
  const run = { reached: yield* Latch.make(), go: yield* Latch.make() }
  const unpause = { reached: yield* Latch.make(), go: yield* Latch.make() }
  let passes = noticed ? 1 : 0
  let armed = true
  let unpauseArmed = false
  const mutate = pauses.mutate
  const spy = spyOn(pauses, "mutate").mockImplementation((input, change) => {
    if (input.sessionID !== childID) return mutate(input, change)
    // Only the run names the pause it stops for. An unpause without a guard takes the one there is.
    if (input.expectedPauseAt === undefined) {
      if (!unpauseArmed) return mutate(input, change)
      unpauseArmed = false
      const held = unpause.reached.open.pipe(Effect.andThen(unpause.go.await))
      return mutate(input, (current) => DatabaseTransaction.afterCommit(held).pipe(Effect.andThen(change(current))))
    }
    if (!armed || passes-- > 0) return mutate(input, change)
    armed = false
    const held = run.reached.open.pipe(Effect.andThen(run.go.await))
    return where === "before it is stored" ? held.pipe(Effect.andThen(mutate(input, change))) : mutate(input, change).pipe(Effect.tap(() => held))
  })
  yield* Effect.addFinalizer(() => Effect.all([run.go.open, unpause.go.open]).pipe(Effect.andThen(Effect.sync(() => spy.mockRestore()))))
  return { run, unpause, holdUnpause: () => { unpauseArmed = true } }
})

// Between the moment a child\x27s pause can be read and the moment its run waits in it, others may already act on that pause.
for (const where of ["before it is stored", "once it is stored"] as const)
for (const [input, action] of [
  ["a refused linked input", "a resubmission"], ["a refused linked input", "an unpause"], ["a refused linked input", "a Stop"],
  ["a refused input", "a resubmission"], ["a refused input", "an unpause"], ["a refused input", "a Stop"],
] as const) {
  // Only a stored stop can be resubmitted: before that the pause does not say that the child has stopped.
  if (action === "a resubmission" && where === "before it is stored") continue
  it.instance(`${action} that comes as a child stops for the pause of ${input}, ${where}, sends it ${action === "a Stop" ? "no more" : "exactly once"}`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const pauses = yield* SessionPause.Service
      const linked = input === "a refused linked input"
      const parent = yield* sessions.create({ title: "Parent" })
      const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
      const originalID = MessageID.ascending()
      const boundary = yield* Latch.make()
      yield* Effect.addFinalizer(() => boundary.open)
      const refusal = { refusal: "quota_exhausted" as const, wait: Effect.runPromise(boundary.await) }
      fixture.enqueue("openai", linked ? { refusal: "quota_exhausted" } : refusal, "Answer on the source route")
      if (linked) fixture.enqueue("anthropic", refusal)
      fixture.enqueue("anthropic", "Answer on the target route")
      const posts = () => fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)
      const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
        agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
      const first = linked ? yield* request(child.id, originalID, { model: target, operationID: "first", waiter }) : undefined
      if (first) expect(yield* prompts.resubmitParkedChild(first)).toMatchObject({ kind: "accepted" })
      const before = linked ? (["openai", "anthropic"] as const) : (["openai"] as const)
      yield* pollWithTimeout(Effect.sync(() => posts().length === before.length ? true : undefined), "the input was never sent", "10 seconds")
      const refusedID = first?.messageID ?? originalID
      // A person\x27s pause takes the refusal\x27s proof, and the receipt of a linked input stays claimed under it.
      if (linked) yield* prompts.pause({ sessionID: child.id, source: { kind: "tui" } })
      const held = yield* holdAtPause(child.id, where, !linked)
      yield* boundary.open
      yield* awaitWithTimeout(held.run.reached.await, "the child never came to its pause", "10 seconds")
      expect((yield* pauses.get(child.id))?.state).toBe(where === "once it is stored" ? "paused" : "pending")

      let resubmitted: MessageID | undefined
      if (action === "a resubmission") {
        const next = yield* request(child.id, refusedID, { model: linked ? source : target, operationID: "at-once", waiter })
        expect(yield* prompts.resubmitParkedChild(next)).toMatchObject({ kind: "accepted", messageID: next.messageID })
        resubmitted = next.messageID
        yield* held.run.go.open
      }
      if (action === "an unpause") {
        // The run goes on while the unpause has committed and told nobody yet.
        held.holdUnpause()
        const unpausing = yield* prompts.unpause({ sessionID: child.id, source: { kind: "tui" } }).pipe(Effect.forkChild)
        yield* awaitWithTimeout(held.unpause.reached.await, "the unpause never committed", "10 seconds")
        yield* held.run.go.open
        yield* pollWithTimeout(Effect.sync(() => posts().length > before.length || waiter.pollUnsafe() ? true : undefined),
          "the run never went on", "10 seconds").pipe(Effect.exit)
        yield* held.unpause.go.open
        expect(yield* awaitWithTimeout(Fiber.join(unpausing), "the unpause never ended", "10 seconds")).toMatchObject({ changed: true })
      }
      if (action === "a Stop") {
        yield* prompts.cancel(child.id)
        yield* held.run.go.open
        expect(Exit.isSuccess(yield* awaitWithTimeout(Fiber.await(waiter), "the stopped child never ended", "10 seconds")) &&
          posts().length > before.length).toBe(false)
        expect(posts()).toEqual([...before])
        return
      }
      const result = yield* awaitWithTimeout(Fiber.join(waiter), "the child never answered", "10 seconds")
      // An unpause goes on on the route that refused, a resubmission on the other one.
      const route = linked === (action === "a resubmission") ? source : target
      expect(result.info).toMatchObject({ role: "assistant", parentID: resubmitted ?? refusedID, providerID: route.providerID, finish: "stop" })
      yield* awaitWithTimeout(untilAtRest(child.id), "the child never came to rest", "20 seconds")
      expect(posts()).toEqual([...before, route === target ? "anthropic" : "openai"])
      expect((ParkedChildResubmission.receipts(yield* sessions.get(child.id)) ?? []).filter(({ state }) => state !== "settled")).toEqual([])
      expect(yield* pauses.get(child.id)).toBeUndefined()
    })),
  )
}

// The run that waited in the pause was stopped, and the pause still names this engine. So it already looks waited in while the
// run a resubmission starts for it has yet to take it over.
it.instance("a resubmission accepted while a new run takes over the pause of a stopped one is sent exactly once", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const pauses = yield* SessionPause.Service
    const parent = yield* sessions.create({ title: "Parent" })
    const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
    const originalID = MessageID.ascending()
    fixture.enqueue("openai", { refusal: "quota_exhausted" }, "Answer on the source route")
    fixture.enqueue("anthropic", { refusal: "quota_exhausted" })
    const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
      agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
    const first = yield* request(child.id, originalID, { model: target, operationID: "first", waiter })
    expect(yield* prompts.resubmitParkedChild(first)).toMatchObject({ kind: "accepted" })
    const next = yield* request(child.id, first.messageID, { model: source, operationID: "after-the-stop" })
    yield* prompts.cancel(child.id)
    yield* awaitWithTimeout(Fiber.await(waiter), "the stopped child never ended", "10 seconds")
    expect(yield* pauses.get(child.id)).toMatchObject({ recovery: "never-dispatched", waiter: { pid: process.pid } })

    const held = yield* holdAtPause(child.id, "before it is stored", false)
    const accepting = yield* prompts.resubmitParkedChild(next).pipe(Effect.forkChild)
    yield* awaitWithTimeout(held.run.reached.await, "no run took the pause over", "10 seconds")
    expect(yield* awaitWithTimeout(Fiber.join(accepting), "the resubmission was never answered", "10 seconds"))
      .toMatchObject({ kind: "accepted", messageID: next.messageID })
    yield* held.run.go.open
    yield* pollWithTimeout(sessions.messages({ sessionID: child.id }).pipe(Effect.map((messages) =>
      messages.find(({ info }) => info.role === "assistant" && info.parentID === next.messageID && info.finish === "stop"))),
      "the accepted input was never answered", "10 seconds")
    yield* awaitWithTimeout(untilAtRest(child.id), "the child never came to rest", "20 seconds")
    expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)).toEqual(["openai", "anthropic", "openai"])
    expect(yield* linkedReceipt(child.id, next.messageID)).toMatchObject({ state: "settled" })
    expect(yield* pauses.get(child.id)).toBeUndefined()
  })),
)

for (const failure of ["retryable", "invalid-request"] as const) {
  it.instance(`an unpaused linked input whose send fails is not sent again (${failure === "retryable" ? "500" : "400"})`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const pauses = yield* SessionPause.Service
      const parent = yield* sessions.create({ title: "Parent" })
      const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
      const originalID = MessageID.ascending()
      fixture.enqueue("openai", { refusal: "quota_exhausted" })
      fixture.enqueue("anthropic", { refusal: "quota_exhausted" }, { claudeFailure: failure })
      const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
        agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
      const handoff = yield* request(child.id, originalID, { model: target, operationID: `send-fails-${failure}`, waiter })
      expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
      const pause = yield* pollWithTimeout(pauses.get(child.id).pipe(Effect.map((pause) => pause?.waiter && pause.recovery ? pause : undefined)),
        "the re-refused handoff never re-parked", "10 seconds")
      expect(yield* prompts.unpause({ sessionID: child.id, expectedPauseAt: pause.at, expectedPauseSource: pause.source }))
        .toMatchObject({ changed: true })
      const result = yield* awaitWithTimeout(Fiber.join(waiter), "the unpaused linked input never answered", "10 seconds")
      expect(result.info).toMatchObject({ role: "assistant", parentID: handoff.messageID, error: expect.anything() })
      // Joins the run the unpause started, or starts one: either way every send it would make has been made.
      yield* awaitWithTimeout(prompts.loop({ sessionID: child.id }).pipe(Effect.exit), "the child's run never ended", "10 seconds")
      expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)).toEqual(["openai", "anthropic", "anthropic"])
    })),
  )
}

for (const failure of ["on its first step", "on a later step"] as const) {
  it.instance(`a delivery queued behind a linked turn that ends with an error still gets its own turn: ${failure}`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const parent = yield* sessions.create({ title: "Parent" })
      const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
      const originalID = MessageID.ascending()
      const boundary = yield* Latch.make()
      yield* Effect.addFinalizer(() => boundary.open)
      const failing = { wait: Effect.runPromise(boundary.await), claudeFailure: "invalid-request" as const }
      const steps = failure === "on a later step" ? [{ tool: { name: "glob", input: { pattern: "*.no-such-fixture" } } }, failing] : [failing]
      fixture.enqueue("openai", { refusal: "quota_exhausted" }, "Answer to the delivery")
      fixture.enqueue("anthropic", ...steps)
      const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
        agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
      const handoff = yield* request(child.id, originalID, { model: target, operationID: `error-${failure}`, waiter })
      expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
      yield* pollWithTimeout(Effect.sync(() => fixture.captured.filter(({ method, wire }) => method === "POST" && wire === "anthropic").length === steps.length
        ? true : undefined), "the failing step never started", "10 seconds")
      const admitted = yield* Deferred.make<void, SessionPrompt.AdmissionError>()
      const delivery = yield* prompts.prompt({ sessionID: child.id, model: source, variant: source.variant, agent: "general",
        parts: [{ type: "text", text: "A session finished", metadata: { vibeterm: { provenance: { version: 1 } } } }] }, admitted).pipe(Effect.forkChild)
      yield* awaitWithTimeout(Deferred.await(admitted), "the delivery was not admitted", "10 seconds")
      yield* boundary.open
      const failed = yield* awaitWithTimeout(Fiber.join(waiter), "the linked turn never ended", "10 seconds")
      expect(failed.info).toMatchObject({ role: "assistant", parentID: handoff.messageID, error: expect.anything() })
      const own = yield* awaitWithTimeout(Fiber.join(delivery), "the delivery was never answered", "10 seconds")
      expect(own.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Answer to the delivery" }))
      expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire))
        .toEqual(["openai", ...steps.map(() => "anthropic" as const), "openai"])
    })),
  )
}

const autoCompact = (config: ConfigV1.Info): ConfigV1.Info => ({ ...config, compaction: { auto: true } })

for (const ending of ["finished over the limit", "rejected as too large"] as const) {
  it.instance(`a linked input whose context fills: ${ending}`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const parent = yield* sessions.create({ title: "Parent" })
      const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
      const originalID = MessageID.ascending()
      fixture.enqueue("openai", { refusal: "quota_exhausted" })
      if (ending === "finished over the limit") {
        fixture.enqueue("anthropic", { tool: { name: "glob", input: { pattern: "*.no-such-fixture" } }, inputTokens: 99_000 },
          "Summary of the linked work", "Answer after compaction")
      } else fixture.enqueue("anthropic", { claudeFailure: "too-large" })
      const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
        agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
      const handoff = yield* request(child.id, originalID, { model: target, operationID: `context-${ending}`, waiter })
      expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
      const exit = yield* awaitWithTimeout(Fiber.await(waiter), "the linked turn never ended", "10 seconds")
      expect(Exit.isSuccess(exit) ? "answered" : Cause.pretty(exit.cause)).toBe("answered")
      if (!Exit.isSuccess(exit)) return
      const posts = fixture.captured.filter(({ method }) => method === "POST")
      expect(ParkedChildResubmission.receipts(yield* sessions.get(child.id))?.find(({ messageID }) => messageID === handoff.messageID))
        .toMatchObject({ state: "settled" })
      if (ending === "rejected as too large") {
        expect(exit.value.info).toMatchObject({ role: "assistant", parentID: handoff.messageID, error: expect.anything() })
        expect(posts.map(({ wire }) => wire)).toEqual(["openai", "anthropic"])
        return
      }
      expect(exit.value.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Answer after compaction" }))
      expect(posts.map(({ wire }) => wire)).toEqual(["openai", "anthropic", "anthropic", "anthropic"])
      expect(JSON.stringify(posts[3]?.body)).toContain("Summary of the linked work")
    }), autoCompact),
  )
}

// Whether any request handed the provider a user message with nothing in it, as a replay of a linked input would.
const sentEmpty = (posts: readonly { readonly body: Record<string, unknown> }[]) => posts.some(({ body }) =>
  Array.isArray(body.messages) && body.messages.some((message: { role?: string; content?: unknown }) => message.role === "user" &&
    (message.content === "" || (Array.isArray(message.content) && message.content.length === 0))))

const isSummary = (post: { readonly body: Record<string, unknown> }) => JSON.stringify(post.body).includes("Do not mention the summary")

type CompactionScenario = "park, unpause, over the limit" | "park, unpause, too large" | "two compactions" | "three compactions" |
  "a machine note mid-turn" | "a plain delivery mid-turn" | "an explicit delivery mid-turn" | "a person's prompt mid-turn" | "a person's prompt on the chosen route mid-turn" |
  "a note and a person's prompt mid-turn, read at turn end" | "below the limit, then too large" | "below the limit, too large, and the compaction fails"
const compactionScenarios: readonly CompactionScenario[] = [
  "park, unpause, over the limit",
  "park, unpause, too large",
  "two compactions",
  "three compactions",
  "a machine note mid-turn",
  "a plain delivery mid-turn",
  "an explicit delivery mid-turn",
  "a person's prompt mid-turn",
  "a person's prompt on the chosen route mid-turn",
  "a note and a person's prompt mid-turn, read at turn end",
  "below the limit, then too large",
  "below the limit, too large, and the compaction fails",
]
/** The pause of a session whose conversation no longer fits, once every try at compacting it failed. */
const pausedForRoom = (sessionID: Session.Info["id"], after = 0) => pollWithTimeout(SessionPause.Service.pipe(Effect.flatMap((pauses) => pauses.get(sessionID)), Effect.map((pause) =>
  pause?.source.client === "compaction" && pause.state === "paused" && pause.at > after ? pause : undefined)), "the session never paused for want of room", "10 seconds")
for (const scenario of compactionScenarios) {
  it.instance(`every compaction of a linked turn keeps the chosen route: ${scenario}`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const pauses = yield* SessionPause.Service
      const parent = yield* sessions.create({ title: "Parent" })
      const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
      const originalID = MessageID.ascending()
      const glob = (inputTokens?: number) => ({ tool: { name: "glob", input: { pattern: "*.no-such-fixture" } }, ...(inputTokens && { inputTokens }) })
      const tooLarge = { claudeFailure: "too-large" as const }
      // What arrives while the step after the first compaction is in flight. A note and a delivery copy the session's own
      // stamp and are read by the linked turn; a person's prompt, or a delivery that named another model, waits for it
      // and gets its own answer afterwards.
      const interrupted = scenario.includes("mid-turn")
      const explicit = scenario.includes("explicit delivery")
      const person = explicit ? target : scenario.includes("a person's prompt") ? (scenario.includes("chosen route") ? target : source) : undefined
      const arrived = yield* Latch.make()
      yield* Effect.addFinalizer(() => arrived.open)
      const replies = {
        "park, unpause, over the limit": [glob(), { refusal: "quota_exhausted" as const }, glob(99_000), "Summary after the park", "Answer"],
        "park, unpause, too large": [glob(), { refusal: "quota_exhausted" as const }, tooLarge, "Summary after the rejection", "Answer"],
        "two compactions": [glob(99_000), "First summary", glob(99_000), "Second summary", "Answer"],
        "three compactions": [glob(99_000), "First summary", glob(99_000), "Second summary", glob(99_000), "Third summary", "Answer"],
        "below the limit, then too large": [glob(), tooLarge, "Summary after the rejection", "Answer"],
        "below the limit, too large, and the compaction fails": [glob(), tooLarge, tooLarge, tooLarge, tooLarge, "Summary after the unpause", "Answer"],
      }[scenario as Exclude<CompactionScenario, `${string}mid-turn${string}`>] ??
        [glob(99_000), "First summary", { ...glob(99_000), wait: Effect.runPromise(arrived.await) }, "Second summary", glob(), "Answer"]
      fixture.enqueue("openai", { refusal: "quota_exhausted" })
      fixture.enqueue("anthropic", ...replies)
      if (person) fixture.enqueue(person === target ? "anthropic" : "openai", "Answer to the person")
      const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
        agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
      const handoff = yield* request(child.id, originalID, { model: target, operationID: `compactions-${scenario}`, waiter })
      expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
      if (scenario.startsWith("park")) {
        const park = yield* pollWithTimeout(pauses.get(child.id).pipe(Effect.map((pause) =>
          pause?.waiter && pause.error?.retryMessageID === handoff.messageID ? pause : undefined)), "the later step never parked", "10 seconds")
        expect(yield* prompts.unpause({ sessionID: child.id, expectedPauseAt: park.at, expectedPauseSource: park.source })).toMatchObject({ changed: true })
      }
      if (scenario.endsWith("the compaction fails")) {
        // The turn waits with its caller instead of ending with an error, and the request runs again.
        const waits = yield* pausedForRoom(child.id)
        expect(fixture.captured.filter(isSummary)).toHaveLength(3)
        expect(yield* prompts.unpause({ sessionID: child.id, expectedPauseAt: waits.at, expectedPauseSource: waits.source })).toMatchObject({ changed: true })
      }
      const send = Effect.fnUntraced(function* (model: typeof source | typeof target, part: { text: string; metadata?: Record<string, unknown> }) {
        const admitted = yield* Deferred.make<void, SessionPrompt.AdmissionError>()
        const sent = yield* prompts.prompt({ sessionID: child.id, model, variant: model.variant, agent: "general",
          parts: [{ type: "text", ...part }] }, admitted).pipe(Effect.forkChild)
        yield* awaitWithTimeout(Deferred.await(admitted), "the input was not admitted", "10 seconds")
        return sent
      })
      let asked: Fiber.Fiber<SessionV1.WithParts, unknown> | undefined
      if (interrupted) {
        yield* pollWithTimeout(Effect.sync(() => fixture.captured.length >= 4 ? true : undefined), "the third step never started", "10 seconds")
        if (scenario.includes("note")) yield* send(source, { text: "<!-- OMO_INTERNAL_INITIATOR -->\n[BACKGROUND TASK COMPLETED] fixture" })
        if (scenario.includes("plain delivery")) yield* send(source, { text: "A session finished", metadata: { vibeterm: { provenance: { version: 1 } } } })
        if (person) asked = yield* send(person, explicit ? { text: "What did the delivery ask?", metadata: { vibeterm: { provenance: { version: 1 } } } }
          : { text: "What did the person ask?" })
        yield* arrived.open
      }
      const exit = yield* awaitWithTimeout(Fiber.await(waiter), "the linked turn never ended", "20 seconds")
      expect(Exit.isSuccess(exit) ? "answered" : Cause.pretty(exit.cause)).toBe("answered")
      if (!Exit.isSuccess(exit)) return
      if (asked) {
        const own = yield* awaitWithTimeout(Fiber.join(asked), "the person's prompt was never answered", "10 seconds")
        expect(own.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Answer to the person" }))
      }
      yield* awaitWithTimeout(prompts.loop({ sessionID: child.id }).pipe(Effect.exit), "the child's run never ended", "10 seconds")
      const posts = fixture.captured.filter(({ method }) => method === "POST")
      const wires = posts.map(({ wire }) => wire)
      expect(wires[0]).toBe("openai")
      const linkedPosts = 1 + replies.length
      expect(wires.slice(1, linkedPosts)).toEqual(replies.map(() => "anthropic"))
      // With `turn_end` the note waits too, and one step answers both.
      expect(wires.slice(linkedPosts)).toEqual(person ? [person === target ? "anthropic" : "openai"] : [])
      expect(sentEmpty(posts)).toBe(false)
      expect(ParkedChildResubmission.receipts(yield* sessions.get(child.id))?.find(({ messageID }) => messageID === handoff.messageID))
        .toMatchObject({ state: "settled" })
      expect(posts.filter(isSummary)).toHaveLength(scenario.endsWith("the compaction fails") ? 4 : scenario === "three compactions" ? 3 : scenario.includes("compactions") ||
        interrupted ? 2 : 1)
      expect(exit.value.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Answer" }))
      expect((yield* sessions.messages({ sessionID: child.id })).filter(({ parts }) =>
        parts.some((part) => part.type === "text" && part.text === "Answer"))).toHaveLength(1)
    }), (config) => ({ ...autoCompact(config), ...(scenario.endsWith("read at turn end") && { queued_prompts: "turn_end" as const }) })),
  )
}

// A linked step the provider refused as too large cannot go on without a summary, so a person's prompt that comes in while
// the first summary request runs does not put the compaction off when that request is refused for its size too: it goes on
// in smaller requests, and both callers get their own answer.
it.instance("a person's prompt during the compaction a linked step refused as too large needs does not put it off", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const parent = yield* sessions.create({ title: "Parent" })
    const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
    const originalID = MessageID.ascending()
    const arrived = yield* Latch.make()
    yield* Effect.addFinalizer(() => arrived.open)
    fixture.enqueue("openai", { refusal: "quota_exhausted" })
    // How many smaller requests the summary takes is not the point, so every reply after the refused ones is the same.
    fixture.enqueue("anthropic", { tool: glob }, { claudeFailure: "too-large" }, { claudeFailure: "too-large", wait: Effect.runPromise(arrived.await) },
      ...Array.from({ length: 8 }, () => "Linked text"))
    fixture.enqueue("openai", "Answer to the person")
    const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant, agent: "general",
      parts: [{ type: "text", text: Array.from({ length: 1_000 }, (_, line) => `Line ${line} of the exact child request.`).join("\n") }] })
      .pipe(Effect.forkChild)
    const handoff = yield* request(child.id, originalID, { model: target, operationID: "prompt-during-needed-compaction", waiter })
    expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
    const summaries = () => fixture.captured.filter((post) => post.method === "POST" && isSummary(post))
    yield* pollWithTimeout(Effect.sync(() => summaries().length === 1 ? true : undefined), "the refused step never asked for a summary", "10 seconds")
    const admitted = yield* Deferred.make<void, SessionPrompt.AdmissionError>()
    const asked = yield* prompts.prompt({ sessionID: child.id, model: source, variant: source.variant, agent: "general",
      parts: [{ type: "text", text: "What did the person ask?" }] }, admitted).pipe(Effect.forkChild)
    yield* awaitWithTimeout(Deferred.await(admitted), "the person's prompt was not admitted", "10 seconds")
    yield* arrived.open
    const linked = yield* awaitWithTimeout(Fiber.join(waiter), "the linked turn never ended", "20 seconds")
    expect(linked.info.role === "assistant" && [linked.info.providerID, linked.info.error]).toEqual([target.providerID, undefined])
    expect(linked.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Linked text" }))
    expect(summaries().length).toBeGreaterThan(1)
    const own = yield* awaitWithTimeout(Fiber.join(asked), "the person's prompt was never answered", "10 seconds")
    expect(own.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Answer to the person" }))
  }), autoCompact),
)

it.instance("a person's prompt that waits behind a linked turn whose summary fails is answered after that turn once it is unpaused", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const parent = yield* sessions.create({ title: "Parent" })
    const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
    const originalID = MessageID.ascending()
    const arrived = yield* Latch.make()
    yield* Effect.addFinalizer(() => arrived.open)
    fixture.enqueue("openai", { refusal: "quota_exhausted" })
    fixture.enqueue("anthropic", { tool: glob, wait: Effect.runPromise(arrived.await) }, { claudeFailure: "too-large" },
      ...Array.from({ length: 3 }, () => ({ claudeFailure: "invalid-request" as const })), "The summary", "Linked answer")
    fixture.enqueue("openai", "Answer to the person")
    const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant, agent: "general",
      parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
    const handoff = yield* request(child.id, originalID, { model: target, operationID: "prompt-behind-failed-summary", waiter })
    expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
    yield* pollWithTimeout(Effect.sync(() => fixture.captured.find(({ wire }) => wire === "anthropic")), "the linked step never started", "10 seconds")
    const admitted = yield* Deferred.make<void, SessionPrompt.AdmissionError>()
    const asked = yield* prompts.prompt({ sessionID: child.id, model: source, variant: source.variant, agent: "general",
      parts: [{ type: "text", text: "What did the person ask?" }] }, admitted).pipe(Effect.forkChild)
    yield* awaitWithTimeout(Deferred.await(admitted), "the person's prompt was not admitted", "10 seconds")
    yield* arrived.open
    const waits = yield* pausedForRoom(child.id)
    expect(yield* prompts.unpause({ sessionID: child.id, expectedPauseAt: waits.at, expectedPauseSource: waits.source })).toMatchObject({ changed: true })
    expect(textsOf(yield* awaitWithTimeout(Fiber.join(waiter), "the linked turn never ended", "20 seconds"))).toEqual(["Linked answer"])
    const own = yield* awaitWithTimeout(Fiber.join(asked), "the person's prompt was never answered", "10 seconds")
    expect(textsOf(own)).toEqual(["Answer to the person"])
  }), autoCompact),
)

it.instance("a linked turn that waits for room is paused again, not dropped, when a new engine takes it up and its summary fails too", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const store = yield* InstanceStore.Service
    const { directory } = yield* TestInstance
    const parent = yield* sessions.create({ title: "Parent" })
    const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
    const originalID = MessageID.ascending()
    const arrived = yield* Latch.make()
    yield* Effect.addFinalizer(() => arrived.open)
    fixture.enqueue("openai", { refusal: "quota_exhausted" })
    fixture.enqueue("anthropic", { tool: glob, wait: Effect.runPromise(arrived.await) }, { claudeFailure: "too-large" },
      ...Array.from({ length: 6 }, () => ({ claudeFailure: "invalid-request" as const })), "The summary", "Linked answer")
    fixture.enqueue("openai", "Answer to the person")
    const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant, agent: "general",
      parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
    const handoff = yield* request(child.id, originalID, { model: target, operationID: "failed-summary-new-engine", waiter })
    expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
    yield* pollWithTimeout(Effect.sync(() => fixture.captured.find(({ wire }) => wire === "anthropic")), "the linked step never started", "10 seconds")
    const admitted = yield* Deferred.make<void, SessionPrompt.AdmissionError>()
    yield* prompts.prompt({ sessionID: child.id, model: source, variant: source.variant, agent: "general",
      parts: [{ type: "text", text: "What did the person ask?" }] }, admitted).pipe(Effect.forkChild)
    yield* awaitWithTimeout(Deferred.await(admitted), "the person's prompt was not admitted", "10 seconds")
    yield* arrived.open
    const first = yield* pausedForRoom(child.id)
    yield* store.disposeDirectory(directory, "exit")
    yield* Fiber.await(waiter)

    expect(yield* prompts.unpause({ sessionID: child.id, expectedPauseAt: first.at, expectedPauseSource: first.source })).toMatchObject({ changed: true })
    const second = yield* pausedForRoom(child.id, first.at)
    expect(fixture.captured.filter(isSummary)).toHaveLength(6)
    expect(yield* prompts.unpause({ sessionID: child.id, expectedPauseAt: second.at, expectedPauseSource: second.source })).toMatchObject({ changed: true })
    const answers = sessions.messages({ sessionID: child.id }).pipe(Effect.map((all) =>
      all.filter(({ info }) => info.role === "assistant" && !info.summary).flatMap(textsOf)))
    yield* pollWithTimeout(answers.pipe(Effect.map((texts) => texts.includes("Answer to the person") || undefined)), "the person's prompt was never answered", "20 seconds")
    expect(yield* answers).toEqual(["Linked answer", "Answer to the person"])
  }), autoCompact),
)

it.instance("a note that arrives while a resubmitted input is answered adds no step, and waits for the next turn", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const parent = yield* sessions.create({ title: "Parent" })
    const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
    const originalID = MessageID.ascending()
    const arrived = yield* Latch.make()
    yield* Effect.addFinalizer(() => arrived.open)
    fixture.enqueue("openai", { refusal: "quota_exhausted" })
    fixture.enqueue("anthropic", { text: "Linked answer", wait: Effect.runPromise(arrived.await) }, "Unexpected extra step")
    const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant, agent: "general",
      parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
    const handoff = yield* request(child.id, originalID, { model: target, operationID: "note-during-resubmission", waiter })
    expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
    yield* pollWithTimeout(Effect.sync(() => fixture.captured.find(({ wire }) => wire === "anthropic")), "the linked step never started", "10 seconds")
    const note = yield* prompts.prompt({ sessionID: child.id, model: source, variant: source.variant, agent: "general", noReply: true,
      parts: [{ type: "text", text: "a note" }] })
    yield* arrived.open
    expect(textsOf(yield* awaitWithTimeout(Fiber.join(waiter), "the linked turn never ended", "20 seconds"))).toEqual(["Linked answer"])
    yield* untilAtRest(child.id)
    expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)).toEqual(["openai", "anthropic"])
    expect(MessageV2.unread(yield* sessions.messages({ sessionID: child.id })).map((msg) => msg.info.id)).toEqual([note.info.id])
  })),
)

// What comes in while a linked turn's summary is written is stored again behind it, under a new ID. Its caller gets the answer of the
// run that reads that copy: the linked turn's for a plain delivery, a later one's for a person's prompt and all that follows it.
for (const arrivals of ["a person's prompt and then a plain delivery", "a plain delivery"] as const) {
  it.instance(`the callers of ${arrivals} during a linked turn's compaction get the answer of the run that reads them`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const parent = yield* sessions.create({ title: "Parent" })
      const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
      const originalID = MessageID.ascending()
      const arrived = yield* Latch.make()
      yield* Effect.addFinalizer(() => arrived.open)
      fixture.enqueue("openai", { refusal: "quota_exhausted" })
      fixture.enqueue("anthropic", { tool: glob }, { claudeFailure: "too-large" }, { text: "The summary", wait: Effect.runPromise(arrived.await) }, "Linked answer")
      const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
        agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
      const handoff = yield* request(child.id, originalID, { model: target, operationID: `during-compaction-${arrivals}`, waiter })
      expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
      yield* pollWithTimeout(Effect.sync(() => fixture.captured.find((post) => post.method === "POST" && isSummary(post))), "the summary was never asked for", "10 seconds")
      const send = Effect.fnUntraced(function* (part: { text: string; metadata?: Record<string, unknown> }) {
        const admitted = yield* Deferred.make<void, SessionPrompt.AdmissionError>()
        const sent = yield* prompts.prompt({ sessionID: child.id, model: source, variant: source.variant, agent: "general",
          parts: [{ type: "text", ...part }] }, admitted).pipe(Effect.forkChild)
        yield* awaitWithTimeout(Deferred.await(admitted), "the input was not admitted", "10 seconds")
        return sent
      })
      const person = arrivals === "a plain delivery" ? undefined : yield* send({ text: "What did the person ask?" })
      const delivery = yield* send({ text: "A session finished", metadata: { vibeterm: { provenance: { version: 1 } } } })
      if (person) fixture.enqueue("openai", "Answer to both")
      yield* arrived.open
      const answer = (fiber: Fiber.Fiber<SessionV1.WithParts, unknown>) => awaitWithTimeout(Fiber.join(fiber), "a caller never heard", "20 seconds").pipe(
        Effect.map(({ parts }) => parts.flatMap((part) => part.type === "text" ? [part.text] : [])))
      const later = person ? ["Answer to both"] : ["Linked answer"]
      expect({ linked: yield* answer(waiter), delivery: yield* answer(delivery), person: person ? yield* answer(person) : later })
        .toEqual({ linked: ["Linked answer"], delivery: later, person: later })
      expect(fixture.captured.filter(({ method }) => method === "POST").map((post) => `${post.wire}${isSummary(post) ? " summary" : ""}`))
        .toEqual(["openai", "anthropic", "anthropic", "anthropic summary", "anthropic", ...(person ? ["openai"] : [])])
    }), autoCompact),
  )
}

// A second engine on this host summarizes for the same request and is first. It goes on with the linked turn, and with the
// prompt that waited, which it stored again behind its summary. The parent's call belongs to this engine.
for (const other of ["answers later", "has answered, and the waiting prompt too", "has answered, and the prompt still waits", "is gone before its answer", "was shut down in its step",
  "failed, and a prompt from before the summary still waits"] as const) {
  it.instance(`a linked turn whose compaction another engine finished first: that one ${other}`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const cut = other === "was shut down in its step"
      const gone = cut || other === "is gone before its answer"
      const failed = other === "failed, and a prompt from before the summary still waits"
      const parent = yield* sessions.create({ title: "Parent" })
      const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
      const originalID = MessageID.ascending()
      const arrived = yield* Latch.make()
      yield* Effect.addFinalizer(() => arrived.open)
      const begun = yield* Latch.make(!failed)
      yield* Effect.addFinalizer(() => begun.open)
      fixture.enqueue("openai", { refusal: "quota_exhausted" })
      fixture.enqueue("anthropic", { tool: glob, wait: Effect.runPromise(begun.await) }, { claudeFailure: "too-large" }, { text: "The summary", wait: Effect.runPromise(arrived.await) },
        gone ? "Linked answer" : "Unexpected extra step")
      const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
        agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
      const handoff = yield* request(child.id, originalID, { model: target, operationID: `two-engines-${other}`, waiter })
      expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
      const asksForSummary = pollWithTimeout(Effect.sync(() => fixture.captured.find((post) => post.method === "POST" && isSummary(post))), "the summary was never asked for", "10 seconds")
      if (failed) yield* pollWithTimeout(Effect.sync(() => fixture.captured.find(({ wire }) => wire === "anthropic")), "the linked step never started", "10 seconds")
      else yield* asksForSummary
      const promptID = MessageID.ascending()
      const admitted = yield* Deferred.make<void, SessionPrompt.AdmissionError>()
      const person = gone ? undefined : yield* prompts.prompt({ sessionID: child.id, messageID: promptID, model: source, variant: source.variant, agent: "general",
        parts: [{ type: "text", text: "What did the person ask?" }] }, admitted).pipe(Effect.forkChild)
      if (person) yield* awaitWithTimeout(Deferred.await(admitted), "the prompt was not admitted", "10 seconds")
      if (failed) {
        fixture.enqueue("openai", "Answer to the person")
        yield* begun.open
        yield* asksForSummary
      }

      const sessionID = child.id
      const compactionRequest = (yield* sessions.messages({ sessionID })).find((msg) => msg.parts.some((part) => part.type === "compaction"))!.info.id
      const step = Effect.fnUntraced(function* (parentID: MessageID, text: string, summary?: true) {
        const time = yield* MessageV2.nextTime(sessionID)
        const end = cut && !summary ? { error: new SessionV1.AbortedError({ message: "Aborted", cause: "dispose" }).toObject() }
          : failed && !summary ? { error: new NamedError.Unknown({ message: "Failed there" }).toObject() } : { finish: "stop" }
        const info = yield* sessions.createMessage({ id: MessageID.ascending(), sessionID, role: "assistant", parentID, ...end, ...(summary && { summary }),
          mode: "general", agent: "general", modelID: target.modelID, providerID: target.providerID, cost: 0, path: { cwd: "/", root: "/" },
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }, time: { created: time, completed: time } })
        yield* sessions.updatePart({ id: PartID.ascending(), messageID: info.id, sessionID, type: "text", text })
      })
      const input = Effect.fnUntraced(function* (model: typeof source | typeof target, part: { text: string; synthetic?: true; metadata?: Record<string, unknown> }) {
        const info = yield* sessions.createMessage({ id: MessageID.ascending(), sessionID, role: "user", agent: "general", model,
          time: { created: yield* MessageV2.nextTime(sessionID) } })
        yield* sessions.updatePart({ id: PartID.ascending(), messageID: info.id, sessionID, type: "text", ...part })
        return info.id
      })
      yield* step(compactionRequest, "The other summary", true)
      const continuation = yield* input(target, { text: goOn, synthetic: true, metadata: { compaction_continue: true, compaction_linked: true } })
      const moved = person && (yield* input(source, { text: "What did the person ask?" }))
      if (moved) {
        yield* sessions.recordPromptMoves(sessionID, new Map([[promptID, moved]]))
        yield* sessions.removeMessage({ sessionID, messageID: promptID })
      }
      yield* sessions.updatePart({ id: PartID.ascending(), messageID: compactionRequest, sessionID, type: "text", text: "", synthetic: true, ignored: true,
        metadata: { compaction_closed: true, compaction_finished_by: yield* otherEngine(gone && !cut ? "gone" : "lives") } })
      if (cut) yield* step(continuation, "Begun there")
      if (failed || other.startsWith("has answered")) yield* step(continuation, "Linked answer")
      if (moved && other === "has answered, and the waiting prompt too") yield* step(moved, "Answer to the person")
      yield* arrived.open
      if (other === "answers later") {
        yield* pollWithTimeout(sessions.messages({ sessionID }).pipe(Effect.map((msgs) =>
          msgs.some(({ info }) => info.role === "assistant" && info.summary && info.error) || undefined)), "this engine never saw the other summary", "10 seconds")
        expect(waiter.pollUnsafe()).toBeUndefined()
        yield* step(continuation, "Linked answer")
      }

      const answer = (fiber: Fiber.Fiber<SessionV1.WithParts, unknown>) => awaitWithTimeout(Fiber.join(fiber), "a caller never heard", "20 seconds").pipe(Effect.map(textsOf))
      expect(yield* answer(waiter)).toEqual(["Linked answer"])
      // That engine leaves what waits behind a turn that failed to the callers here.
      if (person) expect(yield* answer(person)).toEqual([failed ? "Answer to the person" : "Linked answer"])
      yield* untilAtRest(sessionID)
      expect(fixture.captured.filter(({ method }) => method === "POST").map((post) => `${post.wire}${isSummary(post) ? " summary" : ""}`))
        .toEqual(["openai", "anthropic", "anthropic", "anthropic summary", ...(gone ? ["anthropic"] : failed ? ["openai"] : [])])
      expect((yield* sessions.messages({ sessionID })).filter((msg) => textsOf(msg).some((text) => text.startsWith(goOn)))).toHaveLength(1)
    }), autoCompact),
  )
}

// Until its first compaction a linked turn reads only its own input, so a delivery waits for a turn of its own.
for (const delivery of ["a plain delivery", "an explicit delivery", "an explicit delivery stored before the mark existed"] as const) {
  it.instance(`${delivery} arriving in a linked turn's first step is answered after it on ${delivery === "a plain delivery" ? "the session's" : "its own"} model`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const plain = delivery === "a plain delivery"
      const parent = yield* sessions.create({ title: "Parent" })
      const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
      const originalID = MessageID.ascending()
      const arrived = yield* Latch.make()
      yield* Effect.addFinalizer(() => arrived.open)
      fixture.enqueue("openai", { refusal: "quota_exhausted" })
      fixture.enqueue("anthropic", { tool: { name: "glob", input: { pattern: "*.no-such-fixture" } }, wait: Effect.runPromise(arrived.await) },
        "Linked answer")
      fixture.enqueue(plain ? "openai" : "anthropic", "Answer to the delivery")
      const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
        agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
      const handoff = yield* request(child.id, originalID, { model: target, operationID: `delivery-${delivery}`, waiter })
      expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
      yield* pollWithTimeout(Effect.sync(() => fixture.captured.find(({ wire }) => wire === "anthropic")), "the linked step never started", "10 seconds")
      const admitted = yield* Deferred.make<void, SessionPrompt.AdmissionError>()
      const messageID = MessageID.ascending()
      const model = plain ? source : target
      const sent = yield* prompts.prompt({ sessionID: child.id, messageID, model, variant: model.variant, agent: "general",
        parts: [{ type: "text", text: "A session finished", metadata: { vibeterm: { provenance: { version: 1 } } } }] }, admitted).pipe(Effect.forkChild)
      yield* awaitWithTimeout(Deferred.await(admitted), "the delivery was not admitted", "10 seconds")
      const stored = (yield* sessions.messages({ sessionID: child.id })).find(({ info }) => info.id === messageID)?.info
      if (stored?.role !== "user") return yield* Effect.die(new Error("the delivery was not stored"))
      expect(stored.profileChosen).toBe(plain ? undefined : true)
      if (delivery === "an explicit delivery stored before the mark existed") {
        const { profileChosen: _mark, ...unmarked } = stored
        yield* sessions.updateMessage(unmarked)
      }
      yield* arrived.open
      const linked = yield* awaitWithTimeout(Fiber.join(waiter), "the linked turn never ended", "10 seconds")
      expect(linked.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Linked answer" }))
      const own = yield* awaitWithTimeout(Fiber.join(sent), "the delivery was never answered", "10 seconds")
      expect(own.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Answer to the delivery" }))
      expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire))
        .toEqual(["openai", "anthropic", "anthropic", plain ? "openai" : "anthropic"])
    })),
  )
}

// A linked turn goes before the queue's match rule: a person's prompt on the model it runs on is not read inside it,
// though the default rule reads a prompt on the running turn's model, and it gets a turn of its own afterwards. The
// handoff keeps every step on the linked input until a compaction closes it; after one the turn matches no prompt either.
for (const compacted of [false, true] as const) for (const asked of ["the linked turn's model", "the session's model"] as const) {
  it.instance(`a person's prompt on ${asked} during a linked turn waits for it${compacted ? ", across a compaction" : ""}`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const parent = yield* sessions.create({ title: "Parent" })
      const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
      const originalID = MessageID.ascending()
      const arrived = yield* Latch.make()
      yield* Effect.addFinalizer(() => arrived.open)
      const model = asked === "the linked turn's model" ? target : source
      const question = "What did the person ask?"
      fixture.enqueue("openai", { refusal: "quota_exhausted" })
      fixture.enqueue("anthropic", { tool: { name: "glob", input: { pattern: "*.no-such-fixture" } },
        ...(compacted && { inputTokens: 99_000 }), wait: Effect.runPromise(arrived.await) },
      ...(compacted ? ["Summary of the linked turn"] : []), "Linked answer")
      fixture.enqueue(model === target ? "anthropic" : "openai", "Answer to the person")
      const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
        agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
      const handoff = yield* request(child.id, originalID, { model: target, operationID: `person-${asked}-${compacted}`, waiter })
      expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
      yield* pollWithTimeout(Effect.sync(() => fixture.captured.find(({ wire }) => wire === "anthropic")), "the linked step never started", "10 seconds")
      const admitted = yield* Deferred.make<void, SessionPrompt.AdmissionError>()
      const person = yield* prompts.prompt({ sessionID: child.id, model, variant: model.variant, agent: "general",
        parts: [{ type: "text", text: question }] }, admitted).pipe(Effect.forkChild)
      yield* awaitWithTimeout(Deferred.await(admitted), "the person's prompt was not admitted", "10 seconds")
      yield* arrived.open
      const linked = yield* awaitWithTimeout(Fiber.join(waiter), "the linked turn never ended", "20 seconds")
      expect(linked.info).toMatchObject({ role: "assistant", providerID: target.providerID, modelID: target.modelID })
      // After a compaction the answer belongs to the continuation of the linked input.
      if (!compacted) expect(linked.info).toMatchObject({ parentID: handoff.messageID })
      expect(linked.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Linked answer" }))
      const own = yield* awaitWithTimeout(Fiber.join(person), "the person's prompt was never answered", "10 seconds")
      expect(own.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Answer to the person" }))
      const posts = fixture.captured.filter(({ method }) => method === "POST")
      expect(posts.map(({ wire }) => wire)).toEqual(["openai", "anthropic", ...(compacted ? ["anthropic" as const] : []), "anthropic",
        model === target ? "anthropic" : "openai"])
      expect(posts.filter(isSummary)).toHaveLength(compacted ? 1 : 0)
      // Only the person's own turn reads the prompt.
      expect(posts.map(({ body }) => JSON.stringify(body).includes(question))).toEqual(posts.map((_, index) => index === posts.length - 1))
      expect((yield* sessions.messages({ sessionID: child.id })).filter(({ parts }) =>
        parts.some((part) => part.type === "text" && part.text === "Linked answer"))).toHaveLength(1)
    }), compacted ? autoCompact : undefined),
  )
}

// The parent's pause lands while the linked step runs, which then fills the context: the child stops at the step boundary
// with its caller still waiting, compacts on the linked route around the pause, and answers that caller once when unpaused.
it.instance("a linked child that is paused, compacted and unpaused answers its waiter once", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const pauses = yield* SessionPause.Service
    const parent = yield* sessions.create({ title: "Parent" })
    const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
    const originalID = MessageID.ascending()
    const arrived = yield* Latch.make()
    yield* Effect.addFinalizer(() => arrived.open)
    fixture.enqueue("openai", { refusal: "quota_exhausted" })
    fixture.enqueue("anthropic", { tool: { name: "glob", input: { pattern: "*.no-such-fixture" } }, inputTokens: 99_000,
      wait: Effect.runPromise(arrived.await) }, "Summary of the linked turn", "Linked answer")
    const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
      agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
    const handoff = yield* request(child.id, originalID, { model: target, operationID: "paused-compacted-unpaused", waiter })
    expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
    yield* pollWithTimeout(Effect.sync(() => fixture.captured.find(({ wire }) => wire === "anthropic")), "the linked step never started", "10 seconds")
    yield* prompts.pause({ sessionID: parent.id, source: { kind: "tui" } })
    expect(yield* pauses.get(child.id)).toMatchObject({ root: parent.id })
    yield* arrived.open
    yield* pollWithTimeout(pauses.get(child.id).pipe(Effect.map((pause) => pause?.state === "paused" ? pause : undefined)),
      "the child never stopped at the step boundary", "10 seconds")
    expect(waiter.pollUnsafe()).toBeUndefined()
    expect(yield* prompts.unpause({ sessionID: parent.id, source: { kind: "tui" } })).toMatchObject({ changed: true })
    const result = yield* awaitWithTimeout(Fiber.join(waiter), "the unpaused linked turn never answered its waiter", "20 seconds")
    expect(result.info).toMatchObject({ role: "assistant", providerID: target.providerID, finish: "stop" })
    expect(result.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Linked answer" }))
    const posts = fixture.captured.filter(({ method }) => method === "POST")
    expect(posts.map(({ wire }) => wire)).toEqual(["openai", "anthropic", "anthropic", "anthropic"])
    expect(posts.filter(isSummary)).toHaveLength(1)
    const messages = yield* sessions.messages({ sessionID: child.id })
    expect(messages.filter(({ info }) => info.role === "assistant" && info.finish === "stop" && !info.summary)).toHaveLength(1)
    expect(messages.filter(({ parts }) => parts.some((part) => part.type === "text" && part.text === "Linked answer"))).toHaveLength(1)
    expect(ParkedChildResubmission.receipts(yield* sessions.get(child.id))?.find(({ messageID }) => messageID === handoff.messageID))
      .toMatchObject({ state: "settled" })
    expect(yield* pauses.get(child.id)).toBeUndefined()
  }), autoCompact),
)

it.instance("a journal a fork copied from another session reads as empty, and a malformed one still refuses", () =>
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const original = yield* sessions.create({ title: "Original" })
    const fork = yield* sessions.create({ title: "Fork made by an older OpenCode" })
    const reading = (journal: unknown) => ParkedChildResubmission.receipts({ ...fork, metadata: { parkedChildResubmissions: journal } })
    expect(reading({ sessionID: original.id, receipts: [] })).toEqual([])
    expect(reading({ sessionID: fork.id, receipts: [] })).toEqual([])
    expect(reading({ sessionID: original.id })).toBeUndefined()
    expect(reading({ sessionID: fork.id, receipts: "not a list" })).toBeUndefined()
  }),
)

const glob = { name: "glob", input: { pattern: "*.no-such-fixture" } }
const linkedReceipt = (sessionID: Session.Info["id"], messageID: MessageID) => Effect.gen(function* () {
  const sessions = yield* Session.Service
  return ParkedChildResubmission.receipts(yield* sessions.get(sessionID))?.find((receipt) => receipt.messageID === messageID)
})

// Paused itself rather than through its parent, a linked child keeps that parent's task waiting: each unpause goes on
// with the turn, which answers the parent once, at its end.
it.instance("a linked child paused directly after each sent step answers its waiter once, when the turn ends", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const pauses = yield* SessionPause.Service
    const parent = yield* sessions.create({ title: "Parent" })
    const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
    const originalID = MessageID.ascending()
    const first = yield* Latch.make()
    const second = yield* Latch.make()
    yield* Effect.addFinalizer(() => Effect.all([first.open, second.open]))
    fixture.enqueue("openai", { refusal: "quota_exhausted" })
    fixture.enqueue("anthropic", { tool: glob, wait: Effect.runPromise(first.await) },
      { tool: glob, wait: Effect.runPromise(second.await) }, "Linked answer")
    const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
      agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
    const handoff = yield* request(child.id, originalID, { model: target, operationID: "direct-child-pause", waiter })
    expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
    const posts = () => fixture.captured.filter(({ method }) => method === "POST")
    for (const [count, latch] of [[2, first], [3, second]] as const) {
      yield* pollWithTimeout(Effect.sync(() => posts().length >= count ? true : undefined), "the linked step never started", "10 seconds")
      yield* prompts.pause({ sessionID: child.id, source: { kind: "tui" } })
      yield* latch.open
      yield* pollWithTimeout(pauses.get(child.id).pipe(Effect.map((pause) =>
        pause?.state === "paused" && pause.stoppedAt !== undefined ? pause : undefined)), "the child never stopped at the step boundary", "10 seconds")
      const atStop = (yield* linkedReceipt(child.id, handoff.messageID))?.state
      const answeredEarly = waiter.pollUnsafe() !== undefined
      expect(yield* prompts.unpause({ sessionID: child.id, source: { kind: "tui" } })).toMatchObject({ changed: true })
      // What the unpause led to: the turn's next request, or a relaunch pause in its place.
      const after = yield* pollWithTimeout(Effect.gen(function* () {
        const pause = yield* pauses.get(child.id)
        if (ParkedChildRecovery.isRecovery(pause)) return { relaunch: { recovery: pause?.recovery, reason: pause?.reason } }
        return posts().length > count ? { relaunch: undefined } : undefined
      }), "the unpause neither went on nor stopped the child", "10 seconds")
      expect(after.relaunch).toBeUndefined()
      expect(atStop).toBe("settled")
      expect(answeredEarly).toBe(false)
    }
    const result = yield* awaitWithTimeout(Fiber.join(waiter), "the unpaused linked turn never answered its waiter", "20 seconds")
    expect(result.info).toMatchObject({ role: "assistant", providerID: target.providerID, finish: "stop" })
    expect(result.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Linked answer" }))
    expect(posts().map(({ wire }) => wire)).toEqual(["openai", "anthropic", "anthropic", "anthropic"])
    const messages = yield* sessions.messages({ sessionID: child.id })
    expect(messages.filter(({ parts }) => parts.some((part) => part.type === "text" && part.text === "Linked answer"))).toHaveLength(1)
    const receipt = yield* linkedReceipt(child.id, handoff.messageID)
    expect(receipt?.state).toBe("settled")
    expect(receipt?.recovery).toBeUndefined()
    expect(yield* pauses.get(child.id)).toBeUndefined()
  })),
)

// Pauses a linked child directly after its first step and unpauses it, which settles its receipt in the middle of the turn:
// the steps after that have no handoff.
const settleAfterFirstStep = (fixture: ReturnType<typeof createProviderFixture>, childID: Session.Info["id"], messageID: MessageID,
  first: Latch.Latch) => Effect.gen(function* () {
  const prompts = yield* SessionPrompt.Service
  const pauses = yield* SessionPause.Service
  yield* pollWithTimeout(Effect.sync(() => fixture.captured.filter(({ method }) => method === "POST").length >= 2 ? true : undefined),
    "the linked step never started", "10 seconds")
  yield* prompts.pause({ sessionID: childID, source: { kind: "tui" } })
  yield* first.open
  yield* pollWithTimeout(pauses.get(childID).pipe(Effect.map((pause) =>
    pause?.state === "paused" && pause.stoppedAt !== undefined ? pause : undefined)), "the child never stopped at the step boundary", "10 seconds")
  expect((yield* linkedReceipt(childID, messageID))?.state).toBe("settled")
  expect(yield* prompts.unpause({ sessionID: childID, source: { kind: "tui" } })).toMatchObject({ changed: true })
})

const toolCalls = (sessionID: Session.Info["id"], callID: string) => Effect.gen(function* () {
  const sessions = yield* Session.Service
  return (yield* sessions.messages({ sessionID })).flatMap(({ parts }) =>
    parts.filter((part): part is SessionV1.ToolPart => part.type === "tool" && part.callID === callID))
})

// A refusal after the linked step's tool ran keeps that step: the input was delivered, so the receipt settles and the child
// parks as any other, and its unpause goes on from the tool's result instead of asking for a relaunch that could run it again.
it.instance("a linked step refused after its tool ran parks the child normally, and the unpause goes on with the tool run once", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const pauses = yield* SessionPause.Service
    const parent = yield* sessions.create({ title: "Parent" })
    const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
    const originalID = MessageID.ascending()
    const ran = yield* Latch.make()
    yield* Effect.addFinalizer(() => ran.open)
    fixture.enqueue("openai", { refusal: "quota_exhausted" })
    fixture.enqueue("anthropic", { tool: { ...glob, id: "toolu_refused_step" }, breakAfterTool: { error: "refusal", wait: Effect.runPromise(ran.await) } },
      "Linked answer")
    const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
      agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
    const handoff = yield* request(child.id, originalID, { model: target, operationID: "refused-after-tool", waiter })
    expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
    yield* pollWithTimeout(toolCalls(child.id, "toolu_refused_step").pipe(Effect.map((calls) =>
      calls.some((call) => call.state.status === "completed") ? true : undefined)), "the linked step's tool never ran", "10 seconds")
    yield* ran.open
    const parked = yield* pollWithTimeout(pauses.get(child.id).pipe(Effect.map((pause) =>
      pause?.state === "paused" && pause.stoppedAt !== undefined ? pause : undefined)), "the child never parked", "10 seconds")
    expect(parked.recovery).toBeUndefined()
    expect(parked.source).toMatchObject({ kind: "api", client: SessionPause.REFUSAL_CODE })
    const receipt = yield* linkedReceipt(child.id, handoff.messageID)
    expect(receipt?.state).toBe("settled")
    expect(receipt?.recovery).toBeUndefined()
    expect(waiter.pollUnsafe()).toBeUndefined()
    expect(yield* prompts.unpause({ sessionID: child.id, source: { kind: "tui" } })).toMatchObject({ changed: true })
    const result = yield* awaitWithTimeout(Fiber.join(waiter), "the unpaused linked turn never answered its waiter", "20 seconds")
    expect(result.info).toMatchObject({ role: "assistant", parentID: handoff.messageID, providerID: target.providerID, finish: "stop" })
    expect(result.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Linked answer" }))
    expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)).toEqual(["openai", "anthropic", "anthropic"])
    expect((yield* toolCalls(child.id, "toolu_refused_step")).map((call) => call.state.status)).toEqual(["completed"])
    expect(yield* pauses.get(child.id)).toBeUndefined()
  })),
)

// ChatGPT's safety filter refuses the same request again however often it is sent. So the turn ends with that error, and the
// parent gets it: a tool that ran before is no reason to go on, as it is after a broken stream.
for (const event of ["error", "response.failed"] as const) for (const refused of ["its first request", "the request its tool ran in", "the request after its tool ran"] as const) {
  it.instance(`a linked input whose filter refusal ends ${refused}, as ${event}, is not sent again and answers its waiter with it`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const pauses = yield* SessionPause.Service
      const parent = yield* sessions.create({ title: "Parent" })
      const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
      const originalID = MessageID.ascending()
      const ran = yield* Latch.make()
      yield* Effect.addFinalizer(() => ran.open)
      const tool = { ...glob, id: "call_filtered" }
      const linked = {
        "its first request": [{ filtered: { event } }],
        "the request its tool ran in": [{ tool, filtered: { event, wait: Effect.runPromise(ran.await) } }],
        "the request after its tool ran": [{ tool }, { filtered: { event } }],
      }[refused]
      fixture.enqueue("anthropic", { refusal: "quota_exhausted" })
      fixture.enqueue("openai", ...linked, "Answer to the refused request sent again")
      const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: target, variant: target.variant,
        agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
      const handoff = yield* request(child.id, originalID, { model: source, operationID: "filtered", waiter })
      expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
      if (refused !== "its first request")
        yield* pollWithTimeout(toolCalls(child.id, tool.id).pipe(Effect.map((calls) =>
          calls.some((call) => call.state.status === "completed") ? true : undefined)), "the linked step's tool never ran", "10 seconds")
      yield* ran.open

      const result = yield* awaitWithTimeout(Fiber.join(waiter), "the refused linked turn never answered its waiter", "20 seconds")
      // Joins a run that would send it again, or starts none: either way every send there is has been made.
      yield* awaitWithTimeout(prompts.loop({ sessionID: child.id }).pipe(Effect.exit), "the child's run never ended", "10 seconds")
      expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire))
        .toEqual(["anthropic", ...linked.map(() => "openai" as const)])
      expect(result.info).toMatchObject({ role: "assistant", parentID: handoff.messageID, providerID: source.providerID })
      expect(JSON.stringify(result.info.role === "assistant" && result.info.error)).toContain("cyber_policy")
      expect((yield* toolCalls(child.id, tool.id)).map((call) => call.state.status))
        .toEqual(refused === "its first request" ? [] : ["completed"])
      const receipt = yield* linkedReceipt(child.id, handoff.messageID)
      expect(receipt?.state).toBe("settled")
      expect(receipt?.recovery).toBeUndefined()
      expect(yield* pauses.get(child.id)).toBeUndefined()
    })),
  )
}

// A later step has no handoff once the receipt settled mid-turn. A stream that breaks after its tool call goes on in a new
// step, still on the linked route, and the parent gets one answer.
it.instance("a later linked step whose stream breaks after its tool call goes on on the linked route and answers once", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const pauses = yield* SessionPause.Service
    const parent = yield* sessions.create({ title: "Parent" })
    const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
    const originalID = MessageID.ascending()
    const first = yield* Latch.make()
    const broke = yield* Latch.make()
    yield* Effect.addFinalizer(() => Effect.all([first.open, broke.open]))
    fixture.enqueue("openai", { refusal: "quota_exhausted" })
    fixture.enqueue("anthropic", { tool: glob, wait: Effect.runPromise(first.await) },
      { tool: { ...glob, id: "toolu_broken_step" }, breakAfterTool: { error: "overloaded", wait: Effect.runPromise(broke.await) } },
      "Linked answer")
    const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
      agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
    const handoff = yield* request(child.id, originalID, { model: target, operationID: "broken-later-step", waiter })
    expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
    yield* settleAfterFirstStep(fixture, child.id, handoff.messageID, first)
    yield* pollWithTimeout(toolCalls(child.id, "toolu_broken_step").pipe(Effect.map((calls) =>
      calls.some((call) => call.state.status === "completed") ? true : undefined)), "the later step's tool never ran", "10 seconds")
    yield* broke.open
    const result = yield* awaitWithTimeout(Fiber.join(waiter), "the linked turn never answered its waiter", "30 seconds")
    expect(result.info).toMatchObject({ role: "assistant", parentID: handoff.messageID, providerID: target.providerID, finish: "stop" })
    expect(result.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Linked answer" }))
    expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire))
      .toEqual(["openai", "anthropic", "anthropic", "anthropic"])
    const messages = yield* sessions.messages({ sessionID: child.id })
    const broken = messages.find(({ parts }) => parts.some((part) => part.type === "tool" && part.callID === "toolu_broken_step"))
    expect(broken?.info).toMatchObject({ role: "assistant", providerID: target.providerID, finish: "tool-calls" })
    expect(broken?.info.role === "assistant" && broken.info.error).toBeUndefined()
    expect(broken?.parts.filter((part) => part.type === "retry")).toHaveLength(1)
    expect((yield* toolCalls(child.id, "toolu_broken_step")).map((call) => call.state.status)).toEqual(["completed"])
    expect(messages.filter(({ parts }) => parts.some((part) => part.type === "text" && part.text === "Linked answer"))).toHaveLength(1)
    const receipt = yield* linkedReceipt(child.id, handoff.messageID)
    expect(receipt?.state).toBe("settled")
    expect(receipt?.recovery).toBeUndefined()
    expect(yield* pauses.get(child.id)).toBeUndefined()
  })),
)

// A child whose first linked step broke after its tool ran, in the wait before the next step. That wait goes by `clock` and lasts
// until a test lets time pass.
const waitingAfterBrokenStep = Effect.fnUntraced(function* (fixture: ReturnType<typeof createProviderFixture>, operationID: string) {
  const sessions = yield* Session.Service
  const prompts = yield* SessionPrompt.Service
  const status = yield* SessionStatus.Service
  const parent = yield* sessions.create({ title: "Parent" })
  const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
  const originalID = MessageID.ascending()
  const ran = yield* Latch.make()
  yield* Effect.addFinalizer(() => ran.open)
  fixture.enqueue("openai", { refusal: "quota_exhausted" })
  fixture.enqueue("anthropic", { tool: { ...glob, id: "toolu_first_step" }, breakAfterTool: { error: "overloaded", wait: Effect.runPromise(ran.await) } },
    "Linked answer")
  const clock = yield* TestClock.make()
  yield* clock.setTime(Date.now())
  const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
    agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.provideService(Clock.Clock, clock), Effect.forkChild)
  const handoff = yield* request(child.id, originalID, { model: target, operationID, waiter })
  expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
  yield* pollWithTimeout(toolCalls(child.id, "toolu_first_step").pipe(Effect.map((calls) =>
    calls.some((call) => call.state.status === "completed") ? true : undefined)), "the linked step's tool never ran", "10 seconds")
  yield* ran.open
  yield* pollWithTimeout(status.get(child.id).pipe(Effect.map(({ type }) => type === "retry" ? true : undefined)),
    "the broken step was not followed by a wait", "10 seconds")
  expect((yield* linkedReceipt(child.id, handoff.messageID))?.state).toBe("claimed")
  return { child, handoff, waiter, passing: clock.adjust("1 second").pipe(Effect.forever) }
})

it.instance("a Stop in the wait after a broken first linked step ends the child for a relaunch, and nothing more is sent", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const prompts = yield* SessionPrompt.Service
    const pauses = yield* SessionPause.Service
    const { child, handoff, waiter, passing } = yield* waitingAfterBrokenStep(fixture, "stopped-in-the-wait")
    yield* prompts.cancel(child.id, { requester: "tui", endsTurn: true })
    yield* awaitWithTimeout(Fiber.await(waiter), "the stopped caller never returned", "10 seconds")
    const pause = yield* pollWithTimeout(pauses.get(child.id), "the stopped linked turn left no pause", "10 seconds")
    expect(pause).toMatchObject({ recovery: "outcome-unknown", reason: expect.stringContaining("Relaunch the subagent.") })
    expect(yield* linkedReceipt(child.id, handoff.messageID)).toMatchObject({ state: "settled", recovery: "outcome-unknown" })
    yield* Effect.raceFirst(passing, untilAtRest(child.id))
    expect(postsOf(fixture)).toEqual(["openai", "anthropic"])
    const sessions = yield* Session.Service
    const step = (yield* sessions.messages({ sessionID: child.id })).find(({ parts }) =>
      parts.some((part) => part.type === "tool" && part.callID === "toolu_first_step"))
    expect(step?.info).toMatchObject({ finish: "tool-calls", ended: "cancel" })
  })),
)

it.instance("a pause in the wait after a broken first linked step settles the receipt, and the turn goes on after the unpause", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const prompts = yield* SessionPrompt.Service
    const pauses = yield* SessionPause.Service
    const { child, handoff, waiter, passing } = yield* waitingAfterBrokenStep(fixture, "paused-in-the-wait")
    yield* prompts.pause({ sessionID: child.id, source: { kind: "tui" } })
    const pause = yield* Effect.raceFirst(passing, pollWithTimeout(pauses.get(child.id).pipe(Effect.map((pause) =>
      pause?.state === "paused" && pause.stoppedAt !== undefined ? pause : undefined)), "the child never stopped after the wait", "10 seconds"))
    expect(pause.recovery).toBeUndefined()
    const receipt = yield* linkedReceipt(child.id, handoff.messageID)
    expect(receipt?.state).toBe("settled")
    expect(receipt?.recovery).toBeUndefined()
    expect(waiter.pollUnsafe()).toBeUndefined()
    expect(postsOf(fixture)).toEqual(["openai", "anthropic"])
    expect(yield* prompts.unpause({ sessionID: child.id, source: { kind: "tui" } })).toMatchObject({ changed: true })
    const result = yield* awaitWithTimeout(Effect.raceFirst(Fiber.join(waiter), passing), "the unpaused linked turn never answered its waiter", "20 seconds")
    expect(result.info).toMatchObject({ role: "assistant", parentID: handoff.messageID, providerID: target.providerID, finish: "stop" })
    expect(textsOf(result)).toEqual(["Linked answer"])
    expect(postsOf(fixture)).toEqual(["openai", "anthropic", "anthropic"])
    expect((yield* toolCalls(child.id, "toolu_first_step")).map((call) => call.state.status)).toEqual(["completed"])
    expect(yield* pauses.get(child.id)).toBeUndefined()
  })),
)

// The first linked step is sent under the handoff's claim, and only once. After its tool ran the turn goes on from the tool's
// result all the same, whether the stream breaks or stands still, and the receipt stays claimed until the turn has ended.
for (const ending of ["breaks after its tool ran", "stands still after its call passed its limit"] as const) {
  it.instance(`a linked first step whose stream ${ending} goes on in a new step, and the input is sent once`, () => {
    const stalls = ending !== "breaks after its tool ran"
    return withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const pauses = yield* SessionPause.Service
      const parent = yield* sessions.create({ title: "Parent" })
      const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
      const originalID = MessageID.ascending()
      const id = "toolu_first_step"
      const answer = yield* Latch.make()
      const ran = yield* Latch.make()
      yield* Effect.addFinalizer(() => Effect.all([ran.open, answer.open]))
      // Opening a pipe nobody writes to hangs. The write end releases the worker thread that hangs in there.
      const file = path.join((yield* TestInstance).directory, "hang.fifo")
      if (stalls) {
        expect(Bun.spawnSync(["mkfifo", file]).exitCode).toBe(0)
        yield* Effect.addFinalizer(() =>
          Effect.try({
            try: () => closeSync(openSync(file, constants.O_WRONLY | constants.O_NONBLOCK)),
            catch: (cause) => cause,
          }).pipe(Effect.ignore))
      }
      fixture.enqueue("openai", { refusal: "quota_exhausted" })
      fixture.enqueue("anthropic",
        stalls ? { tool: { name: "read", input: { filePath: file }, id }, stallsInCall: "glob" }
          : { tool: { ...glob, id }, breakAfterTool: { error: "overloaded", wait: Effect.runPromise(ran.await) } },
        { text: "Linked answer", wait: Effect.runPromise(answer.await) })
      const clock = yield* TestClock.make()
      yield* clock.setTime(Date.now())
      const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
        agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.provideService(Clock.Clock, clock), Effect.forkChild)
      const handoff = yield* request(child.id, originalID, { model: target, operationID: "broken-first-step", waiter })
      expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
      yield* pollWithTimeout(toolCalls(child.id, id).pipe(Effect.map((calls) =>
        calls.some((call) => call.state.status === "completed" || call.state.status === "error") ? true : undefined)),
        "the linked step's tool never ended", "20 seconds")
      expect(postsOf(fixture)).toEqual(["openai", "anthropic"])
      yield* ran.open

      // Lets the time pass that the stalled stream is waited for, and the wait before the next step.
      const passing = clock.adjust("1 second").pipe(Effect.forever)
      const next = yield* Effect.raceFirst(passing, pollWithTimeout(
        Effect.sync(() => waiter.pollUnsafe() ? "the turn ended" : postsOf(fixture).length > 2 ? "a new step" : undefined),
        "the linked turn neither went on nor ended", "30 seconds"))
      expect(next).toBe("a new step")
      const during = yield* linkedReceipt(child.id, handoff.messageID)
      expect(during?.state).toBe("claimed")
      yield* answer.open
      const result = yield* awaitWithTimeout(Effect.raceFirst(Fiber.join(waiter), passing), "the linked turn never answered its waiter", "30 seconds")
      expect(result.info).toMatchObject({ role: "assistant", parentID: handoff.messageID, providerID: target.providerID, finish: "stop" })
      expect(result.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Linked answer" }))

      expect(postsOf(fixture)).toEqual(["openai", "anthropic", "anthropic"])
      const [, first, second] = fixture.captured.filter(({ method }) => method === "POST").map(({ body }) => JSON.stringify(body))
      // Each request holds the input once. The first step's has no tool result, the next one goes on from it.
      expect([first, second].map((body) => body!.split("Exact child request").length - 1)).toEqual([1, 1])
      expect([first, second].map((body) => body!.includes(`"tool_use_id":"${id}"`))).toEqual([false, true])
      const calls = yield* toolCalls(child.id, id)
      expect(calls.map(({ state }) => state.status)).toEqual([stalls ? "error" : "completed"])
      if (stalls) expect(calls[0]!.state).toMatchObject({ error: expect.stringContaining("exceeded its 300ms limit") })
      const steps = (yield* sessions.messages({ sessionID: child.id })).filter(({ info }) => info.role === "assistant" && info.parentID === handoff.messageID)
      expect(steps).toHaveLength(2)
      expect(steps[0]!.info).toMatchObject({ finish: "tool-calls" })
      expect(steps[0]!.info.role === "assistant" && steps[0]!.info.error).toBeUndefined()
      expect(steps[0]!.parts.filter((part) => part.type === "retry")).toMatchObject([
        { error: { data: { message: expect.stringContaining(stalls ? "timed out" : "verloaded") } } }])
      const receipt = yield* linkedReceipt(child.id, handoff.messageID)
      expect(receipt?.state).toBe("settled")
      expect(receipt?.recovery).toBeUndefined()
      expect(yield* pauses.get(child.id)).toBeUndefined()
    }), (config) => ({ ...config, ...(stalls && { tool_timeout: { read: 300 } }) }))
  })
}

// A later step has no handoff once the receipt settled mid-turn; a tool the person rejects there still ends the linked
// turn, by the same rule as an ordinary one: the caller gets that step, and the child takes prompts again.
it.instance("a tool rejected in a later linked step ends the turn, and the child's next prompt is answered", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const pauses = yield* SessionPause.Service
    const permission = yield* Permission.Service
    const parent = yield* sessions.create({ title: "Parent" })
    const child = yield* sessions.create({ parentID: parent.id, title: "Child",
      permission: [{ permission: "grep", pattern: "*", action: "ask" }] })
    const originalID = MessageID.ascending()
    const first = yield* Latch.make()
    yield* Effect.addFinalizer(() => first.open)
    fixture.enqueue("openai", { refusal: "quota_exhausted" }, "Answer to the next question")
    fixture.enqueue("anthropic", { tool: glob, wait: Effect.runPromise(first.await) },
      { tool: { name: "grep", input: { pattern: "no-such-fixture-text" }, id: "toolu_rejected_step" } })
    const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
      agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
    const handoff = yield* request(child.id, originalID, { model: target, operationID: "rejected-later-step", waiter })
    expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
    yield* settleAfterFirstStep(fixture, child.id, handoff.messageID, first)
    const asked = yield* pollWithTimeout(permission.list().pipe(Effect.map((items) => items.find((item) => item.sessionID === child.id))),
      "the later step's tool never asked", "10 seconds")
    yield* permission.reply({ requestID: asked.id, reply: "reject" })
    const result = yield* awaitWithTimeout(Fiber.join(waiter), "the rejected linked turn never answered its waiter", "10 seconds")
    expect(result.info).toMatchObject({ role: "assistant", parentID: handoff.messageID, providerID: target.providerID,
      finish: "tool-calls", ended: "reject" })
    const next = yield* awaitWithTimeout(prompts.prompt({ sessionID: child.id, model: source, variant: source.variant, agent: "general",
      parts: [{ type: "text", text: "Next question" }] }), "the next prompt was never answered", "10 seconds")
    expect(next.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Answer to the next question" }))
    expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire))
      .toEqual(["openai", "anthropic", "anthropic", "openai"])
    expect(yield* pauses.get(child.id)).toBeUndefined()
  })),
)

// Once the receipt has settled in the middle of the turn there is no handoff: a /compact asked for then is linked where it
// runs, or the parent's waiter gets the summary.
for (const settled of ["by a second /compact", "by a pause and an unpause"] as const) {
  it.instance(`a /compact after the linked receipt settled ${settled} goes on with the linked turn and answers the waiter once`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const pauses = yield* SessionPause.Service
      const compaction = yield* SessionCompaction.Service
      const parent = yield* sessions.create({ title: "Parent" })
      const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
      const originalID = MessageID.ascending()
      const first = yield* Latch.make()
      const second = yield* Latch.make()
      yield* Effect.addFinalizer(() => Effect.all([first.open, second.open]))
      fixture.enqueue("openai", { refusal: "quota_exhausted" })
      fixture.enqueue("anthropic", { tool: glob, wait: Effect.runPromise(first.await) },
        ...(settled === "by a second /compact" ? ["Summary of the first part"] : []),
        { tool: glob, wait: Effect.runPromise(second.await) }, "Summary of the linked turn", "Linked answer")
      const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
        agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
      const handoff = yield* request(child.id, originalID, { model: target, operationID: `compact-after-settle-${settled}`, waiter })
      expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
      const posts = () => fixture.captured.filter(({ method }) => method === "POST")
      if (settled === "by a second /compact") {
        yield* pollWithTimeout(Effect.sync(() => posts().length >= 2 ? true : undefined), "the linked step never started", "10 seconds")
        yield* compaction.create({ sessionID: child.id, agent: "general", model: target, auto: false })
        yield* first.open
      } else yield* settleAfterFirstStep(fixture, child.id, handoff.messageID, first)
      const before = settled === "by a second /compact" ? 4 : 3
      yield* pollWithTimeout(Effect.sync(() => posts().length >= before ? true : undefined), "the next linked step never started", "10 seconds")
      expect((yield* linkedReceipt(child.id, handoff.messageID))?.state).toBe("settled")
      yield* compaction.create({ sessionID: child.id, agent: "general", model: target, auto: false })
      yield* second.open
      const result = yield* awaitWithTimeout(Fiber.join(waiter), "the compacted linked turn never answered its waiter", "20 seconds")
      // The answer comes after the summary, so it answers the continuation, not the linked input itself.
      expect(result.info).toMatchObject({ role: "assistant", providerID: target.providerID, finish: "stop" })
      expect(result.info.role === "assistant" && result.info.summary).toBeFalsy()
      expect(result.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Linked answer" }))
      expect(posts().map((post) => `${post.wire}${isSummary(post) ? " summary" : ""}`)).toEqual([
        "openai", "anthropic", ...(settled === "by a second /compact" ? ["anthropic summary"] : []), "anthropic", "anthropic summary", "anthropic",
      ])
      const messages = yield* sessions.messages({ sessionID: child.id })
      expect(messages.filter(({ parts }) => parts.some((part) => part.type === "text" && part.text === "Linked answer"))).toHaveLength(1)
      expect(yield* pauses.get(child.id)).toBeUndefined()
    })),
  )
}

// The linked run reads what waits behind it only when it ends well.
it.instance("a prompt held for a child is answered though the linked run it was left to ends with an error", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const pauses = yield* SessionPause.Service
    const parent = yield* sessions.create({ title: "Parent" })
    const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
    const originalID = MessageID.ascending()
    const step = yield* Latch.make()
    yield* Effect.addFinalizer(() => step.open)
    fixture.enqueue("openai", { refusal: "quota_exhausted" }, "Answer to the held prompt")
    fixture.enqueue("anthropic", { claudeFailure: "invalid-request", wait: Effect.runPromise(step.await) })
    const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
      agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
    const handoff = yield* request(child.id, originalID, { model: target, operationID: "held-behind-linked-run", waiter })
    expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
    const posts = () => fixture.captured.filter(({ method }) => method === "POST")
    yield* pollWithTimeout(Effect.sync(() => posts().length >= 2 || undefined), "the linked step never started", "10 seconds")
    yield* prompts.pause({ sessionID: parent.id, source: { kind: "tui" } })
    const held = yield* prompts.prompt({ sessionID: child.id, model: source, variant: source.variant, agent: "general",
      parts: [{ type: "text", text: "Held meanwhile" }] })
    expect((yield* pauses.get(child.id))?.held?.map(({ messageID }) => messageID)).toEqual([held.info.id])
    yield* prompts.unpause({ sessionID: parent.id, source: { kind: "tui" } })
    yield* step.open
    yield* awaitWithTimeout(Fiber.await(waiter), "the linked turn never ended", "10 seconds")
    yield* pollWithTimeout(repliesTo(child.id, held.info.id).pipe(Effect.map((replies) => replies.length > 0 || undefined)),
      "the held prompt was never answered", "10 seconds")
    // The reply is stored before its request goes out.
    yield* pollWithTimeout(Effect.sync(() => posts().length >= 3 || undefined), "the held prompt never reached the model", "10 seconds")
    expect(posts().map(({ wire }) => wire)).toEqual(["openai", "anthropic", "openai"])
  })),
)

// The step gets its mark in a later write than the compaction, so a crash in between leaves only the compaction's.
for (const marked of [true, false]) it.instance(`an unpause after a person ended a linked turn's compaction uses the model it names${marked ? "" : ", though that turn's step does not say it ended"}`, () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const compaction = yield* SessionCompaction.Service
    const parent = yield* sessions.create({ title: "Parent" })
    const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
    const originalID = MessageID.ascending()
    const [first, second, summary] = [yield* Latch.make(), yield* Latch.make(), yield* Latch.make()]
    yield* Effect.addFinalizer(() => Effect.all([first.open, second.open, summary.open]))
    fixture.enqueue("openai", { refusal: "quota_exhausted" }, "Answer on the prompt's own model")
    fixture.enqueue("anthropic", { tool: glob, wait: Effect.runPromise(first.await) }, { tool: glob, wait: Effect.runPromise(second.await) },
      { tool: glob, wait: Effect.runPromise(summary.await) }, "Answer to the person", "The ended work went on")
    const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
      agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
    const handoff = yield* request(child.id, originalID, { model: target, operationID: `ended-compaction-${marked}`, waiter })
    expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
    const posts = () => fixture.captured.filter(({ method }) => method === "POST")
    yield* settleAfterFirstStep(fixture, child.id, handoff.messageID, first)
    yield* pollWithTimeout(Effect.sync(() => posts().length >= 3 ? true : undefined), "the second linked step never started", "10 seconds")
    yield* compaction.create({ sessionID: child.id, agent: "general", model: target, auto: true })
    yield* second.open
    yield* pollWithTimeout(Effect.sync(() => posts().some(isSummary) || undefined), "the summary was never asked for", "10 seconds")
    yield* prompts.cancel(child.id, { requester: "tui", endsTurn: true })
    yield* awaitWithTimeout(Fiber.await(waiter), "the stopped linked turn never returned", "10 seconds")
    const step = (yield* sessions.messages({ sessionID: child.id })).findLast(({ info }) => info.role === "assistant" && !info.summary)?.info
    if (step?.role !== "assistant" || step.ended !== "cancel") throw new Error("expected a step the person had ended")
    const { ended: _, ...unmarked } = step
    if (!marked) yield* sessions.updateMessage(unmarked)

    const before = posts().length
    yield* prompts.pause({ sessionID: child.id, source: { kind: "tui" } })
    const held = yield* prompts.prompt({ sessionID: child.id, model: source, variant: source.variant, agent: "general",
      parts: [{ type: "text", text: "What did the person ask?" }] })
    yield* prompts.unpause({ sessionID: child.id, source: { kind: "tui" }, selection: { agent: "general", model: target } })
    yield* pollWithTimeout(repliesTo(child.id, held.info.id).pipe(Effect.map((replies) => replies.length > 0 || undefined)),
      "the person's prompt was never answered", "20 seconds")
    yield* untilAtRest(child.id)
    expect(posts().slice(before).map(({ wire }) => wire)).toEqual(["anthropic"])
    expect(JSON.stringify(yield* sessions.messages({ sessionID: child.id }))).not.toContain("The ended work went on")
  })),
)

// A /compact stored while the linked child is paused at a step boundary runs after the unpause, linked to the input, and
// the linked turn goes on after the summary.
it.instance("a /compact stored while a linked child is paused goes on with the linked turn after the unpause", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const pauses = yield* SessionPause.Service
    const compaction = yield* SessionCompaction.Service
    const parent = yield* sessions.create({ title: "Parent" })
    const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
    const originalID = MessageID.ascending()
    const first = yield* Latch.make()
    yield* Effect.addFinalizer(() => first.open)
    fixture.enqueue("openai", { refusal: "quota_exhausted" })
    fixture.enqueue("anthropic", { tool: glob, wait: Effect.runPromise(first.await) }, "Summary of the linked turn", "Linked answer")
    const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
      agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
    const handoff = yield* request(child.id, originalID, { model: target, operationID: "compact-while-paused", waiter })
    expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
    yield* pollWithTimeout(Effect.sync(() => fixture.captured.filter(({ method }) => method === "POST").length >= 2 ? true : undefined),
      "the linked step never started", "10 seconds")
    yield* prompts.pause({ sessionID: child.id, source: { kind: "tui" } })
    yield* first.open
    yield* pollWithTimeout(pauses.get(child.id).pipe(Effect.map((pause) =>
      pause?.state === "paused" && pause.stoppedAt !== undefined ? pause : undefined)), "the child never stopped at the step boundary", "10 seconds")
    yield* compaction.create({ sessionID: child.id, agent: "general", model: target, auto: false })
    expect(yield* prompts.unpause({ sessionID: child.id, source: { kind: "tui" } })).toMatchObject({ changed: true })
    const result = yield* awaitWithTimeout(Fiber.join(waiter), "the compacted linked turn never answered its waiter", "20 seconds")
    expect(result.info).toMatchObject({ role: "assistant", providerID: target.providerID, finish: "stop" })
    expect(result.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Linked answer" }))
    expect(fixture.captured.filter(({ method }) => method === "POST").map((post) => `${post.wire}${isSummary(post) ? " summary" : ""}`))
      .toEqual(["openai", "anthropic", "anthropic summary", "anthropic"])
    expect(yield* pauses.get(child.id)).toBeUndefined()
  })),
)

// A step that stopped with "end_turn" after calling a tool still leaves its turn open by the loop's rule: once its receipt
// settled, the linked turn goes on with the tool's result instead of ending on that step.
it.instance("a linked step that stops after a tool call goes on after its receipt settled", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const pauses = yield* SessionPause.Service
    const parent = yield* sessions.create({ title: "Parent" })
    const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
    const originalID = MessageID.ascending()
    const first = yield* Latch.make()
    yield* Effect.addFinalizer(() => first.open)
    fixture.enqueue("openai", { refusal: "quota_exhausted" })
    fixture.enqueue("anthropic", { tool: glob, stopReason: "end_turn", wait: Effect.runPromise(first.await) }, "Linked answer")
    const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
      agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
    const handoff = yield* request(child.id, originalID, { model: target, operationID: "stop-after-tool", waiter })
    expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
    yield* settleAfterFirstStep(fixture, child.id, handoff.messageID, first)
    const result = yield* awaitWithTimeout(Fiber.join(waiter), "the linked turn never answered its waiter", "20 seconds")
    expect(result.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Linked answer" }))
    expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)).toEqual(["openai", "anthropic", "anthropic"])
    // The scenario itself: the first linked step stopped although it called a tool.
    expect((yield* sessions.messages({ sessionID: child.id })).some(({ info, parts }) => info.role === "assistant" &&
      info.parentID === handoff.messageID && info.finish === "stop" && parts.some((part) => part.type === "tool"))).toBe(true)
    expect(yield* pauses.get(child.id)).toBeUndefined()
  })),
)

// An earlier prompt whose turn the person ended (here by rejecting its tool) is answered: it is no competing input for a
// later resubmission in the same child.
it.instance("a resubmission is admitted after an earlier prompt of the child ended by a rejected tool", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const permission = yield* Permission.Service
    const parent = yield* sessions.create({ title: "Parent" })
    const child = yield* sessions.create({ parentID: parent.id, title: "Child",
      permission: [{ permission: "glob", pattern: "*", action: "ask" }] })
    fixture.enqueue("openai", { tool: glob }, { refusal: "quota_exhausted" })
    fixture.enqueue("anthropic", "Linked answer")
    const earlier = yield* prompts.prompt({ sessionID: child.id, model: source, variant: source.variant, agent: "general",
      parts: [{ type: "text", text: "Earlier request" }] }).pipe(Effect.forkChild)
    const asked = yield* pollWithTimeout(permission.list().pipe(Effect.map((items) => items.find((item) => item.sessionID === child.id))),
      "the earlier prompt's tool never asked", "10 seconds")
    yield* permission.reply({ requestID: asked.id, reply: "reject" })
    const ended = yield* awaitWithTimeout(Fiber.join(earlier), "the earlier prompt never ended", "10 seconds")
    expect(ended.info).toMatchObject({ role: "assistant", finish: "tool-calls", ended: "reject" })
    const originalID = MessageID.ascending()
    const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
      agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
    const handoff = yield* request(child.id, originalID, { model: target, operationID: "after-rejected-prompt", waiter })
    expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
    const result = yield* awaitWithTimeout(Fiber.join(waiter), "the linked turn never answered its waiter", "10 seconds")
    expect(result.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Linked answer" }))
  })),
)

// A linked step whose held tool the person rejects ends the turn, also when that step had already asked for an automatic
// compaction linked to the input: the next prompt is answered on its own model, and the rejected work does not come back.
// The same with the child paused itself instead of through its parent.
// The summary keeps no tail here, so the rejected step is no longer in the history the next input is read with. A plain delivery
// chose no model: it would run on the linked route if the turn still passed for running.
for (const [pausedBy, next] of [["the parent", "a person's prompt"], ["the child itself", "a person's prompt"], ["the parent", "a plain delivery"]] as const) {
  it.instance(`a linked step whose held tool is rejected after a pause of ${pausedBy} ends the turn, with an automatic compaction waiting and ${next} next`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const pauses = yield* SessionPause.Service
      const permission = yield* Permission.Service
      const parent = yield* sessions.create({ title: "Parent" })
      const child = yield* sessions.create({ parentID: parent.id, title: "Child",
        permission: [{ permission: "glob", pattern: "*", action: "ask" }] })
      const paused = pausedBy === "the parent" ? parent.id : child.id
      const originalID = MessageID.ascending()
      const arrived = yield* Latch.make()
      yield* Effect.addFinalizer(() => arrived.open)
      fixture.enqueue("openai", { refusal: "quota_exhausted" }, "Answer to the next question", "Answer to the next question")
      fixture.enqueue("anthropic", { tool: glob, inputTokens: 99_000, wait: Effect.runPromise(arrived.await) }, "Summary on the linked route",
        "Never asked for")
      const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
        agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
      const handoff = yield* request(child.id, originalID, { model: target, operationID: `rejected-held-tool-${pausedBy}-${next}`, waiter })
      expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
      yield* pollWithTimeout(Effect.sync(() => fixture.captured.find(({ wire }) => wire === "anthropic")), "the linked step never started", "10 seconds")
      yield* prompts.pause({ sessionID: paused, source: { kind: "tui" } })
      yield* arrived.open
      yield* pollWithTimeout(pauses.get(child.id).pipe(Effect.map((pause) => pause?.state === "paused" ? pause : undefined)),
        "the child never stopped at the step boundary", "10 seconds")
      expect(yield* prompts.unpause({ sessionID: paused, source: { kind: "tui" } })).toMatchObject({ changed: true })
      const asked = yield* pollWithTimeout(permission.list().pipe(Effect.map((items) => items.find((item) => item.sessionID === child.id))),
        "the held tool never asked", "10 seconds")
      yield* permission.reply({ requestID: asked.id, reply: "reject" })
      const result = yield* awaitWithTimeout(Fiber.join(waiter), "the rejected linked turn never answered its waiter", "10 seconds")
      expect(result.info).toMatchObject({ role: "assistant", parentID: handoff.messageID, providerID: target.providerID,
        finish: "tool-calls", ended: "reject" })
      const answer = yield* awaitWithTimeout(prompts.prompt({ sessionID: child.id, model: source, variant: source.variant, agent: "general",
        parts: [{ type: "text", text: "Next question", ...(next === "a plain delivery" && { metadata: { vibeterm: { provenance: { version: 1 } } } }) }] }), "the next prompt was never answered", "20 seconds")
      expect(answer.info).toMatchObject({ role: "assistant", providerID: source.providerID })
      expect(answer.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Answer to the next question" }))
      // The compaction the rejected step asked for is no longer the linked turn's: it runs on the person's route.
      expect(fixture.captured.filter((post) => post.method === "POST").map((post) => `${post.wire}${isSummary(post) ? " summary" : ""}`))
        .toEqual(["openai", "anthropic", "openai summary", "openai"])
      const steps = fixture.captured.filter((post) => post.method === "POST" && !isSummary(post))
      expect(steps.map(({ wire }) => wire)).toEqual(["openai", "anthropic", "openai"])
      expect(JSON.stringify(steps.at(-1)?.body)).toContain("Next question")
      const messages = yield* sessions.messages({ sessionID: child.id })
      expect(messages.filter(({ info }) => info.role === "assistant" && !info.summary && info.parentID === handoff.messageID)).toHaveLength(1)
      expect(yield* pauses.get(child.id)).toBeUndefined()
    }), autoCompact),
  )
}

it.instance("a /compact stored while a linked step runs compacts on the linked route and answers the waiter once", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const pauses = yield* SessionPause.Service
    const compaction = yield* SessionCompaction.Service
    const parent = yield* sessions.create({ title: "Parent" })
    const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
    const originalID = MessageID.ascending()
    const arrived = yield* Latch.make()
    yield* Effect.addFinalizer(() => arrived.open)
    fixture.enqueue("openai", { refusal: "quota_exhausted" })
    fixture.enqueue("anthropic", { tool: glob, wait: Effect.runPromise(arrived.await) }, "Summary of the linked turn", "Linked answer")
    const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
      agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
    const handoff = yield* request(child.id, originalID, { model: target, operationID: "compact-mid-linked-turn", waiter })
    expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
    yield* pollWithTimeout(Effect.sync(() => fixture.captured.find(({ wire }) => wire === "anthropic")), "the linked step never started", "10 seconds")
    yield* compaction.create({ sessionID: child.id, agent: "general", model: target, auto: false })
    yield* arrived.open
    const result = yield* awaitWithTimeout(Fiber.join(waiter), "the compacted linked turn never answered its waiter", "20 seconds")
    expect(result.info).toMatchObject({ role: "assistant", providerID: target.providerID, finish: "stop" })
    expect(result.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Linked answer" }))
    const posts = fixture.captured.filter(({ method }) => method === "POST")
    expect(posts.map((post) => `${post.wire}${isSummary(post) ? " summary" : ""}`))
      .toEqual(["openai", "anthropic", "anthropic summary", "anthropic"])
    const messages = yield* sessions.messages({ sessionID: child.id })
    expect(messages.filter(({ parts }) => parts.some((part) => part.type === "text" && part.text === "Linked answer"))).toHaveLength(1)
    const receipt = yield* linkedReceipt(child.id, handoff.messageID)
    expect(receipt?.state).toBe("settled")
    expect(receipt?.recovery).toBeUndefined()
    expect(yield* pauses.get(child.id)).toBeUndefined()
  })),
)

// The order in which a request hands the model these texts, each as often as it stands there.
const reads = (post: { readonly body: Record<string, unknown> } | undefined, texts: readonly string[]) => {
  const body = JSON.stringify(post?.body ?? {})
  return texts.flatMap((text) => body.split(text).slice(1).map((_, nth) => ({ text, at: body.split(text, nth + 1).join(text).length })))
    .toSorted((left, right) => left.at - right.at).map(({ text }) => text)
}
const askedSoFar = "What did we do so far?"
const goOn = "Continue if you have next steps"
const autoCompactWithout = (config: ConfigV1.Info): ConfigV1.Info => ({ ...config, compaction: { auto: true, tail_turns: 0 } })
// Larger than the tail a summary keeps, so the tail starts behind it.
const large = "An earlier line. ".repeat(4_000)
// Fits that tail once, but not twice.
const half = "A longer line. ".repeat(2_400)

// A resubmitted message is stored without text of its own, and the model gets the original's in its place. What a summary keeps
// of the turn decides where that is: behind the newest summary, once, also with the original in the tail, and never next to an
// older compaction the newest one replaced. The second of two compactions keeps the resubmitted message, but neither the original nor
// anything older: its tail then holds the first one's request.
for (const [compacted, kept] of [
  ["an automatic compaction", "the original in its tail"], ["an automatic compaction", "only the resubmitted message in its tail"],
  ["an automatic compaction", "no tail"], ["a /compact", "the original in its tail"], ["a /compact", "no tail"],
  ["two automatic compactions", "only the resubmitted message in its tail"],
] as const) {
  it.instance(`the model reads a resubmitted input in its place after ${compacted} with ${kept}`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const compaction = yield* SessionCompaction.Service
      const parent = yield* sessions.create({ title: "Parent" })
      const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
      const originalID = MessageID.ascending()
      const arrived = yield* Latch.make()
      yield* Effect.addFinalizer(() => arrived.open)
      const twice = compacted === "two automatic compactions"
      const original = twice ? ` ${half}` : kept === "only the resubmitted message in its tail" ? ` ${large}` : ""
      const manual = compacted === "a /compact"
      const full = { tool: glob, inputTokens: 99_000 }
      fixture.enqueue("openai", large, { refusal: "quota_exhausted" })
      fixture.enqueue("anthropic", manual ? { tool: glob, wait: Effect.runPromise(arrived.await) } : full, "The first summary",
        ...(twice ? [{ ...full, text: half }, "The second summary"] : []), "Linked answer")
      yield* prompts.prompt({ sessionID: child.id, model: source, variant: source.variant, agent: "general",
        parts: [{ type: "text", text: "Earlier question" }] })
      const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
        agent: "general", parts: [{ type: "text", text: `Exact child request${original}` }] }).pipe(Effect.forkChild)
      const handoff = yield* request(child.id, originalID, { model: target, operationID: `reads-${compacted}-${kept}`, waiter })
      expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
      if (manual) {
        yield* pollWithTimeout(Effect.sync(() => fixture.captured.find(({ wire }) => wire === "anthropic")), "the linked step never started", "10 seconds")
        yield* compaction.create({ sessionID: child.id, agent: "general", model: target, auto: false })
        yield* arrived.open
      }
      const result = yield* awaitWithTimeout(Fiber.join(waiter), "the linked turn never answered", "20 seconds")
      expect(result.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Linked answer" }))
      const posts = fixture.captured.filter(({ method, wire }) => method === "POST" && wire === "anthropic")
      const texts = ["Earlier question", askedSoFar, "The first summary", "The second summary", "Exact child request", goOn]
      const inTail = kept === "no tail" ? [] : ["Exact child request"]
      expect(reads(posts[0], texts)).toEqual(["Earlier question", "Exact child request"])
      expect(reads(posts[2], texts)).toEqual([askedSoFar, "The first summary", ...inTail, goOn])
      if (twice)
        expect(reads(posts[4], texts)).toEqual([askedSoFar, "The second summary", "Exact child request", goOn, goOn])
      expect(sentEmpty(posts)).toBe(false)
    }), kept === "no tail" ? autoCompactWithout : autoCompact),
  )
}

// The child's linked turn is over. In its next one a command and a /compact wait together: the command runs first, and what it
// did stands behind it. The resubmitted message keeps its place in the tail, with its answer.
for (const kept of [true, false]) {
  it.instance(`the model reads a resubmitted input in its place after a command and a /compact that waited together, with ${kept ? "a" : "no"} tail`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const compaction = yield* SessionCompaction.Service
      const parent = yield* sessions.create({ title: "Parent" })
      const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
      const originalID = MessageID.ascending()
      const arrived = yield* Latch.make()
      yield* Effect.addFinalizer(() => arrived.open)
      const ask = (text: string, messageID?: MessageID) => prompts.prompt({ sessionID: child.id, messageID, model: source, variant: source.variant,
        agent: "general", parts: [{ type: "text", text }] })
      fixture.enqueue("openai", large, { refusal: "quota_exhausted" }, { tool: glob, wait: Effect.runPromise(arrived.await) }, "The only summary",
        "Last answer", "Last answer", "Last answer")
      fixture.enqueue("anthropic", "Linked answer")
      yield* ask("Earlier question")
      const waiter = yield* ask("Exact child request", originalID).pipe(Effect.forkChild)
      const handoff = yield* request(child.id, originalID, { model: target, operationID: `reads-command-${kept}`, waiter })
      expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
      yield* awaitWithTimeout(Fiber.join(waiter), "the linked turn never answered", "10 seconds")
      const asked = yield* ask("Next question").pipe(Effect.forkChild)
      const posts = () => fixture.captured.filter(({ method, wire }) => method === "POST" && wire === "openai")
      yield* pollWithTimeout(Effect.sync(() => posts().length === 3 ? true : undefined), "the next turn never started", "10 seconds")
      const admitted = yield* Deferred.make<void, SessionPrompt.AdmissionError>()
      // A subagent may start none of its own, so the command fails at once. Its step is stored like any other command's.
      yield* prompts.prompt({ sessionID: child.id, agent: "general", model: source, variant: source.variant,
        parts: [{ type: "subtask", agent: "general", description: "inspect", command: "inspect", prompt: "look into it" }] }, admitted).pipe(Effect.forkChild)
      yield* awaitWithTimeout(Deferred.await(admitted), "the command was not admitted", "10 seconds")
      yield* compaction.create({ sessionID: child.id, agent: "general", model: source, auto: false })
      yield* arrived.open
      const answer = yield* awaitWithTimeout(Fiber.join(asked), "the next turn never ended", "20 seconds")
      expect(answer.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Last answer" }))
      const summary = posts().findIndex(isSummary)
      expect(posts().filter(isSummary)).toHaveLength(1)
      expect(posts().length).toBeGreaterThan(summary + 1)
      const texts = ["Earlier question", askedSoFar, "The only summary", "Exact child request", "Linked answer", "Next question",
        "The following tool was executed by the user", "look into it", "Subagent depth limit reached"]
      for (const post of posts().slice(summary + 1))
        expect(reads(post, texts)).toEqual([askedSoFar, "The only summary", ...(kept ? ["Exact child request", "Linked answer", "Next question",
          "The following tool was executed by the user"] : []), "look into it", "Subagent depth limit reached"])
    }), kept ? undefined : (config) => ({ ...config, compaction: { auto: false, tail_turns: 0 } })),
  )
}

// Vibeterm's session sync takes a message whose creator names another one's ID as that message, moved. A resubmitted one is a
// message of its own, so its creator names itself. No compaction moves one: it is answered, or handed over, by then.
it.instance("a resubmitted message never passes for its original", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const parent = yield* sessions.create({ title: "Parent" })
    const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
    const originalID = MessageID.ascending()
    fixture.enqueue("openai", { refusal: "quota_exhausted" })
    fixture.enqueue("anthropic", "Linked answer")
    const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
      agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
    const handoff = yield* request(child.id, originalID, { model: target, operationID: "creator", waiter })
    expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
    yield* awaitWithTimeout(Fiber.join(waiter), "the linked turn never answered", "10 seconds")
    const row = (yield* sessions.messages({ sessionID: child.id })).find(({ info }) => info.id === handoff.messageID)?.info
    if (row?.role !== "user") return yield* Effect.die(new Error("the resubmitted message is missing"))
    expect(row.resubmittedFrom).toBe(originalID)
    expect(row.vibeterm?.creator).toMatchObject({ objectId: handoff.messageID })
    expect(row.vibeterm?.creator?.originalObjectId).toBeUndefined()
  })),
)

// A tool the person rejects ends the turn, a linked one too: the caller gets that step, and the child takes prompts again.
it.instance("a linked child whose deferred tool is rejected ends its turn with that step, and its next prompt is answered", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const pauses = yield* SessionPause.Service
    const permission = yield* Permission.Service
    const parent = yield* sessions.create({ title: "Parent" })
    const child = yield* sessions.create({ parentID: parent.id, title: "Child",
      permission: [{ permission: "glob", pattern: "*", action: "ask" }] })
    const originalID = MessageID.ascending()
    const arrived = yield* Latch.make()
    yield* Effect.addFinalizer(() => arrived.open)
    fixture.enqueue("openai", { refusal: "quota_exhausted" }, "Answer to the next question")
    fixture.enqueue("anthropic", { tool: glob, wait: Effect.runPromise(arrived.await) })
    const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
      agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
    const handoff = yield* request(child.id, originalID, { model: target, operationID: "rejected-deferred-tool", waiter })
    expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
    yield* pollWithTimeout(Effect.sync(() => fixture.captured.find(({ wire }) => wire === "anthropic")), "the linked step never started", "10 seconds")
    yield* prompts.pause({ sessionID: parent.id, source: { kind: "tui" } })
    yield* arrived.open
    yield* pollWithTimeout(pauses.get(child.id).pipe(Effect.map((pause) => pause?.state === "paused" ? pause : undefined)),
      "the child never stopped at the step boundary", "10 seconds")
    expect(yield* prompts.unpause({ sessionID: parent.id, source: { kind: "tui" } })).toMatchObject({ changed: true })
    const asked = yield* pollWithTimeout(permission.list().pipe(Effect.map((items) => items.find((item) => item.sessionID === child.id))),
      "the deferred tool never asked", "10 seconds")
    yield* permission.reply({ requestID: asked.id, reply: "reject" })
    const result = yield* awaitWithTimeout(Fiber.join(waiter), "the rejected linked turn never answered its waiter", "10 seconds")
    expect(result.info).toMatchObject({ role: "assistant", parentID: handoff.messageID, providerID: target.providerID, finish: "tool-calls" })
    const receipt = yield* linkedReceipt(child.id, handoff.messageID)
    expect(receipt?.state).toBe("settled")
    expect(receipt?.recovery).toBeUndefined()
    expect(yield* pauses.get(child.id)).toBeUndefined()
    const next = yield* awaitWithTimeout(prompts.prompt({ sessionID: child.id, model: source, variant: source.variant, agent: "general",
      parts: [{ type: "text", text: "Next question" }] }), "the next prompt was never answered", "10 seconds")
    expect(next.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Answer to the next question" }))
    expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)).toEqual(["openai", "anthropic", "openai"])
  })),
)

// A step finished "unknown" asked for more like one that called tools, so the turn goes on after the unpause.
it.instance("a linked child paused directly after a step that finished unknown goes on after the unpause", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const pauses = yield* SessionPause.Service
    const parent = yield* sessions.create({ title: "Parent" })
    const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
    const originalID = MessageID.ascending()
    const arrived = yield* Latch.make()
    yield* Effect.addFinalizer(() => arrived.open)
    fixture.enqueue("openai", { refusal: "quota_exhausted" })
    fixture.enqueue("anthropic", { text: "Half an answer", stopReason: "fixture_unknown", wait: Effect.runPromise(arrived.await) }, "Linked answer")
    const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
      agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
    const handoff = yield* request(child.id, originalID, { model: target, operationID: "direct-pause-unknown", waiter })
    expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
    yield* pollWithTimeout(Effect.sync(() => fixture.captured.find(({ wire }) => wire === "anthropic")), "the linked step never started", "10 seconds")
    yield* prompts.pause({ sessionID: child.id, source: { kind: "tui" } })
    yield* arrived.open
    yield* pollWithTimeout(pauses.get(child.id).pipe(Effect.map((pause) =>
      pause?.state === "paused" && pause.stoppedAt !== undefined ? pause : undefined)), "the child never stopped at the step boundary", "10 seconds")
    const stopped = (yield* sessions.messages({ sessionID: child.id })).findLast(({ info }) => info.role === "assistant")?.info
    expect(stopped).toMatchObject({ role: "assistant", parentID: handoff.messageID, finish: "unknown" })
    expect(waiter.pollUnsafe()).toBeUndefined()
    expect(yield* prompts.unpause({ sessionID: child.id, source: { kind: "tui" } })).toMatchObject({ changed: true })
    const result = yield* awaitWithTimeout(Fiber.join(waiter), "the unpaused linked turn never answered its waiter", "20 seconds")
    expect(result.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Linked answer" }))
    expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)).toEqual(["openai", "anthropic", "anthropic"])
    const receipt = yield* linkedReceipt(child.id, handoff.messageID)
    expect(receipt?.state).toBe("settled")
    expect(receipt?.recovery).toBeUndefined()
  })),
)

// Paused after its resubmission was accepted and before its first request, a linked child keeps its receipt pending and
// its parent waiting: one unpause sends the input once on the receipt's route, whatever model the unpause names.
for (const unpause of ["a plain unpause", "an unpause naming another model"] as const) {
  it.instance(`a linked child paused before its first request sends it once after ${unpause}, and its waiter gets that answer`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const pauses = yield* SessionPause.Service
      const events = yield* EventV2Bridge.Service
      const parent = yield* sessions.create({ title: "Parent" })
      const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
      const originalID = MessageID.ascending()
      fixture.enqueue("openai", { refusal: "quota_exhausted" })
      fixture.enqueue("anthropic", "Linked answer")
      const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
        agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
      const handoff = yield* request(child.id, originalID, { model: target, operationID: `paused-before-first-request-${unpause}`, waiter })
      // The admission clears the park, and the woken run's next pass publishes busy before it reads the pause: a pause
      // taken there is the one that pass finds.
      let released = false
      let armed = true
      const cleared = Schema.decodeUnknownSync(SessionPause.Event.Updated.data)
      const status = Schema.decodeUnknownSync(SessionStatus.Event.Status.data)
      const off = yield* events.listen((event) => Effect.gen(function* () {
        if (!armed) return
        if (event.type === SessionPause.Event.Updated.type) {
          const update = cleared(event.data)
          if (update.sessionID === child.id && update.pause === null) released = true
          return
        }
        if (event.type !== SessionStatus.Event.Status.type || !released) return
        const update = status(event.data)
        if (update.sessionID !== child.id || update.status.type !== "busy") return
        armed = false
        yield* prompts.pause({ sessionID: child.id, source: { kind: "tui" } }).pipe(Effect.orDie)
      }))
      yield* Effect.addFinalizer(() => off)
      expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
      yield* pollWithTimeout(pauses.get(child.id).pipe(Effect.map((pause) =>
        pause?.source.kind === "tui" && pause.state === "paused" && pause.stoppedAt !== undefined ? pause : undefined)),
        "the child never stopped before its first request", "10 seconds")
      expect(armed).toBe(false)
      const posts = () => fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)
      expect(posts()).toEqual(["openai"])
      expect(yield* linkedReceipt(child.id, handoff.messageID)).toMatchObject({ state: "pending" })
      expect(waiter.pollUnsafe()).toBeUndefined()
      expect(yield* prompts.unpause({ sessionID: child.id, source: { kind: "tui" },
        ...(unpause === "an unpause naming another model" && { selection: { agent: "general", model: source } }) }))
        .toMatchObject({ changed: true })
      const result = yield* awaitWithTimeout(Fiber.join(waiter), "the unpaused linked input never answered its waiter", "20 seconds")
      expect(result.info).toMatchObject({ role: "assistant", parentID: handoff.messageID, providerID: target.providerID, finish: "stop" })
      expect(result.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Linked answer" }))
      expect(posts()).toEqual(["openai", "anthropic"])
      const receipt = yield* linkedReceipt(child.id, handoff.messageID)
      expect(receipt?.state).toBe("settled")
      expect(receipt?.recovery).toBeUndefined()
      expect(yield* pauses.get(child.id)).toBeUndefined()
      const linked = (yield* sessions.messages({ sessionID: child.id })).find(({ info }) => info.id === handoff.messageID)?.info
      expect(linked).toMatchObject({ role: "user", model: { providerID: target.providerID, modelID: target.modelID } })
    })),
  )
}

// A linked step that already answered in full is the turn's answer: a pause or /compact that came during it changes nothing.
for (const during of ["a pause of the child", "a /compact"] as const) {
  it.instance(`${during} while a linked step answers in full leaves that answer as the waiter's, once`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const pauses = yield* SessionPause.Service
      const compaction = yield* SessionCompaction.Service
      const parent = yield* sessions.create({ title: "Parent" })
      const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
      const originalID = MessageID.ascending()
      const arrived = yield* Latch.make()
      yield* Effect.addFinalizer(() => arrived.open)
      fixture.enqueue("openai", { refusal: "quota_exhausted" })
      fixture.enqueue("anthropic", { text: "Linked answer", wait: Effect.runPromise(arrived.await) }, "Summary of the linked turn", "Never asked for")
      const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
        agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
      const handoff = yield* request(child.id, originalID, { model: target, operationID: `answered-in-full-${during}`, waiter })
      expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
      yield* pollWithTimeout(Effect.sync(() => fixture.captured.find(({ wire }) => wire === "anthropic")), "the linked step never started", "10 seconds")
      if (during === "a /compact") yield* compaction.create({ sessionID: child.id, agent: "general", model: target, auto: false })
      else yield* prompts.pause({ sessionID: child.id, source: { kind: "tui" } })
      yield* arrived.open
      const result = yield* awaitWithTimeout(Fiber.join(waiter), "the linked turn never answered its waiter", "10 seconds")
      expect(result.info).toMatchObject({ role: "assistant", parentID: handoff.messageID, finish: "stop" })
      expect(result.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Linked answer" }))
      const receipt = yield* linkedReceipt(child.id, handoff.messageID)
      expect(receipt?.state).toBe("settled")
      expect(receipt?.recovery).toBeUndefined()
      if (during === "a /compact") yield* prompts.loop({ sessionID: child.id })
      else {
        const pause = yield* pauses.get(child.id)
        expect(pause?.state).toBe("paused")
        expect(pause?.recovery).toBeUndefined()
      }
      const posts = fixture.captured.filter(({ method }) => method === "POST")
      expect(posts.map((post) => `${post.wire}${isSummary(post) ? " summary" : ""}`))
        .toEqual(["openai", "anthropic", ...(during === "a /compact" ? ["anthropic summary"] : [])])
      const answers = (yield* sessions.messages({ sessionID: child.id })).flatMap(({ info }) =>
        info.role === "assistant" && !info.summary && info.finish === "stop" ? [info.parentID] : [])
      expect(answers).toEqual([handoff.messageID])
    })),
  )
}

// A command or a /compact stored while a linked turn's last step runs is run by the same engine once the parent has its answer,
// as an ordinary turn runs it after its own last step. Nobody waits for the /compact; the command's caller gets its own result.
const textsOf = (msg: SessionV1.WithParts) => msg.parts.flatMap((part) => part.type === "text" ? [part.text] : [])
const sendCommand = (sessionID: Session.Info["id"], messageID: MessageID) => Effect.flatMap(SessionPrompt.Service, (prompts) => prompts.prompt({
  sessionID, messageID, model: target, variant: target.variant, agent: "general", parts: [{ type: "subtask", agent: "general",
    description: "inspect", command: "inspect", prompt: "Look into the cache", model: { providerID: target.providerID, modelID: target.modelID } }] }))
const untilStored = (sessionID: Session.Info["id"], messageID: MessageID) => Effect.flatMap(Session.Service, (sessions) => pollWithTimeout(
  sessions.messages({ sessionID }).pipe(Effect.map((messages) =>
    messages.some(({ info, parts }) => info.id === messageID && parts.length > 0) ? true : undefined)), "the command was never stored", "10 seconds"))
const untilAtRest = (sessionID: Session.Info["id"], limit: "5 seconds" | "20 seconds" = "20 seconds") =>
  Effect.flatMap(SessionStatus.Service, (status) => pollWithTimeout(
    status.get(sessionID).pipe(Effect.map(({ type }) => type === "idle" ? true : undefined)), "the child never came to rest", limit))
for (const kind of ["a /compact", "a subtask command"] as const) {
  it.instance(`${kind} stored while a linked turn's last step runs, runs once after the caller got the linked answer`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const compaction = yield* SessionCompaction.Service
      const parent = yield* sessions.create({ title: "Parent" })
      const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
      const originalID = MessageID.ascending()
      const arrived = yield* Latch.make()
      yield* Effect.addFinalizer(() => arrived.open)
      fixture.enqueue("openai", { refusal: "quota_exhausted" })
      fixture.enqueue("anthropic", { text: "Linked answer", wait: Effect.runPromise(arrived.await) },
        ...(kind === "a /compact" ? ["Summary of the linked turn"] : ["What the subtask found", "Answer to the command"]))
      const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
        agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
      const handoff = yield* request(child.id, originalID, { model: target, operationID: `stored-in-the-last-step-${kind}`, waiter })
      expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
      yield* pollWithTimeout(Effect.sync(() => fixture.captured.find(({ wire }) => wire === "anthropic")), "the linked step never started", "10 seconds")
      const commandID = MessageID.ascending()
      const caller = kind === "a /compact"
        ? yield* compaction.create({ sessionID: child.id, agent: "general", model: target, auto: false }).pipe(Effect.as(undefined))
        : yield* sendCommand(child.id, commandID).pipe(Effect.forkChild)
      if (caller) yield* untilStored(child.id, commandID)
      yield* arrived.open
      const result = yield* awaitWithTimeout(Fiber.join(waiter), "the linked turn never answered its waiter", "10 seconds")
      expect(result.info).toMatchObject({ role: "assistant", parentID: handoff.messageID, finish: "stop" })
      expect(textsOf(result)).toEqual(["Linked answer"])
      if (caller) expect(textsOf(yield* awaitWithTimeout(Fiber.join(caller), "the command's caller was never answered", "20 seconds")))
        .toEqual(["Answer to the command"])
      yield* untilAtRest(child.id)
      expect(postsOf(fixture)).toEqual(["openai", "anthropic", ...(caller ? ["anthropic", "anthropic"] : ["anthropic summary"])])
      const messages = yield* sessions.messages({ sessionID: child.id })
      expect(messages.flatMap(({ info, parts }) => info.role === "assistant" && info.parentID === commandID
        ? parts.flatMap((part) => part.type === "tool" ? [[part.tool, part.state.status]] : []) : [])).toEqual(caller ? [["task", "completed"]] : [])
      const receipt = yield* linkedReceipt(child.id, handoff.messageID)
      expect(receipt?.state).toBe("settled")
      expect(receipt?.recovery).toBeUndefined()
    }), (config) => ({ ...config, subagent_depth: 2 })),
  )
}

// A Stop during the linked step leaves the input's outcome unknown, so nothing of this child runs any more. A mark a Stop left
// on a step that had already finished says the same without an error.
for (const stop of ["during the step", "marked on the finished step"] as const) {
  it.instance(`a /compact and a subtask command stored while a linked turn's last step runs do not run after a Stop ${stop}`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const pauses = yield* SessionPause.Service
      const compaction = yield* SessionCompaction.Service
      const parent = yield* sessions.create({ title: "Parent" })
      const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
      const originalID = MessageID.ascending()
      const arrived = yield* Latch.make()
      yield* Effect.addFinalizer(() => arrived.open)
      fixture.enqueue("openai", { refusal: "quota_exhausted" })
      fixture.enqueue("anthropic", { text: "Linked answer", wait: Effect.runPromise(arrived.await) }, "Never asked for", "Never asked for")
      // The run reads its config between the step's end and its last look at the history.
      let linkedID: MessageID | undefined
      const mark = Effect.gen(function* () {
        if (stop !== "marked on the finished step" || !linkedID) return
        const step = (yield* sessions.messages({ sessionID: child.id })).find(({ info }) => info.role === "assistant" && info.parentID === linkedID)?.info
        if (step?.role !== "assistant" || !step.finish || !step.time.completed || step.ended) return
        yield* sessions.updateMessage({ ...step, ended: "cancel" })
      }).pipe(Effect.orDie)
      const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
        agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.provideService(OnConfig, mark), Effect.forkChild)
      const handoff = yield* request(child.id, originalID, { model: target, operationID: `stored-before-a-stop-${stop}`, waiter })
      linkedID = handoff.messageID
      expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
      yield* pollWithTimeout(Effect.sync(() => fixture.captured.find(({ wire }) => wire === "anthropic")), "the linked step never started", "10 seconds")
      yield* compaction.create({ sessionID: child.id, agent: "general", model: target, auto: false })
      const commandID = MessageID.ascending()
      const caller = yield* sendCommand(child.id, commandID).pipe(Effect.forkChild)
      yield* untilStored(child.id, commandID)
      if (stop === "during the step") yield* prompts.cancel(child.id, { requester: "tui", endsTurn: true })
      yield* arrived.open
      const result = yield* awaitWithTimeout(Fiber.await(waiter), "the stopped caller never returned", "10 seconds")
      yield* awaitWithTimeout(Fiber.await(caller), "the command's caller never returned", "10 seconds")
      if (stop === "during the step") {
        const pause = yield* pollWithTimeout(pauses.get(child.id), "the stopped linked step left no pause", "10 seconds")
        expect(pause.recovery).toBe("outcome-unknown")
      } else expect(Exit.isSuccess(result) && result.value.info).toMatchObject({ role: "assistant", finish: "stop", ended: "cancel" })
      yield* untilAtRest(child.id)
      expect(postsOf(fixture)).toEqual(["openai", "anthropic"])
      expect(yield* repliesTo(child.id, commandID)).toEqual([])
    })),
  )
}

// A rejected tool ends the turn at its step, and a /compact stored meanwhile waits for the next run, in a linked turn as in an
// ordinary one.
for (const turn of ["an ordinary turn", "a linked turn"] as const) {
  it.instance(`a /compact stored before a tool of ${turn} is rejected waits for the next prompt, and runs once`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const permission = yield* Permission.Service
      const compaction = yield* SessionCompaction.Service
      const parent = yield* sessions.create({ title: "Parent" })
      const child = yield* sessions.create({ parentID: parent.id, title: "Child",
        permission: [{ permission: "glob", pattern: "*", action: "ask" }] })
      const originalID = MessageID.ascending()
      const linked = turn === "a linked turn"
      if (linked) fixture.enqueue("openai", { refusal: "quota_exhausted" })
      fixture.enqueue("anthropic", { tool: glob }, "Summary of the rejected turn", "Answer to the next question")
      const first = linked ? source : target
      const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: first, variant: first.variant,
        agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
      if (linked) {
        const handoff = yield* request(child.id, originalID, { model: target, operationID: "compact-before-a-rejection", waiter })
        expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
      }
      const asked = yield* pollWithTimeout(permission.list().pipe(Effect.map((items) => items.find((item) => item.sessionID === child.id))),
        "the tool never asked", "10 seconds")
      yield* compaction.create({ sessionID: child.id, agent: "general", model: target, auto: false })
      yield* permission.reply({ requestID: asked.id, reply: "reject" })
      const result = yield* awaitWithTimeout(Fiber.join(waiter), "the rejected turn never answered its caller", "10 seconds")
      expect(result.info).toMatchObject({ role: "assistant", finish: "tool-calls", ended: "reject" })
      yield* untilAtRest(child.id)
      const before = [...(linked ? ["openai"] : []), "anthropic"]
      expect(postsOf(fixture)).toEqual(before)
      const next = yield* awaitWithTimeout(prompts.prompt({ sessionID: child.id, model: target, variant: target.variant, agent: "general",
        parts: [{ type: "text", text: "Next question" }] }), "the next prompt was never answered", "10 seconds")
      expect(textsOf(next)).toEqual(["Answer to the next question"])
      expect(postsOf(fixture)).toEqual([...before, "anthropic summary", "anthropic"])
    })),
  )
}

// The next prompt brings back the work a cancelled compaction left, but a linked turn's work goes on on its own route. A
// person's ESC (endsTurn) ends the linked turn as it ends any other (b55280164c): the next prompt is answered on its own,
// after a summary on its own route, and the linked work does not come back.
for (const cancel of [{}, { requester: "tui", endsTurn: true }] as const) {
  const byPerson = "endsTurn" in cancel
  it.instance(`a linked turn whose compaction was cancelled${byPerson ? " by a person is over, and a person's next prompt is answered on its own" : " goes on on its route when a person's next prompt brings it back"}`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const parent = yield* sessions.create({ title: "Parent" })
      const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
      const originalID = MessageID.ascending()
      const held = yield* Latch.make()
      yield* Effect.addFinalizer(() => held.open)
      const question = "What did the person ask?"
      fixture.enqueue("openai", { refusal: "quota_exhausted" })
      fixture.enqueue("anthropic", { tool: { name: "glob", input: { pattern: "*.no-such-fixture" } }, inputTokens: 99_000 },
        { text: "Never stored", wait: Effect.runPromise(held.await) }, "Summary of the linked turn", "Linked answer")
      fixture.enqueue("openai", ...(byPerson ? ["Summary for the person"] : []), "Answer to the person")
      const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
        agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
      const handoff = yield* request(child.id, originalID, { model: target, operationID: "cancelled-compaction", waiter })
      expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
      yield* pollWithTimeout(Effect.sync(() => fixture.captured.find(isSummary)), "the linked turn never compacted", "10 seconds")
      yield* prompts.cancel(child.id, cancel)
      yield* awaitWithTimeout(Fiber.await(waiter), "the cancelled caller never returned", "10 seconds")
      const answer = yield* awaitWithTimeout(prompts.prompt({ sessionID: child.id, model: source, variant: source.variant, agent: "general",
        parts: [{ type: "text", text: question }] }), "the person's prompt was never answered", "20 seconds")
      expect(answer.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Answer to the person" }))
      const posts = fixture.captured.filter(({ method }) => method === "POST")
      if (byPerson) {
        expect(posts.map((post) => `${post.wire}${isSummary(post) ? " summary" : ""}`))
          .toEqual(["openai", "anthropic", "anthropic summary", "openai summary", "openai"])
        expect((yield* sessions.messages({ sessionID: child.id })).some(({ parts }) =>
          parts.some((part) => part.type === "text" && part.text === "Linked answer"))).toBe(false)
        return
      }
      const continuations = (yield* sessions.messages({ sessionID: child.id })).flatMap(({ info, parts }) =>
        info.role === "user" && parts.some((part) => part.type === "text" && part.metadata?.compaction_continue) ? [info.model.providerID] : [])
      expect(continuations.length).toBeGreaterThan(0)
      expect(continuations.every((providerID) => providerID === target.providerID)).toBe(true)
      expect(posts.map((post) => `${post.wire}${isSummary(post) ? " summary" : ""}`))
        .toEqual(["openai", "anthropic", "anthropic summary", "anthropic summary", "anthropic", "openai"])
      expect(posts.map(({ body }) => JSON.stringify(body).includes(question))).toEqual(posts.map((_, index) => index === posts.length - 1))
    }), autoCompact),
  )
}

// The run a person's prompt starts to bring a cancelled linked turn back stores that prompt again behind the turn's continuation. A
// second prompt can have joined that run by then: it is stored again too, and its caller waits for its own answer.
it.instance("a second prompt that joins the run bringing a linked turn back gets its own answer", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const parent = yield* sessions.create({ title: "Parent" })
    const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
    const originalID = MessageID.ascending()
    const held = yield* Latch.make()
    yield* Effect.addFinalizer(() => held.open)
    fixture.enqueue("openai", { refusal: "quota_exhausted" }, "Answer to both")
    fixture.enqueue("anthropic", { tool: glob, inputTokens: 99_000 }, { text: "Never stored", wait: Effect.runPromise(held.await) },
      "Summary of the linked turn", "Linked answer")
    const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
      agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
    const handoff = yield* request(child.id, originalID, { model: target, operationID: "joined-before-the-boundary", waiter })
    expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
    yield* pollWithTimeout(Effect.sync(() => fixture.captured.find(isSummary)), "the linked turn never compacted", "10 seconds")
    yield* prompts.cancel(child.id)
    yield* awaitWithTimeout(Fiber.await(waiter), "the cancelled caller never returned", "10 seconds")
    const [reached, go, joining] = yield* Effect.all([Deferred.make<void>(), Deferred.make<void>(), Deferred.make<void>()])
    yield* Effect.addFinalizer(() => Deferred.succeed(go, undefined))
    // The first config read of the linked run the first prompt starts: its history is read, the boundary not yet written.
    let next: "admission" | "run" | "passed" = "admission"
    const hold = Effect.suspend(() => {
      if (next !== "run") return Effect.void
      next = "passed"
      return Deferred.succeed(reached, undefined).pipe(Effect.andThen(Deferred.await(go)))
    })
    const ask = (text: string) => prompts.prompt({ sessionID: child.id, model: source, variant: source.variant, agent: "general",
      parts: [{ type: "text", text }] })
    const first = yield* ask("The first question").pipe(
      Effect.provideService(BeforeRun, Effect.sync(() => { if (next === "admission") next = "run" })),
      Effect.provideService(OnConfig, hold), Effect.forkChild)
    yield* awaitWithTimeout(Deferred.await(reached), "the first prompt's run never read its history", "10 seconds")
    const second = yield* ask("The second question").pipe(
      Effect.provideService(BeforeRun, Deferred.succeed(joining, undefined).pipe(Effect.asVoid)), Effect.forkChild)
    yield* awaitWithTimeout(Deferred.await(joining), "the second prompt never joined the run", "10 seconds")
    yield* Deferred.succeed(go, undefined)
    const answer = (fiber: Fiber.Fiber<SessionV1.WithParts, unknown>) => awaitWithTimeout(Fiber.join(fiber), "a caller never heard", "20 seconds").pipe(
      Effect.map(({ parts }) => parts.flatMap((part) => part.type === "text" ? [part.text] : [])))
    expect({ first: yield* answer(first), second: yield* answer(second) }).toEqual({ first: ["Answer to both"], second: ["Answer to both"] })
    expect(fixture.captured.filter(({ method }) => method === "POST").map((post) => `${post.wire}${isSummary(post) ? " summary" : ""}`))
      .toEqual(["openai", "anthropic", "anthropic summary", "anthropic summary", "anthropic", "openai"])
  }), autoCompact),
)

// The first ESC is a plain one, which leaves the linked turn for the person's prompt to bring back; a person's first ESC would
// end it. The second stops both, also as a person's ESC (endsTurn), which may leave only `ended: "cancel"` on the step it
// stopped and no error.
for (const cancel of [{}, { requester: "tui", endsTurn: true }] as const) {
  it.instance(`an ESC while a person's prompt brings a linked turn back stops both, and neither goes on${"endsTurn" in cancel ? " (a person's ESC)" : ""}`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const parent = yield* sessions.create({ title: "Parent" })
      const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
      const originalID = MessageID.ascending()
      const held = yield* Latch.make()
      const again = yield* Latch.make()
      yield* Effect.addFinalizer(() => Effect.all([held.open, again.open]))
      fixture.enqueue("openai", { refusal: "quota_exhausted" })
      fixture.enqueue("anthropic", { tool: glob, inputTokens: 99_000 }, { text: "Never stored", wait: Effect.runPromise(held.await) },
        { text: "Never stored either", wait: Effect.runPromise(again.await) }, "Linked answer")
      fixture.enqueue("openai", "Answer to the person")
      const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
        agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
      const handoff = yield* request(child.id, originalID, { model: target, operationID: "esc-after-bring-back", waiter })
      expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
      const summaries = () => fixture.captured.filter(isSummary)
      yield* pollWithTimeout(Effect.sync(() => summaries().length === 1 ? true : undefined), "the linked turn never compacted", "10 seconds")
      yield* prompts.cancel(child.id)
      yield* awaitWithTimeout(Fiber.await(waiter), "the cancelled caller never returned", "10 seconds")
      const asked = yield* prompts.prompt({ sessionID: child.id, model: source, variant: source.variant, agent: "general",
        parts: [{ type: "text", text: "What did the person ask?" }] }).pipe(Effect.forkChild)
      yield* pollWithTimeout(Effect.sync(() => summaries().length === 2 ? true : undefined), "the prompt never brought the linked turn back", "10 seconds")
      yield* prompts.cancel(child.id, cancel)
      const answer = yield* awaitWithTimeout(Fiber.join(asked), "the person's prompt never returned", "10 seconds")
      expect(answer.parts).not.toContainEqual(expect.objectContaining({ type: "text", text: "Answer to the person" }))
      expect(fixture.captured.filter(({ method }) => method === "POST").map((post) => `${post.wire}${isSummary(post) ? " summary" : ""}`))
        .toEqual(["openai", "anthropic", "anthropic summary", "anthropic summary"])
      expect((yield* sessions.messages({ sessionID: child.id })).some(({ parts }) =>
        parts.some((part) => part.type === "text" && ["Linked answer", "Answer to the person"].includes(part.text)))).toBe(false)
    }), autoCompact),
  )
}

// A Stop that comes while the linked run a person's prompt brings back still waits to be recorded stops that prompt too:
// the linked run begins already stopped and ends at once, and the prompt's own run never starts. A run that begins stopped
// takes its start's mark off, so a mark shared by both drives would be used up by the linked one.
it.instance("a Stop before the linked run a person's prompt brings back is recorded stops the prompt too", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const parent = yield* sessions.create({ title: "Parent" })
    const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
    const originalID = MessageID.ascending()
    const held = yield* Latch.make()
    yield* Effect.addFinalizer(() => held.open)
    fixture.enqueue("openai", { refusal: "quota_exhausted" })
    fixture.enqueue("anthropic", { tool: glob, inputTokens: 99_000 }, { text: "Never stored", wait: Effect.runPromise(held.await) },
      "Linked answer", "Linked answer again")
    fixture.enqueue("openai", "Answer to the person")
    const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
      agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
    const handoff = yield* request(child.id, originalID, { model: target, operationID: "stop-before-linked-run", waiter })
    expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
    yield* pollWithTimeout(Effect.sync(() => fixture.captured.filter(isSummary).length === 1 ? true : undefined),
      "the linked turn never compacted", "10 seconds")
    yield* prompts.cancel(child.id)
    yield* awaitWithTimeout(Fiber.await(waiter), "the cancelled caller never returned", "10 seconds")
    const before = postsOf(fixture)
    const stopped = (yield* sessions.messages({ sessionID: child.id })).findLast(({ info }) => info.role === "assistant")?.info.id
    // Only the prompt's first start, the linked drive, is held; a second one passes.
    const [reached, go] = yield* Effect.all([Deferred.make<void>(), Deferred.make<void>()])
    let first = true
    const hold = Effect.suspend(() => {
      if (!first) return Effect.void
      first = false
      return Deferred.succeed(reached, undefined).pipe(Effect.andThen(Deferred.await(go)))
    })
    const asked = yield* prompts.prompt({ sessionID: child.id, model: source, variant: source.variant, agent: "general",
      parts: [{ type: "text", text: "What did the person ask?" }] }).pipe(Effect.provideService(BeforeRun, hold), Effect.forkChild)
    yield* awaitWithTimeout(Deferred.await(reached), "the person's prompt never reached the linked run", "10 seconds")
    yield* prompts.cancel(child.id)
    yield* Deferred.succeed(go, undefined)
    const answer = yield* awaitWithTimeout(Fiber.join(asked), "the person's prompt never returned", "10 seconds")
    // A run started after the Stop would take up the linked turn first and give the caller that turn's answer.
    expect(postsOf(fixture)).toEqual(before)
    expect(answer.info.id).toBe(stopped!)
    expect((yield* sessions.messages({ sessionID: child.id })).some(({ parts }) =>
      parts.some((part) => part.type === "text" && ["Linked answer", "Linked answer again", "Answer to the person"].includes(part.text))))
      .toBe(false)
  }), autoCompact),
)

// A note asked for no turn: stored behind a linked turn, it is read by nothing and answered by nothing. A row from before
// the noReply mark could be either, so only the mark says so.
it.instance("a note stored behind a linked turn starts no turn when that turn ends", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const parent = yield* sessions.create({ title: "Parent" })
    const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
    const originalID = MessageID.ascending()
    const arrived = yield* Latch.make()
    yield* Effect.addFinalizer(() => arrived.open)
    fixture.enqueue("openai", { refusal: "quota_exhausted" }, "Never sent: a note asks for no turn")
    fixture.enqueue("anthropic", { tool: { name: "glob", input: { pattern: "*.no-such-fixture" } }, wait: Effect.runPromise(arrived.await) },
      "Linked answer", "Never sent: a note asks for no turn")
    const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
      agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
    const handoff = yield* request(child.id, originalID, { model: target, operationID: "note-behind-linked", waiter })
    expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
    yield* pollWithTimeout(Effect.sync(() => fixture.captured.find(({ wire }) => wire === "anthropic")), "the linked step never started", "10 seconds")
    const note = MessageID.ascending()
    yield* prompts.prompt({ sessionID: child.id, messageID: note, model: source, variant: source.variant, agent: "general", noReply: true,
      parts: [{ type: "text", text: "A note queued behind the linked turn" }] })
    yield* arrived.open
    const linked = yield* awaitWithTimeout(Fiber.join(waiter), "the linked turn never ended", "10 seconds")
    expect(linked.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Linked answer" }))
    // The runner starts a run that goes again before it answers the caller, so the child is idle only once that run ended.
    const status = yield* SessionStatus.Service
    yield* pollWithTimeout(status.get(child.id).pipe(Effect.map((current) => current.type === "idle" ? true : undefined)),
      "the child's run never ended", "10 seconds")
    expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)).toEqual(["openai", "anthropic", "anthropic"])
    expect((yield* sessions.messages({ sessionID: child.id })).some(({ info }) => info.role === "assistant" && info.parentID === note)).toBe(false)
  })),
)

it.instance("a compaction request continues its linked turn although a prompt was stored after it", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const pauses = yield* SessionPause.Service
    const compaction = yield* SessionCompaction.Service
    const parent = yield* sessions.create({ title: "Parent" })
    const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
    const originalID = MessageID.ascending()
    fixture.enqueue("openai", { refusal: "quota_exhausted" }, "Answer to the later prompt")
    fixture.enqueue("anthropic", { tool: { name: "glob", input: { pattern: "*.no-such-fixture" } } }, { refusal: "quota_exhausted" },
      "Summary of the linked turn", "Answer to the linked turn")
    const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
      agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
    const handoff = yield* request(child.id, originalID, { model: target, operationID: "lookup-start", waiter })
    expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
    const park = yield* pollWithTimeout(pauses.get(child.id).pipe(Effect.map((pause) =>
      pause?.waiter && pause.error?.retryMessageID === handoff.messageID ? pause : undefined)), "the later step never parked", "10 seconds")
    // The linked turn asked to compact, then a prompt on the session's own route was stored behind that request.
    yield* compaction.create({ sessionID: child.id, agent: "general", model: { providerID: target.providerID, modelID: target.modelID },
      auto: true, continuationMessageID: handoff.messageID })
    yield* prompts.prompt({ sessionID: child.id, model: source, variant: source.variant, agent: "general",
      parts: [{ type: "text", text: "A later prompt" }] })
    expect(yield* prompts.unpause({ sessionID: child.id, expectedPauseAt: park.at, expectedPauseSource: park.source })).toMatchObject({ changed: true })
    const result = yield* awaitWithTimeout(Fiber.join(waiter), "the linked turn never finished", "15 seconds")
    expect(result.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Answer to the linked turn" }))
    const posts = () => fixture.captured.filter(({ method }) => method === "POST")
    yield* pollWithTimeout(Effect.sync(() => posts().length >= 6 ? true : undefined), "the later prompt was never answered", "10 seconds")
    expect(posts().map((post) => `${post.wire}${isSummary(post) ? " summary" : ""}`))
      .toEqual(["openai", "anthropic", "anthropic", "anthropic summary", "anthropic", "openai"])
  }), autoCompact),
)

it.instance("an ordinary turn goes on after a failed compaction although a killed engine left a step unfinished", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const session = yield* sessions.create({ title: "Ordinary" })
    const ask = (text: string) => prompts.prompt({ sessionID: session.id, model: target, variant: target.variant, agent: "general", parts: [{ type: "text", text }] })
    fixture.enqueue("anthropic", "First answer")
    const first = yield* ask("First")
    if (first.info.role !== "assistant") return yield* Effect.die(new Error("no first answer"))
    // The first turn filled the context, and the engine died during the second one's first step.
    yield* sessions.updateMessage({ ...first.info, tokens: { ...first.info.tokens, input: 99_000, total: 99_002 } })
    const cut = yield* prompts.prompt({ sessionID: session.id, noReply: true, model: target, variant: target.variant, agent: "general",
      parts: [{ type: "text", text: "Second" }] })
    yield* sessions.updateMessage({ ...first.info, id: MessageID.ascending(), parentID: cut.info.id, finish: undefined, time: { created: Date.now() },
      tokens: { ...first.info.tokens, input: 0, output: 0, total: 0 } })
    fixture.enqueue("anthropic", ...Array.from({ length: 3 }, () => ({ claudeFailure: "too-large" as const })), "Third answer")
    const third = yield* awaitWithTimeout(ask("Third"), "the third prompt was never answered", "15 seconds")
    expect(third.info).toMatchObject({ role: "assistant", error: undefined })
    expect(third.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Third answer" }))
    // The failed summary keeps its own error; the prompt the killed engine left must not be told it was too large.
    expect((yield* sessions.messages({ sessionID: session.id })).filter(({ info }) =>
      info.role === "assistant" && !info.summary && info.error !== undefined)).toEqual([])
    expect(fixture.captured.filter(({ method }) => method === "POST").map(isSummary)).toEqual([false, true, true, true, false])
  }), autoCompact),
)

it.instance("a user's pause that took a refusal's evidence holds an automated prompt on another route", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const prompts = yield* SessionPrompt.Service
    const pauses = yield* SessionPause.Service
    const { child, parked } = yield* refusedUnsettled(fixture, "user-pause-held", (childID) =>
      prompts.pause({ sessionID: childID, source: { kind: "tui" } }).pipe(Effect.asVoid))
    expect(parked.source).toMatchObject({ kind: "tui" })
    const automated = MessageID.ascending()
    const admitted = yield* Deferred.make<void, SessionPrompt.AdmissionError>()
    yield* prompts.prompt({ sessionID: child.id, messageID: automated, model: source, variant: source.variant, agent: "general",
      parts: [{ type: "text", text: "An automated prompt on another route" }] }, admitted).pipe(Effect.forkChild)
    yield* awaitWithTimeout(Deferred.await(admitted), "the automated prompt was not admitted", "10 seconds")
    const held = yield* pollWithTimeout(pauses.get(child.id).pipe(Effect.map((pause) =>
      pause?.held?.some(({ messageID }) => messageID === automated) ? pause : undefined)),
      "the user's pause did not hold the automated prompt", "10 seconds")
    expect(held.source).toMatchObject({ kind: "tui" })
    expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)).toEqual(["openai", "anthropic"])
  })),
)

it.instance("a later-step park never shows its linked receipt still claimed", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const events = yield* EventV2Bridge.Service
    const parent = yield* sessions.create({ title: "Parent" })
    const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
    const originalID = MessageID.ascending()
    fixture.enqueue("openai", { refusal: "quota_exhausted" })
    fixture.enqueue("anthropic", { tool: { name: "glob", input: { pattern: "*.no-such-fixture" } } }, { refusal: "quota_exhausted" }, "Answer after the later step")
    const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
      agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
    const handoff = yield* request(child.id, originalID, { model: target, operationID: "later-step-atomic", waiter })
    // Every metadata write publishes the session as written, so a park committed before its settle shows up here.
    const stranded: string[] = []
    const off = yield* events.listen((event) => Effect.sync(() => {
      if (event.type !== SessionV1.Event.Updated.type) return
      const info = (event.data as { readonly info?: Session.Info }).info
      if (info?.id !== child.id) return
      const pause = SessionPause.read(info.metadata)
      const receipt = ParkedChildResubmission.receipts(info)?.find(({ messageID }) => messageID === handoff.messageID)
      if (pause?.error?.retryMessageID === handoff.messageID && receipt?.state === "claimed") stranded.push(JSON.stringify(pause.source))
    }))
    expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
    const pauses = yield* SessionPause.Service
    yield* pollWithTimeout(pauses.get(child.id).pipe(Effect.map((pause) => pause?.waiter && pause.error?.retryMessageID === handoff.messageID ? pause : undefined)),
      "the later step never parked", "10 seconds")
    yield* off
    expect(stranded).toEqual([])
    expect(ParkedChildResubmission.receipts(yield* sessions.get(child.id))?.find(({ messageID }) => messageID === handoff.messageID)?.state).toBe("settled")
    expect(yield* prompts.unpause({ sessionID: child.id })).toMatchObject({ changed: true })
    const result = yield* awaitWithTimeout(Fiber.join(waiter), "the unpaused linked turn never finished", "10 seconds")
    expect(result.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Answer after the later step" }))
  })),
)

for (const input of ["a waiting prompt", "a prompt that unpauses", "the TUI's current model"] as const) {
  it.instance(`a linked turn parked on a later step finishes on its chosen route first, with ${input}`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const pauses = yield* SessionPause.Service
      const parent = yield* sessions.create({ title: "Parent" })
      const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
      const originalID = MessageID.ascending()
      fixture.enqueue("openai", { refusal: "quota_exhausted" }, "Answer to the prompt")
      fixture.enqueue("anthropic", { tool: { name: "glob", input: { pattern: "*.no-such-fixture" } } }, { refusal: "quota_exhausted" }, "Linked answer")
      const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
        agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
      const handoff = yield* request(child.id, originalID, { model: target, operationID: `later-step-${input}`, waiter })
      expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
      const park = yield* pollWithTimeout(pauses.get(child.id).pipe(Effect.map((pause) =>
        pause?.waiter && pause.error?.retryMessageID === handoff.messageID ? pause : undefined)), "the later step never parked", "10 seconds")
      const send = (unpause: boolean) => prompts.prompt({ sessionID: child.id, model: source, variant: source.variant, agent: "general", unpause,
        parts: [{ type: "text", text: "A later prompt" }] })
      // A long child's history takes seconds to read: admitting a prompt must not do that under the write lock.
      const { db } = yield* Database.Service
      const read = MessageV2.filterCompactedEffect
      let lockedReads = 0
      const reads = spyOn(MessageV2, "filterCompactedEffect").mockImplementation((sessionID) => Effect.gen(function* () {
        if (Option.isSome(yield* Effect.serviceOption(db.$client.transactionService))) lockedReads++
        return yield* read(sessionID)
      }))
      yield* Effect.addFinalizer(() => Effect.sync(() => reads.mockRestore()))
      const asked = input === "a prompt that unpauses" ? yield* send(true).pipe(Effect.forkChild) : undefined
      if (input === "a waiting prompt") {
        yield* send(false)
        expect((yield* pauses.get(child.id))?.held).toHaveLength(1)
      }
      if (!asked) expect(yield* prompts.unpause({ sessionID: child.id, expectedPauseAt: park.at, expectedPauseSource: park.source, source: { kind: "tui" },
        selection: { agent: "general", model: { providerID: source.providerID, modelID: source.modelID, variant: source.variant } } })).toMatchObject({ changed: true })
      const result = yield* awaitWithTimeout(Fiber.join(waiter), "the linked turn never finished", "10 seconds")
      expect(result.info).toMatchObject({ role: "assistant", parentID: handoff.messageID, providerID: target.providerID })
      expect(result.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Linked answer" }))
      if (asked) expect((yield* awaitWithTimeout(Fiber.join(asked), "the prompt got no answer", "10 seconds")).parts)
        .toContainEqual(expect.objectContaining({ type: "text", text: "Answer to the prompt" }))
      if (input !== "the TUI's current model") yield* pollWithTimeout(sessions.messages({ sessionID: child.id }).pipe(Effect.map((messages) =>
        messages.find(({ parts }) => parts.some((part) => part.type === "text" && part.text === "Answer to the prompt")))), "the prompt was never answered", "10 seconds")
      expect(reads.mock.calls.length).toBeGreaterThan(0)
      expect(lockedReads).toBe(0)
      expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire))
        .toEqual(["openai", "anthropic", "anthropic", "anthropic", ...(input === "the TUI's current model" ? [] : ["openai" as const])])
    })),
  )
}

it.instance("a linked turn refused on a later step parks as usual and carries on when unpaused", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const pauses = yield* SessionPause.Service
    const parent = yield* sessions.create({ title: "Parent" })
    const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
    const originalID = MessageID.ascending()
    fixture.enqueue("openai", { refusal: "quota_exhausted" })
    fixture.enqueue("anthropic", { tool: { name: "glob", input: { pattern: "*.no-such-fixture" } } }, { refusal: "quota_exhausted" },
      "Answer after the later step")
    const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
      agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
    const handoff = yield* request(child.id, originalID, { model: target, operationID: "later-step", waiter })
    expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
    const pause = yield* pollWithTimeout(pauses.get(child.id).pipe(Effect.map((pause) =>
      pause?.waiter && pause.error?.retryMessageID === handoff.messageID ? pause : undefined)),
      "the later step never parked", "10 seconds")
    expect(pause.source).toEqual({ kind: "api", client: SessionPause.REFUSAL_CODE })
    expect(pause.recovery).toBeUndefined()
    const receipt = ParkedChildResubmission.receipts(yield* sessions.get(child.id))?.find(({ messageID }) => messageID === handoff.messageID)
    expect(receipt?.state).toBe("settled")
    expect(receipt?.recovery).toBeUndefined()

    expect(yield* prompts.unpause({ sessionID: child.id })).toMatchObject({ changed: true })
    const result = yield* awaitWithTimeout(Fiber.join(waiter), "the unpaused linked turn never finished", "10 seconds")
    expect(result.info).toMatchObject({ role: "assistant", parentID: handoff.messageID, providerID: target.providerID })
    expect(result.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Answer after the later step" }))
    expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire))
      .toEqual(["openai", "anthropic", "anthropic", "anthropic"])
  })),
)

// Admission stamps a linked input after the newest row of its history, and so is every row the engine stores since, and every
// prompt or note Vibeterm writes straight into the database. In a history an hour ahead of this machine's clock, after the clock
// stepped back or the child moved from a machine running ahead, a row dated by the clock would sort before the linked input.
const HOUR = 60 * 60 * 1000
const clocks = ["this machine's clock", "a history an hour ahead"] as const
const restamp = Effect.fnUntraced(function* (messageID: MessageID, created: number) {
  const { db } = yield* Database.Service
  yield* db.update(MessageTable).set({ time_created: created, data: sql`json_set(${MessageTable.data}, '$.time.created', ${created})` })
    .where(eq(MessageTable.id, messageID)).run()
  MessageV2.forgetInfo(messageID)
})
// What a clock set back leaves: the history so far is dated `by` ahead of it. A step that still runs keeps its time, since the
// engine writes it back when the step ends.
const shiftHistory = Effect.fnUntraced(function* (sessionID: Session.Info["id"], by: number, earlier: ReadonlySet<string> = new Set()) {
  const sessions = yield* Session.Service
  for (const { info } of yield* sessions.messages({ sessionID }))
    if (info.role === "user" || info.time.completed !== undefined)
      yield* restamp(info.id, info.time.created + by - (earlier.has(info.id) ? 5 * 60_000 : 0))
})

// Prompts queued behind a linked turn, stored by the engine or, in a history an hour ahead, dated by the clock: those sort before
// the linked input. Nothing known writes such a prompt; a program that does not go by the newest row could.
const queuedClocks = [...clocks, "queued prompts written straight into a history an hour ahead"] as const
const writtenStraight = Effect.fnUntraced(function* (clock: (typeof queuedClocks)[number], sessionID: Session.Info["id"], queued: readonly MessageID[]) {
  if (clock !== "queued prompts written straight into a history an hour ahead") return
  for (const messageID of queued) {
    yield* untilStored(sessionID, messageID)
    yield* restamp(messageID, Date.now())
  }
})

for (const clock of clocks) {
  it.instance(`a linked turn refused without proof after a finished step parks as usual, with ${clock}`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const pauses = yield* SessionPause.Service
      const parent = yield* sessions.create({ title: "Parent" })
      const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
      const originalID = MessageID.ascending()
      fixture.enqueue("openai", { refusal: "quota_exhausted" })
      const first = yield* Latch.make()
      yield* Effect.addFinalizer(() => first.open)
      fixture.enqueue("anthropic", { tool: glob, wait: Effect.runPromise(first.await) },
        { refusal: "quota_exhausted", claudeFailure: "missing-proof" }, "Answer after the later step")
      const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
        agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
      const handoff = yield* request(child.id, originalID, { model: target, operationID: `unproven-later-${clock}`, waiter })
      expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
      yield* pollWithTimeout(Effect.sync(() => fixture.captured.find(({ wire }) => wire === "anthropic")), "the linked step never started", "10 seconds")
      yield* shiftHistory(child.id, clock === "a history an hour ahead" ? HOUR : 0)
      yield* first.open
      const pause = yield* pollWithTimeout(pauses.get(child.id).pipe(Effect.map((pause) =>
        pause && pause.source.kind === "api" && (pause.source.client === SessionPause.REFUSAL_CODE || ParkedChildRecovery.isRecovery(pause))
          ? pause : undefined)), "the later step never parked", "10 seconds")
      // The finished step is stored since the linked input, so the refusal of the next one is an ordinary park.
      expect(pause.source).toEqual({ kind: "api", client: SessionPause.REFUSAL_CODE })
      expect(pause.recovery).toBeUndefined()
      expect(ParkedChildResubmission.receipts(yield* sessions.get(child.id))?.find(({ messageID }) => messageID === handoff.messageID))
        .toMatchObject({ state: "settled" })
      expect(ParkedChildResubmission.receipts(yield* sessions.get(child.id))?.find(({ messageID }) => messageID === handoff.messageID)?.recovery)
        .toBeUndefined()
      if (clock === "this machine's clock") {
        expect(yield* prompts.unpause({ sessionID: child.id })).toMatchObject({ changed: true })
        const result = yield* awaitWithTimeout(Fiber.join(waiter), "the unpaused linked turn never finished", "10 seconds")
        expect(result.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Answer after the later step" }))
        return
      }
      yield* prompts.cancel(child.id)
      yield* awaitWithTimeout(Fiber.await(waiter), "the cancelled caller never returned", "10 seconds")
    })),
  )
}

for (const clock of queuedClocks) {
  it.instance(`prompts queued behind a linked first step refused without proof are each answered once, an earlier one never, with ${clock}`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const parent = yield* sessions.create({ title: "Parent" })
      const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
      const boundary = yield* Latch.make()
      yield* Effect.addFinalizer(() => boundary.open)
      fixture.enqueue("openai", "An earlier answer", { refusal: "quota_exhausted" })
      fixture.enqueue("anthropic", { wait: Effect.runPromise(boundary.await), refusal: "quota_exhausted", claudeFailure: "missing-proof" })
      const earlierID = MessageID.ascending()
      const earlier = yield* prompts.prompt({ sessionID: child.id, messageID: earlierID, model: source, variant: source.variant,
        agent: "general", parts: [{ type: "text", text: "An earlier request" }] })
      const originalID = MessageID.ascending()
      const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
        agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
      const handoff = yield* request(child.id, originalID, { model: target, operationID: `queued-behind-unproven-${clock}`, waiter })
      expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
      yield* pollWithTimeout(Effect.sync(() => fixture.captured.find(({ wire }) => wire === "anthropic")),
        "the provider did not receive the claimed input", "10 seconds")
      // The earlier prompt and its answer, a few minutes before the linked input, are inside the lookups' margin.
      yield* shiftHistory(child.id, clock === clocks[0] ? 0 : HOUR, new Set([earlierID, earlier.info.id]))
      const queued = [MessageID.ascending(), MessageID.ascending()]
      const callers: Fiber.Fiber<SessionV1.WithParts, unknown>[] = []
      for (const [index, messageID] of queued.entries())
        callers.push(yield* prompts.prompt({ sessionID: child.id, messageID, model: source, variant: source.variant, agent: "general",
          parts: [{ type: "text", text: `Prompt ${index + 1} queued behind the linked turn` }] }).pipe(Effect.forkChild))
      yield* writtenStraight(clock, child.id, queued)
      yield* boundary.open
      yield* expectRelaunchReply(waiter, child.id, handoff.messageID)
      const reason = (yield* (yield* SessionPause.Service).get(child.id))?.reason
      for (const caller of callers) {
        const answer = yield* awaitWithTimeout(Fiber.join(caller), "a queued prompt's caller was never answered", "10 seconds")
        expect(answer.info).toMatchObject({ role: "assistant", finish: "error", error: { name: "UnknownError", data: { message: reason } } })
      }
      yield* expectStranded(child.id, queued)
      const replies = (yield* sessions.messages({ sessionID: child.id })).filter(({ info }) => info.role === "assistant" && info.parentID === earlierID)
      expect(replies.map(({ info }) => info.role === "assistant" && [info.finish, info.error])).toEqual([["stop", undefined]])
      expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)).toEqual(["openai", "openai", "anthropic"])
    })),
  )
}

// A crashed owner's claimed receipt: the recovery reads the history, then writes the final pause under the lock.
const crashedClaimed = Effect.fnUntraced(function* (fixture: ReturnType<typeof createProviderFixture>, operationID: string) {
  const sessions = yield* Session.Service
  const { child, handoff } = yield* lostBeforeDispatch(fixture, operationID)
  const session = yield* sessions.get(child.id)
  const crashed = { owner: "crashed-owner", pid: Bun.spawnSync(["true"]).pid, host: "previous-boot", machineId, startedAt: Date.now() - 60_000 }
  yield* ParkedChildResubmission.write(sessions, session, (ParkedChildResubmission.receipts(session) ?? []).map((entry) =>
    entry.messageID === handoff.messageID ? { ...entry, state: "claimed" as const, waiterOwner: crashed } : entry))
  return { child, handoff }
})

it.instance("a prompt stored between a recovery's read and its write is answered once, from the history it reads again", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const pauses = yield* SessionPause.Service
    const { child } = yield* crashedClaimed(fixture, "stored-between-read-and-write")
    const between = MessageID.ascending()
    let reads = 0
    const messages = sessions.messages
    const probe = spyOn(sessions, "messages").mockImplementation(((input: Parameters<typeof messages>[0]) =>
      messages(input).pipe(Effect.tap(() => input.sessionID !== child.id || input.limit !== undefined || reads++ > 0 ? Effect.void
        : Effect.gen(function* () {
          yield* sessions.createMessage({ id: between, sessionID: child.id, role: "user", agent: "general", model: source, time: { created: Date.now() } })
          yield* sessions.updatePart({ id: PartID.ascending(), sessionID: child.id, messageID: between, type: "text",
            text: "A prompt stored while the recovery read" })
        }).pipe(Effect.orDie)))) as typeof messages)
    yield* Effect.addFinalizer(() => Effect.sync(() => probe.mockRestore()))
    expect(yield* prompts.recoverParkedChildren()).toBe(1)
    probe.mockRestore()
    // The first read missed the prompt; the write saw the history change and read it again.
    expect(reads).toBeGreaterThan(1)
    expect(yield* pauses.get(child.id)).toMatchObject({ recovery: "outcome-unknown" })
    yield* expectStranded(child.id, [between])
  })),
)

// A long child's history takes a while to read, and every session of the machine waits for the write lock meanwhile.
for (const [between, outcome, reads] of [
  ["nothing", "accepted", ["before the lock"]],
  ["a prompt", "competing-input", ["before the lock", "before the lock"]],
  ["a new title every time", "accepted", ["before the lock", "before the lock", "under the lock"]],
] as const) {
  it.instance(`an admission reads the child's history before it takes the write lock, with ${between} stored in between`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const { db } = yield* Database.Service
      const parent = yield* sessions.create({ title: "Parent" })
      const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
      const originalID = MessageID.ascending()
      fixture.enqueue("openai", { refusal: "quota_exhausted" })
      fixture.enqueue("anthropic", "Linked answer")
      const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
        agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
      const parked = yield* request(child.id, originalID, { model: target, operationID: "read-before-lock", waiter })
      const stored = MessageID.ascending()
      const handoff = { ...parked, messageID: MessageID.ascending() }
      const seen: string[] = []
      const messages = sessions.messages
      const probe = spyOn(sessions, "messages").mockImplementation(((input: Parameters<typeof messages>[0]) => Effect.gen(function* () {
        const history = yield* messages(input)
        if (input.sessionID !== child.id || input.limit !== undefined) return history
        const locked = Option.isSome(yield* Effect.serviceOption(db.$client.transactionService))
        seen.push(locked ? "under the lock" : "before the lock")
        if (locked) return history
        if (between === "a prompt" && seen.length === 1)
          yield* sessions.createMessage({ id: stored, sessionID: child.id, role: "user", agent: "general", model: source, time: { created: Date.now() } })
        if (between === "a new title every time") yield* sessions.setTitle({ sessionID: child.id, title: `Child ${seen.length}` })
        return history
      }).pipe(Effect.orDie)) as typeof messages)
      yield* Effect.addFinalizer(() => Effect.sync(() => probe.mockRestore()))
      const result = yield* prompts.resubmitParkedChild(handoff)
      const during = [...seen]
      probe.mockRestore()
      expect(result.kind === "accepted" ? result.kind : result.code).toBe(outcome)
      expect(during).toEqual([...reads])
      if (outcome !== "accepted") return yield* prompts.cancel(child.id)
      const answer = yield* awaitWithTimeout(Fiber.join(waiter), "the linked turn never answered its waiter", "20 seconds")
      expect(answer.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Linked answer" }))
      expect(postsOf(fixture)).toEqual(["openai", "anthropic"])
    })),
  )
}

for (const clock of clocks) {
  it.instance(`an approved action's result that arrives under a final recovery pause is kept and answered at once, with ${clock}`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const prompts = yield* SessionPrompt.Service
      const pauses = yield* SessionPause.Service
      const { child } = yield* crashedClaimed(fixture, `approved-under-final-${clock}`)
      expect(yield* prompts.recoverParkedChildren()).toBe(1)
      expect(ParkedChildRecovery.isFinal(yield* pauses.get(child.id))).toBe(true)
      yield* shiftHistory(child.id, clock === "a history an hour ahead" ? HOUR : 0)
      const receipt = { sessionID: child.id, actionID: "qac_FinalPause01", messageID: MessageID.ascending(),
        outcome: { kind: "exited" as const, exitCode: 0, output: "done" } }
      const stored = yield* prompts.settleApprovedAction(receipt)
      expect(stored).toMatchObject({ kind: "stored", messageID: receipt.messageID })
      expect(yield* prompts.settleApprovedAction(receipt)).toEqual(stored)
      yield* expectStranded(child.id, [receipt.messageID])
      expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)).toEqual(["openai"])
    })),
  )
}

const takeOver = Effect.fnUntraced(function* (sessionID: Session.Info["id"]) {
  const { db } = yield* Database.Service
  const home = { sessionId: sessionID, jobId: "takeover-fixture", machineId, machine: "mini", sourceMachineId: "previous-home",
    source: "previous", at: Date.now(), epoch: 1 }
  yield* db.update(SessionTable).set({
    metadata: sql`json_set(${SessionTable.metadata}, '$.vibeterm.transferHome', json(${JSON.stringify(home)}))`,
  }).where(eq(SessionTable.id, sessionID)).run()
})

// The caller of a child that may already have run gets the relaunch text once, as an error nothing retries by itself.
const expectRelaunchReply = Effect.fnUntraced(function* (waiter: Fiber.Fiber<SessionV1.WithParts, unknown>, sessionID: Session.Info["id"], linkedID: MessageID,
  recovery: SessionPause.Info["recovery"] = "outcome-unknown") {
  const sessions = yield* Session.Service
  const pauses = yield* SessionPause.Service
  const reply = yield* awaitWithTimeout(Fiber.join(waiter), "the caller still waits on a pause nothing can lift", "10 seconds")
  const pause = yield* pauses.get(sessionID)
  expect(pause).toMatchObject({ recovery, reason: expect.stringContaining("Relaunch the subagent.") })
  expect(reply.info).toMatchObject({ role: "assistant", parentID: linkedID, finish: "error" })
  expect(reply.info.role === "assistant" && reply.info.error).toEqual({ name: "UnknownError", data: { message: pause?.reason ?? "" } })
  expect((yield* sessions.messages({ sessionID })).filter(({ info }) => info.role === "assistant" && info.parentID === linkedID)).toHaveLength(1)
})

// A prompt a relaunch pause leaves with nothing to run it is answered once, with that pause's reason; a note never is.
const expectStranded = Effect.fnUntraced(function* (sessionID: Session.Info["id"], prompts: readonly MessageID[], notes: readonly MessageID[] = []) {
  const sessions = yield* Session.Service
  const pauses = yield* SessionPause.Service
  const pause = yield* pauses.get(sessionID)
  expect(ParkedChildRecovery.isFinal(pause)).toBe(true)
  expect(pause?.held).toBeUndefined()
  const messages = yield* sessions.messages({ sessionID })
  for (const id of prompts) {
    const replies = messages.filter(({ info }) => info.role === "assistant" && info.parentID === id)
    expect(replies).toHaveLength(1)
    expect(replies[0]?.info).toMatchObject({ finish: "error", error: { name: "UnknownError", data: { message: pause?.reason } } })
    expect(messages.findIndex(({ info }) => info.id === replies[0]?.info.id)).toBeGreaterThan(messages.findIndex(({ info }) => info.id === id))
  }
  for (const id of notes) {
    expect(messages.some(({ info }) => info.id === id)).toBe(true)
    expect(messages.some(({ info }) => info.role === "assistant" && info.parentID === id)).toBe(false)
  }
})

for (const held of ["no pause", "a user pause", "an inherited pause"] as const) {
  it.instance(`a linked first step refused without proof it never ran is outcome unknown and ends its caller, with ${held}`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const pauses = yield* SessionPause.Service
      const parent = yield* sessions.create({ title: "Parent" })
      const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
      const originalID = MessageID.ascending()
      const boundary = yield* Latch.make()
      yield* Effect.addFinalizer(() => boundary.open)
      fixture.enqueue("openai", { refusal: "quota_exhausted" }, "Never sent again on the original route")
      fixture.enqueue("anthropic", { wait: Effect.runPromise(boundary.await), refusal: "quota_exhausted", claudeFailure: "missing-proof" },
        "Never sent again on the chosen route")
      const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
        agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
      const handoff = yield* request(child.id, originalID, { model: target, operationID: `no-proof-${held}`, waiter })
      expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
      yield* pollWithTimeout(Effect.sync(() => fixture.captured.find(({ wire }) => wire === "anthropic")),
        "the provider did not receive the claimed input", "10 seconds")
      const queued = MessageID.ascending()
      if (held === "a user pause") {
        yield* prompts.pause({ sessionID: child.id, source: { kind: "tui" } })
        yield* prompts.prompt({ sessionID: child.id, messageID: queued, model: source, variant: source.variant, agent: "general",
          parts: [{ type: "text", text: "A prompt held by the user's pause" }] })
        expect((yield* pauses.get(child.id))?.held?.map(({ messageID }) => messageID)).toEqual([queued])
      }
      if (held === "an inherited pause") {
        yield* prompts.pause({ sessionID: parent.id, source: { kind: "tui" } })
        expect(yield* pauses.get(child.id)).toMatchObject({ root: parent.id })
      }
      yield* boundary.open
      const pause = yield* pollWithTimeout(pauses.get(child.id).pipe(Effect.map((pause) =>
        pause?.state === "paused" && pause.stoppedAt !== undefined ? pause : undefined)), "the refused step never stopped", "10 seconds")
      expect(pause).toMatchObject({ source: { kind: "api", client: "parked-child-recovery" }, recovery: "outcome-unknown" })
      yield* expectStranded(child.id, held === "a user pause" ? [queued] : [])
      expect(pause.error).toBeUndefined()
      expect(ParkedChildResubmission.receipts(yield* sessions.get(child.id))?.find(({ messageID }) => messageID === handoff.messageID))
        .toMatchObject({ state: "settled", recovery: "outcome-unknown" })
      yield* expectRelaunchReply(waiter, child.id, handoff.messageID)
      expect(pause.reason).toContain("refused")
      expect(yield* prompts.unpause({ sessionID: child.id, source: { kind: "tui" } }).pipe(Effect.flip)).toMatchObject({ _tag: "PauseChangedError" })
      expect(yield* pauses.get(child.id)).toMatchObject({ recovery: "outcome-unknown" })
      expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)).toEqual(["openai", "anthropic"])
    })),
  )
}

it.instance("a linked first step refused after its source was edited ends its caller: nothing can send that input any more", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const pauses = yield* SessionPause.Service
    const parent = yield* sessions.create({ title: "Parent" })
    const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
    const originalID = MessageID.ascending()
    const boundary = yield* Latch.make()
    yield* Effect.addFinalizer(() => boundary.open)
    fixture.enqueue("openai", { refusal: "quota_exhausted" })
    fixture.enqueue("anthropic", { wait: Effect.runPromise(boundary.await), refusal: "quota_exhausted" })
    const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
      agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
    const handoff = yield* request(child.id, originalID, { model: target, operationID: "edited-in-flight", waiter })
    expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
    yield* pollWithTimeout(Effect.sync(() => fixture.captured.find(({ wire }) => wire === "anthropic")),
      "the provider did not receive the claimed input", "10 seconds")
    const part = (yield* sessions.messages({ sessionID: child.id })).find(({ info }) => info.id === originalID)?.parts.find((entry) => entry.type === "text")
    if (part?.type !== "text") return yield* Effect.die(new Error("fixture source text is missing"))
    yield* sessions.updatePart({ ...part, text: "Edited in flight" })
    yield* boundary.open
    yield* expectRelaunchReply(waiter, child.id, handoff.messageID, "never-dispatched")
    expect((yield* pauses.get(child.id))?.error).toBeUndefined()
    expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)).toEqual(["openai", "anthropic"])
  })),
)

// The pause cannot take the refusal's proof: the input it would send is no longer the one admitted, so no unpause lifts it.
// That holds too when other writes keep the refusal's reconcile busy and the pause in place takes the proof itself.
for (const held of ["a user pause", "an inherited pause"] as const) for (const busy of [false, true] as const) {
  it.instance(`a linked first step refused after its source was edited under ${held}${busy ? ", its reconcile kept busy," : ""} ends its caller`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const pauses = yield* SessionPause.Service
      if (busy) {
        const reconcile = ParkedChildRecovery.reconcile
        const kept = spyOn(ParkedChildRecovery, "reconcile").mockImplementation(((input: Parameters<typeof reconcile>[0],
          deps: Parameters<typeof reconcile>[1]) => input.refused ? Effect.succeed("busy" as const) : reconcile(input, deps)) as typeof reconcile)
        yield* Effect.addFinalizer(() => Effect.sync(() => kept.mockRestore()))
      }
      const parent = yield* sessions.create({ title: "Parent" })
      const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
      const originalID = MessageID.ascending()
      const boundary = yield* Latch.make()
      yield* Effect.addFinalizer(() => boundary.open)
      fixture.enqueue("openai", { refusal: "quota_exhausted" })
      fixture.enqueue("anthropic", { wait: Effect.runPromise(boundary.await), refusal: "quota_exhausted" })
      const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
        agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
      const handoff = yield* request(child.id, originalID, { model: target, operationID: `edited-under-${held}-${busy}`, waiter })
      expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
      yield* pollWithTimeout(Effect.sync(() => fixture.captured.find(({ wire }) => wire === "anthropic")),
        "the provider did not receive the claimed input", "10 seconds")
      const queued = MessageID.ascending()
      if (held === "a user pause") {
        yield* prompts.pause({ sessionID: child.id, source: { kind: "tui" } })
        yield* prompts.prompt({ sessionID: child.id, messageID: queued, model: source, variant: source.variant, agent: "general",
          parts: [{ type: "text", text: "A prompt held by the user's pause" }] })
      } else {
        yield* prompts.pause({ sessionID: parent.id, source: { kind: "tui" } })
        expect(yield* pauses.get(child.id)).toMatchObject({ root: parent.id })
      }
      const part = (yield* sessions.messages({ sessionID: child.id })).find(({ info }) => info.id === originalID)?.parts.find((entry) => entry.type === "text")
      if (part?.type !== "text") return yield* Effect.die(new Error("fixture source text is missing"))
      yield* sessions.updatePart({ ...part, text: "Edited in flight" })
      yield* boundary.open
      yield* expectRelaunchReply(waiter, child.id, handoff.messageID, "never-dispatched")
      const pause = yield* pauses.get(child.id)
      expect(pause).toMatchObject({ source: { kind: "api", client: "parked-child-recovery" } })
      expect(pause?.error).toBeUndefined()
      expect(pause?.root).toBeUndefined()
      yield* expectStranded(child.id, held === "a user pause" ? [queued] : [])
      expect(ParkedChildResubmission.receipts(yield* sessions.get(child.id))?.find(({ messageID }) => messageID === handoff.messageID))
        .toMatchObject({ state: "settled", recovery: "never-dispatched" })
      if (held === "an inherited pause") yield* prompts.unpause({ sessionID: parent.id, source: { kind: "tui" } })
      expect(yield* prompts.unpause({ sessionID: child.id, source: { kind: "tui" } }).pipe(Effect.flip)).toMatchObject({ _tag: "PauseChangedError" })
      expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)).toEqual(["openai", "anthropic"])
    })),
  )
}

it.instance("a prompt queued behind a linked first step refused without proof gets the relaunch reason as its answer", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const parent = yield* sessions.create({ title: "Parent" })
    const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
    const originalID = MessageID.ascending()
    const boundary = yield* Latch.make()
    yield* Effect.addFinalizer(() => boundary.open)
    fixture.enqueue("openai", { refusal: "quota_exhausted" })
    fixture.enqueue("anthropic", { wait: Effect.runPromise(boundary.await), refusal: "quota_exhausted", claudeFailure: "missing-proof" })
    fixture.enqueue("openai", "Never sent: the queued prompt has nothing to run it")
    const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
      agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
    const handoff = yield* request(child.id, originalID, { model: target, operationID: "queued-behind-unproven", waiter })
    expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
    yield* pollWithTimeout(Effect.sync(() => fixture.captured.find(({ wire }) => wire === "anthropic")),
      "the provider did not receive the claimed input", "10 seconds")
    const queued = MessageID.ascending()
    const caller = yield* prompts.prompt({ sessionID: child.id, messageID: queued, model: source, variant: source.variant, agent: "general",
      parts: [{ type: "text", text: "A prompt queued behind the linked turn" }] }).pipe(Effect.forkChild)
    const note = MessageID.ascending()
    yield* prompts.prompt({ sessionID: child.id, messageID: note, model: source, variant: source.variant, agent: "general", noReply: true,
      parts: [{ type: "text", text: "A note queued behind it" }] })
    yield* boundary.open
    yield* expectRelaunchReply(waiter, child.id, handoff.messageID)
    const answer = yield* awaitWithTimeout(Fiber.join(caller), "the queued prompt's caller was never answered", "10 seconds")
    expect(answer.info).toMatchObject({ role: "assistant", parentID: queued, finish: "error" })
    yield* expectStranded(child.id, [queued], [note])
    expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)).toEqual(["openai", "anthropic"])
  })),
)

it.instance("a held prompt a takeover strands is answered once, however many checks come by later", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const pauses = yield* SessionPause.Service
    const { child, handoff } = yield* lostBeforeDispatch(fixture, "held-then-taken-over")
    const session = yield* sessions.get(child.id)
    const crashed = { owner: "crashed-owner", pid: Bun.spawnSync(["true"]).pid, host: "previous-boot", machineId, startedAt: Date.now() - 60_000 }
    yield* ParkedChildResubmission.write(sessions, session, (ParkedChildResubmission.receipts(session) ?? []).map((entry) =>
      entry.messageID === handoff.messageID ? { ...entry, waiterOwner: crashed } : entry))
    expect(yield* prompts.recoverParkedChildren()).toBe(1)
    const queued = MessageID.ascending()
    yield* prompts.prompt({ sessionID: child.id, messageID: queued, model: source, variant: source.variant, agent: "general",
      parts: [{ type: "text", text: "A prompt held by the recovery" }] })
    expect((yield* pauses.get(child.id))?.held?.map(({ messageID }) => messageID)).toEqual([queued])
    yield* takeOver(child.id)
    expect(yield* prompts.unpause({ sessionID: child.id }).pipe(Effect.flip)).toMatchObject({ _tag: "PauseChangedError" })
    yield* expectStranded(child.id, [queued])
    expect(yield* prompts.recoverParkedChildren()).toBe(0)
    expect(yield* prompts.unpause({ sessionID: child.id }).pipe(Effect.flip)).toMatchObject({ _tag: "PauseChangedError" })
    yield* prompts.loop({ sessionID: child.id })
    yield* expectStranded(child.id, [queued])
    expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)).toEqual(["openai"])
  })),
)

// The plans of the reply lookups `work` runs: a lookup by parent ID reads the json of every row it does not skip by index.
const replyLookupPlans = <A, E, R>(work: Effect.Effect<A, E, R>) => Effect.gen(function* () {
  const { db } = yield* Database.Service
  const client = db.$client
  const execute = client.unsafe
  const lookups: { sql: string; params?: readonly unknown[] }[] = []
  yield* Effect.acquireUseRelease(
    Effect.sync(() => spyOn(client, "unsafe").mockImplementation(<Row extends object>(sql: string, params?: readonly unknown[]) => {
      if (sql.includes("$.parentID")) lookups.push({ sql, params })
      return execute<Row>(sql, params)
    })),
    () => work,
    (probe) => Effect.sync(() => probe.mockRestore()),
  )
  const plans: string[] = []
  for (const { sql, params } of lookups) {
    const rows = yield* execute<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, params).withoutTransform
    plans.push(rows.map(({ detail }) => detail).join("; "))
  }
  return plans
})

for (const lookup of ["an unpause that reopens a refused input", "a first step refused without proof"] as const) {
  it.instance(`${lookup} looks for replies only among the rows stored since the linked input`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      let plans: string[]
      if (lookup === "an unpause that reopens a refused input") {
        const { child } = yield* crashedUnderPause(fixture, "reply-lookup-unpause", "user")
        fixture.enqueue("anthropic", "Answer to the linked input")
        plans = yield* replyLookupPlans(prompts.unpause({ sessionID: child.id, source: { kind: "tui" } }))
      } else {
        const parent = yield* sessions.create({ title: "Parent" })
        const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
        const originalID = MessageID.ascending()
        fixture.enqueue("openai", { refusal: "quota_exhausted" })
        fixture.enqueue("anthropic", { refusal: "quota_exhausted", claudeFailure: "missing-proof" })
        const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
          agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
        const handoff = yield* request(child.id, originalID, { model: target, operationID: "reply-lookup-refusal", waiter })
        plans = yield* replyLookupPlans(Effect.gen(function* () {
          expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted" })
          yield* expectRelaunchReply(waiter, child.id, handoff.messageID)
        }))
      }
      expect(plans.length).toBeGreaterThan(0)
      for (const plan of plans) expect(plan).toMatch(/SEARCH message USING INDEX message_session_time_created_id_idx \(session_id=\? AND time_created>\?\)/)
    })),
  )
}

// A child whose engine crashed while a person's or its parent's pause held an input whose first step was refused unsent.
const crashedUnderPause = Effect.fnUntraced(function* (fixture: ReturnType<typeof createProviderFixture>, operationID: string,
  held: "user" | "inherited") {
  const sessions = yield* Session.Service
  const pauses = yield* SessionPause.Service
  const { child, handoff } = yield* lostBeforeDispatch(fixture, operationID)
  const session = yield* sessions.get(child.id)
  const parentID = session.parentID
  const gone = { owner: "replaced-engine", pid: Bun.spawnSync(["true"]).pid, host: hostname(), machineId, startedAt: Date.now() - 60_000 }
  const journal = ParkedChildResubmission.receipts(session) ?? []
  const claimed = journal.find((entry) => entry.messageID === handoff.messageID)
  if (!claimed || !parentID) return yield* Effect.die(new Error("missing handoff receipt"))
  yield* ParkedChildResubmission.write(sessions, session, journal.map((entry) =>
    entry === claimed ? { ...entry, state: "claimed" as const, waiterOwner: gone } : entry))
  const at = Date.now()
  if (held === "inherited") yield* pauses.write(parentID, { at, mode: "soft", state: "paused", source: { kind: "tui" } })
  yield* pauses.write(child.id, { at, mode: "soft", state: "paused", stoppedAt: at, source: { kind: "tui" }, waiter: gone,
    ...(held === "inherited" && { root: parentID }),
    error: { code: SessionPause.REFUSAL_CODE, message: "No routable Claude account: fixture", api_error: null,
      model: { providerID: target.providerID, modelID: target.modelID }, retryMessageID: handoff.messageID,
      resubmissionEvidence: { kind: "first-step-no-effects", retryUserID: handoff.messageID, refusedAssistantID: MessageID.ascending(),
        sourceDigest: claimed.sourceDigest } } })
  const receipt = () => sessions.get(child.id).pipe(Effect.map((current) =>
    ParkedChildResubmission.receipts(current)?.find(({ messageID }) => messageID === handoff.messageID)))
  return { child, parentID, handoff, receipt }
})

for (const [held, scanned] of [["inherited", false], ["inherited", true], ["user", true]] as const) {
  it.instance(`after an engine restart${scanned ? " and its startup scan" : ""} a ${held} pause still holds, and lifting it sends the proven-unsent input once`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const pauses = yield* SessionPause.Service
      const { child, parentID, handoff, receipt } = yield* crashedUnderPause(fixture, `restart-${held}-${scanned}`, held)
      const before = yield* pauses.get(child.id)
      if (scanned) expect(yield* prompts.recoverParkedChildren()).toBe(0)
      expect(yield* pauses.get(child.id)).toEqual(before)
      expect((yield* receipt())?.state).toBe("claimed")
      fixture.enqueue("anthropic", "Answer after the unpause")
      if (held === "user") {
        const automated = MessageID.ascending()
        const admitted = yield* Deferred.make<void, SessionPrompt.AdmissionError>()
        yield* prompts.prompt({ sessionID: child.id, messageID: automated, model: source, variant: source.variant, agent: "general",
          parts: [{ type: "text", text: "An automated prompt on another route" }] }, admitted).pipe(Effect.forkChild)
        yield* awaitWithTimeout(Deferred.await(admitted), "the automated prompt was not admitted", "10 seconds")
        yield* pollWithTimeout(pauses.get(child.id).pipe(Effect.map((pause) =>
          pause?.source.kind === "tui" && pause.held?.some(({ messageID }) => messageID === automated) ? pause : undefined)),
          "the user's pause did not hold the automated prompt", "10 seconds")
        fixture.enqueue("openai", "Answer to the held prompt")
      }

      expect(yield* prompts.unpause({ sessionID: held === "user" ? child.id : parentID, source: { kind: "tui" } })).toMatchObject({ changed: true })
      const reply = yield* pollWithTimeout(sessions.messages({ sessionID: child.id }).pipe(Effect.map((messages) =>
        messages.find(({ info }) => info.role === "assistant" && info.parentID === handoff.messageID && info.time.completed))),
        "the unpause sent nothing", "10 seconds")
      expect(reply.info).toMatchObject({ providerID: target.providerID, modelID: target.modelID })
      expect(reply.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Answer after the unpause" }))
      expect(yield* pauses.get(child.id)).toBeUndefined()
      const posts = () => fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)
      if (held === "user") yield* pollWithTimeout(Effect.sync(() => posts().length >= 3 ? true : undefined), "the held prompt was never answered", "10 seconds")
      expect(posts()).toEqual(["openai", "anthropic", ...(held === "user" ? ["openai" as const] : [])])
    })),
  )
}

it.instance("a subagent that gets a recovery pause while its own subagents are released does not hand it to them", () =>
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const pauses = yield* SessionPause.Service
    const parent = yield* sessions.create({ title: "Parent" })
    const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
    const grandchild = yield* sessions.create({ parentID: child.id, title: "Grandchild" })
    const pause: SessionPause.Info = { at: Date.now(), mode: "soft", state: "paused", source: { kind: "tui" } }
    yield* pauses.write(child.id, pause)
    yield* pauses.write(grandchild.id, { ...pause, root: child.id })

    const final = ParkedChildRecovery.outcomeUnknownPause(undefined)
    const inherited = pauses.inherited
    const spy = spyOn(pauses, "inherited").mockImplementationOnce((sessionID, own) =>
      pauses.write(child.id, final).pipe(Effect.andThen(inherited(sessionID, own))))
    yield* Effect.addFinalizer(() => Effect.sync(() => spy.mockRestore()))
    yield* prompts.unpause({ sessionID: child.id })
    expect(yield* pauses.get(child.id)).toEqual(final)
    expect(yield* pauses.get(grandchild.id)).toBeUndefined()
  }),
)

// A child recovered as never dispatched on this machine, then taken over: its old home may have sent the input since.
const takenOverRecovery = Effect.fnUntraced(function* (fixture: ReturnType<typeof createProviderFixture>, operationID: string) {
  const sessions = yield* Session.Service
  const prompts = yield* SessionPrompt.Service
  const pauses = yield* SessionPause.Service
  const { child, handoff } = yield* lostBeforeDispatch(fixture, operationID)
  const session = yield* sessions.get(child.id)
  const crashed = { owner: "crashed-owner", pid: Bun.spawnSync(["true"]).pid, host: "previous-boot", machineId, startedAt: Date.now() - 60_000 }
  yield* ParkedChildResubmission.write(sessions, session, (ParkedChildResubmission.receipts(session) ?? []).map((entry) =>
    entry.messageID === handoff.messageID ? { ...entry, waiterOwner: crashed } : entry))
  expect(yield* prompts.recoverParkedChildren()).toBe(1)
  expect(yield* pauses.get(child.id)).toMatchObject({ recovery: "never-dispatched" })
  fixture.enqueue("anthropic", "A second send from a stale copy")
  yield* takeOver(child.id)
  const expectRelaunch = Effect.gen(function* () {
    const pause = yield* pauses.get(child.id)
    expect(pause).toMatchObject({ source: { kind: "api", client: "parked-child-recovery" }, recovery: "outcome-unknown" })
    expect(pause?.error).toBeUndefined()
    expect(pause?.reason).toContain("Relaunch the subagent")
    expect(ParkedChildResubmission.receipts(yield* sessions.get(child.id))?.find(({ messageID }) => messageID === handoff.messageID))
      .toMatchObject({ state: "settled", recovery: "outcome-unknown" })
    expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)).toEqual(["openai"])
    return pause
  })
  return { child, handoff, expectRelaunch }
})

it.instance("recovery takes no write lock for a session it has nothing to change in", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const pauses = yield* SessionPause.Service
    const { db } = yield* Database.Service
    const ordinary = yield* sessions.create({ title: "Ordinary" })
    fixture.enqueue("openai", "Answer")
    yield* prompts.prompt({ sessionID: ordinary.id, model: source, variant: source.variant, agent: "general", parts: [{ type: "text", text: "Hello" }] })
    const locks = <A, E, R>(work: Effect.Effect<A, E, R>) => Effect.acquireUseRelease(
      Effect.sync(() => spyOn(db, "transaction")),
      (transactions) => work.pipe(Effect.map(() => transactions.mock.calls.length)),
      (transactions) => Effect.sync(() => transactions.mockRestore()),
    )
    // What a prompt, an unpause and a loop start run before their own work.
    const deps = { sessions, pauses, answerStranded: (_session: Session.Info, pause: SessionPause.Info) => Effect.succeed(pause) }
    const checks = (sessionID: Session.Info["id"]) => Effect.gen(function* () {
      yield* ParkedChildRecovery.retireUnsendable(sessionID, deps)
      yield* ParkedChildRecovery.reconcile({ sessionID, current: () => true }, deps)
    })
    expect(yield* locks(checks(ordinary.id))).toBe(0)
    // An unpause of a session nothing holds opens its own transaction only.
    expect(yield* locks(prompts.unpause({ sessionID: ordinary.id }))).toBe(1)
    yield* pauses.write(ordinary.id, { at: Date.now(), mode: "soft", state: "paused", source: { kind: "tui" } })
    expect(yield* locks(checks(ordinary.id))).toBe(0)

    const { child } = yield* lostBeforeDispatch(fixture, "no-lock")
    expect(yield* prompts.recoverParkedChildren()).toBe(1)
    expect(yield* pauses.get(child.id)).toMatchObject({ recovery: "never-dispatched" })
    expect(yield* locks(checks(child.id))).toBe(0)
  })),
)

it.instance("a never-dispatched recovery is not sent after a takeover and tells the parent to relaunch", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const prompts = yield* SessionPrompt.Service
    const { child, expectRelaunch } = yield* takenOverRecovery(fixture, "never-dispatched-takeover")
    expect(yield* prompts.unpause({ sessionID: child.id }).pipe(Effect.flip)).toMatchObject({ _tag: "PauseChangedError" })
    yield* expectRelaunch
  })),
)

// A person's pause takes over one a program set. A recovery pause is more than a stop: it alone says whether its linked input
// may be sent. Taken over, lifting the person's pause would run an input that may already have run.
for (const state of ["pending", "claimed"] as const) {
  it.instance(`a person's pause leaves the recovery pause over a ${state} linked input in place`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const pauses = yield* SessionPause.Service
      const { child, handoff } = yield* lostBeforeDispatch(fixture, `person-over-${state}`)
      const session = yield* sessions.get(child.id)
      yield* ParkedChildResubmission.write(sessions, session, (ParkedChildResubmission.receipts(session) ?? []).map((entry) =>
        entry.messageID === handoff.messageID ? { ...entry, state } : entry))
      expect(yield* prompts.recoverParkedChildren()).toBe(1)
      const recovery = yield* pauses.get(child.id)
      expect(recovery).toMatchObject({ source: { client: "parked-child-recovery" },
        recovery: state === "pending" ? "never-dispatched" : "outcome-unknown" })
      expect((yield* prompts.pause({ sessionID: child.id, source: { kind: "tui" } })).changed).toBe(false)
      expect(yield* pauses.get(child.id)).toEqual(recovery)
      expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)).toEqual(["openai"])
    })),
  )
}

it.instance("a prompt that unpauses a child whose input may have run is refused with the relaunch reason", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const pauses = yield* SessionPause.Service
    const { child, handoff } = yield* lostBeforeDispatch(fixture, "unpause-outcome-unknown")
    const session = yield* sessions.get(child.id)
    yield* ParkedChildResubmission.write(sessions, session, (ParkedChildResubmission.receipts(session) ?? []).map((entry) =>
      entry.messageID === handoff.messageID ? { ...entry, state: "claimed" as const } : entry))
    expect(yield* prompts.recoverParkedChildren()).toBe(1)
    const pause = yield* pauses.get(child.id)
    expect(pause).toMatchObject({ recovery: "outcome-unknown" })
    const messageID = MessageID.ascending()
    const refused = yield* prompts.prompt({ sessionID: child.id, messageID, model: source, variant: source.variant, agent: "general", unpause: true,
      parts: [{ type: "text", text: "Go on" }] }).pipe(Effect.flip)
    expect(refused).toBeInstanceOf(SessionPrompt.AdmissionRejected)
    expect(refused).toMatchObject({ message: expect.stringContaining("Relaunch the subagent") })
    expect(yield* pauses.get(child.id)).toEqual(pause)
    expect((yield* sessions.messages({ sessionID: child.id })).some(({ info }) => info.id === messageID)).toBe(false)
    expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)).toEqual(["openai"])
  })),
)

for (const [pausedBy, unpause] of [["a recovery", false], ["a recovery", true], ["a park that proves its input unsent", false]] as const) {
  it.instance(`a prompt on another route ${unpause ? "that unpauses" : "waits under"} ${pausedBy}: the unsent linked input is never stranded`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const pauses = yield* SessionPause.Service
      const recovered = pausedBy === "a recovery"
      const { child, handoff } = recovered ? yield* lostBeforeDispatch(fixture, `route-${unpause}`)
        : yield* crashedUnderPause(fixture, "route-park", "user")
      if (recovered) expect(yield* prompts.recoverParkedChildren()).toBe(1)
      else {
        const user = yield* pauses.get(child.id)
        if (!user) return yield* Effect.die(new Error("missing pause"))
        yield* pauses.write(child.id, { ...user, source: { kind: "api", client: SessionPause.REFUSAL_CODE } })
      }
      const before = yield* pauses.get(child.id)
      const messageID = MessageID.ascending()
      fixture.enqueue("anthropic", "Answer to the linked input")
      fixture.enqueue("openai", "Answer to the later prompt")
      const sent = yield* prompts.prompt({ sessionID: child.id, messageID, model: source, variant: source.variant, agent: "general", unpause,
        parts: [{ type: "text", text: "A later prompt" }] })
      const posts = () => fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)
      if (!unpause) {
        if (!before) return yield* Effect.die(new Error("fixture pause is missing"))
        expect(sent.info.id).toBe(messageID)
        expect(yield* pauses.get(child.id)).toEqual({ ...before, held: [expect.objectContaining({ messageID })] })
        expect(posts()).toEqual(["openai"])
        return
      }
      const reply = (parentID: MessageID) => pollWithTimeout(sessions.messages({ sessionID: child.id }).pipe(Effect.map((messages) =>
        messages.find(({ info }) => info.role === "assistant" && info.parentID === parentID && info.time.completed))),
        `no answer to ${parentID === messageID ? "the later prompt" : "the linked input"}`, "10 seconds")
      expect((yield* reply(handoff.messageID)).info).toMatchObject({ providerID: target.providerID })
      expect((yield* reply(messageID)).info).toMatchObject({ providerID: source.providerID })
      expect(yield* pauses.get(child.id)).toBeUndefined()
      expect(posts()).toEqual(["openai", "anthropic", "openai"])
    })),
  )
}

for (const unpause of [false, true]) {
  it.instance(`a prompt ${unpause ? "that unpauses" : "on another route"} meets a taken-over recovery: refused with the relaunch reason, and a note is stored`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const { child, expectRelaunch } = yield* takenOverRecovery(fixture, `prompt-after-takeover-${unpause}`)
      const messageID = MessageID.ascending()
      const refused = yield* prompts.prompt({ sessionID: child.id, messageID, model: source, variant: source.variant, agent: "general", unpause,
        parts: [{ type: "text", text: "A later prompt" }] }).pipe(Effect.flip)
      const pause = yield* expectRelaunch
      expect(refused).toBeInstanceOf(SessionPrompt.AdmissionRejected)
      expect(refused).toMatchObject({ message: pause?.reason })
      expect((yield* sessions.messages({ sessionID: child.id })).some(({ info }) => info.id === messageID)).toBe(false)
      const note = MessageID.ascending()
      yield* prompts.prompt({ sessionID: child.id, messageID: note, model: source, variant: source.variant, agent: "general", noReply: true,
        parts: [{ type: "text", text: "A note for the record" }] })
      yield* expectStranded(child.id, [], [note])
    })),
  )
}

for (const held of ["user", "inherited"] as const) {
  it.instance(`recovers a claimed receipt under a ${held} pause that took the refusal's evidence after a takeover`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const prompts = yield* SessionPrompt.Service
      const pauses = yield* SessionPause.Service
      const { child, receipt } = yield* crashedUnderPause(fixture, `takeover-${held}`, held)
      yield* takeOver(child.id)

      expect(yield* prompts.recoverParkedChildren()).toBe(1)
      const pause = yield* pauses.get(child.id)
      expect(pause?.source).toEqual({ kind: "api", client: "parked-child-recovery" })
      expect(pause?.root).toBeUndefined()
      expect(pause?.recovery).toBe("outcome-unknown")
      expect(pause?.error).toBeUndefined()
      expect(yield* receipt()).toMatchObject({ state: "settled", recovery: "outcome-unknown" })
      expect(yield* prompts.unpause({ sessionID: child.id }).pipe(Effect.flip)).toMatchObject({ _tag: "PauseChangedError" })
      expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)).toEqual(["openai"])
    })),
  )
}

for (const [run, at] of [["waiting", "as the unpause commits"], ["waiting", "at its next pass"], ["started by the unpause", "at its next pass"]] as const) {
  it.instance(`a run ${run}, cancelled ${at}, puts the input an unpause released back under its recovery pause`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const pauses = yield* SessionPause.Service
      const events = yield* EventV2Bridge.Service
      const { child, handoff } = run === "waiting"
        ? yield* refusedUnsettled(fixture, `cancelled-${at}`, () => Effect.sync(() => { delete process.env.VIBETERM_MACHINE_ID }))
        : yield* lostBeforeDispatch(fixture, "cancelled-started")
      if (run !== "waiting") expect(yield* prompts.recoverParkedChildren()).toBe(1)
      const posts = () => fixture.captured.filter(({ method }) => method === "POST").length
      const before = posts()
      let armed = true
      let released = false
      const paused = Schema.decodeUnknownSync(SessionPause.Event.Updated.data)
      const status = Schema.decodeUnknownSync(SessionStatus.Event.Status.data)
      const off = yield* events.listen((event) => Effect.gen(function* () {
        if (!armed) return
        if (event.type === SessionPause.Event.Updated.type) {
          const update = paused(event.data)
          if (update.sessionID !== child.id || update.pause !== null) return
          released = true
          if (at !== "as the unpause commits") return
          armed = false
          return yield* prompts.cancel(child.id)
        }
        if (event.type !== SessionStatus.Event.Status.type || !released || at !== "at its next pass") return
        const update = status(event.data)
        if (update.sessionID !== child.id || update.status.type !== "busy") return
        armed = false
        // The run publishes this itself: it stays here until the cancel interrupts it.
        yield* prompts.cancel(child.id).pipe(Effect.forkDetach)
        return yield* Effect.never
      }))
      yield* Effect.addFinalizer(() => off)
      yield* prompts.unpause({ sessionID: child.id })
      const recovered = yield* pollWithTimeout(pauses.get(child.id), "the released input was lost", "10 seconds")
      expect(armed).toBe(false)
      expect(recovered).toMatchObject({ source: { kind: "api", client: "parked-child-recovery" }, recovery: "never-dispatched",
        error: { retryMessageID: handoff.messageID } })
      expect(posts()).toBe(before)

      fixture.enqueue("anthropic", "Answer after the second unpause")
      expect(yield* prompts.unpause({ sessionID: child.id })).toMatchObject({ changed: true })
      yield* pollWithTimeout(sessions.messages({ sessionID: child.id }).pipe(Effect.map((messages) =>
        messages.find(({ info }) => info.role === "assistant" && info.parentID === handoff.messageID && info.finish === "stop"))),
        "the second unpause sent nothing", "10 seconds")
      expect(posts()).toBe(before + 1)
      expect(yield* pauses.get(child.id)).toBeUndefined()
    })),
  )
}

for (const held of ["user", "inherited"] as const) {
  it.instance(`an unpause of a ${held} pause tells the parent to relaunch when the refused attempt is stored again`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const pauses = yield* SessionPause.Service
      const { child, parentID, handoff, receipt } = yield* crashedUnderPause(fixture, `attempt-back-${held}`, held)
      // A copy of the session on another machine still had the attempt this engine dropped, and sync brought it back.
      yield* sessions.updateMessage({ id: MessageID.ascending(), role: "assistant", sessionID: child.id, parentID: handoff.messageID, mode: "general",
        agent: "general", path: { cwd: "/", root: "/" }, cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        modelID: target.modelID, providerID: target.providerID, time: { created: Date.now() } })
      if (held === "inherited") expect(yield* prompts.unpause({ sessionID: parentID })).toMatchObject({ changed: true })
      else expect(yield* prompts.unpause({ sessionID: child.id }).pipe(Effect.flip)).toMatchObject({ _tag: "PauseChangedError" })
      const pause = yield* pauses.get(child.id)
      expect(pause).toMatchObject({ source: { kind: "api", client: "parked-child-recovery" }, recovery: "outcome-unknown" })
      expect(pause?.root).toBeUndefined()
      expect(yield* receipt()).toMatchObject({ state: "settled", recovery: "outcome-unknown" })
      expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)).toEqual(["openai"])
    })),
  )
}

for (const caller of ["an unpause of the child", "an unpause of its parent", "a prompt that unpauses"] as const) {
  it.instance(`${caller}, interrupted after its commit and before its run starts, puts the released input back`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const pauses = yield* SessionPause.Service
      const events = yield* EventV2Bridge.Service
      const { child, parentID, handoff, receipt } = yield* crashedUnderPause(fixture, `interrupted-${caller}`, caller.includes("parent") ? "inherited" : "user")
      const decode = Schema.decodeUnknownSync(SessionPause.Event.Updated.data)
      let call: Fiber.Fiber<unknown, unknown> | undefined
      const off = yield* events.listen((event) => Effect.sync(() => {
        if (!call || event.type !== SessionPause.Event.Updated.type) return
        const update = decode(event.data)
        if (update.sessionID !== child.id || update.pause !== null) return
        // Published by the call itself while its commit cannot be interrupted: it stops at the first point after that.
        call.interruptUnsafe()
        call = undefined
      }))
      yield* Effect.addFinalizer(() => off)
      const ready = yield* Latch.make()
      const act: Effect.Effect<void, unknown> = caller === "a prompt that unpauses"
        ? prompts.prompt({ sessionID: child.id, model: source, variant: source.variant, agent: "general", unpause: true, parts: [{ type: "text", text: "Go on" }] }).pipe(Effect.asVoid)
        : prompts.unpause({ sessionID: caller.includes("parent") ? parentID : child.id }).pipe(Effect.asVoid)
      const sent = () => fixture.captured.filter(({ method, wire }) => method === "POST" && wire === "anthropic")
      // A plain unpause cannot be interrupted (a caller that goes away halfway would leave the child paused): it finishes,
      // and the run it starts sends the released input once. A prompt can be interrupted, and puts the input back.
      if (caller !== "a prompt that unpauses") fixture.enqueue("anthropic", "Answer after the unpause")
      const running = yield* ready.await.pipe(Effect.andThen(act), Effect.forkChild)
      call = running
      yield* ready.open
      const exit = yield* awaitWithTimeout(Fiber.await(running), "the call never ended", "10 seconds")
      if (caller !== "a prompt that unpauses") {
        yield* pollWithTimeout(sessions.messages({ sessionID: child.id }).pipe(Effect.map((messages) =>
          messages.find(({ info }) => info.role === "assistant" && info.parentID === handoff.messageID && info.finish === "stop"))),
          "the unpause's run never sent the released input", "10 seconds")
        yield* awaitWithTimeout(prompts.loop({ sessionID: child.id }).pipe(Effect.exit), "the child's run never ended", "10 seconds")
        expect(yield* receipt()).toMatchObject({ state: "settled" })
        expect((yield* receipt())?.recovery).toBeUndefined()
        expect(yield* pauses.get(child.id)).toBeUndefined()
        yield* prompts.unpause({ sessionID: child.id }).pipe(Effect.exit)
        yield* awaitWithTimeout(prompts.loop({ sessionID: child.id }).pipe(Effect.exit), "the child's run never ended", "10 seconds")
        expect(sent()).toHaveLength(1)
        return
      }
      expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true)
      expect(yield* pollWithTimeout(pauses.get(child.id), "the released input was lost", "5 seconds")).toMatchObject({
        source: { kind: "api", client: "parked-child-recovery" }, recovery: "never-dispatched", error: { retryMessageID: handoff.messageID } })
      expect(sent()).toHaveLength(0)

      fixture.enqueue("anthropic", "Answer after the second unpause")
      fixture.enqueue("openai", "Answer to the prompt")
      expect(yield* prompts.unpause({ sessionID: child.id })).toMatchObject({ changed: true })
      yield* pollWithTimeout(sessions.messages({ sessionID: child.id }).pipe(Effect.map((messages) =>
        messages.find(({ info }) => info.role === "assistant" && info.parentID === handoff.messageID && info.finish === "stop"))),
        "the second unpause sent nothing", "10 seconds")
      yield* awaitWithTimeout(prompts.loop({ sessionID: child.id }).pipe(Effect.exit), "the child's run never ended", "10 seconds")
      expect(sent()).toHaveLength(1)
    })),
  )
}

// A person's prompt that lifts a recovery pause reopens the linked input's receipt and drives the linked turn itself. A Stop
// before that run is recorded ends it at once, so no run takes the input: the prompt's own end has to put the input back
// under its recovery pause, or the receipt stays handed over, nothing settles it and every later prompt dies on it.
// A run of the child that waited in the pause is woken with the input instead, and the unpause ends the hand-over: there the
// stopped run's own end puts the input back. That run is held once its step is stored, before it claims the input to send it.
for (const waiter of ["an engine that is gone", "the child's own waiting run"] as const) {
  it.instance(`a Stop before the linked run a prompt that unpauses drives is recorded puts the released input back, waiter ${waiter}`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const pauses = yield* SessionPause.Service
      let child: Session.Info, linkedID: MessageID, caller: Fiber.Fiber<SessionV1.WithParts, unknown> | undefined
      const woken = yield* Deferred.make<void>()
      if (waiter === "an engine that is gone") {
        const crashed = yield* crashedUnderPause(fixture, "stop-before-released-run", "user")
        child = crashed.child
        linkedID = crashed.handoff.messageID
      } else {
        const parent = yield* sessions.create({ title: "Parent" })
        child = yield* sessions.create({ parentID: parent.id, title: "Child" })
        fixture.enqueue("openai", { refusal: "quota_exhausted" })
        fixture.enqueue("anthropic", { refusal: "quota_exhausted" })
        const originalID = MessageID.ascending()
        const childID = child.id
        let refused: MessageID | undefined
        // A run reads the config for its tools, between storing its step and sending it.
        const holdWoken = Effect.gen(function* () {
          if (!refused) return
          const messages = yield* sessions.messages({ sessionID: childID })
          if (!messages.some(({ info }) => info.role === "assistant" && info.parentID === refused)) return
          yield* Deferred.succeed(woken, undefined)
          yield* Effect.never
        }).pipe(Effect.orDie)
        caller = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
          agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.provideService(OnConfig, holdWoken), Effect.forkChild)
        const first = yield* request(child.id, originalID, { model: target, operationID: "stop-before-released-run", waiter: caller })
        expect(yield* prompts.resubmitParkedChild(first)).toMatchObject({ kind: "accepted", messageID: first.messageID })
        yield* request(child.id, first.messageID, { model: source, operationID: "refused-again", waiter: caller })
        linkedID = refused = first.messageID
      }
      expect(yield* pauses.get(child.id)).toMatchObject({ error: { retryMessageID: linkedID } })
      const posts = () => fixture.captured.filter(({ method }) => method === "POST").length
      const before = posts()
      const [reached, go] = yield* Effect.all([Deferred.make<void>(), Deferred.make<void>()])
      let first = true
      const hold = Effect.suspend(() => {
        if (!first) return Effect.void
        first = false
        return Deferred.succeed(reached, undefined).pipe(Effect.andThen(Deferred.await(go)))
      })
      const prompt = yield* prompts.prompt({ sessionID: child.id, model: source, variant: source.variant, agent: "general", unpause: true,
        parts: [{ type: "text", text: "Go on" }] }).pipe(Effect.provideService(BeforeRun, hold), Effect.forkChild)
      yield* awaitWithTimeout(Deferred.await(reached), "the prompt never reached a run", "10 seconds")
      if (caller) yield* awaitWithTimeout(Deferred.await(woken), "the child's own run was never woken with the input", "10 seconds")
      yield* prompts.cancel(child.id)
      yield* Deferred.succeed(go, undefined)
      yield* awaitWithTimeout(Fiber.await(prompt), "the stopped prompt never returned", "10 seconds")
      expect(yield* pollWithTimeout(pauses.get(child.id).pipe(Effect.map((pause) => ParkedChildRecovery.isRecovery(pause) ? pause : undefined)),
        "the released input was not put back under its recovery pause", "10 seconds"))
        .toMatchObject({ recovery: "never-dispatched", error: { retryMessageID: linkedID } })
      expect(yield* linkedReceipt(child.id, linkedID)).toMatchObject({ state: "settled", recovery: "never-dispatched" })
      expect(posts()).toBe(before)
      // The caller waiting on the child hears: the Stop's answer, not the linked turn's and not a hang.
      if (caller) {
        const heard = yield* awaitWithTimeout(Fiber.await(caller), "the child's waiting caller never heard", "10 seconds")
        const info = Exit.isSuccess(heard) ? heard.value.info : undefined
        expect({ role: info?.role, error: info?.role === "assistant" ? info.error?.name : undefined }).toEqual({ role: "assistant", error: "MessageAbortedError" })
        expect(Exit.isSuccess(heard) && heard.value.parts.some((part) => part.type === "text" && part.text === "Linked answer")).toBe(false)
      }

      // Nothing is left handed over: a later prompt that unpauses sends the linked input once, and is answered.
      fixture.enqueue("anthropic", "Linked answer")
      fixture.enqueue("openai", "Answer to the prompt")
      const again = yield* prompts.prompt({ sessionID: child.id, model: source, variant: source.variant, agent: "general", unpause: true,
        parts: [{ type: "text", text: "Go on again" }] }).pipe(Effect.forkChild)
      yield* pollWithTimeout(sessions.messages({ sessionID: child.id }).pipe(Effect.map((messages) =>
        messages.find(({ info }) => info.role === "assistant" && info.parentID === linkedID && info.finish === "stop"))),
        "the later prompt never sent the linked input", "10 seconds")
      expect(Exit.isSuccess(yield* awaitWithTimeout(Fiber.await(again), "the later prompt never returned", "20 seconds"))).toBe(true)
      expect(fixture.captured.filter(({ method, wire }) => method === "POST" && wire === "anthropic")).toHaveLength(waiter === "an engine that is gone" ? 1 : 2)
    })),
  )
}

it.instance("a guarded unpause that rolls back after reopening a receipt leaves later unpauses working", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const pauses = yield* SessionPause.Service
    const { child, handoff, parked, waiter, receipt } = yield* refusedUnsettled(fixture, "rolled-back",
      () => Effect.sync(() => { delete process.env.VIBETERM_MACHINE_ID }))
    const guarded = { sessionID: child.id, expectedPauseAt: parked.at, expectedPauseSource: parked.source }
    const record = spyOn(sessions, "recordExecution").mockImplementationOnce(() => Effect.succeed(false))
    yield* Effect.addFinalizer(() => Effect.sync(() => record.mockRestore()))
    expect(yield* prompts.unpause(guarded).pipe(Effect.flip)).toMatchObject({ _tag: "PauseChangedError" })
    expect(record).toHaveBeenCalledTimes(1)
    expect((yield* receipt())?.state).toBe("claimed")

    // The waiting run ends and its linked input is gone; then an ordinary pause holds a prompt in the same child.
    yield* prompts.cancel(child.id)
    yield* Fiber.await(waiter)
    yield* pollWithTimeout(pauses.get(child.id).pipe(Effect.map((pause) => ParkedChildRecovery.isRecovery(pause) ? pause : undefined)),
      "the cancelled run never recovered its child", "10 seconds")
    yield* sessions.removeMessage({ sessionID: child.id, messageID: handoff.messageID })
    const at = Date.now()
    yield* pauses.write(child.id, { at, mode: "soft", state: "paused", stoppedAt: at, source: { kind: "tui" } })
    yield* prompts.prompt({ sessionID: child.id, model: source, variant: source.variant, agent: "general", parts: [{ type: "text", text: "Held" }] })
    expect(yield* prompts.unpause({ sessionID: child.id })).toMatchObject({ changed: true })
    yield* pollWithTimeout(sessions.messages({ sessionID: child.id }).pipe(Effect.map((messages) =>
      messages.find(({ parts }) => parts.some((part) => part.type === "text" && part.text === "Answer on the source route")))),
      "the later unpause resumed nothing", "10 seconds")
  })),
)

for (const guarded of [false, true]) {
  it.instance(`a parent's ${guarded ? "guarded " : ""}unpause tells it to relaunch a child taken over under its pause, with no startup scan`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const prompts = yield* SessionPrompt.Service
      const pauses = yield* SessionPause.Service
      const { child, parentID, receipt } = yield* crashedUnderPause(fixture, `inherited-takeover-${guarded}`, "inherited")
      yield* takeOver(child.id)
      const held = yield* pauses.get(parentID)
      expect(yield* prompts.unpause({ sessionID: parentID, source: { kind: "tui" },
        ...(guarded && { expectedPauseAt: held?.at, expectedPauseSource: held?.source }) })).toMatchObject({ changed: true })
      expect(yield* pauses.get(parentID)).toBeUndefined()
      const pause = yield* pauses.get(child.id)
      expect(pause).toMatchObject({ source: { kind: "api", client: "parked-child-recovery" }, recovery: "outcome-unknown" })
      expect(pause?.root).toBeUndefined()
      expect(pause?.reason).toContain("Relaunch the subagent")
      expect(yield* receipt()).toMatchObject({ state: "settled", recovery: "outcome-unknown" })
      expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)).toEqual(["openai"])
    })),
  )
}

for (const replaced of ["a crash scan of opencode's own park", "a takeover scan", "an unpause after a takeover"] as const) {
  it.instance(`a recovery pause keeps the prompts held by the pause it replaces: ${replaced}`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const prompts = yield* SessionPrompt.Service
      const pauses = yield* SessionPause.Service
      const { child } = yield* crashedUnderPause(fixture, `held-${replaced}`, "user")
      const crashed = replaced === "a crash scan of opencode's own park"
      const current = yield* pauses.get(child.id)
      if (!current) return yield* Effect.die(new Error("missing pause"))
      const held = [{ messageID: MessageID.ascending(), at: Date.now() }]
      yield* pauses.write(child.id, { ...current, held, ...(crashed && { source: { kind: "api", client: SessionPause.REFUSAL_CODE } as const }) })
      if (!crashed) yield* takeOver(child.id)
      if (replaced === "an unpause after a takeover") yield* prompts.unpause({ sessionID: child.id }).pipe(Effect.flip)
      else expect(yield* prompts.recoverParkedChildren()).toBe(1)
      expect(yield* pauses.get(child.id)).toMatchObject({ source: { kind: "api", client: "parked-child-recovery" },
        recovery: crashed ? "never-dispatched" : "outcome-unknown", held })
    })),
  )
}

for (const code of parkCodes) for (const step of ["first", "later", "first after a takeover"] as const) {
  it.instance(`reconciles a crashed owner's claimed receipt under a park by ${code} from a ${step} step`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const pauses = yield* SessionPause.Service
      const { child, handoff } = yield* lostBeforeDispatch(fixture, `parked-${code}-${step}`)
      const session = yield* sessions.get(child.id)
      const crashed = { owner: "crashed-owner", pid: Bun.spawnSync(["true"]).pid, host: "previous-boot", machineId, startedAt: Date.now() - 60_000 }
      const journal = ParkedChildResubmission.receipts(session) ?? []
      const claimed = journal.find((entry) => entry.messageID === handoff.messageID)
      if (!claimed) return yield* Effect.die(new Error("missing handoff receipt"))
      yield* ParkedChildResubmission.write(sessions, session, journal.map((entry) =>
        entry === claimed ? { ...entry, state: "claimed" as const, waiterOwner: crashed } : entry))
      expect(yield* pauses.get(child.id)).toBeUndefined()
      const refusedAssistantID = MessageID.ascending()
      const message = "No routable Claude account: fixture"
      yield* pauses.write(child.id, { at: Date.now(), mode: "soft", state: "paused", stoppedAt: Date.now(),
        source: { kind: "api", client: code }, reason: SessionPause.parkReason(message, code),
        error: { code, message, api_error: null, model: { providerID: target.providerID, modelID: target.modelID },
          retryMessageID: handoff.messageID,
          ...(step !== "later" && { resubmissionEvidence: { kind: "first-step-no-effects", retryUserID: handoff.messageID,
            refusedAssistantID, sourceDigest: claimed.sourceDigest } }) } })
      if (step === "first after a takeover") {
        const { db } = yield* Database.Service
        const home = { sessionId: child.id, jobId: "takeover-fixture", machineId, machine: "mini", sourceMachineId: "previous-home",
          source: "previous", at: Date.now(), epoch: 1 }
        yield* db.update(SessionTable).set({
          metadata: sql`json_set(${SessionTable.metadata}, '$.vibeterm.transferHome', json(${JSON.stringify(home)}))`,
        }).where(eq(SessionTable.id, child.id)).run()
      }

      expect(yield* prompts.recoverParkedChildren()).toBe(1)
      const pause = yield* pauses.get(child.id)
      const settled = ParkedChildResubmission.receipts(yield* sessions.get(child.id))?.find(({ messageID }) => messageID === handoff.messageID)
      expect(settled?.state).toBe("settled")
      if (step === "first") {
        expect(pause).toMatchObject({ source: { kind: "api", client: "parked-child-recovery" }, recovery: "never-dispatched",
          error: { code, model: { providerID: target.providerID }, retryMessageID: handoff.messageID,
            resubmissionEvidence: { kind: "never-dispatched", retryUserID: handoff.messageID, refusedAssistantID } } })
        expect(settled?.recovery).toBe("never-dispatched")
      } else if (step === "first after a takeover") {
        // The old home may have claimed and sent it again after this copy was taken: it is never sent from here.
        expect(pause).toMatchObject({ source: { kind: "api", client: "parked-child-recovery" }, recovery: "outcome-unknown" })
        expect(pause?.error).toBeUndefined()
        expect(settled?.recovery).toBe("outcome-unknown")
        expect(yield* prompts.unpause({ sessionID: child.id }).pipe(Effect.flip)).toMatchObject({ _tag: "PauseChangedError" })
      } else {
        expect(pause?.source).toEqual({ kind: "api", client: code })
        expect(settled?.recovery).toBeUndefined()
      }
      expect(yield* prompts.recoverParkedChildren()).toBe(0)
      expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)).toEqual(["openai"])
    })),
  )
}

for (const mode of ["text", "json_schema", "json_schema without permission"] as const) {
it.instance(`keeps an OMO explore input's constraints on the selected route (${mode})`, () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const parent = yield* sessions.create({ title: "Parent" })
    const child = yield* sessions.create({ parentID: parent.id, title: "Explore" })
    const originalID = MessageID.ascending()
    const tools = { bash: false, glob: false, grep: false, list: false, webfetch: false, websearch: false,
      read: true, ...(mode === "json_schema" && { StructuredOutput: true }) }
    const system = "Only report findings from the allowed read tool."
    const schema = { type: "object", properties: { finding: { type: "string" } }, required: ["finding"] }
    const format = mode === "text" ? new SessionV1.OutputFormatText({ type: "text" }) :
      new SessionV1.OutputFormatJsonSchema({ type: "json_schema", schema, retryCount: 0 })
    const output = { finding: "Read-only result" }
    fixture.enqueue("openai", { refusal: "quota_exhausted" })
    fixture.enqueue("anthropic", mode === "text" ? output.finding : { tool: { name: "StructuredOutput", input: output } })
    const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source,
      variant: source.variant, agent: "explore", tools, system, format,
      promptOrigin: { client: "oh-my-openagent", version: "1.2.3", purpose: "subagent" },
      parts: [{ type: "text", text: "Inspect the fixture without edits." }] }).pipe(Effect.forkChild)
    const handoff = yield* request(child.id, originalID, { model: target, operationID: "explore", agent: "explore", waiter })
    const original = (yield* sessions.messages({ sessionID: child.id })).find(({ info }) => info.id === originalID)
    const permission = (yield* sessions.get(child.id)).permission
    expect(permission).toEqual(Object.entries(tools).map(([permission, enabled]) => ({
      permission, pattern: "*", action: enabled ? "allow" : "deny",
    })))

    const admission = yield* prompts.resubmitParkedChild(handoff)
    if (mode === "json_schema without permission") {
      expect(admission).toEqual({ kind: "refused", code: "unsafe" })
      expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)).toEqual(["openai"])
      return
    }
    expect(admission).toMatchObject({ kind: "accepted", messageID: handoff.messageID })

    const result = yield* awaitWithTimeout(Fiber.join(waiter), "the linked explore turn never returned", "10 seconds")
    expect(result.info).toMatchObject({ parentID: handoff.messageID, ...(mode === "json_schema" && { structured: output }) })
    const messages = yield* sessions.messages({ sessionID: child.id })
    expect(messages.find(({ info }) => info.id === originalID)).toEqual(original)
    expect(messages.find(({ info }) => info.id === handoff.messageID)).toMatchObject({
      info: { resubmittedFrom: originalID, model: target, tools, system,
        format: mode === "text" ? { type: "text" } : { type: "json_schema", schema, retryCount: 0 } }, parts: [],
    })
    expect((yield* sessions.get(child.id)).permission).toEqual(permission)
    const posts = fixture.captured.filter(({ method }) => method === "POST")
    expect(posts.map(({ wire }) => wire)).toEqual(["openai", "anthropic"])
    const body = posts[1]?.body
    expect(JSON.stringify(body?.system)).toContain(system)
    expect(Array.isArray(body?.tools) && body.tools.map((tool) => tool.name).sort())
      .toEqual(mode === "text" ? ["read"] : ["StructuredOutput", "read"])
    if (mode === "json_schema") {
      expect(body?.tool_choice).toMatchObject({ type: "any" })
      expect(body?.tools).toContainEqual(expect.objectContaining({ name: "StructuredOutput", input_schema: expect.objectContaining(schema) }))
    }
  })),
)
}

for (const outcome of ["owner interruption", "late input", "lost before dispatch", "source edit after admission", "source edit before admission", "source edit at dispatch", "unsupported turn options"] as const) {
  it.instance(`does not send a linked input twice when facing ${outcome}`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const parent = yield* sessions.create({ title: "Parent" })
      const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
      const originalID = MessageID.ascending()
      const boundary = yield* Latch.make()
      yield* Effect.addFinalizer(() => boundary.open)
      fixture.enqueue("openai", { refusal: "quota_exhausted" }, "Later queued result")
      fixture.enqueue("anthropic", { wait: Effect.runPromise(boundary.await), text: "Original waiter result" })
      const originalWaiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source,
        variant: source.variant, agent: "general",
        ...(outcome === "unsupported turn options" && { promptOptions: { autoSwitch: "off", autoReturn: "on" } }),
        parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
      const handoff = yield* request(child.id, originalID, { model: target, operationID: "exact-boundary", waiter: originalWaiter })
      if (outcome === "source edit at dispatch") {
        const original = (yield* sessions.messages({ sessionID: child.id })).find(({ info }) => info.id === originalID)
        const part = original?.parts.find((entry) => entry.type === "text")
        if (!part) return yield* Effect.die(new Error("fixture source text is missing"))
        const events = yield* EventV2Bridge.Service
        const decode = Schema.decodeUnknownSync(SessionV1.Event.MessageUpdated.data)
        const off = yield* events.listen((event) => {
          if (event.type !== SessionV1.Event.MessageUpdated.type) return Effect.void
          const { info } = decode(event.data)
          return info.role === "assistant" && info.parentID === handoff.messageID && !info.time.completed ?
            sessions.updatePart({ ...part, text: "Edited after model history preparation" }).pipe(Effect.asVoid) : Effect.void
        })
        yield* Effect.addFinalizer(() => off)
      }
      if (outcome === "source edit before admission") {
        const original = (yield* sessions.messages({ sessionID: child.id })).find(({ info }) => info.id === originalID)
        const part = original?.parts.find((entry) => entry.type === "text")
        if (!part) return yield* Effect.die(new Error("fixture source text is missing"))
        yield* sessions.updatePart({ ...part, text: "Edited after park" })
        expect(yield* prompts.resubmitParkedChild(handoff)).toEqual({ kind: "refused", code: "unsafe" })
        expect((yield* sessions.messages({ sessionID: child.id })).some(({ info }) => info.id === handoff.messageID)).toBe(false)
        expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)).toEqual(["openai"])
        return
      }
      if (outcome === "unsupported turn options") {
        expect(yield* prompts.resubmitParkedChild(handoff)).toEqual({ kind: "refused", code: "unsupported-route" })
        expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)).toEqual(["openai"])
        return
      }
      if (outcome === "source edit after admission") {
        const original = (yield* sessions.messages({ sessionID: child.id })).find(({ info }) => info.id === originalID)
        const part = original?.parts.find((entry) => entry.type === "text")
        if (!part) return yield* Effect.die(new Error("fixture source text is missing"))
        const events = yield* EventV2Bridge.Service
        const decode = Schema.decodeUnknownSync(SessionPause.Event.Updated.data)
        const off = yield* events.listen((event) => {
          if (event.type !== SessionPause.Event.Updated.type) return Effect.void
          const update = decode(event.data)
          return update.sessionID === child.id && update.pause === null ?
            sessions.updatePart({ ...part, text: "Edited before exact dispatch" }).pipe(Effect.asVoid) : Effect.void
        })
        yield* Effect.addFinalizer(() => off)
      }
      let cancelling = true
      if (outcome === "lost before dispatch") {
        const events = yield* EventV2Bridge.Service
        const decode = Schema.decodeUnknownSync(SessionPause.Event.Updated.data)
        const off = yield* events.listen((event) => {
          if (!cancelling || event.type !== SessionPause.Event.Updated.type) return Effect.void
          const update = decode(event.data)
          return update.sessionID === child.id && update.pause === null ? prompts.cancel(child.id) : Effect.void
        })
        yield* Effect.addFinalizer(() => off)
      }
      expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
      if (outcome === "source edit at dispatch") {
        const pauses = yield* SessionPause.Service
        const pause = yield* pollWithTimeout(pauses.get(child.id), "the final claim left a stranded receipt instead of re-parking", "3 seconds")
        expect(pause.reason).toContain("changed after admission")
        expect(yield* prompts.resubmitParkedChild(handoff)).toEqual({ kind: "refused", code: "source-changed" })
        expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)).toEqual(["openai"])
        const next = yield* request(child.id, handoff.messageID, { model: target, operationID: "retry-after-review" })
        expect(yield* prompts.resubmitParkedChild(next)).toMatchObject({ kind: "accepted", messageID: next.messageID })
        yield* boundary.open
        const result = yield* awaitWithTimeout(Fiber.join(originalWaiter), "explicit recovery never answered", "10 seconds")
        expect(result.info).toMatchObject({ role: "assistant", parentID: next.messageID, providerID: target.providerID })
        expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)).toEqual(["openai", "anthropic"])
        expect(JSON.stringify(fixture.captured.find(({ wire }) => wire === "anthropic")?.body)).toContain("Edited after model history preparation")
        expect(yield* prompts.resubmitParkedChild(handoff)).toEqual({ kind: "refused", code: "source-changed" })
        return
      }
      if (outcome === "source edit after admission") {
        const pauses = yield* SessionPause.Service
        const pause = yield* pollWithTimeout(pauses.get(child.id), "changed source did not re-park the handoff", "3 seconds")
        expect(pause.reason).toContain("changed after admission")
        expect(pause.error?.resubmissionEvidence?.retryUserID).toBe(handoff.messageID)
        expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)).toEqual(["openai"])
        return
      }
      if (outcome === "lost before dispatch") {
        yield* Fiber.await(originalWaiter)
        // Only the handoff is cut short; the unpause below clears a pause too and must run.
        cancelling = false
        expect((yield* prompts.loop({ sessionID: child.id }).pipe(Effect.exit))._tag).toBe("Failure")
        expect(yield* prompts.resubmitParkedChild(handoff)).toEqual({ kind: "accepted", messageID: handoff.messageID, dispatch: "pending" })
        const pauses = yield* SessionPause.Service
        expect(yield* pauses.get(child.id)).toMatchObject({ recovery: "never-dispatched", reason: expect.stringContaining("before sending"),
          error: { resubmissionEvidence: { kind: "never-dispatched", retryUserID: handoff.messageID } } })
        expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)).toEqual(["openai"])
        yield* boundary.open
        // The TUI sends its current agent and model with every unpause.
        const tui = { agent: "general", model: { providerID: source.providerID, modelID: source.modelID, variant: source.variant } }
        expect(yield* prompts.unpause({ sessionID: child.id, source: { kind: "tui" }, selection: tui })).toMatchObject({ changed: true })
        const reply = yield* pollWithTimeout(sessions.messages({ sessionID: child.id }).pipe(Effect.map((messages) =>
          messages.find(({ info }) => info.role === "assistant" && info.parentID === handoff.messageID && info.time.completed))),
          "the unpaused linked input never answered", "10 seconds")
        expect(reply.info).toMatchObject({ providerID: target.providerID, modelID: target.modelID })
        expect(ParkedChildResubmission.receipts(yield* sessions.get(child.id))?.find(({ messageID }) => messageID === handoff.messageID))
          .toMatchObject({ state: "settled" })
        expect(yield* pauses.get(child.id)).toBeUndefined()
        expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)).toEqual(["openai", "anthropic"])
        return
      }
      yield* pollWithTimeout(Effect.sync(() => fixture.captured.find(({ wire }) => wire === "anthropic")),
        "the provider did not receive the claimed input", "10 seconds")
      expect(yield* prompts.resubmitParkedChild(handoff)).toEqual({ kind: "accepted", messageID: handoff.messageID, dispatch: "claimed" })

      if (outcome === "owner interruption") {
        yield* prompts.cancel(child.id)
        yield* Fiber.await(originalWaiter)
        yield* boundary.open
        expect((yield* prompts.loop({ sessionID: child.id }).pipe(Effect.exit))._tag).toBe("Success")
        expect(yield* prompts.resubmitParkedChild(handoff)).toEqual({ kind: "accepted", messageID: handoff.messageID, dispatch: "claimed" })
        expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)).toEqual(["openai", "anthropic"])
        const pauses = yield* SessionPause.Service
        const recovered = yield* pauses.get(child.id)
        if (!recovered) return yield* Effect.die(new Error("missing recovery pause"))
        expect(recovered.recovery).toBe("outcome-unknown")
        expect(recovered.reason).toContain("may already have run")
        expect(recovered.reason).toContain("Relaunch the subagent")
        expect(recovered.error).toBeUndefined()
        expect(yield* prompts.resubmitParkedChild(handoff)).toEqual({ kind: "accepted", messageID: handoff.messageID, dispatch: "claimed" })
        expect(yield* pauses.get(child.id)).toEqual(recovered)
        expect(yield* prompts.unpause({ sessionID: child.id }).pipe(Effect.flip)).toMatchObject({ _tag: "PauseChangedError" })
        const next = { ...handoff, expectedPauseAt: recovered.at, expectedPauseSource: recovered.source,
          messageID: MessageID.ascending(), operationID: "explicit-recovery", selection: { agent: "general", model: source } }
        expect(yield* prompts.resubmitParkedChild(next)).toMatchObject({ kind: "refused" })
        expect(yield* pauses.get(child.id)).toEqual(recovered)
        expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)).toEqual(["openai", "anthropic"])
        return
      }
      const later = MessageID.ascending()
      const admitted = yield* Deferred.make<void, SessionPrompt.AdmissionError>()
      const laterWaiter = yield* prompts.prompt({ sessionID: child.id, messageID: later, model: source, variant: source.variant, agent: "general",
        parts: [{ type: "text", text: "Late competing explicit input" }] }, admitted).pipe(Effect.forkChild)
      yield* awaitWithTimeout(Deferred.await(admitted), "late input was not admitted", "10 seconds")
      yield* boundary.open
      const result = yield* awaitWithTimeout(Fiber.join(originalWaiter), "the existing waiter was stranded", "10 seconds")
      expect(result.info).toMatchObject({ role: "assistant", parentID: handoff.messageID, providerID: target.providerID })
      expect(result.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Original waiter result" }))
      const laterResult = yield* awaitWithTimeout(Fiber.join(laterWaiter), "the later waiter was stranded", "10 seconds")
      expect(laterResult.info).toMatchObject({ role: "assistant", parentID: later, providerID: source.providerID })
      expect(laterResult.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Later queued result" }))
      const laterCall = yield* pollWithTimeout(Effect.sync(() => fixture.captured.filter(({ wire }) => wire === "openai")[1]),
        "later input did not run separately", "10 seconds")
      expect(JSON.stringify(laterCall.body)).toContain("Late competing explicit input")
      expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)).toEqual(["openai", "anthropic", "openai"])
    })),
  )
}

// The pause over a linked input whose source changed names the chosen route, but it holds the input, not the route: only a
// resubmission can lift it.
it.instance("a prompt on another route waits under the pause of a linked input whose source changed", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const pauses = yield* SessionPause.Service
    const parent = yield* sessions.create({ title: "Parent" })
    const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
    const originalID = MessageID.ascending()
    fixture.enqueue("openai", { refusal: "quota_exhausted" }, "Never asked for")
    const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
      agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
    const handoff = yield* request(child.id, originalID, { model: target, operationID: "changed-source-holds", waiter })
    const part = (yield* sessions.messages({ sessionID: child.id })).find(({ info }) => info.id === originalID)?.parts.find((entry) => entry.type === "text")
    if (!part) return yield* Effect.die(new Error("fixture source text is missing"))
    const decode = Schema.decodeUnknownSync(SessionPause.Event.Updated.data)
    const off = yield* (yield* EventV2Bridge.Service).listen((event) => {
      if (event.type !== SessionPause.Event.Updated.type) return Effect.void
      const update = decode(event.data)
      return update.sessionID === child.id && update.pause === null
        ? sessions.updatePart({ ...part, text: "Edited before exact dispatch" }).pipe(Effect.asVoid) : Effect.void
    })
    expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
    const paused = yield* pollWithTimeout(pauses.get(child.id), "the changed source did not pause the child again", "10 seconds")
    yield* off
    expect(paused).toMatchObject({ recovery: "source-changed", error: { model: { providerID: target.providerID } } })
    const automated = MessageID.ascending()
    const admitted = yield* Deferred.make<void, SessionPrompt.AdmissionError>()
    yield* prompts.prompt({ sessionID: child.id, messageID: automated, model: source, variant: source.variant, agent: "general",
      parts: [{ type: "text", text: "An automated prompt on another route" }] }, admitted).pipe(Effect.forkChild)
    yield* awaitWithTimeout(Deferred.await(admitted), "the automated prompt was not admitted", "10 seconds")
    const held = yield* pollWithTimeout(pauses.get(child.id).pipe(Effect.map((pause) =>
      pause?.held?.some(({ messageID }) => messageID === automated) ? pause : undefined)), "the pause did not hold the automated prompt", "10 seconds")
    expect(held).toMatchObject({ at: paused.at, recovery: "source-changed" })
    expect(postsOf(fixture)).toEqual(["openai"])
  })),
)

for (const ending of ["provider error", "abort"] as const) {
  it.instance(`settles a handoff step that ends by ${ending} while a late caller waits`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const pauses = yield* SessionPause.Service
      const parent = yield* sessions.create({ title: "Parent" })
      const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
      const originalID = MessageID.ascending()
      const boundary = yield* Latch.make()
      yield* Effect.addFinalizer(() => boundary.open)
      fixture.enqueue("openai", { refusal: "quota_exhausted" }, "Later queued result")
      fixture.enqueue("anthropic", { wait: Effect.runPromise(boundary.await), claudeFailure: "invalid-request" })
      const originalWaiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source,
        variant: source.variant, agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
      const handoff = yield* request(child.id, originalID, { model: target, operationID: `ending-${ending}`, waiter: originalWaiter })
      expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
      yield* pollWithTimeout(Effect.sync(() => fixture.captured.find(({ wire }) => wire === "anthropic")),
        "the provider did not receive the claimed input", "10 seconds")
      const later = MessageID.ascending()
      const admitted = yield* Deferred.make<void, SessionPrompt.AdmissionError>()
      const laterWaiter = yield* prompts.prompt({ sessionID: child.id, messageID: later, model: source, variant: source.variant, agent: "general",
        parts: [{ type: "text", text: "Late competing explicit input" }] }, admitted).pipe(Effect.forkChild)
      yield* awaitWithTimeout(Deferred.await(admitted), "late input was not admitted", "10 seconds")
      const receipt = () => sessions.get(child.id).pipe(Effect.map((session) =>
        ParkedChildResubmission.receipts(session)?.find(({ messageID }) => messageID === handoff.messageID)))

      if (ending === "abort") {
        yield* prompts.cancel(child.id)
        yield* awaitWithTimeout(Fiber.await(originalWaiter), "the cancelled waiter never ended", "10 seconds")
        yield* awaitWithTimeout(Fiber.await(laterWaiter), "the cancelled late caller never ended", "10 seconds")
        yield* boundary.open
        const pause = yield* pollWithTimeout(pauses.get(child.id), "an aborted handoff left its receipt open with no pause", "5 seconds")
        expect(pause).toMatchObject({ recovery: "outcome-unknown", source: { kind: "api", client: "parked-child-recovery" } })
        expect(yield* receipt()).toMatchObject({ state: "settled", recovery: "outcome-unknown" })
        expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)).toEqual(["openai", "anthropic"])
        return
      }

      yield* boundary.open
      const result = yield* awaitWithTimeout(Fiber.join(originalWaiter), "the waiter of the failed step was stranded", "10 seconds")
      expect(result.info).toMatchObject({ role: "assistant", parentID: handoff.messageID, providerID: target.providerID,
        error: expect.anything() })
      expect(yield* receipt()).toMatchObject({ state: "settled" })
      const laterResult = yield* awaitWithTimeout(Fiber.join(laterWaiter), "the later waiter was stranded", "10 seconds")
      expect(laterResult.info).toMatchObject({ role: "assistant", parentID: later, providerID: source.providerID })
      expect(laterResult.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Later queued result" }))
      expect(yield* pauses.get(child.id)).toBeUndefined()
      expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)).toEqual(["openai", "anthropic", "openai"])
    })),
  )
}

// A parent whose task call is aborted (its person pressed ESC, or the call was interrupted) cancels the child, as the task tool
// does through ops.cancel: no endsTurn. The child's prompt then has only the cancelled step as its newest reply.
const cancelledEarlier = Effect.fnUntraced(function* (fixture: ReturnType<typeof createProviderFixture>, childID: Session.Info["id"],
  during: "a step" | "an automatic compaction") {
  const prompts = yield* SessionPrompt.Service
  const held = yield* Latch.make()
  yield* Effect.addFinalizer(() => held.open)
  if (during === "a step") fixture.enqueue("openai", { text: "Never stored", wait: Effect.runPromise(held.await) })
  else fixture.enqueue("openai", { tool: glob, inputTokens: 99_000 }, { text: "Never stored", wait: Effect.runPromise(held.await) })
  const earlierID = MessageID.ascending()
  const earlier = yield* prompts.prompt({ sessionID: childID, messageID: earlierID, model: source, variant: source.variant, agent: "general",
    parts: [{ type: "text", text: "The work the parent stopped" }] }).pipe(Effect.forkChild)
  yield* pollWithTimeout(Effect.sync(() => (during === "a step"
    ? fixture.captured.some(({ method, wire }) => method === "POST" && wire === "openai")
    : fixture.captured.some(isSummary)) ? true : undefined), `the earlier ${during} never started`, "10 seconds")
  yield* prompts.cancel(childID)
  yield* awaitWithTimeout(Fiber.await(earlier), "the cancelled caller never returned", "10 seconds")
  return earlierID
})

const repliesTo = (sessionID: Session.Info["id"], messageID: MessageID) => Effect.gen(function* () {
  const sessions = yield* Session.Service
  return (yield* sessions.messages({ sessionID })).flatMap(({ info }) => info.role === "assistant" && info.parentID === messageID ? [info.id] : [])
})

// After the parent's abort, the parent's next task call on the same child is refused and parks; resubmitting it on another
// route is admitted. The linked step runs once, the parent gets its answer once, and the stopped work does not come back.
it.instance("a child whose parent aborted its task call during a step has its next input resubmitted, which runs once", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const pauses = yield* SessionPause.Service
    const parent = yield* sessions.create({ title: "Parent" })
    const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
    const earlierID = yield* cancelledEarlier(fixture, child.id, "a step")
    const stopped = yield* repliesTo(child.id, earlierID)
    fixture.enqueue("openai", { refusal: "quota_exhausted" })
    fixture.enqueue("anthropic", "Linked answer")
    const originalID = MessageID.ascending()
    const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
      agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
    const handoff = yield* request(child.id, originalID, { model: target, operationID: "after-parent-abort-step", waiter })
    expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
    const result = yield* awaitWithTimeout(Fiber.join(waiter), "the linked turn never answered its waiter", "20 seconds")
    expect(result.info).toMatchObject({ role: "assistant", providerID: target.providerID, finish: "stop" })
    expect(result.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Linked answer" }))
    const linkedSteps = fixture.captured.filter((post) => post.method === "POST" && post.wire === "anthropic" && !isSummary(post))
    expect(linkedSteps).toHaveLength(1)
    // Nothing of the stopped work runs again: the refusal and the one linked step are the only requests after it.
    expect(postsOf(fixture)).toEqual(["openai", "openai", "anthropic"])
    expect(JSON.stringify(linkedSteps[0]?.body)).not.toContain("Continue if you have next steps")
    const messages = yield* sessions.messages({ sessionID: child.id })
    expect(messages.filter(({ parts }) => parts.some((part) => part.type === "text" && part.text === "Linked answer"))).toHaveLength(1)
    expect(yield* repliesTo(child.id, earlierID)).toEqual(stopped)
    expect(yield* pauses.get(child.id)).toBeUndefined()
  })),
)

// KNOWN LIMIT, not the wanted result: a child whose context is full compacts before the first step of its next prompt, and
// that pass counts as the run's first step. When the provider then refuses the real first step, the child parks without
// resubmission evidence, so a resubmission is refused and the child has to be relaunched. Nothing is sent. The follow-up
// that counts compaction passes apart turns this into an admission.
it.instance("known limit: a child whose parent aborted its task call during an automatic compaction parks without resubmission evidence, and nothing is resubmitted", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const pauses = yield* SessionPause.Service
    const parent = yield* sessions.create({ title: "Parent" })
    const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
    yield* cancelledEarlier(fixture, child.id, "an automatic compaction")
    // The child is still full: its summary is refused, and then the step itself.
    fixture.enqueue("openai", { refusal: "quota_exhausted" }, { refusal: "quota_exhausted" })
    fixture.enqueue("anthropic", "Never sent")
    yield* prompts.prompt({ sessionID: child.id, model: source, variant: source.variant, agent: "general",
      parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
    const parked = yield* pollWithTimeout(pauses.get(child.id).pipe(Effect.map((pause) =>
      pause?.state === "paused" && pause.stoppedAt !== undefined && pause.waiter ? pause : undefined)), "the full child did not stop at its refused step", "10 seconds")
    expect(parked.source).toMatchObject({ kind: "api", client: SessionPause.REFUSAL_CODE })
    const retryUserID = parked.error?.retryMessageID
    if (!retryUserID) return yield* Effect.die(new Error("the park names no refused input"))
    const refused = (yield* sessions.messages({ sessionID: child.id })).find(({ info }) => info.id === retryUserID)
    expect(refused?.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Exact child request" }))
    expect(parked.error?.resubmissionEvidence).toBeUndefined()
    const sent = postsOf(fixture)
    expect(sent).toEqual(["openai", "openai summary", "openai summary", "openai"])
    expect(yield* prompts.resubmitParkedChild({ sessionID: child.id, expectedPauseAt: parked.at, expectedPauseSource: parked.source,
      retryUserID, refusedAssistantID: MessageID.ascending(), operationID: "full-child", messageID: MessageID.ascending(),
      selection: { agent: "general", model: target },
      fence: { machineId, authority: { kind: "execution", epoch: 0 }, deadlineMs: Date.now() + 30_000 },
    })).toEqual({ kind: "refused", code: "unsafe" })
    expect(yield* pauses.get(child.id)).toEqual(parked)
    expect(postsOf(fixture)).toEqual(sent)
  }), autoCompact),
)

// A final recovery pause after such an admission: the prompt the parent's abort cancelled gets no relaunch answer, and no
// caller gets its old cancel as the answer, also when the history is dated ahead of this machine's clock.
for (const clock of queuedClocks) {
  it.instance(`a prompt the parent's abort cancelled before a linked input gets no relaunch answer, and no caller gets its cancel, with ${clock}`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const parent = yield* sessions.create({ title: "Parent" })
      const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
      const boundary = yield* Latch.make()
      yield* Effect.addFinalizer(() => boundary.open)
      const earlierID = yield* cancelledEarlier(fixture, child.id, "a step")
      fixture.enqueue("openai", { refusal: "quota_exhausted" })
      fixture.enqueue("anthropic", { wait: Effect.runPromise(boundary.await), refusal: "quota_exhausted", claudeFailure: "missing-proof" })
      const originalID = MessageID.ascending()
      const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
        agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
      const handoff = yield* request(child.id, originalID, { model: target, operationID: `cancelled-before-final-${clock}`, waiter })
      const stopped = yield* repliesTo(child.id, earlierID)
      expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
      yield* pollWithTimeout(Effect.sync(() => fixture.captured.find(({ wire }) => wire === "anthropic")),
        "the provider did not receive the claimed input", "10 seconds")
      yield* shiftHistory(child.id, clock === clocks[0] ? 0 : HOUR, new Set([earlierID, ...stopped]))
      const queued = [MessageID.ascending(), MessageID.ascending()]
      const callers: Fiber.Fiber<SessionV1.WithParts, unknown>[] = []
      for (const [index, messageID] of queued.entries())
        callers.push(yield* prompts.prompt({ sessionID: child.id, messageID, model: source, variant: source.variant, agent: "general",
          parts: [{ type: "text", text: `Prompt ${index + 1} queued behind the linked turn` }] }).pipe(Effect.forkChild))
      yield* writtenStraight(clock, child.id, queued)
      yield* boundary.open
      yield* expectRelaunchReply(waiter, child.id, handoff.messageID)
      const reason = (yield* (yield* SessionPause.Service).get(child.id))?.reason
      for (const caller of callers) {
        const answer = yield* awaitWithTimeout(Fiber.join(caller), "a queued prompt's caller was never answered", "10 seconds")
        expect(answer.info).toMatchObject({ role: "assistant", finish: "error", error: { name: "UnknownError", data: { message: reason } } })
        expect(answer.info.role === "assistant" && answer.info.parentID).not.toBe(earlierID)
      }
      yield* expectStranded(child.id, queued)
      expect(yield* repliesTo(child.id, earlierID)).toEqual(stopped)
    })),
  )
}

/** An earlier exchange of the child, stored as its owner left it. */
const storedEarlier = Effect.fnUntraced(function* (sessionID: Session.Info["id"], kind: "cut by a shutdown" | "left by a killed engine" |
  "asking for more" | "a /compact an automatic one served" | "a cancelled /compact" | "a subtask command that ran") {
  const sessions = yield* Session.Service
  const user = (parts: readonly Record<string, unknown>[]) => Effect.gen(function* () {
    const info = yield* sessions.createMessage({ id: MessageID.ascending(), sessionID, role: "user", time: { created: Date.now() }, agent: "general", model: source })
    for (const part of parts) yield* sessions.updatePart({ id: PartID.ascending(), messageID: info.id, sessionID, ...part } as SessionV1.Part)
    return info
  })
  const reply = (parentID: MessageID, extra: Partial<SessionV1.Assistant>, parts: readonly Record<string, unknown>[] = []) => Effect.gen(function* () {
    const info = yield* sessions.createMessage({ id: MessageID.ascending(), role: "assistant", parentID, sessionID, mode: "general", agent: "general",
      path: { cwd: "/", root: "/" }, cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      modelID: source.modelID, providerID: source.providerID, time: { created: Date.now(), completed: Date.now() }, ...extra } as SessionV1.Assistant)
    for (const part of parts) yield* sessions.updatePart({ id: PartID.ascending(), messageID: info.id, sessionID, ...part } as SessionV1.Part)
    return info
  })
  const text = (value: string) => ({ type: "text", text: value })
  const tool = (name: string) => ({ type: "tool", callID: `call_${name}_${Date.now()}`, tool: name,
    state: { status: "completed", input: {}, output: "done", title: name, metadata: {}, time: { start: 1, end: 2 } } })
  const work = yield* user([text("Earlier work")])
  if (kind === "cut by a shutdown")
    yield* reply(work.id, { error: new SessionV1.AbortedError({ message: "Aborted", cause: "dispose" }).toObject() })
  else if (kind === "left by a killed engine") yield* reply(work.id, { time: { created: Date.now() } })
  else if (kind === "asking for more") yield* reply(work.id, { finish: "tool-calls" }, [tool("glob")])
  else {
    yield* reply(work.id, { finish: "stop" }, [text("Earlier answer")])
    if (kind === "a /compact an automatic one served") {
      yield* user([{ type: "compaction", auto: false }])
      const automatic = yield* user([{ type: "compaction", auto: true }])
      yield* reply(automatic.id, { summary: true, mode: "compaction", agent: "compaction", finish: "stop" }, [text("The summary")])
    } else if (kind === "a cancelled /compact") {
      const typed = yield* user([{ type: "compaction", auto: false },
        { type: "text", text: "", ignored: true, synthetic: true, metadata: { compaction_canceled: "stop" } }])
      yield* reply(typed.id, { summary: true, mode: "compaction", agent: "compaction",
        error: new SessionV1.AbortedError({ message: "Aborted", cause: "cancel" }).toObject() })
    } else {
      const command = yield* user([{ type: "subtask", agent: "general", description: "inspect", command: "inspect", prompt: "look into it" }])
      yield* reply(command.id, { finish: "tool-calls" }, [tool("task")])
      const summarize = yield* user([{ ...text("Summarize the task tool output above and continue with your task."), synthetic: true }])
      yield* reply(summarize.id, { finish: "stop" }, [text("Summarized")])
    }
  }
})

// What an earlier exchange leaves decides whether a later resubmission in the child may skip over it: a turn that is over
// does not compete, one that is still open does.
for (const [kind, admitted] of [
  ["a /compact an automatic one served", true], ["a cancelled /compact", true], ["a subtask command that ran", true],
  ["cut by a shutdown", false], ["left by a killed engine", false], ["asking for more", false],
] as const) {
  it.instance(`a resubmission after an earlier exchange ${kind} is ${admitted ? "admitted" : "refused as competing input"}`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const parent = yield* sessions.create({ title: "Parent" })
      const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
      yield* storedEarlier(child.id, kind)
      fixture.enqueue("openai", { refusal: "quota_exhausted" })
      fixture.enqueue("anthropic", "Linked answer")
      const originalID = MessageID.ascending()
      const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
        agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
      const handoff = yield* request(child.id, originalID, { model: target, operationID: `after-earlier-${kind}`, waiter })
      if (!admitted) {
        expect(yield* prompts.resubmitParkedChild(handoff)).toEqual({ kind: "refused", code: "competing-input" })
        return
      }
      expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
      const result = yield* awaitWithTimeout(Fiber.join(waiter), "the linked turn never answered its waiter", "20 seconds")
      expect(result.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Linked answer" }))
      expect(fixture.captured.filter(({ method }) => method === "POST").map(({ wire }) => wire)).toEqual(["openai", "anthropic"])
    })),
  )
}

/** Stores a user message of the child as another process would, with no run started for it. */
const storeInput = Effect.fnUntraced(function* (sessionID: Session.Info["id"], parts: readonly Record<string, unknown>[],
  extra: Partial<SessionV1.User> = {}) {
  const sessions = yield* Session.Service
  const info = yield* sessions.createMessage({ id: MessageID.ascending(), sessionID, role: "user", time: { created: Date.now() },
    agent: "general", model: source, ...extra } as SessionV1.User)
  for (const part of parts) yield* sessions.updatePart({ id: PartID.ascending(), messageID: info.id, sessionID, ...part } as SessionV1.Part)
  return info
})
// A compaction request before the refused prompt that no summary with a finish answered still waits: the loop takes it up
// first, so it competes whatever it has. Stored before the refused prompt after the park, as a history with a summary cut
// off before the refused turn would hold it.
for (const attempt of ["no attempt", "an attempt that failed without a finish"] as const) {
  it.instance(`a waiting /compact stored before the refused prompt, with ${attempt}, keeps a resubmission refused`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const parent = yield* sessions.create({ title: "Parent" })
      const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
      fixture.enqueue("openai", { refusal: "quota_exhausted" })
      const originalID = MessageID.ascending()
      const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
        agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
      const handoff = yield* request(child.id, originalID, { model: target, operationID: `waiting-compact-${attempt}`, waiter })
      const retry = (yield* sessions.messages({ sessionID: child.id })).find(({ info }) => info.id === originalID)?.info
      if (!retry) return yield* Effect.die(new Error("the refused prompt is missing"))
      const at = retry.time.created - 2
      const typed = yield* storeInput(child.id, [{ type: "compaction", auto: false }], { time: { created: at } })
      if (attempt === "an attempt that failed without a finish") {
        const { directory } = yield* TestInstance
        yield* sessions.createMessage({ id: MessageID.ascending(), role: "assistant", parentID: typed.id, sessionID: child.id, summary: true,
          mode: "compaction", agent: "compaction", path: { cwd: directory, root: directory }, cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }, modelID: source.modelID, providerID: source.providerID,
          time: { created: at + 1, completed: at + 1 },
          error: new SessionV1.APIError({ message: "summary refused", isRetryable: false }).toObject() })
      }
      expect(yield* prompts.resubmitParkedChild({ ...handoff, messageID: MessageID.ascending() }))
        .toEqual({ kind: "refused", code: "competing-input" })
    })),
  )
}
const NOTICE = "[vibeterm_metadata]\ncall: vibeterm_prompt_session\nfrom_session: ses_fixture\n[/vibeterm_metadata]\n\nA notice for the child"
const postsOf = (fixture: ReturnType<typeof createProviderFixture>) =>
  fixture.captured.filter(({ method }) => method === "POST").map((post) => `${post.wire}${isSummary(post) ? " summary" : ""}`)

// An input with no reply of its own, stored before the refused prompt, was in the refused step's history, and the linked
// step reads that history again: it does not compete. A queued notice a later turn read under a newer input, and a note
// stored while the child was idle, are the common ones. The note names the child's variant, as a stored delivery does: one
// on another profile that is no machine's input is answered in a turn of its own first.
for (const kind of ["a queued notice a later turn answered", "a note stored while the child was idle"] as const) {
  it.instance(`a resubmission after ${kind} is admitted, and its one linked step reads the notice`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const parent = yield* sessions.create({ title: "Parent" })
      const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
      const notice = kind === "a note stored while the child was idle"
        ? (yield* prompts.prompt({ sessionID: child.id, noReply: true, model: source, variant: source.variant, agent: "general",
          parts: [{ type: "text", text: NOTICE }] })).info
        : yield* storeInput(child.id, [{ type: "text", text: NOTICE }])
      if (kind === "a queued notice a later turn answered") {
        const later = yield* storeInput(child.id, [{ type: "text", text: "Earlier work" }])
        const { directory } = yield* TestInstance
        const step = yield* sessions.createMessage({ id: MessageID.ascending(), role: "assistant", parentID: later.id, sessionID: child.id,
          mode: "general", agent: "general", path: { cwd: directory, root: directory }, cost: 0, finish: "stop",
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }, modelID: source.modelID, providerID: source.providerID,
          time: { created: Date.now(), completed: Date.now() } })
        yield* sessions.updatePart({ id: PartID.ascending(), messageID: step.id, sessionID: child.id, type: "text", text: "Earlier answer" })
      }
      fixture.enqueue("openai", { refusal: "quota_exhausted" })
      fixture.enqueue("anthropic", "Linked answer")
      const originalID = MessageID.ascending()
      const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
        agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
      const handoff = yield* request(child.id, originalID, { model: target, operationID: `after-${kind}`, waiter })
      expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
      const result = yield* awaitWithTimeout(Fiber.join(waiter), "the linked turn never answered its waiter", "20 seconds")
      expect(result.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Linked answer" }))
      expect(postsOf(fixture)).toEqual(["openai", "anthropic"])
      const linked = fixture.captured.find(({ method, wire }) => method === "POST" && wire === "anthropic")
      expect(JSON.stringify(linked?.body)).toContain("A notice for the child")
      expect((yield* sessions.messages({ sessionID: child.id })).some(({ info }) => info.role === "assistant" && info.parentID === notice.id))
        .toBe(false)
    })),
  )
}

// A final recovery pause after such an admission: an earlier input with no reply of its own that nobody waits on gets no
// relaunch answer, and no caller gets a wrong one. A note asks for no run; a queued input a later finished turn read was
// answered by that turn.
for (const kind of ["a note stored while the child was idle", "a queued input a later finished turn read"] as const) {
  for (const clock of queuedClocks) {
    it.instance(`${kind} before a linked input gets no relaunch answer from a final recovery pause, with ${clock}`, () =>
      withFixture((fixture) => Effect.gen(function* () {
        const sessions = yield* Session.Service
        const prompts = yield* SessionPrompt.Service
        const parent = yield* sessions.create({ title: "Parent" })
        const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
        const boundary = yield* Latch.make()
        yield* Effect.addFinalizer(() => boundary.open)
        const shifted = new Set<string>()
        let notice: SessionV1.Info
        if (kind === "a note stored while the child was idle") {
          notice = (yield* prompts.prompt({ sessionID: child.id, noReply: true, model: source, variant: source.variant, agent: "general",
            parts: [{ type: "text", text: NOTICE }] })).info
        } else {
          notice = yield* storeInput(child.id, [{ type: "text", text: NOTICE }])
          fixture.enqueue("openai", "Earlier answer")
          const earlier = yield* prompts.prompt({ sessionID: child.id, model: source, variant: source.variant, agent: "general",
            parts: [{ type: "text", text: "Earlier work" }] })
          if (earlier.info.role !== "assistant") return yield* Effect.die(new Error("the earlier prompt was not answered"))
          shifted.add(earlier.info.id).add(earlier.info.parentID)
        }
        shifted.add(notice.id)
        fixture.enqueue("openai", { refusal: "quota_exhausted" })
        fixture.enqueue("anthropic", { wait: Effect.runPromise(boundary.await), refusal: "quota_exhausted", claudeFailure: "missing-proof" })
        const originalID = MessageID.ascending()
        const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
          agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
        const handoff = yield* request(child.id, originalID, { model: target, operationID: `${kind}-before-final-${clock}`, waiter })
        expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
        yield* pollWithTimeout(Effect.sync(() => fixture.captured.find(({ wire }) => wire === "anthropic")),
          "the provider did not receive the claimed input", "10 seconds")
        yield* shiftHistory(child.id, clock === clocks[0] ? 0 : HOUR, shifted)
        const queued = [MessageID.ascending(), MessageID.ascending()]
        const callers: Fiber.Fiber<SessionV1.WithParts, unknown>[] = []
        for (const [index, messageID] of queued.entries())
          callers.push(yield* prompts.prompt({ sessionID: child.id, messageID, model: source, variant: source.variant, agent: "general",
            parts: [{ type: "text", text: `Prompt ${index + 1} queued behind the linked turn` }] }).pipe(Effect.forkChild))
        yield* writtenStraight(clock, child.id, queued)
        yield* boundary.open
        yield* expectRelaunchReply(waiter, child.id, handoff.messageID)
        const reason = (yield* (yield* SessionPause.Service).get(child.id))?.reason
        for (const caller of callers) {
          const answer = yield* awaitWithTimeout(Fiber.join(caller), "a queued prompt's caller was never answered", "10 seconds")
          expect(answer.info).toMatchObject({ role: "assistant", finish: "error", error: { name: "UnknownError", data: { message: reason } } })
          expect(answer.info.role === "assistant" && queued.includes(answer.info.parentID)).toBe(true)
        }
        yield* expectStranded(child.id, queued)
        expect(yield* repliesTo(child.id, notice.id)).toEqual([])
      })),
    )
  }
}

// A note stored after a refused linked input competes: nothing has read it. With the clock set back since, the history ahead
// of the clock refuses the resubmission first.
for (const clock of clocks) {
  it.instance(`a note stored after a refused linked input keeps its resubmission refused, with ${clock}`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const parent = yield* sessions.create({ title: "Parent" })
      const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
      fixture.enqueue("openai", { refusal: "quota_exhausted" })
      fixture.enqueue("anthropic", { refusal: "quota_exhausted" })
      const originalID = MessageID.ascending()
      const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
        agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
      const first = yield* request(child.id, originalID, { model: target, operationID: `linked-retry-${clock}`, waiter })
      expect(yield* prompts.resubmitParkedChild(first)).toMatchObject({ kind: "accepted", messageID: first.messageID })
      yield* request(child.id, first.messageID, { model: source, operationID: "refused-again", waiter })
      yield* shiftHistory(child.id, clock === "a history an hour ahead" ? HOUR : 0)
      yield* prompts.prompt({ sessionID: child.id, noReply: true, model: source, variant: source.variant, agent: "general",
        parts: [{ type: "text", text: NOTICE }] })
      const second = yield* request(child.id, first.messageID, { model: source, operationID: `second-${clock}`, waiter })
      expect(yield* prompts.resubmitParkedChild(second))
        .toEqual({ kind: "refused", code: clock === "a history an hour ahead" ? "unsafe" : "competing-input" })
      expect(postsOf(fixture)).toEqual(["openai", "anthropic"])
    })),
  )
}

// Behind rows dated ahead of this machine's clock, a prompt that a program dates by the clock during the linked turn would sort
// before it and never be answered. As a precaution such a child is not resubmitted.
it.instance("a resubmission behind a history dated ahead of this machine's clock is refused, and nothing is sent to the chosen route", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const pauses = yield* SessionPause.Service
    const parent = yield* sessions.create({ title: "Parent" })
    const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
    fixture.enqueue("openai", "An earlier answer", { refusal: "quota_exhausted" })
    fixture.enqueue("anthropic", { claudeFailure: "invalid-request" })
    yield* prompts.prompt({ sessionID: child.id, model: source, variant: source.variant, agent: "general",
      parts: [{ type: "text", text: "An earlier request" }] })
    const earlier = yield* sessions.messages({ sessionID: child.id })
    const originalID = MessageID.ascending()
    const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
      agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
    const handoff = yield* request(child.id, originalID, { model: target, operationID: "history-ahead", waiter })
    for (const { info } of earlier) yield* restamp(info.id, info.time.created + HOUR)
    const parked = yield* pauses.get(child.id)
    expect(yield* prompts.resubmitParkedChild(handoff)).toEqual({ kind: "refused", code: "unsafe" })
    expect(yield* pauses.get(child.id)).toEqual(parked)
    expect(postsOf(fixture)).toEqual(["openai", "openai"])
  })),
)

// This machine's clock, which a test can set back: what the engine stores from then on is dated by it.
const settableClock = Effect.gen(function* () {
  const now = Date.now
  let back = 0
  const clock = spyOn(Date, "now").mockImplementation(() => now() - back)
  yield* Effect.addFinalizer(() => Effect.sync(() => clock.mockRestore()))
  return { setBack: (by: number) => Effect.sync(() => { back = by }) }
})
const storedTimes = Effect.fnUntraced(function* (sessionID: Session.Info["id"]) {
  const { db } = yield* Database.Service
  const rows = yield* db.select({ id: MessageTable.id, at: MessageTable.time_created }).from(MessageTable).where(eq(MessageTable.session_id, sessionID)).all()
  return new Map(rows.map(({ id, at }) => [id, at]))
})
// Nothing stored before the clock was set back has another time now, and everything stored since comes after all of it.
const expectAppended = Effect.fnUntraced(function* (sessionID: Session.Info["id"], before: ReadonlyMap<MessageID, number>) {
  const sessions = yield* Session.Service
  const after = yield* storedTimes(sessionID)
  expect([...before].map(([id]) => after.get(id))).toEqual([...before.values()])
  const newest = Math.max(...before.values())
  const messages = yield* sessions.messages({ sessionID })
  const since = messages.filter(({ info }) => !before.has(info.id))
  expect(since.length).toBeGreaterThan(0)
  expect(since.filter(({ info }) => (after.get(info.id) ?? 0) <= newest).map((msg) => `${msg.info.role}: ${textsOf(msg).join()}`)).toEqual([])
  for (const { info } of messages)
    if (info.role === "assistant") expect(info.time.completed ?? 0).toBeGreaterThanOrEqual(info.time.created)
})
const extraReplies = ["Answer again", ...Array.from({ length: 4 }, () => ({ claudeFailure: "invalid-request" as const }))]

// The clock can also be set back after the admission. A step stored since is dated behind the history all the same, so the turn
// ends once: nothing is sent again. When the clock is right again the next prompt gets its own answer, and the model reads the
// linked answer behind the input it answered.
for (const [ending, asked] of [
  ["its first step", "the session's model"],
  ["its first step, with nothing before it", "the session's model"],
  ["a later step", "the linked turn's model"],
  ["a later step after its receipt settled", "the session's model"],
  ["a later step that fails", "the session's model"],
] as const) {
  it.instance(`a linked turn whose clock is set back ends once with ${ending}, and the next prompt is answered on ${asked}`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const pauses = yield* SessionPause.Service
      const clock = yield* settableClock
      const parent = yield* sessions.create({ title: "Parent" })
      const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
      yield* Effect.addFinalizer(() => prompts.cancel(child.id))
      const first = yield* Latch.make()
      yield* Effect.addFinalizer(() => first.open)
      const earlier = ending === "its first step, with nothing before it" ? [] : ["An earlier request", "An earlier answer"]
      const later = ending.startsWith("a later step")
      const fails = ending === "a later step that fails"
      const own = asked === "the session's model"
      fixture.enqueue("openai", ...earlier.slice(1), { refusal: "quota_exhausted" }, "Answer to the next question")
      fixture.enqueue("anthropic", ...(later ? [{ tool: glob, wait: Effect.runPromise(first.await) }] : []),
        fails ? { claudeFailure: "invalid-request" } : "Linked answer", ...(own ? extraReplies : ["Answer to the next question", ...extraReplies]))
      if (earlier.length > 0) yield* prompts.prompt({ sessionID: child.id, model: source, variant: source.variant, agent: "general",
        parts: [{ type: "text", text: "An earlier request" }] })
      const originalID = MessageID.ascending()
      const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
        agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
      const handoff = yield* request(child.id, originalID, { model: target, operationID: `clock-set-back-${ending}`, waiter })
      let before: ReadonlyMap<MessageID, number> = new Map()
      const setBack = Effect.gen(function* () {
        before = yield* storedTimes(child.id)
        yield* clock.setBack(HOUR)
      })
      // The pause is lifted once the linked input is stored, before its run goes on.
      const database = yield* Database.Service
      const decode = Schema.decodeUnknownSync(SessionPause.Event.Updated.data)
      const off = yield* (yield* EventV2Bridge.Service).listen((event) => {
        if (later || before.size > 0 || event.type !== SessionPause.Event.Updated.type) return Effect.void
        const update = decode(event.data)
        return update.sessionID === child.id && update.pause === null 
          ? setBack.pipe(Effect.provideService(Database.Service, database), Effect.orDie) : Effect.void
      })
      expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
      const sent = [...earlier.slice(1).map(() => "openai"), "openai", "anthropic"]
      if (later) {
        yield* pollWithTimeout(Effect.sync(() => postsOf(fixture).length >= sent.length ? true : undefined), "the linked step never started", "10 seconds")
        yield* setBack
        if (ending === "a later step after its receipt settled") yield* settleAfterFirstStep(fixture, child.id, handoff.messageID, first)
        else yield* first.open
        sent.push("anthropic")
      }
      const result = yield* awaitWithTimeout(Fiber.join(waiter), "the linked turn never answered its waiter", "10 seconds")
      yield* off
      expect(postsOf(fixture)).toEqual(sent)
      expect(before.has(handoff.messageID)).toBe(true)
      expect(result.info).toMatchObject({ role: "assistant", parentID: handoff.messageID, providerID: target.providerID,
        ...(fails ? { error: expect.anything() } : { finish: "stop" }) })
      expect(textsOf(result)).toEqual(fails ? [] : ["Linked answer"])
      const receipt = yield* linkedReceipt(child.id, handoff.messageID)
      expect(receipt?.state).toBe("settled")
      expect(receipt?.recovery).toBeUndefined()
      yield* untilAtRest(child.id, "5 seconds")
      yield* expectAppended(child.id, before)

      yield* clock.setBack(0)
      const next = own ? source : target
      const answer = yield* awaitWithTimeout(prompts.prompt({ sessionID: child.id, model: next, variant: next.variant, agent: "general",
        parts: [{ type: "text", text: "Next question" }] }), "the next prompt was never answered", "5 seconds")
      expect(textsOf(answer)).toEqual(["Answer to the next question"])
      yield* untilAtRest(child.id, "5 seconds")
      expect(postsOf(fixture)).toEqual([...sent, own ? "openai" : "anthropic"])
      expect(reads(fixture.captured.findLast(({ method }) => method === "POST"),
        ["An earlier request", "An earlier answer", "Exact child request", "Linked answer", "Next question"]))
        .toEqual([...earlier, "Exact child request", ...(fails ? [] : ["Linked answer"]), "Next question"])
      expect(yield* pauses.get(child.id)).toBeUndefined()
    })),
  )
}

// Input that comes in while the clock is set back is stored behind the history as well, the linked input included. It waits for the
// linked turn like any other and then gets its own answer, once and on the session's model.
it.instance("a person's prompt that comes in during a linked turn whose clock is set back is answered on its own, and the caller gets the linked answer", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const clock = yield* settableClock
    const parent = yield* sessions.create({ title: "Parent" })
    const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
    yield* Effect.addFinalizer(() => prompts.cancel(child.id))
    const first = yield* Latch.make()
    yield* Effect.addFinalizer(() => first.open)
    fixture.enqueue("openai", { refusal: "quota_exhausted" }, "Answer to the person", ...extraReplies)
    fixture.enqueue("anthropic", { text: "Linked answer", wait: Effect.runPromise(first.await) }, ...extraReplies)
    const originalID = MessageID.ascending()
    const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
      agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
    const handoff = yield* request(child.id, originalID, { model: target, operationID: "prompt-with-the-clock-set-back", waiter })
    expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
    yield* pollWithTimeout(Effect.sync(() => fixture.captured.find(({ wire }) => wire === "anthropic")), "the linked step never started", "10 seconds")
    const before = yield* storedTimes(child.id)
    yield* clock.setBack(HOUR)
    const personID = MessageID.ascending()
    const person = yield* prompts.prompt({ sessionID: child.id, messageID: personID, model: source, variant: source.variant, agent: "general",
      parts: [{ type: "text", text: "A person's question for the child" }] }).pipe(Effect.forkChild)
    yield* untilStored(child.id, personID)
    yield* first.open
    const result = yield* awaitWithTimeout(Fiber.join(waiter), "the linked turn never answered its waiter", "10 seconds")
    expect(result.info).toMatchObject({ role: "assistant", parentID: handoff.messageID, providerID: target.providerID, finish: "stop" })
    expect(textsOf(result)).toEqual(["Linked answer"])
    const answer = yield* awaitWithTimeout(Fiber.join(person), "the person's prompt was never answered", "10 seconds")
    expect(textsOf(answer)).toEqual(["Answer to the person"])
    expect(answer.info).toMatchObject({ role: "assistant", parentID: personID, providerID: source.providerID, finish: "stop" })
    yield* untilAtRest(child.id, "5 seconds")
    expect(postsOf(fixture)).toEqual(["openai", "anthropic", "openai"])
    expect((yield* linkedReceipt(child.id, handoff.messageID))?.state).toBe("settled")
    yield* expectAppended(child.id, before)
  })),
)

// A prompt can arrive before a resubmission and be stored after it, while its files or hooks are worked through. It is stored
// behind the linked input, whose receipt cannot name it, or the linked answer would count as its own.
it.instance("a person's prompt still being prepared while a resubmission is admitted waits for the linked turn and is answered on its own", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const parent = yield* sessions.create({ title: "Parent" })
    const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
    yield* Effect.addFinalizer(() => prompts.cancel(child.id))
    const first = yield* Latch.make()
    const prepared = yield* Latch.make()
    yield* Effect.addFinalizer(() => Effect.all([first.open, prepared.open]))
    fixture.enqueue("openai", { refusal: "quota_exhausted" }, "Answer to the person", ...extraReplies)
    fixture.enqueue("anthropic", { text: "Linked answer", wait: Effect.runPromise(first.await) }, ...extraReplies)
    const originalID = MessageID.ascending()
    const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
      agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
    const handoff = yield* request(child.id, originalID, { model: target, operationID: "prompt-in-preparation", waiter })
    // The last thing a prompt does before it is stored under the write lock.
    const reached = yield* Deferred.make<number>()
    const retire = ParkedChildRecovery.retireUnsendable
    const held = spyOn(ParkedChildRecovery, "retireUnsendable").mockImplementationOnce(((...args: Parameters<typeof retire>) =>
      Effect.sync(() => Date.now()).pipe(Effect.flatMap((at) => Deferred.succeed(reached, at)), Effect.andThen(prepared.await),
        Effect.andThen(retire(...args)))) as typeof retire)
    yield* Effect.addFinalizer(() => Effect.sync(() => held.mockRestore()))
    const personID = MessageID.ascending()
    const person = yield* prompts.prompt({ sessionID: child.id, messageID: personID, model: source, variant: source.variant, agent: "general",
      parts: [{ type: "text", text: "A person's question for the child" }] }).pipe(Effect.forkChild)
    const arrived = yield* awaitWithTimeout(Deferred.await(reached), "the person's prompt was never prepared", "10 seconds")
    yield* pollWithTimeout(Effect.sync(() => Date.now() > arrived ? true : undefined), "the clock stood still", "5 seconds")
    expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
    yield* pollWithTimeout(Effect.sync(() => fixture.captured.find(({ wire }) => wire === "anthropic")), "the linked step never started", "10 seconds")
    yield* prepared.open
    yield* untilStored(child.id, personID)
    yield* first.open
    const result = yield* awaitWithTimeout(Fiber.join(waiter), "the linked turn never answered its waiter", "10 seconds")
    expect(textsOf(result)).toEqual(["Linked answer"])
    const answer = yield* awaitWithTimeout(Fiber.join(person), "the person's prompt was never answered", "10 seconds")
    expect(textsOf(answer)).toEqual(["Answer to the person"])
    expect(answer.info).toMatchObject({ role: "assistant", parentID: personID, providerID: source.providerID, finish: "stop" })
    yield* untilAtRest(child.id, "5 seconds")
    expect(postsOf(fixture)).toEqual(["openai", "anthropic", "openai"])
    const receipt = yield* linkedReceipt(child.id, handoff.messageID)
    expect(receipt).toMatchObject({ state: "settled" })
    expect(receipt?.earlierInputs).toBeUndefined()
  })),
)

// What a compaction stores is dated behind the history too, or the summary would never be asked for, and an ordinary turn's steps
// are: without that its prompt is sent again after every answer until the clock has caught up.
for (const turn of ["a linked turn that compacts", "an ordinary turn", "an ordinary turn that compacts"] as const) {
  it.instance(`${turn} ends after one answer although the clock is set back between two of its steps`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const clock = yield* settableClock
      const parent = yield* sessions.create({ title: "Parent" })
      const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
      yield* Effect.addFinalizer(() => prompts.cancel(child.id))
      const linked = turn === "a linked turn that compacts"
      const compacts = turn !== "an ordinary turn"
      const first = yield* Latch.make()
      yield* Effect.addFinalizer(() => first.open)
      if (linked) fixture.enqueue("openai", { refusal: "quota_exhausted" })
      fixture.enqueue("anthropic", { tool: glob, ...(compacts && { inputTokens: 99_000 }), wait: Effect.runPromise(first.await) },
        ...(compacts ? ["Summary of the turn"] : []), "The answer", ...extraReplies)
      const originalID = MessageID.ascending()
      const route = linked ? source : target
      const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: route, variant: route.variant,
        agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
      if (linked) {
        const handoff = yield* request(child.id, originalID, { model: target, operationID: "clock-set-back-before-a-summary", waiter })
        expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
      }
      yield* pollWithTimeout(Effect.sync(() => fixture.captured.find(({ wire }) => wire === "anthropic")), "the first step never started", "10 seconds")
      const before = yield* storedTimes(child.id)
      yield* clock.setBack(HOUR)
      yield* first.open
      const result = yield* awaitWithTimeout(Fiber.join(waiter), "the turn never ended", "10 seconds")
      expect(postsOf(fixture)).toEqual([...(linked ? ["openai"] : []), "anthropic", ...(compacts ? ["anthropic summary"] : []), "anthropic"])
      expect(textsOf(result)).toEqual(["The answer"])
      yield* untilAtRest(child.id, "5 seconds")
      yield* expectAppended(child.id, before)
    }), autoCompact),
  )
}

// A person's ESC during a summary marks the step before it, so that the next prompt does not bring the stopped work back. With
// the clock set back that step is ahead of the clock, and still belongs to the run that was stopped.
it.instance("an ESC during a summary ends the turn although the clock was set back before", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const clock = yield* settableClock
    const chat = yield* sessions.create({ title: "Chat" })
    const first = yield* Latch.make()
    const summary = yield* Latch.make()
    yield* Effect.addFinalizer(() => Effect.all([first.open, summary.open]))
    fixture.enqueue("anthropic", { tool: glob, inputTokens: 99_000, wait: Effect.runPromise(first.await) },
      { text: "Never stored", wait: Effect.runPromise(summary.await) }, ...extraReplies)
    const turn = yield* prompts.prompt({ sessionID: chat.id, model: target, variant: target.variant, agent: "general",
      parts: [{ type: "text", text: "A long piece of work" }] }).pipe(Effect.forkChild)
    yield* pollWithTimeout(Effect.sync(() => fixture.captured.find(({ wire }) => wire === "anthropic")), "the first step never started", "10 seconds")
    yield* clock.setBack(HOUR)
    yield* first.open
    yield* pollWithTimeout(Effect.sync(() => fixture.captured.find(isSummary)), "the turn never compacted", "10 seconds")
    yield* prompts.cancel(chat.id, { requester: "tui", endsTurn: true })
    yield* awaitWithTimeout(Fiber.await(turn), "the stopped turn never returned", "10 seconds")
    expect((yield* sessions.messages({ sessionID: chat.id })).flatMap(({ info }) =>
      info.role === "assistant" && !info.summary ? [[info.finish, info.ended]] : [])).toEqual([["tool-calls", "cancel"]])
  }), autoCompact),
)

// A compaction the turn asked for before the Stop belongs to the stopped turn, although it is dated ahead of the Stop's own time.
it.instance("a Stop between a step and the compaction it needs marks that request although the clock was set back", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const clock = yield* settableClock
    const chat = yield* sessions.create({ title: "Chat" })
    const first = yield* Latch.make()
    yield* Effect.addFinalizer(() => first.open)
    fixture.enqueue("anthropic", { tool: glob, inputTokens: 99_000, wait: Effect.runPromise(first.await) },
      "Summary before the next question", "Answer to the next question", ...extraReplies)
    const requests = sessions.messages({ sessionID: chat.id }).pipe(Effect.orDie,
      Effect.map((messages) => messages.filter(({ parts }) => parts.some((part) => part.type === "compaction"))))
    // The run reads its config right after it has read the stored request, and before it starts on it.
    const due = yield* Deferred.make<void>()
    const hold = requests.pipe(Effect.flatMap((stored) => stored.length > 0
      ? Deferred.succeed(due, undefined).pipe(Effect.andThen(Effect.never)) : Effect.void))
    const turn = yield* prompts.prompt({ sessionID: chat.id, model: target, variant: target.variant, agent: "general",
      parts: [{ type: "text", text: "A long piece of work" }] }).pipe(Effect.provideService(OnConfig, hold), Effect.forkChild)
    yield* pollWithTimeout(Effect.sync(() => fixture.captured.find(({ wire }) => wire === "anthropic")), "the first step never started", "10 seconds")
    yield* clock.setBack(HOUR)
    yield* first.open
    yield* awaitWithTimeout(Deferred.await(due), "the turn never asked for a compaction", "10 seconds")
    yield* prompts.cancel(chat.id, { requester: "tui", endsTurn: true })
    yield* awaitWithTimeout(Fiber.await(turn), "the stopped turn never returned", "10 seconds")
    const [stopped] = yield* requests
    if (!stopped) return yield* Effect.die(new Error("the compaction request is missing"))
    expect(stopped.parts.some((part) => part.type === "text" && part.metadata?.compaction_canceled !== undefined)).toBe(true)
    yield* clock.setBack(0)
    const answer = yield* awaitWithTimeout(prompts.prompt({ sessionID: chat.id, model: target, variant: target.variant, agent: "general",
      parts: [{ type: "text", text: "Next question" }] }), "the next prompt was never answered", "10 seconds")
    expect(textsOf(answer)).toEqual(["Answer to the next question"])
    expect(yield* repliesTo(chat.id, stopped.info.id)).toEqual([])
  }), autoCompact),
)

// No test can place a row between the Stop and the end of the run it stops, so this pins the choice itself: what the run reads
// after the Stop does not count as the stopped turn's, or a /compact sent right after it would be marked as cancelled.
test("a Stop covers what its run had seen by then, and nothing that came in since", () => {
  const state: SessionAbort.State = { newest: 1_000 }
  SessionAbort.markCanceled(state, { requester: "tui", endsTurn: true })
  const { canceled } = state
  if (!canceled) throw new Error("the Stop left no mark")
  const later = canceled.at + 60_000
  state.newest = later
  expect(SessionAbort.canceledUntil(canceled, [{ created: 1_000 }, { created: later }])).toBe(canceled.at)
  // With the clock set back the run's own rows are ahead of the Stop's time, and count up to the newest one it had seen.
  expect(SessionAbort.canceledUntil({ ...canceled, newest: later }, [{ created: later }, { created: later + 1 }])).toBe(later)
  // A run that had read nothing yet: the clock alone, unless the stored rows are ahead of it.
  const { newest: _unread, ...unread } = canceled
  expect(SessionAbort.canceledUntil(unread, [{ created: canceled.at - 1 }])).toBe(canceled.at)
  expect(SessionAbort.canceledUntil(unread, [{ created: later }])).toBe(later)
})

// A person's prompt stored while a linked step runs waits for that turn to end, so the refused request did not hold it: a
// resubmission is refused while it waits, and it stays stored for its own turn. A prompt the park holds is refused too.
for (const kind of ["waits for its own turn", "is held by the park"] as const) {
  it.instance(`a person's prompt that ${kind} keeps a resubmission refused, and is not lost`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const pauses = yield* SessionPause.Service
      const parent = yield* sessions.create({ title: "Parent" })
      const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
      const boundary = yield* Latch.make()
      yield* Effect.addFinalizer(() => boundary.open)
      fixture.enqueue("openai", { refusal: "quota_exhausted" })
      const originalID = MessageID.ascending()
      const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
        agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
      let retryID = originalID
      const personID = MessageID.ascending()
      const person = () => prompts.prompt({ sessionID: child.id, messageID: personID, model: source, variant: source.variant, agent: "general",
        parts: [{ type: "text", text: "A person's question for the child" }] }).pipe(Effect.forkChild)
      if (kind === "waits for its own turn") {
        fixture.enqueue("anthropic", { wait: Effect.runPromise(boundary.await), refusal: "quota_exhausted" })
        const first = yield* request(child.id, originalID, { model: target, operationID: "linked-before-person", waiter })
        expect(yield* prompts.resubmitParkedChild(first)).toMatchObject({ kind: "accepted", messageID: first.messageID })
        yield* pollWithTimeout(Effect.sync(() => fixture.captured.find(({ wire }) => wire === "anthropic")), "the linked step never started", "10 seconds")
        yield* person()
        yield* pollWithTimeout(sessions.messages({ sessionID: child.id }).pipe(Effect.map((messages) =>
          messages.some(({ info }) => info.id === personID) ? true : undefined)), "the person's prompt was never stored", "10 seconds")
        yield* boundary.open
        retryID = first.messageID
      } else {
        yield* request(child.id, originalID, { model: target, operationID: "before-the-held-prompt", waiter })
        yield* person()
        yield* pollWithTimeout(pauses.get(child.id).pipe(Effect.map((pause) => pause?.held?.some(({ messageID }) => messageID === personID) ? true : undefined)),
          "the park never held the person's prompt", "10 seconds")
      }
      const handoff = yield* request(child.id, retryID, { model: kind === "waits for its own turn" ? source : target, operationID: `refused-${kind}`, waiter })
      expect(yield* prompts.resubmitParkedChild(handoff)).toEqual({ kind: "refused", code: "competing-input" })
      expect((yield* sessions.messages({ sessionID: child.id })).some(({ info }) => info.id === personID)).toBe(true)
      expect(yield* repliesTo(child.id, personID)).toEqual([])
    })),
  )
}

// A person's prompt stored while the child was idle, right before the prompt that is refused, was read with it by the refused
// request, so a resubmission is admitted and its linked request holds the person's prompt again. Before a final recovery
// pause it is the one earlier input that gets the relaunch answer, since no finished turn read it, and no caller gets that
// answer as its own.
it.instance("a person's prompt the refused request read with the refused prompt is read again by the linked step", () =>
  withFixture((fixture) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const parent = yield* sessions.create({ title: "Parent" })
    const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
    const person = yield* storeInput(child.id, [{ type: "text", text: "A person's question for the child" }])
    fixture.enqueue("openai", { refusal: "quota_exhausted" })
    fixture.enqueue("anthropic", "Linked answer")
    const originalID = MessageID.ascending()
    const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
      agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
    const handoff = yield* request(child.id, originalID, { model: target, operationID: "read-with-the-refused", waiter })
    expect(JSON.stringify(fixture.captured.find(({ method }) => method === "POST")?.body)).toContain("A person's question for the child")
    expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
    const result = yield* awaitWithTimeout(Fiber.join(waiter), "the linked turn never answered its waiter", "20 seconds")
    expect(result.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Linked answer" }))
    expect(postsOf(fixture)).toEqual(["openai", "anthropic"])
    expect(JSON.stringify(fixture.captured.find(({ method, wire }) => method === "POST" && wire === "anthropic")?.body))
      .toContain("A person's question for the child")
    expect(yield* linkedReceipt(child.id, handoff.messageID)).toMatchObject({ earlierInputs: [person.id], unreadInputs: [person.id] })
  })),
)

for (const clock of queuedClocks) {
  it.instance(`a person's prompt the refused request read gets the relaunch answer once from a final recovery pause, with ${clock}`, () =>
    withFixture((fixture) => Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompts = yield* SessionPrompt.Service
      const parent = yield* sessions.create({ title: "Parent" })
      const child = yield* sessions.create({ parentID: parent.id, title: "Child" })
      const boundary = yield* Latch.make()
      yield* Effect.addFinalizer(() => boundary.open)
      const person = yield* storeInput(child.id, [{ type: "text", text: "A person's question for the child" }])
      fixture.enqueue("openai", { refusal: "quota_exhausted" })
      fixture.enqueue("anthropic", { wait: Effect.runPromise(boundary.await), refusal: "quota_exhausted", claudeFailure: "missing-proof" })
      const originalID = MessageID.ascending()
      const waiter = yield* prompts.prompt({ sessionID: child.id, messageID: originalID, model: source, variant: source.variant,
        agent: "general", parts: [{ type: "text", text: "Exact child request" }] }).pipe(Effect.forkChild)
      const handoff = yield* request(child.id, originalID, { model: target, operationID: `person-before-final-${clock}`, waiter })
      expect(yield* prompts.resubmitParkedChild(handoff)).toMatchObject({ kind: "accepted", messageID: handoff.messageID })
      yield* pollWithTimeout(Effect.sync(() => fixture.captured.find(({ wire }) => wire === "anthropic")),
        "the provider did not receive the claimed input", "10 seconds")
      yield* shiftHistory(child.id, clock === clocks[0] ? 0 : HOUR, new Set([person.id]))
      const queued = [MessageID.ascending(), MessageID.ascending()]
      const callers: Fiber.Fiber<SessionV1.WithParts, unknown>[] = []
      for (const [index, messageID] of queued.entries())
        callers.push(yield* prompts.prompt({ sessionID: child.id, messageID, model: source, variant: source.variant, agent: "general",
          parts: [{ type: "text", text: `Prompt ${index + 1} queued behind the linked turn` }] }).pipe(Effect.forkChild))
      yield* writtenStraight(clock, child.id, queued)
      yield* boundary.open
      yield* expectRelaunchReply(waiter, child.id, handoff.messageID)
      for (const caller of callers) {
        const answer = yield* awaitWithTimeout(Fiber.join(caller), "a queued prompt's caller was never answered", "10 seconds")
        expect(answer.info.role === "assistant" && queued.includes(answer.info.parentID)).toBe(true)
      }
      yield* expectStranded(child.id, [...queued, person.id])
    })),
  )
}
