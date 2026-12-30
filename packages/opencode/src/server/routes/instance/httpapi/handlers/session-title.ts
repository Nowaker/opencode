import { Provider } from "@/provider/provider"
import { MessageV2 } from "@/session/message-v2"
import { MessageID, SessionID } from "@/session/schema"
import { SessionTitle } from "@/session/title"
import { SessionTitleGeneration } from "@/session/title-generation"
import { errorMessage } from "@/util/error"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { InstanceHttpApi } from "../api"
import { InvalidRequestError, UpstreamError } from "../errors"
import { GenerateTitlePayload, TitleModelQuery } from "../groups/session-title"

export const sessionTitleHandlers = HttpApiBuilder.group(InstanceHttpApi, "sessionTitle", (handlers) =>
  Effect.gen(function* () {
    const provider = yield* Provider.Service
    const titles = yield* SessionTitleGeneration.make

    const resolve = Effect.fnUntraced(
      function* (prompt: SessionTitle.ModelChoice | undefined, chosen?: SessionTitle.ModelChoice) {
        return yield* titles.resolve({ prompt: prompt ?? (yield* provider.defaultModel()), chosen })
      },
      Effect.mapError((error) => new InvalidRequestError({ message: errorMessage(error), kind: "model" })),
    )

    const model = Effect.fn("SessionTitleHttpApi.model")(function* (ctx: { query: typeof TitleModelQuery.Type }) {
      const { providerID, modelID } = ctx.query
      const title = yield* resolve(providerID && modelID ? { providerID, modelID } : undefined)
      return { model: title ? { providerID: title.model.providerID, modelID: title.model.id } : null }
    })

    const generate = Effect.fn("SessionTitleHttpApi.generate")(function* (ctx: {
      payload: typeof GenerateTitlePayload.Type
    }) {
      const text = ctx.payload.text.trim()
      if (!text) return yield* new InvalidRequestError({ message: "There is no prompt text to name", field: "text" })
      const route = yield* resolve(ctx.payload.model, ctx.payload.titleModel)
      if (!route) return yield* new InvalidRequestError({ message: "The title agent is disabled", kind: "disabled" })
      const model = { providerID: route.model.providerID, modelID: route.model.id }
      const title = yield* titles
        .generate({
          ...route,
          strict: true,
          // No session exists yet, so the request goes out under IDs of its own that nothing stores.
          user: {
            id: MessageID.ascending(),
            sessionID: SessionID.descending(),
            role: "user",
            time: { created: Date.now() },
            agent: route.agent.name,
            model,
          },
          messages: [{ role: "user", content: text }],
          text,
        })
        .pipe(
          Effect.mapError((error) => {
            const failure = MessageV2.fromError(error, { providerID: model.providerID })
            const message = "message" in failure.data ? failure.data.message : undefined
            return new UpstreamError({ message: message || errorMessage(error), service: model.providerID })
          }),
        )
      if (!title) return yield* new UpstreamError({ message: "The model gave no title", service: model.providerID })
      return { title, model }
    })

    return handlers.handle("model", model).handle("generate", generate)
  }),
)
