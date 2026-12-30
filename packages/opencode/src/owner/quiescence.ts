import { randomUUID } from "node:crypto"
import { Context, Effect, Latch, Schema, Scope } from "effect"
import { DatabaseTransaction } from "@opencode-ai/core/database/transaction"
import type { OmoIdleProof, PluginInput } from "@opencode-ai/plugin"
import { InstanceActivity } from "@/project/instance-activity"
import { makeOmoIdleRegistry } from "./omo-idle"
import { LinkedResubmissionRecovery, SessionTransferFenceVersion } from "./transfer-fence-version"

export const Token = Schema.String.pipe(Schema.brand("QuiescenceToken"))
export type Token = typeof Token.Type
export const Status = Schema.Struct({
  ownerID: Schema.String,
  generation: Schema.Finite,
  sealed: Schema.Boolean,
  committed: Schema.Boolean,
  active: Schema.Finite,
  parked: Schema.Finite,
}).annotate({ identifier: "OwnerQuiescenceStatus" })
export const Capability = Schema.Struct({
  ownerID: Schema.String,
  generation: Schema.Finite,
  token: Token,
}).annotate({ identifier: "OwnerQuiescenceCapability" })
export type Capability = typeof Capability.Type

export class Busy extends Schema.TaggedErrorClass<Busy>()("OwnerBusy", { active: Schema.Number }) {}
export class Sealed extends Schema.TaggedErrorClass<Sealed>()("OwnerSealed", { generation: Schema.Number }) {}
export class Stale extends Schema.TaggedErrorClass<Stale>()("OwnerQuiescenceStale", {}) {}

/*
 * The session an admission works for. While that session waits for an unpause (`park`), its admissions count as
 * parked rather than active: the owner can be sealed and retired with them, because everything that would be lost is
 * in memory and the session's database state lets a fresh engine resume it.
 */
export const Subject = Context.Reference<string | undefined>("~opencode/OwnerQuiescence/Subject", {
  defaultValue: () => undefined,
})

type Admission = { readonly subject?: string }
type OmoSeal = { readonly revision: number; valid: boolean }

const ownerID = randomUUID()
const active = new Set<Admission>()
const parkedSubjects = new Map<string, number>()
let generation = 0
let held: { readonly capability: Capability; readonly omo?: OmoSeal } | undefined
let exclusive: Latch.Latch | undefined
let committed = false
let probingOmoIdle = false
let shellJobs = 0
const deferred: (() => void)[] = []

const omoBlocked = () => probingOmoIdle || held?.omo !== undefined
function assertOmoOpen() {
  if (omoBlocked()) throw new Sealed({ generation })
}
const omoIdle = makeOmoIdleRegistry(assertOmoOpen, omoBlocked)

function probeOmoIdle() {
  probingOmoIdle = true
  try {
    return omoIdle.probe(shellJobs)
  } finally {
    probingOmoIdle = false
  }
}

function counts() {
  const parked = [...active].filter(
    (admission) => admission.subject !== undefined && parkedSubjects.has(admission.subject),
  ).length
  return { active: active.size - parked, parked }
}

export function status(): typeof Status.Type {
  return { ownerID, generation, sealed: held !== undefined, committed, ...counts() }
}

/** Whether a shell command runs, also one that goes on without this process and so does not count as active. */
export const runsCommands = () => shellJobs > 0

function assertNativeIdle() {
  if (held || probingOmoIdle) throw new Sealed({ generation })
  const busy = counts().active
  if (busy) throw new Busy({ active: busy })
}

function holdSeal(omo?: OmoSeal): Capability {
  const capability = { ownerID, generation: ++generation, token: Token.make(randomUUID()) }
  held = { capability, omo }
  return capability
}

export function acquire(): Capability {
  assertNativeIdle()
  return holdSeal()
}

function acquireOmoIdle() {
  return acquireResult(() => {
    assertNativeIdle()
    const proof = probeOmoIdle()
    if (proof.status !== "idle") return proof
    assertNativeIdle()
    return { status: "acquired", lease: disposableLease(holdSeal({ revision: proof.revision, valid: true })) } as const
  })
}

function acquireResult<A>(run: () => A) {
  try {
    return run()
  } catch (error) {
    if (error instanceof Busy) return { status: "busy", active: error.active } as const
    if (error instanceof Sealed) return { status: "sealed", generation: error.generation } as const
    throw error
  }
}

export function release(capability: Capability): void {
  if (
    probingOmoIdle ||
    committed ||
    !held ||
    capability.ownerID !== ownerID ||
    capability.generation !== generation ||
    capability.token !== held.capability.token
  )
    throw new Stale({})
  held = undefined
  for (const start of deferred.splice(0)) start()
}

export function commit(capability: Capability): boolean {
  if (
    probingOmoIdle ||
    !held ||
    capability.ownerID !== ownerID ||
    capability.generation !== generation ||
    capability.token !== held.capability.token
  )
    return false
  committed = true
  deferred.length = 0
  return true
}

export function lease() {
  return disposableLease(acquire())
}

