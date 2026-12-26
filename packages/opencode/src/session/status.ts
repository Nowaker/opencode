import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { InstanceState } from "@/effect/instance-state"
import { EffectBridge } from "@/effect/bridge"
import { Busy } from "@/busy"
import { SessionID } from "./schema"
import { Effect, Layer, Context } from "effect"
import { EventV2Bridge } from "@/event-v2-bridge"
import { SessionStatusEvent } from "@opencode-ai/schema/session-status-event"
import { SessionPauseEvent } from "@opencode-ai/schema/session-pause-event"
import { LiveEvents } from "./live-events"

export const Info = SessionStatusEvent.Info
export type Info = SessionStatusEvent.Info
export const WindDown = SessionStatusEvent.WindDown
export type WindDown = SessionStatusEvent.WindDown

export const Event = SessionStatusEvent

export interface Interface {
  readonly get: (sessionID: SessionID) => Effect.Effect<Info>
  readonly list: () => Effect.Effect<Map<SessionID, Info>>
  readonly set: (sessionID: SessionID, status: Info) => Effect.Effect<void>
  /** Attaches a session's pause to every status it reports, an idle one included, and republishes it. */
  readonly setPaused: (sessionID: SessionID, pause: SessionPauseEvent.Info | undefined) => Effect.Effect<void>
  /** Attaches the wind down of a running turn to its status and republishes it. */
  readonly setWindDown: (sessionID: SessionID, windDown: WindDown | undefined) => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/SessionStatus") {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const events = yield* EventV2Bridge.Service
    const live = yield* LiveEvents.Service

    const state = yield* InstanceState.make(
      Effect.fn("SessionStatus.state")(function* () {
        const data = {
          statuses: new Map<SessionID, Info>(),
          paused: new Map<SessionID, SessionPauseEvent.Info>(),
          windDowns: new Map<SessionID, WindDown>(),
          // The stage each busy session was last published with, so an unchanged one is not sent again.
          published: new Map<SessionID, string>(),
        }
        const bridge = yield* EffectBridge.make()
        const unlisten = Busy.listen((sessions) => {
          for (const id of sessions) {
            // Work that serves no session (an HTTP request, a plugin event) is reported under "".
            if (!id) continue
            const sessionID = SessionID.make(id)
            const status = data.statuses.get(sessionID)
            // A retry is republished only by its own schedule: consumers count each retry status as an attempt.
            if (status?.type !== "busy") continue
            const next = decorate(sessionID, status, data)
            const key = JSON.stringify(next.type === "idle" ? undefined : next.stage)
            if (data.published.get(sessionID) === key) continue
            data.published.set(sessionID, key)
            bridge.fork(events.publish(Event.Status, { sessionID, status: next }))
          }
        })
        yield* Effect.addFinalizer(() => Effect.sync(unlisten))
        return data
      }),
    )

    const get = Effect.fn("SessionStatus.get")(function* (sessionID: SessionID) {
      const data = yield* InstanceState.get(state)
      return decorate(sessionID, data.statuses.get(sessionID) ?? { type: "idle" as const }, data)
    })

    const list = Effect.fn("SessionStatus.list")(function* () {
      const data = yield* InstanceState.get(state)
      const ids = new Set([...data.statuses.keys(), ...data.paused.keys()])
      return new Map(
        [...ids].map((id) => [id, decorate(id, data.statuses.get(id) ?? { type: "idle" as const }, data)]),
      )
    })

    const set = Effect.fn("SessionStatus.set")(function* (sessionID: SessionID, status: Info) {
      const data = yield* InstanceState.get(state)
      const next = decorate(sessionID, status, data)
      yield* events.publish(Event.Status, { sessionID, status: next })
      if (status.type === "idle") {
        yield* events.publish(Event.Idle, { sessionID })
        data.statuses.delete(sessionID)
        data.published.delete(sessionID)
        return
      }
      data.statuses.set(sessionID, strip(status))
      data.published.set(sessionID, JSON.stringify(next.type === "idle" ? undefined : next.stage))
    }, (work, sessionID) => live.guard(sessionID, work))

    const setPaused = Effect.fn("SessionStatus.setPaused")(function* (
      sessionID: SessionID,
      pause: SessionPauseEvent.Info | undefined,
    ) {
      const data = yield* InstanceState.get(state)
      if (pause) data.paused.set(sessionID, pause)
      else data.paused.delete(sessionID)
      yield* events.publish(Event.Status, {
        sessionID,
        status: decorate(sessionID, data.statuses.get(sessionID) ?? { type: "idle" }, data),
      })
    }, (work, sessionID) => live.guard(sessionID, work))

    const setWindDown = Effect.fn("SessionStatus.setWindDown")(function* (
      sessionID: SessionID,
      windDown: WindDown | undefined,
    ) {
      const data = yield* InstanceState.get(state)
      if (windDown) data.windDowns.set(sessionID, windDown)
      else if (!data.windDowns.delete(sessionID)) return
      const status = data.statuses.get(sessionID)
      if (status) yield* events.publish(Event.Status, { sessionID, status: decorate(sessionID, status, data) })
    }, (work, sessionID) => live.guard(sessionID, work))

    return Service.of({ get, list, set, setPaused, setWindDown })
  }),
)

// The stored status carries neither the pause, the wind down nor the stage: all are attached fresh whenever it is reported.
function strip(status: Info): Info {
  if (status.type === "idle") {
    const { paused: _, ...rest } = status
    return rest
  }
  const { paused: _, windDown: __, stage: ___, ...rest } = status
  return rest
}

function decorate(
  sessionID: SessionID,
  status: Info,
  known: {
    readonly paused: ReadonlyMap<SessionID, SessionPauseEvent.Info>
    readonly windDowns: ReadonlyMap<SessionID, WindDown>
  },
): Info {
  const base = strip(status)
  const pause = known.paused.get(sessionID)
  const withPause = pause ? { ...base, paused: pause } : base
  if (withPause.type === "idle") return withPause
  const stage = Busy.stage(sessionID)
  const windDown = known.windDowns.get(sessionID)
  return { ...withPause, ...(windDown && { windDown }), ...(stage && { stage }) }
}

export const node = LayerNode.make({ service: Service, layer: layer, deps: [EventV2Bridge.node, LiveEvents.node] })

export * as SessionStatus from "./status"
