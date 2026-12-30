import { Database } from "@opencode-ai/core/database/database"
import { Busy } from "@/busy"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { OwnerQuiescence } from "@/owner/quiescence"
import { Deferred, Effect, Layer, Schema, Context } from "effect"
import { InstanceState } from "@/effect/instance-state"
import { claimExactOwner, type ExactOwnerFence } from "@/session/exact-owner-fence"
import { SessionID } from "@/session/schema"
import { QuestionID } from "./schema"
import { EventV2Bridge } from "@/event-v2-bridge"
import { QuestionV1 } from "@opencode-ai/schema/question-v1"

export const Option = QuestionV1.Option
export type Option = typeof Option.Type
export const Info = QuestionV1.Info
export type Info = typeof Info.Type
export const Prompt = QuestionV1.Prompt
export type Prompt = typeof Prompt.Type
export const Tool = QuestionV1.Tool
export type Tool = typeof Tool.Type
export const Request = QuestionV1.Request
export type Request = typeof Request.Type
export const Answer = QuestionV1.Answer
export type Answer = typeof Answer.Type
export const Reply = QuestionV1.Reply
export type Reply = typeof Reply.Type
export const Replied = QuestionV1.Replied
export const Rejected = QuestionV1.Rejected
export const Event = QuestionV1.Event

export class RejectedError extends Schema.TaggedErrorClass<RejectedError>()("QuestionRejectedError", {}) {
  override get message() {
    // OMO matches this text exactly to spot a stop by the user (its prompt-message-state.ts); change both together.
    return "The user dismissed this question"
  }
}

export class NotFoundError extends Schema.TaggedErrorClass<NotFoundError>()("Question.NotFoundError", {
  requestID: QuestionID,
}) {}

interface PendingEntry {
  info: Request
  deferred: Deferred.Deferred<ReadonlyArray<Answer>, RejectedError>
}

interface State {
  pending: Map<QuestionID, PendingEntry>
}

type ExactSettlement = {
  readonly requestID: QuestionID
  readonly sessionID: SessionID
  readonly expectedCallID: string
  readonly fence: ExactOwnerFence
} & ({ readonly action: "reply"; readonly answers: ReadonlyArray<Answer> } | { readonly action: "reject" })

type ExactSettlementResult =
  | { readonly kind: "accepted" }
  | { readonly kind: "refused"; readonly code: "stale" | "wrong-home" | "expired" | "unverified" }

// Service

export interface Interface {
  readonly ask: (input: {
    sessionID: SessionID
    questions: ReadonlyArray<Info>
    tool?: Tool
  }) => Effect.Effect<ReadonlyArray<Answer>, RejectedError>
  readonly reply: (input: {
    requestID: QuestionID
    answers: ReadonlyArray<Answer>
  }) => Effect.Effect<void, NotFoundError>
  readonly reject: (requestID: QuestionID) => Effect.Effect<void, NotFoundError>
  readonly settleExact: (input: ExactSettlement) => Effect.Effect<ExactSettlementResult>
  readonly list: () => Effect.Effect<ReadonlyArray<Request>>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/Question") {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const events = yield* EventV2Bridge.Service
    const { db } = yield* Database.Service
    const state = yield* InstanceState.make<State>(
      Effect.fn("Question.state")(function* () {
        const state = {
          pending: new Map<QuestionID, PendingEntry>(),
        }

        yield* Effect.addFinalizer(() =>
          Effect.gen(function* () {
            for (const item of state.pending.values()) {
              yield* Deferred.fail(item.deferred, new RejectedError())
            }
            state.pending.clear()
          }),
        )

        return state
      }),
    )

    const ask = Effect.fn("Question.ask")(function* (input: {
      sessionID: SessionID
      questions: ReadonlyArray<Info>
      tool?: Tool
    }) {
      const pending = (yield* InstanceState.get(state)).pending
      const id = QuestionID.ascending()
      yield* Effect.logInfo("asking", { id, questions: input.questions.length })

      const deferred = yield* Deferred.make<ReadonlyArray<Answer>, RejectedError>()
      const info: Request = {
        id,
        sessionID: input.sessionID,
        questions: input.questions,
        tool: input.tool,
      }
      pending.set(id, { info, deferred })
      yield* events.publish(Event.Asked, info)

      return yield* Effect.ensuring(
        Deferred.await(deferred),
        Effect.sync(() => {
          pending.delete(id)
        }),
      ).pipe(Busy.track("question.wait", { session: input.sessionID, detail: `${input.questions.length} questions` }))
    })

