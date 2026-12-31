import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Database } from "@opencode-ai/core/database/database"
import { DatabaseTransaction } from "@opencode-ai/core/database/transaction"
import { InstanceState } from "@/effect/instance-state"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { Runner } from "@/effect/runner"
import { Busy } from "@/busy"
import { BackgroundJob } from "@/background/job"
import { ShellAdoption } from "@/tool/shell/adoption"
import { ShellID } from "@/tool/shell/id"
import type { EffectDrizzleQueryError } from "drizzle-orm/effect-core/errors"
import { Context, Deferred, Effect, Latch, Layer, Scope } from "effect"
import type { SqlError } from "effect/unstable/sql/SqlError"
import { Session } from "./session"
import { SessionID } from "./schema"
import { SessionStatus } from "./status"
import { OwnerQuiescence } from "@/owner/quiescence"
import { observeDisposal } from "@/effect/instance-registry"
import { SessionAbort } from "./abort"
import { ToolBackground } from "@/tool/background"
import { AutoSwitch } from "./auto-switch"
import { LeftSelection } from "./left-selection"
import type { MachineProvenance } from "./machine-provenance"
import { type ExactOwnerFence, claimExactOwner } from "./exact-owner-fence"

type ExactAbortResult =
  | { readonly kind: "accepted" }
  | { readonly kind: "refused"; readonly code: "stale" | "wrong-home" | "expired" | "unverified" }

export interface Interface {
  readonly assertNotBusy: (sessionID: SessionID) => Effect.Effect<void, Session.BusyError>
  /** `stopped` runs once the session's own run has stopped; its background jobs may still be ending. */
  readonly cancel: (
    sessionID: SessionID,
    options?: SessionAbort.CancelOptions,
    stopped?: Effect.Effect<void>,
  ) => Effect.Effect<void>
  /** Names the session's current run, from before the session is shown as busy. Another run has another name. */
  readonly current: (sessionID: SessionID) => Effect.Effect<string | undefined>
  /**
   * Cancels the run `run`, or nothing once it is over. Tells whether it did; then `taken` is called just before, and
   * `stopped` runs as for `cancel`. A run that `waits` for this one to end goes on.
   */
  readonly cancelRun: (
    sessionID: SessionID,
    run: string,
    options: SessionAbort.CancelOptions & { readonly taken: (waits: boolean) => void; readonly stopped: Effect.Effect<void> },
  ) => Effect.Effect<boolean>
  readonly exactTarget: (sessionID: SessionID) => Effect.Effect<Runner.ExactTarget | null>
  readonly exactAbort: (
    sessionID: SessionID,
    target: Runner.ExactTarget,
    fence: ExactOwnerFence,
    /** Runs as the claim succeeds, before the run is interrupted. Must be synchronous: SQLite's writer is reserved. */
    onClaim?: () => void,
  ) => Effect.Effect<ExactAbortResult, EffectDrizzleQueryError | SqlError>
  readonly ensureRunning: (
    sessionID: SessionID,
    onInterrupt: Effect.Effect<SessionV1.WithParts>,
    work: Effect.Effect<SessionV1.WithParts, MachineProvenance.ExecutionError>,
    again?: () => boolean,
    executionRecorded?: boolean,
    /** Asked as each run begins, before anything is recorded. When it holds, the run ends at once with `onInterrupt`. */
    stopped?: () => boolean,
    /** Runs when a run is interrupted while it is still being recorded, so before `work` can tidy up after itself. */
    unrecorded?: Effect.Effect<void, MachineProvenance.ExecutionError>,
  ) => Effect.Effect<SessionV1.WithParts, MachineProvenance.ExecutionError>
  readonly startShell: (
    sessionID: SessionID,
    onInterrupt: Effect.Effect<SessionV1.WithParts>,
    work: Effect.Effect<SessionV1.WithParts, MachineProvenance.ExecutionError>,
    ready?: Latch.Latch,
  ) => Effect.Effect<SessionV1.WithParts, Session.BusyError | MachineProvenance.ExecutionError>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/SessionRunState") {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const background = yield* BackgroundJob.Service
    const adoption = yield* ShellAdoption.Service
    const status = yield* SessionStatus.Service
    const sessions = yield* Session.Service
    const database = yield* Database.Service

