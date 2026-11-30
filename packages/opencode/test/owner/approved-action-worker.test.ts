import { expect } from "bun:test"
import { strict } from "node:assert"
import { randomUUID } from "node:crypto"
import { tmpdir } from "node:os"
import path from "node:path"
import { Database } from "@opencode-ai/core/database/database"
import { SessionTable } from "@opencode-ai/core/session/sql"
import { eq } from "drizzle-orm"
import { ownerIdle, transferFence } from "../session/approved-action-fixture"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import type { ApprovedAction, ApprovedActionActivity, ApprovedActionRefused } from "@opencode-ai/plugin"
import { Effect } from "effect"
import { EffectBridge } from "@/effect/bridge"
import { WorkerApprovedAction } from "@/owner/approved-action-worker"
import { InstanceStore } from "@/project/instance-store"
import { AutoSwitch } from "@/session/auto-switch"
import { MessageID } from "@/session/schema"
import { Session } from "@/session/session"
import { SessionStatus } from "@/session/status"
import { requireInstance } from "../fixture/fixture"
import { awaitWithTimeout, testEffect } from "../lib/effect"

const databasePath = path.join(tmpdir(), `approved-action-transfer-${randomUUID()}.sqlite`)
const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([Database.node, Session.node, SessionStatus.node, SessionProjector.node]),
    [[Database.node, Database.layerFromPath(databasePath)]],
  ),
)

