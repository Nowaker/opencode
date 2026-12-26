import { deepStrictEqual, strictEqual, throws } from "node:assert"
import { Deferred, Effect, Fiber } from "effect"
import { OwnerQuiescence } from "../../src/owner/quiescence"
import { makeOmoIdleRegistry } from "../../src/owner/omo-idle"

const owner = OwnerQuiescence.control
const idle = { queuedTasks: 0, runningTasks: 0, pendingParentWakes: 0, monitors: 0 }

function seal() {
  const acquired = owner.acquireOmoIdle()
  if (acquired.status !== "acquired") throw new Error(`Strict acquire returned ${acquired.status}`)
  return acquired.lease
}

export function omoIdleScenarios(test: (name: string, run: () => void | Promise<void>) => void) {
  test("strict acquisition needs at least one ready reporter and honors startup reservations", () => {
    strictEqual(owner.acquireOmoIdle?.().status, "unknown")
    const slot = OwnerQuiescence.openOmoIdleSlot()
    const startup = slot.participant.reserve()
    if (startup.kind !== "admitted") throw new Error(startup.kind)
    deepStrictEqual(owner.acquireOmoIdle(), { status: "busy", active: 1, reason: "1 OMO start in progress" })
    startup.hold[Symbol.dispose]()
    deepStrictEqual(owner.acquireOmoIdle(), { status: "unknown", reason: "plugins are still loading" })
    const registration = slot.participant.register(() => idle)
    slot.withhold("plugin entry.ts has neither an id nor a package.json that names it")
    deepStrictEqual(slot.control.acquireOmoIdle(),
      { status: "unknown", reason: "plugin entry.ts has neither an id nor a package.json that names it" })
    slot.ready()
    {
      using lease = seal()
      strictEqual(owner.status().omoIdle?.generation, lease.generation)
    }
    slot.beginClose()
    strictEqual(owner.acquireOmoIdle().status, "unknown")
    registration[Symbol.dispose]()
    slot.close(true)
    strictEqual(slot.participant.reserve().kind, "closed")
  })

  test("strict acquisition refuses invalid coverage and all four busy counters across live slots", () => {
    const first = OwnerQuiescence.openOmoIdleSlot()
    const second = OwnerQuiescence.openOmoIdleSlot()
    const firstRegistration = first.participant.register(() => idle)
    first.ready()
    second.ready()
    strictEqual(owner.acquireOmoIdle().status, "unknown")
    const missing = { ...idle }
    Reflect.deleteProperty(missing, "monitors")
    let read: () => typeof idle | undefined = () => undefined
    const secondRegistration = second.participant.register(() => read())
    for (const invalid of [undefined, missing, ...[-1, 1.5, NaN, Infinity].map((monitors) => ({ ...idle, monitors }))]) {
      read = () => invalid
      strictEqual(owner.acquireOmoIdle().status, "unknown")
    }
    read = () => { throw new Error("reporter failed") }
    strictEqual(owner.acquireOmoIdle().status, "unknown")
    for (const [key, reason] of [["queuedTasks", "2 queued tasks"], ["runningTasks", "2 running tasks"],
      ["pendingParentWakes", "2 undelivered parent wakes"], ["monitors", "2 monitors"]] as const) {
      read = () => ({ ...idle, [key]: 2 })
      deepStrictEqual(owner.acquireOmoIdle(), { status: "busy", active: 2, reason })
    }
    read = () => ({ ...idle, runningTasks: 1, monitors: 2 })
    deepStrictEqual(owner.acquireOmoIdle(), { status: "busy", active: 3, reason: "1 running task, 2 monitors" })
    read = () => idle
    {
      using lease = seal()
      strictEqual(owner.status().omoIdle?.generation, lease.generation)
    }
    second.beginClose()
    secondRegistration[Symbol.dispose]()
    second.close(true)
    {
      using lease = seal()
      strictEqual(second.participant.reserve().kind, "closed")
      strictEqual(owner.status().omoIdle?.generation, lease.generation)
    }
    first.beginClose()
    firstRegistration[Symbol.dispose]()
    first.close(true)
  })

  test("strict proof belongs to the exact lease and registration; legacy seals remain unchanged", () => {
    const slot = OwnerQuiescence.openOmoIdleSlot()
    const previousRegistration = slot.participant.register(() => idle)
    previousRegistration[Symbol.dispose]()
    let known = true
    const registration = slot.participant.register(() => known ? idle : undefined)
    slot.ready()
    previousRegistration[Symbol.dispose]()
    const acquired = owner.acquire()
    if (acquired.status !== "acquired") throw new Error(acquired.status)
    using legacy = acquired.lease
    strictEqual(owner.status().omoIdle, undefined)
    const reservation = slot.participant.reserve()
    if (reservation.kind !== "admitted") throw new Error(reservation.kind)
    strictEqual(OwnerQuiescence.status().active, 0)
    strictEqual(owner.release(legacy), true)
    strictEqual(owner.acquireOmoIdle().status, "busy")
    reservation.hold[Symbol.dispose]()
    using strict = seal()
    deepStrictEqual(owner.status().omoIdle, {
      version: 1,
      ownerID: strict.ownerID,
      generation: strict.generation,
      counts: { ...idle, shellJobs: 0 },
      reservations: 0,
    })
    strictEqual("omoIdle" in OwnerQuiescence.status(), false)
    strictEqual(slot.participant.reserve().kind, "held")
    throws(() => slot.participant.register(() => idle))
    throws(() => OwnerQuiescence.openOmoIdleSlot(), OwnerQuiescence.Sealed)
    strictEqual(owner.release(legacy), false)
    legacy[Symbol.dispose]()
    strictEqual(owner.status().omoIdle?.generation, strict.generation)
    known = false
    strictEqual(owner.status().omoIdle, undefined)
    known = true
    strictEqual(owner.status().omoIdle, undefined)
    registration[Symbol.dispose]()
    throws(() => slot.participant.register(() => idle), OwnerQuiescence.Sealed)
    strictEqual(owner.status().omoIdle, undefined)
    strictEqual(owner.release(strict), true)
    const replacement = slot.participant.register(() => idle)
    {
      using successor = seal()
      strictEqual(successor.generation, strict.generation + 1)
      strict[Symbol.dispose]()
      strictEqual(owner.status().omoIdle?.generation, successor.generation)
    }
    slot.beginClose()
    replacement[Symbol.dispose]()
    slot.close(true)
  })

  test("reentrant probes cannot admit work or certify a changed registration", () => {
    const slot = OwnerQuiescence.openOmoIdleSlot()
    const registration = slot.participant.register(() => {
      strictEqual(owner.acquireOmoIdle().status, "sealed")
      strictEqual(owner.acquire().status, "sealed")
      strictEqual(slot.participant.reserve().kind, "held")
      strictEqual(owner.status().omoIdle, undefined)
      throws(() => OwnerQuiescence.runPromise(async () => undefined), OwnerQuiescence.Sealed)
      return idle
    })
    slot.ready()
    {
      using lease = seal()
      strictEqual(owner.status().omoIdle?.generation, lease.generation)
    }
    registration[Symbol.dispose]()
    const changing = slot.participant.register(() => {
      changing[Symbol.dispose]()
      return idle
    })
    strictEqual(owner.acquireOmoIdle().status, "unknown")
    strictEqual(owner.status().sealed, false)
    slot.beginClose()
    slot.close(true)
  })

  test("disposing a failed plugin slot does not let another instance certify the owner", () => {
    const registry = makeOmoIdleRegistry(() => {}, () => false)
    const failed = registry.open()
    const survivor = registry.open()
    using survivorRegistration = survivor.participant.register(() => idle)
    survivor.ready()
    const registration = failed.participant.register(() => idle)
    failed.ready()
    strictEqual(registry.probe(0).status, "idle")
    failed.beginClose()
    registration[Symbol.dispose]()
    failed.close(false)
    strictEqual(failed.participant.reserve().kind, "closed")
    strictEqual(registry.probe(0).status, "unknown")
  })

  test("a duplicate reporter cannot silently leave only the first claimant covered", () => {
    const registry = makeOmoIdleRegistry(() => {}, () => false)
    const slot = registry.open()
    using registration = slot.participant.register(() => idle)
    slot.ready()
    strictEqual(registry.probe(0).status, "idle")
    throws(() => slot.participant.register(() => idle))
    strictEqual(registry.probe(0).status, "unknown")
  })

  test("strict acquisition does not discount native active work or treat parked sessions as active", async () => {
    const slot = OwnerQuiescence.openOmoIdleSlot()
    const registration = slot.participant.register(() => idle)
    slot.ready()
    await Effect.runPromise(OwnerQuiescence.subject("paused-session")(OwnerQuiescence.activity(Effect.gen(function* () {
      deepStrictEqual(owner.acquireOmoIdle(), { status: "busy", active: 1 })
      yield* OwnerQuiescence.park("paused-session", Effect.sync(() => {
        using lease = seal()
        strictEqual(owner.status().parked, 1)
        strictEqual(owner.status().omoIdle?.generation, lease.generation)
      }))
    }))))
    slot.beginClose()
    registration[Symbol.dispose]()
    slot.close(true)
  })

  test("shell activity blocks strict acquisition throughout scoped cleanup without changing legacy activity", async () => {
    const slot = OwnerQuiescence.openOmoIdleSlot()
    const registration = slot.participant.register(() => idle)
    slot.ready()
    await Effect.runPromise(Effect.gen(function* () {
      const cleaning = yield* Deferred.make<void>()
      const finish = yield* Deferred.make<void>()
      const work = Effect.scoped(Effect.gen(function* () {
        yield* Effect.addFinalizer(() => Deferred.succeed(cleaning, undefined).pipe(Effect.andThen(Deferred.await(finish))))
      }))
      const fiber = yield* Effect.forkChild(OwnerQuiescence.shellJob(work))
      yield* Deferred.await(cleaning)
      try {
        const legacy = owner.acquire()
        strictEqual(legacy.status, "acquired")
        if (legacy.status === "acquired") legacy.lease[Symbol.dispose]()
        deepStrictEqual(owner.acquireOmoIdle(), { status: "busy", active: 1, reason: "1 Bash command" })
      } finally {
        Deferred.doneUnsafe(finish, Effect.void)
      }
      yield* Fiber.join(fiber)
      using lease = seal()
      let started = false
      const refused = yield* Effect.exit(OwnerQuiescence.shellJob(Effect.sync(() => { started = true })))
      strictEqual(refused._tag, "Failure")
      strictEqual(started, false)
      strictEqual(owner.status().omoIdle?.counts.shellJobs, 0)
    }))
    slot.beginClose()
    registration[Symbol.dispose]()
    slot.close(true)
  })
}