    const state = yield* InstanceState.make(
      Effect.fn("SessionRunState.state")(function* (ctx) {
        const scope = yield* Scope.Scope
        const disposal: SessionAbort.State = {}
        const runners = new Map<SessionID, {
          runner: Runner.Runner<SessionV1.WithParts, MachineProvenance.ExecutionError>
          abort: SessionAbort.State
          run: string | undefined
        }>()
        const off = observeDisposal((directory, reason) => {
          if (directory !== ctx.directory) return
          disposal.metadata ??= { cause: "dispose", ...(reason ? { dispose: reason } : {}) }
          for (const entry of runners.values()) entry.abort.metadata ??= disposal.metadata
        })
        yield* Effect.addFinalizer(() => Effect.sync(off))
        yield* Effect.addFinalizer(
          Effect.fnUntraced(function* () {
            yield* Effect.forEach(runners.values(), (entry) => entry.runner.cancel, {
              concurrency: "unbounded",
              discard: true,
            })
            runners.clear()
          }),
        )
        return { runners, scope, disposal }
      }),
    )

    const runner = Effect.fn("SessionRunState.runner")(function* (
      sessionID: SessionID,
      onInterrupt: Effect.Effect<SessionV1.WithParts>,
    ) {
      const data = yield* InstanceState.get(state)
      const existing = data.runners.get(sessionID)
      if (existing) return existing
      let abort: SessionAbort.State = {}
      let run: string | undefined
      const next = Runner.make<SessionV1.WithParts, MachineProvenance.ExecutionError>(data.scope, {
        prepare: (work) => {
          abort = { sessionID, metadata: data.disposal.metadata }
          run = crypto.randomUUID()
          return work.pipe(
            Effect.provideService(SessionAbort.Current, abort),
            Effect.provideService(DatabaseTransaction.Deadline, runDeadline(() => abort.metadata !== undefined)),
          )
        },
        onIdle: Effect.gen(function* () {
          const current = data.runners.get(sessionID)
          if (current && (current.runner !== next || current.runner.busy)) return
          data.runners.delete(sessionID)
          AutoSwitch.noteIdle(sessionID)
          LeftSelection.rest(sessionID)
          yield* status.set(sessionID, { type: "idle" })
        }),
        onBusy: status.set(sessionID, { type: "busy" }),
        onInterrupt,
      })
      const entry = {
        runner: next,
        get abort() {
          return abort
        },
        get run() {
          return next.busy ? run : undefined
        },
      }
      data.runners.set(sessionID, entry)
      return entry
    })

    const assertNotBusy = Effect.fn("SessionRunState.assertNotBusy")(function* (sessionID: SessionID) {
      const data = yield* InstanceState.get(state)
      const existing = data.runners.get(sessionID)
      if (existing?.runner.busy) yield* busyError(sessionID)
    })

    const cancel = Effect.fn("SessionRunState.cancel")(
      function* (sessionID: SessionID, options?: SessionAbort.CancelOptions, stopped: Effect.Effect<void> = Effect.void) {
        const data = yield* InstanceState.get(state)
        const existing = data.runners.get(sessionID)
        yield* Effect.all(
          [
            (existing
              ? existing.runner.cancelWith(() => {
                  SessionAbort.markCanceled(existing.abort, options)
                })
              : Effect.void
            ).pipe(Effect.andThen(stopped)),
            options?.keepsPausedTurn ? Effect.void : cancelBackgroundJobs(background, sessionID),
          ],
          { concurrency: "unbounded", discard: true },
        )
        if (!existing && !data.runners.has(sessionID)) yield* status.set(sessionID, { type: "idle" })
      },
      Effect.uninterruptible,
    )

    const current = Effect.fn("SessionRunState.current")(function* (sessionID: SessionID) {
      return (yield* InstanceState.get(state)).runners.get(sessionID)?.run
    })