    const finishReply = Effect.fnUntraced(function* (existing: PendingEntry, answers: ReadonlyArray<Answer>) {
      yield* Effect.logInfo("replied", { requestID: existing.info.id, answers })
      yield* events.publish(Event.Replied, {
        sessionID: existing.info.sessionID,
        requestID: existing.info.id,
        answers: answers.map((a) => [...a]),
      })
      yield* Deferred.succeed(existing.deferred, answers)
    })

    const finishReject = Effect.fnUntraced(function* (existing: PendingEntry) {
      yield* Effect.logInfo("rejected", { requestID: existing.info.id })
      yield* events.publish(Event.Rejected, {
        sessionID: existing.info.sessionID,
        requestID: existing.info.id,
      })
      yield* Deferred.fail(existing.deferred, new RejectedError())
    })

    const reply = Effect.fn("Question.reply")(function* (input: {
      requestID: QuestionID
      answers: ReadonlyArray<Answer>
    }) {
      const pending = (yield* InstanceState.get(state)).pending
      const existing = pending.get(input.requestID)
      if (!existing) {
        yield* Effect.logWarning("reply for unknown request", { requestID: input.requestID })
        return yield* new NotFoundError({ requestID: input.requestID })
      }
      pending.delete(input.requestID)
      yield* finishReply(existing, input.answers)
    })

    const reject = Effect.fn("Question.reject")(function* (requestID: QuestionID) {
      const pending = (yield* InstanceState.get(state)).pending
      const existing = pending.get(requestID)
      if (!existing) {
        yield* Effect.logWarning("reject for unknown request", { requestID })
        return yield* new NotFoundError({ requestID })
      }
      pending.delete(requestID)
      yield* finishReject(existing)
    })

    const settleExact: Interface["settleExact"] = Effect.fn("Question.settleExact")(function* (input: ExactSettlement) {
      const pending = (yield* InstanceState.get(state)).pending
      let captured: PendingEntry | undefined
      const claim = yield* claimExactOwner<"accepted" | "stale" | "unverified", never, never>(db, input.sessionID, input.fence, (checkDeadline) =>
        Effect.sync(() => {
          const entry = pending.get(input.requestID)
          if (!entry || entry.info.sessionID !== input.sessionID) return { kind: "claimed", value: "stale" } as const
          if (!entry.info.tool?.callID) return { kind: "claimed", value: "unverified" } as const
          if (entry.info.tool.callID !== input.expectedCallID) return { kind: "claimed", value: "stale" } as const
          if (!checkDeadline()) return { kind: "expired" } as const
          pending.delete(input.requestID)
          captured = entry
          return { kind: "claimed", value: "accepted" } as const
        }),
      ).pipe(
        // Even on interruption or a post-CAS SQL failure, release the captured ask after the writer exits.
        Effect.ensuring(
          Effect.suspend(() => {
            if (!captured) return Effect.void
            switch (input.action) {
              case "reply":
                return finishReply(captured, input.answers)
              case "reject":
                return finishReject(captured)
            }
          }),
        ),
        Effect.orDie,
      )
      if (claim.kind !== "claimed") return { kind: "refused", code: claim.kind } as const
      if (claim.value !== "accepted") return { kind: "refused", code: claim.value } as const
      return { kind: "accepted" } as const
    })

    const list = Effect.fn("Question.list")(function* () {
      const pending = (yield* InstanceState.get(state)).pending
      return Array.from(pending.values(), (x) => x.info)
    })

    return Service.of({ ask: (input) => OwnerQuiescence.activity(ask(input)), reply, reject, settleExact, list })
  }),
)

export const node = LayerNode.make({ service: Service, layer: layer, deps: [EventV2Bridge.node, Database.node] })

export * as Question from "."
