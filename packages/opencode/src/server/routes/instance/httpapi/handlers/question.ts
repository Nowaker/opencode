import { Question } from "@/question"
import { QuestionID } from "@/question/schema"
import { Session } from "@/session/session"
import { Effect } from "effect"
import { HttpServerRequest } from "effect/unstable/http"
import { HttpApiBuilder, HttpApiError } from "effect/unstable/httpapi"
import { InstanceHttpApi } from "../api"
import { QuestionNotFoundError } from "../errors"
import { ExactSettlePayload } from "../groups/question"
import { localExactControl, readWorkspaceRouteSession } from "../middleware/workspace-routing"

const decodeExactSettle = HttpServerRequest.schemaBodyJson(ExactSettlePayload, { onExcessProperty: "error" })

export const questionHandlers = HttpApiBuilder.group(InstanceHttpApi, "question", (handlers) =>
  Effect.gen(function* () {
    const svc = yield* Question.Service
    const sessions = yield* Session.Service

    const list = Effect.fn("QuestionHttpApi.list")(function* () {
      return yield* svc.list()
    })

    const reply = Effect.fn("QuestionHttpApi.reply")(function* (ctx: {
      params: { requestID: QuestionID }
      payload: Question.Reply
    }) {
      yield* svc
        .reply({
          requestID: ctx.params.requestID,
          answers: ctx.payload.answers,
        })
        .pipe(
          Effect.catchTag("Question.NotFoundError", (error) =>
            Effect.fail(
              new QuestionNotFoundError({
                requestID: String(error.requestID),
                message: `Question request not found: ${error.requestID}`,
              }),
            ),
          ),
        )
      return true
    })

    const reject = Effect.fn("QuestionHttpApi.reject")(function* (ctx: { params: { requestID: QuestionID } }) {
      yield* svc.reject(ctx.params.requestID).pipe(
        Effect.catchTag("Question.NotFoundError", (error) =>
          Effect.fail(
            new QuestionNotFoundError({
              requestID: String(error.requestID),
              message: `Question request not found: ${error.requestID}`,
            }),
          ),
        ),
      )
      return true
    })

    return handlers
      .handle("list", list)
      .handle("reply", reply)
      .handle("reject", reject)
      .handle("exactControl", () => Effect.succeed({ version: 1 as const }))
      .handleRaw("settleExact", ({ params, request }) =>
        Effect.gen(function* () {
          const mediaType = request.headers["content-type"]?.split(";", 1)[0]?.trim().toLowerCase()
          if (mediaType !== undefined && mediaType !== "application/json") return yield* new HttpApiError.BadRequest({})
          const payload = yield* decodeExactSettle.pipe(Effect.mapError(() => new HttpApiError.BadRequest({})))
          const unverified = { kind: "refused", code: "unverified" } as const
          if (!(yield* localExactControl)) return unverified
          const row = yield* readWorkspaceRouteSession(sessions, payload.sessionID)
          if (!row || row.workspaceID !== undefined) return unverified
          return yield* svc.settleExact({ ...payload, requestID: params.requestID })
        }),
      )
  }),
)