    const cancelRun: Interface["cancelRun"] = Effect.fn("SessionRunState.cancelRun")(
      function* (sessionID, run, { taken, stopped, ...options }) {
        const existing = (yield* InstanceState.get(state)).runners.get(sessionID)
        if (!existing) return false
        const decided = yield* Deferred.make<boolean>()
        yield* Effect.all(
          [
            existing.runner
              .cancelWith((waits) => {
                if (existing.run !== run) return false
                taken(waits)
                SessionAbort.markCanceled(existing.abort, options)
                Deferred.doneUnsafe(decided, Effect.succeed(true))
              }, { keepWaiting: true })
              .pipe(
                Effect.ensuring(Deferred.succeed(decided, false)),
                Effect.andThen(Deferred.await(decided)),
                Effect.flatMap((canceled) => (canceled ? stopped : Effect.void)),
              ),
            Deferred.await(decided).pipe(
              Effect.flatMap((canceled) => (canceled ? cancelBackgroundJobs(background, sessionID) : Effect.void)),
            ),
          ],
          { concurrency: "unbounded", discard: true },
        )
        return yield* Deferred.await(decided)
      },
      Effect.uninterruptible,
    )

    const exactTarget = Effect.fn("SessionRunState.exactTarget")(function* (sessionID: SessionID) {
      if (!(yield* InstanceState.has(state))) return null
      return yield* InstanceState.use(state, (data) =>
        data.disposal.metadata ? null : (data.runners.get(sessionID)?.runner.exactTarget() ?? null),
      )
    })

    const exactAbort: Interface["exactAbort"] = Effect.fn("SessionRunState.exactAbort")(
      function* (sessionID, target, fence, onClaim) {
        const data = yield* InstanceState.get(state)
        return yield* Effect.suspend(() => {
          let reserved: Runner.ClaimedRun | null = null
          const claim = claimExactOwner(database.db, sessionID, fence, (checkDeadline) =>
            Effect.sync(() => {
              const entry = data.disposal.metadata ? undefined : data.runners.get(sessionID)
              if (!entry) return { kind: "claimed", value: null } as const
              const abort = entry.abort
              const result = entry.runner.claimExact(target, checkDeadline, () => {
                SessionAbort.markCanceled(abort, { requester: "api" })
                onClaim?.()
              })
              if (result.kind === "claimed") reserved = result.value
              return result
            }),
          )
          return claim.pipe(
            // A read-only reservation can fail to finalize after the local CAS. Dispatch its captured fiber
            // outside SQLite on every exit; a post-claim error is unknown to the caller, not a safe retry.
            Effect.ensuring(Effect.sync(() => reserved?.())),
            Effect.map((claim): ExactAbortResult => {
              if (claim.kind !== "claimed") return { kind: "refused", code: claim.kind }
              if (!claim.value) return { kind: "refused", code: "stale" }
              return { kind: "accepted" }
            }),
            Effect.catch((error) => {
              if (reserved) return Effect.fail(error)
              return Effect.logWarning("exact abort could not verify session authority", { sessionID, error }).pipe(
                Effect.as({ kind: "refused", code: "unverified" } as const),
              )
            }),
          )
        })
      },
    )

    const ensureRunning = Effect.fn("SessionRunState.ensureRunning")(function* (
      sessionID: SessionID,
      onInterrupt: Effect.Effect<SessionV1.WithParts>,
      work: Effect.Effect<SessionV1.WithParts, MachineProvenance.ExecutionError>,
      again?: () => boolean,
      executionRecorded = false,
      stopped: () => boolean = () => false,
      unrecorded: Effect.Effect<void, MachineProvenance.ExecutionError> = Effect.void,
    ) {
      yield* sessions.requireExecutionHome(sessionID)
      // A session this process was not opened on, whose commands an earlier process left running.
      yield* adoption.open(sessionID)
      const entry = yield* runner(sessionID, onInterrupt)
      let recorded = executionRecorded
      // Shown as busy from here on: recording the run can wait minutes for SQLite's writer.
      const record = Effect.suspend(() => {
        if (!recorded)
          return status.set(sessionID, { type: "busy" }).pipe(
            Effect.andThen(sessions.recordExecution(sessionID)),
            Busy.track("session.start", { session: sessionID, root: true }),
            Effect.asVoid,
          )
        recorded = false
        return Effect.void
      })
      return yield* entry.runner.ensureRunning(
        Effect.suspend(() => (stopped() ? onInterrupt : record.pipe(Effect.onInterrupt(() => unrecorded), Effect.andThen(work)))),
        again,
      )
    })

