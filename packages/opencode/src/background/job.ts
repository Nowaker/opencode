import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { BackgroundJob as CoreBackgroundJob } from "@opencode-ai/core/background-job"
import { InstanceState } from "@/effect/instance-state"
import { Effect, Layer } from "effect"
import { OwnerQuiescence } from "@/owner/quiescence"

export {
  Service,
  type ExtendInput,
  type Info,
  type Interface,
  type StartInput,
  type Status,
  type WaitInput,
  type WaitResult,
} from "@opencode-ai/core/background-job"

/** Keeps the legacy service instance-scoped while sharing the core registry engine. */
const layer = Layer.effect(
  CoreBackgroundJob.Service,
  Effect.gen(function* () {
    const state = yield* InstanceState.make(() =>
      // A job is the work of the session it was started for (see OwnerQuiescence.subject at the caller).
      CoreBackgroundJob.makeWithFork((work, scope) => OwnerQuiescence.fork(work, scope, true, true).pipe(Effect.asVoid)),
    )
    return CoreBackgroundJob.Service.of({
      list: () => InstanceState.useEffect(state, (jobs) => jobs.list()),
      get: (id) => InstanceState.useEffect(state, (jobs) => jobs.get(id)),
      foreground: (id) => InstanceState.useEffect(state, (jobs) => jobs.foreground(id)),
      start: (input) => OwnerQuiescence.activity(InstanceState.useEffect(state, (jobs) => jobs.start(input))),
      extend: (input) => OwnerQuiescence.activity(InstanceState.useEffect(state, (jobs) => jobs.extend(input))),
      wait: (input) => InstanceState.useEffect(state, (jobs) => jobs.wait(input)),
      waitForPromotion: (id) => InstanceState.useEffect(state, (jobs) => jobs.waitForPromotion(id)),
      promote: (id) => OwnerQuiescence.activity(InstanceState.useEffect(state, (jobs) => jobs.promote(id))),
      cancel: (id, report) =>
        OwnerQuiescence.activity(
          InstanceState.useEffect(state, (jobs) => jobs.cancel(id, report)).pipe(Effect.uninterruptible),
        ),
    })
  }),
)

export const node = LayerNode.make({ service: CoreBackgroundJob.Service, layer, deps: [] })

export * as BackgroundJob from "./job"