function disposableLease(capability: Capability) {
  return {
    ...capability,
    [Symbol.dispose]: () => {
      if (!probingOmoIdle && !committed && held?.capability === capability) release(capability)
    },
  }
}

export function tryExclusive():
  | { readonly status: "acquired"; readonly lease: Disposable }
  | { readonly status: "busy" | "sealed" } {
  if (held || probingOmoIdle) return { status: "sealed" }
  if (counts().active || runsCommands()) return { status: "busy" }
  const instance = InstanceActivity.enter()
  const admission = Latch.makeUnsafe()
  const token: Admission = {}
  exclusive = admission
  active.add(token)
  return {
    status: "acquired",
    lease: {
      [Symbol.dispose]() {
        if (exclusive !== admission) return
        exclusive = undefined
        active.delete(token)
        instance[Symbol.dispose]()
        admission.openUnsafe()
        for (const start of deferred.splice(0)) start()
      },
    },
  }
}

function pluginStatus(): ReturnType<typeof status> & { readonly omoIdle?: OmoIdleProof } {
  const sealedOmo = held?.omo
  if (!sealedOmo?.valid || committed || probingOmoIdle) return status()
  const proof = probeOmoIdle()
  const native = status()
  if (proof.status !== "idle" || proof.revision !== sealedOmo.revision || native.active) {
    sealedOmo.valid = false
    return native
  }
  return {
    ...native,
    omoIdle: { version: 1, ownerID, generation, counts: proof.counts, reservations: proof.reservations },
  }
}

export const control = {
  sessionTransferFence: SessionTransferFenceVersion,
  linkedResubmissionRecovery: LinkedResubmissionRecovery,
  status: pluginStatus,
  acquireOmoIdle,
  commit(capability) {
    return commit(Schema.decodeUnknownSync(Capability)(capability))
  },
  acquire() {
    return acquireResult(() => ({ status: "acquired", lease: lease() }) as const)
  },
  release(capability) {
    try {
      release(Schema.decodeUnknownSync(Capability)(capability))
      return true
    } catch (error) {
      if (error instanceof Stale) return false
      throw error
    }
  },
} satisfies NonNullable<PluginInput["ownerQuiescence"]>

export function openOmoIdleSlot() {
  const slot = omoIdle.open()
  return {
    ...slot,
    control: {
      ...control,
      status: (): ReturnType<typeof pluginStatus> => (slot.isReady() ? pluginStatus() : status()),
      acquireOmoIdle: () =>
        slot.isReady()
          ? acquireOmoIdle()
          : ({ status: "unknown", reason: slot.blocker() ?? "its plugins are not ready" } as const),
    },
  }
}

function enter(cleanup = false, subject?: string) {
  if (probingOmoIdle || (held && !(cleanup && committed))) throw new Sealed({ generation })
  const instance = cleanup ? undefined : InstanceActivity.enter()
  const admission: Admission = subject === undefined ? {} : { subject }
  active.add(admission)
  return {
    [Symbol.dispose]: () => {
      active.delete(admission)
      instance?.[Symbol.dispose]()
    },
  }
}

function afterExclusive<A, E, R>(work: () => Effect.Effect<A, E, R>): Effect.Effect<A, E, R> {
  return Effect.suspend(() =>
    exclusive ? Effect.andThen(Effect.interruptible(exclusive.await), afterExclusive(work)) : work(),
  )
}