    const startShell = Effect.fn("SessionRunState.startShell")(function* (
      sessionID: SessionID,
      onInterrupt: Effect.Effect<SessionV1.WithParts>,
      work: Effect.Effect<SessionV1.WithParts, MachineProvenance.ExecutionError>,
      ready?: Latch.Latch,
    ) {
      yield* sessions.requireExecutionHome(sessionID)
      const entry = yield* runner(sessionID, onInterrupt)
      return yield* entry.runner
        .startShell(sessions.recordExecution(sessionID).pipe(
          Effect.tap(() => Effect.sync(() => AutoSwitch.begin(sessionID))), Effect.andThen(work),
          Effect.ensuring(ready ? ready.open.pipe(Effect.asVoid) : Effect.void),
        ), ready)
        .pipe(Effect.catchTag("RunnerBusy", () => Effect.fail(busyError(sessionID))))
    })

    return Service.of({
      assertNotBusy,
      cancel,
      current,
      cancelRun,
      exactTarget,
      exactAbort,
      ensureRunning: (...args) => OwnerQuiescence.activity(ensureRunning(...args)).pipe(OwnerQuiescence.subject(args[0])),
      startShell: (...args) => OwnerQuiescence.activity(startShell(...args)).pipe(OwnerQuiescence.subject(args[0])),
    })
  }),
)

const CLOSING_WAIT_MS = 60_000
const CLOSING_ATTEMPT_MS = 5_000

/*
 * A run waits long for SQLite's writer rather than die of it. Once it was stopped, only the writes that close it are
 * left: they share one minute, so a writer that is truly stuck cannot keep the session busy for as long again with
 * each of them. A write that gave up usually ends the run too, so the writes right after it get the same minute. But
 * a run can survive that (a tool call that fails): it waits as before once a write got the writer, or once a minute
 * passed without another one giving up.
 */
export function runDeadline(isStopped: () => boolean): DatabaseTransaction.Deadline {
  const closing = (since: number, started: number) =>
    Math.max(since + CLOSING_WAIT_MS, started + CLOSING_ATTEMPT_MS)
  let stopped: number | undefined
  let gaveUp: { readonly first: number; readonly last: number } | undefined
  return {
    until: (started, now) => {
      if (isStopped()) return closing((stopped ??= now), started)
      if (gaveUp && started > gaveUp.last + CLOSING_WAIT_MS) gaveUp = undefined
      const limit = gaveUp ? closing(gaveUp.first, started) : DatabaseTransaction.patient.until(started, now)
      if (now >= limit) gaveUp = { first: gaveUp?.first ?? now, last: now }
      return limit
    },
    acquired: () => {
      gaveUp = undefined
    },
    detached: DatabaseTransaction.patient,
  }
}

const cancelBackgroundJobs = Effect.fn("SessionRunState.cancelBackgroundJobs")(function* (
  background: BackgroundJob.Interface,
  sessionID: SessionID,
) {
  const jobs = yield* background.list()
  const pending = new Set<string>([sessionID])
  const cancelled = new Set<string>()
  const matches = (job: BackgroundJob.Info) => {
    if (job.status !== "running") return false
    if (cancelled.has(job.id)) return false
    // A cancelled turn stops a foreground bash command through the call's abort signal; a background one keeps
    // running, like a dev server, until it exits, reaches its limit, is cancelled on its own or its session is removed.
    // So does another tool's call that moved there.
    if (job.type === ShellID.ToolID || job.type === ToolBackground.JOB_TYPE) return false
    if (pending.has(job.id)) return true
    if (typeof job.metadata?.sessionId === "string" && pending.has(job.metadata.sessionId)) return true
    return typeof job.metadata?.parentSessionId === "string" && pending.has(job.metadata.parentSessionId)
  }
  let batch = jobs.filter(matches)
  while (batch.length > 0) {
    yield* Effect.forEach(
      batch,
      (job) =>
        background.cancel(job.id).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              cancelled.add(job.id)
              pending.add(job.id)
              if (typeof job.metadata?.sessionId === "string") pending.add(job.metadata.sessionId)
            }),
          ),
        ),
      { concurrency: "unbounded", discard: true },
    )
    batch = jobs.filter(matches)
  }
})

function busyError(sessionID: SessionID) {
  return new Session.BusyError({ sessionID })
}

export const node = LayerNode.make({ service: Service, layer: layer, deps: [BackgroundJob.node, ShellAdoption.node, SessionStatus.node, Session.node, Database.node] })

export * as SessionRunState from "./run-state"
