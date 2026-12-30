export * as SessionTitleGeneration from "./title-generation"

import type { ModelMessage } from "ai"
import { LLMEvent } from "@opencode-ai/llm"
import type { SessionV1 } from "@opencode-ai/core/v1/session"
import { Effect, Stream } from "effect"
import { Agent } from "@/agent/agent"
import { Provider } from "@/provider/provider"
import { LLM } from "./llm"
import { SessionTitle } from "./title"

/** Which model names a session, and the request that does it: after the first prompt, and before it on request. */
export const make = Effect.gen(function* () {
  const agents = yield* Agent.Service
  const provider = yield* Provider.Service
  const llm = yield* LLM.Service

  /** The picked model, else the title agent's own, else the small model, else the prompt's. Nothing without a title agent. */
  const resolve = Effect.fn("SessionTitleGeneration.resolve")(function* (input: {
    prompt: SessionTitle.ModelChoice
    chosen?: SessionTitle.ModelChoice
  }) {
    const agent = yield* agents.get("title")
    if (!agent) return
    const named = input.chosen ?? agent.model
    if (named) return { agent, model: yield* provider.getModel(named.providerID, named.modelID) }
    const small = yield* provider.getSmallModel(input.prompt.providerID)
    return { agent, model: small ?? (yield* provider.getModel(input.prompt.providerID, input.prompt.modelID)) }
  })

  const generate = (input: {
    agent: Agent.Info
    model: Provider.Model
    user: SessionV1.User
    messages: ModelMessage[]
    /** The person's own text; its first line names the session when the model's answer has nothing usable. */
    text: string
    /**
     * Fail on an error the provider sends in its stream, for a person who asked for this title. After a first prompt it
     * counts as an answer with nothing usable, so the session is still named.
     */
    strict?: boolean
  }) =>
    llm
      .stream({
        agent: input.agent,
        user: input.user,
        system: [],
        small: true,
        meridianPurpose: "title",
        tools: {},
        model: input.model,
        sessionID: input.user.sessionID,
        retries: 2,
        messages: [{ role: "user", content: "Generate a title for this conversation:\n" }, ...input.messages],
      })
      .pipe(
        Stream.mapEffect((event) =>
          input.strict && LLMEvent.is.providerError(event)
            ? Effect.fail(new Error(event.message))
            : Effect.succeed(event),
        ),
        Stream.filter(LLMEvent.is.textDelta),
        Stream.map((event) => event.text),
        Stream.mkString,
        Effect.map((answer) => SessionTitle.clean(answer, input.text)),
      )

  return { resolve, generate }
})