export function cleanup<A, E, R>(work: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> {
  return Effect.acquireUseRelease(
    afterExclusive(() => Effect.succeed(enter(true))),
    () => work,
    (admission) => Effect.sync(() => admission[Symbol.dispose]()),
  )
}

export function cleanupPromise<A>(work: () => PromiseLike<A>): Promise<A> {
  if (exclusive) return defer(() => cleanupPromise(work))
  const admission = enter(true)
  try {
    return Promise.resolve(work()).finally(() => admission[Symbol.dispose]())
  } catch (error) {
    admission[Symbol.dispose]()
    throw error
  }
}

const enterForSubject = Effect.gen(function* () {
  return enter(false, yield* Subject)
})

/** Runs `work` for `key`: the admissions it takes count as parked while `key` is parked. */
export const subject =
  (key: string | undefined) =>
  <A, E, R>(work: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.provideService(work, Subject, key)

/*
 * Holds `wait`, which only waits for `key` to be unpaused, or for a command that goes on without this process, as
 * parked work. When it ends during a seal the work stays parked until the seal is released, and after a commit it never
 * resumes: the owner is being retired, and the engine replacing it resumes the session from the database, or the
 * command from its record, instead.
 */
export function park<A, E, R>(key: string, wait: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> {
  return Effect.acquireUseRelease(
    Effect.sync(() => {
      parkedSubjects.set(key, (parkedSubjects.get(key) ?? 0) + 1)
    }),
    () => wait.pipe(Effect.tap(() => resumable)),
    () =>
      Effect.sync(() => {
        const remaining = (parkedSubjects.get(key) ?? 1) - 1
        if (remaining > 0) parkedSubjects.set(key, remaining)
        else parkedSubjects.delete(key)
      }),
  )
}

const resumable: Effect.Effect<void> = Effect.suspend(() => {
  if (committed) return Effect.never
  if (!held) return Effect.void
  return Effect.callback<void>((resume) => {
    deferred.push(() => resume(Effect.void))
  }).pipe(Effect.andThen(resumable))
})

export function activity<A, E, R>(work: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> {
  return Effect.acquireUseRelease(
    afterExclusive(() => enterForSubject),
    () => work,
    (admission) => Effect.sync(() => admission[Symbol.dispose]()),
  )
}

/** Runs `work` as active work once no seal is held: for parked work that has something to write. Interruptible until then. */
export function whenOpen<A, E, R>(work: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> {
  const open: Effect.Effect<ReturnType<typeof enter>> = Effect.suspend(() =>
    held ? Effect.andThen(Effect.interruptible(resumable), open) : Effect.succeed(enter()),
  )
  return Effect.acquireUseRelease(
    afterExclusive(() => open),
    () => subject(undefined)(work),
    (admission) => Effect.sync(() => admission[Symbol.dispose]()),
  )
}

export function shellJob<A, E, R>(work: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> {
  return Effect.acquireUseRelease(
    Effect.sync(() => {
      assertOmoOpen()
      shellJobs++
    }),
    () => work,
    () => Effect.sync(() => {
      shellJobs--
    }),
  )
}

export function runPromise<A>(work: () => PromiseLike<A>, subject?: string): Promise<A> {
  if (exclusive) return defer(() => runPromise(work, subject))
  const admission = enter(false, subject)
  try {
    return Promise.resolve(work()).finally(() => admission[Symbol.dispose]())
  } catch (error) {
    admission[Symbol.dispose]()
    throw error
  }
}

export function promise<A>(work: () => PromiseLike<A>): Effect.Effect<A> {
  return afterExclusive(() =>
    Effect.gen(function* () {
      const running = runPromise(work, yield* Subject)
      return yield* Effect.promise(() => running)
    }),
  )
}

/*
 * A tool call's work. Unlike `promise`, its admission also ends when the fiber awaiting it is interrupted: a tool
 * limit or abort ends the call without waiting for the tool to notice, so a tool that ignores its abort signal and
 * never settles must not keep the owner busy for the rest of the process. `label` names the call in the warning
 * logged when its work is still running at that point.
 */
export function toolCall<A>(work: () => PromiseLike<A>, label: string): Effect.Effect<A> {
  return afterExclusive(() =>
    Effect.gen(function* () {
      const admission = enter(false, yield* Subject)
      const state = { released: false, settled: false }
      const release = () => {
        if (state.released) return
        state.released = true
        admission[Symbol.dispose]()
      }
      const running = new Promise<A>((resolve) => resolve(work())).finally(() => {
        state.settled = true
        release()
      })
      return yield* Effect.promise(() => running).pipe(
        Effect.onInterrupt(() =>
          Effect.suspend(() => {
            if (state.settled) return Effect.void
            release()
            return Effect.logWarning("owner admission released for a tool call still running after it was ended", {
              call: label,
            })
          }),
        ),
      )
    }),
  )
}

export function whenReleased<A>(work: () => PromiseLike<A>): Promise<A> {
  if (probingOmoIdle) throw new Sealed({ generation })
  if (committed) return new Promise<A>(() => {})
  if (!held) return runPromise(work)
  return defer(() => runPromise(work))
}

function defer<A>(work: () => PromiseLike<A>): Promise<A> {
  return new Promise<A>((resolve, reject) => {
    deferred.push(() => {
      try {
        resolve(work())
      } catch (error) {
        reject(error)
      }
    })
  })
}

/*
 * Forks `work` under its own admission. A fork is detached work of its own unless `inherit` says it is the same
 * session's work (a session's run), so a title or summary still being generated keeps the owner busy while the
 * session waits for an unpause. Either way it outlives the caller, so it does not share how long a run that is being
 * closed still waits for SQLite's writer.
 */
export function fork<A, E, R>(
  work: Effect.Effect<A, E, R>,
  scope?: Scope.Scope,
  startImmediately = false,
  inherit = false,
) {
  return Effect.uninterruptible(
    Effect.gen(function* () {
      const key = inherit ? yield* Subject : undefined
      const admission = yield* afterExclusive(() => Effect.sync(() => enter(false, key)))
      const deadline = yield* DatabaseTransaction.Deadline
      const fiber = yield* subject(key)(work).pipe(
        Effect.provideService(DatabaseTransaction.Deadline, deadline.detached ?? deadline),
        (work) => (scope ? Effect.forkIn(work, scope, { startImmediately }) : Effect.forkChild(work)),
        Effect.onError(() => Effect.sync(() => admission[Symbol.dispose]())),
      )
      yield* Effect.sync(() => fiber.addObserver(() => admission[Symbol.dispose]()))
      return fiber
    }),
  )
}

export * as OwnerQuiescence from "./quiescence"