it.instance("interlocks approved callbacks with a separate transfer writer even when their owner retires", () =>
  Effect.gen(function* () {
    const ctx = yield* requireInstance
    const store = yield* InstanceStore.Service
    const sessions = yield* Session.Service
    const status = yield* SessionStatus.Service
    const fixtureDatabase = yield* Database.Service
    const root = yield* sessions.create({ title: "Activity retirement fixture" })
    const bridge = yield* EffectBridge.make().pipe(Effect.provideService(AutoSwitch.Owner, () => root.id))
    const lifetime = new AbortController()
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        WorkerApprovedAction.view(undefined)
        lifetime.abort()
        release.resolve()
      }),
    )

    let lastEvent: ApprovedActionActivity | undefined
    let beforeCallback: string | undefined
    const attemptTransfer = (mode: "held" | "moved", sessionID = root.id) => {
      const child = Bun.spawnSync([
        process.execPath,
        `${import.meta.dir}/../fixture/approved-action-transfer-writer.ts`,
        databasePath,
        sessionID,
        JSON.stringify(transferFence(sessionID, mode)),
      ])
      strict.equal(child.exitCode, 0, child.stderr.toString())
      return child.stdout.toString().trim()
    }
    strict.ok(
      WorkerApprovedAction.configure({
        directory: ctx.directory,
        emit: (activity) => {
          lastEvent = activity
          if (activity.actionID === "qac_Retirement01" && activity.phase === "running" && beforeCallback === undefined) {
            beforeCallback = attemptTransfer("held")
          }
        },
      }),
    )
    WorkerApprovedAction.view(root.id)
    let readsBeforeMove: number | undefined
    let movedAfterRead: string | undefined
    const action = WorkerApprovedAction.forPlugin({
      ctx, db: fixtureDatabase.db, bridge, signal: lifetime.signal, status,
      sessions: {
        ...sessions,
        get: (id) => sessions.get(id).pipe(Effect.tap(() => Effect.sync(() => {
          if (readsBeforeMove === undefined) return
          readsBeforeMove -= 1
          if (readsBeforeMove === 0) movedAfterRead = attemptTransfer("moved")
        }))),
      },
    })
    strict.ok(action)
    const binding = { sessionID: root.id, actionID: "qac_Retirement01", messageID: MessageID.ascending() }
    const capability = yield* Effect.promise(() => action.capability(binding))
    strict.equal(capability.kind, "ready")
    const initial = { ...binding, owner: capability.owner }
    const refusal = { kind: "refused", reason: "stale-owner" } satisfies ApprovedActionRefused
    const fenced = (mode: "held" | "moved") => fixtureDatabase.db.update(SessionTable)
      .set({ metadata: { vibeterm: transferFence(root.id, mode) } }).where(eq(SessionTable.id, root.id)).run()
    const unfence = () => fixtureDatabase.db.update(SessionTable).set({ metadata: {} }).where(eq(SessionTable.id, root.id)).run()
    const observed = []
    let callbacks = 0
    const candidate = { ...initial, messageID: MessageID.ascending(), actionID: "qac_LateFence001" }
    for (const mode of ["held", "moved"] as const) {
      yield* fenced(mode)
      const heldCapability = yield* Effect.promise(() => action.capability(candidate))
      const heldPreparation = yield* Effect.promise(() => action.prepare(candidate))
      yield* unfence()
      const prepared = yield* Effect.promise((): ReturnType<ApprovedAction["prepare"]> => action.prepare(candidate))
      strict.equal(prepared.kind, "prepared", JSON.stringify(prepared))
      const request = { ...candidate, preparationID: prepared.preparationID }
      yield* fenced(mode)
      const heldAdmit = yield* Effect.promise(() => action.admit(request, {
        run: async () => { callbacks += 1; return undefined },
      }))
      observed.push([heldCapability, heldPreparation, heldAdmit])
      yield* unfence()
    }
    expect(observed).toEqual([[refusal, refusal, refusal], [refusal, refusal, refusal]])
    expect(callbacks).toBe(0)

    const latePreparation = yield* Effect.promise(() => action.prepare(candidate))
    strict.equal(latePreparation.kind, "prepared", JSON.stringify(latePreparation))
    // Skip the initial check in admit; the second get is the final advisory read inside the owner hold.
    readsBeforeMove = 2
    const lateAdmission = yield* Effect.promise(() => action.admit({ ...candidate, preparationID: latePreparation.preparationID }, {
      run: async () => { callbacks += 1; return undefined },
    }))
    yield* ownerIdle
    readsBeforeMove = undefined
    yield* unfence()

    const ambiguous = { ...initial, actionID: "qac_RowClaimBusy", messageID: MessageID.ascending() }
    const ambiguousPreparation = yield* Effect.promise(() => action.prepare(ambiguous))
    strict.equal(ambiguousPreparation.kind, "prepared", JSON.stringify(ambiguousPreparation))
    yield* fixtureDatabase.db.update(SessionTable)
      .set({ metadata: { vibeterm: { approvedCallbackClaim: null } } }).where(eq(SessionTable.id, root.id)).run()
    expect(yield* Effect.promise(() => action.admit({ ...ambiguous, preparationID: ambiguousPreparation.preparationID }, {
      run: async () => { callbacks += 1; return undefined },
    }))).toEqual({ kind: "refused", reason: "busy" })
    expect(attemptTransfer("held")).toBe("blocked")
    yield* ownerIdle
    yield* unfence()

    const request = { ...binding, owner: capability.owner }
    const prepared = yield* Effect.promise(() => action.prepare(request))
    strict.equal(prepared.kind, "prepared", JSON.stringify(prepared))
    const admission = yield* Effect.promise(() =>
      action.admit({ ...request, preparationID: prepared.preparationID }, {
        async run({ stream }) {
          stream({ sequence: 1, text: "temporary preview" })
          entered.resolve()
          await release.promise
          return undefined
        },
      }),
    )
    expect(admission).toEqual({ kind: "admitted" })
    yield* awaitWithTimeout(Effect.promise(() => entered.promise), "the approved action never started")
    // Generic metadata replacement and a full-row projection must leave the local claim intact.
    yield* sessions.setMetadata({ sessionID: root.id, metadata: { vibeterm: { approvedCallbackClaim: null } } })
    yield* sessions.setTitle({ sessionID: root.id, title: "Title updated during callback" })
    const fork = yield* sessions.fork({ sessionID: root.id })
    expect(attemptTransfer("held", fork.id)).toBe("held")
    const running = WorkerApprovedAction.activity(root.id)
    strict.ok(running)
    expect(running.preview).toBe("temporary preview")

    yield* store.dispose(ctx, "reload")
    lifetime.abort()

    expect(lastEvent).toEqual({ ...binding, sequence: running.sequence + 1, phase: "unconfirmed", preview: "" })
    WorkerApprovedAction.view(undefined)
    WorkerApprovedAction.view(root.id)
    expect(WorkerApprovedAction.activity(root.id)).toEqual(lastEvent)
    const afterAbort = attemptTransfer("held")
    release.resolve()
    yield* ownerIdle
    expect({ movedAfterRead, lateAdmission, callbacks, beforeCallback, afterAbort, afterExit: attemptTransfer("held") }).toEqual({
      movedAfterRead: "held",
      lateAdmission: refusal,
      callbacks: 0,
      beforeCallback: "blocked",
      afterAbort: "blocked",
      afterExit: "held",
    })
  }),
)
