import { SessionTitle } from "@/session/title"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/unstable/httpapi"
import { InvalidRequestError, UpstreamError } from "../errors"
import { Authorization } from "../middleware/authorization"
import { InstanceContextMiddleware } from "../middleware/instance-context"
import {
  WorkspaceRoutingMiddleware,
  WorkspaceRoutingQuery,
  WorkspaceRoutingQueryFields,
} from "../middleware/workspace-routing"

export const TitleModelQuery = Schema.Struct({
  ...WorkspaceRoutingQueryFields,
  providerID: Schema.optional(ProviderV2.ID),
  modelID: Schema.optional(ModelV2.ID),
})

export const GenerateTitlePayload = Schema.Struct({
  text: Schema.String.annotate({ description: "The prompt to name the session after" }),
  model: Schema.optional(SessionTitle.ModelChoice).annotate({
    description:
      "The model the prompt is for. It decides the title's model as it does after a first prompt; omitted, the default model",
  }),
  titleModel: Schema.optional(SessionTitle.ModelChoice).annotate({
    description: "The model that writes this title instead of the configured one",
  }),
})

export const SessionTitleApi = HttpApi.make("sessionTitle").add(
  HttpApiGroup.make("sessionTitle")
    .add(
      HttpApiEndpoint.get("model", "/session-title/model", {
        query: TitleModelQuery,
        success: Schema.Struct({ model: Schema.NullOr(SessionTitle.ModelChoice) }),
        error: InvalidRequestError,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "sessionTitle.model",
          summary: "Get the model that writes session titles",
          description:
            "The model that names a session whose first prompt goes to providerID/modelID (the default model when omitted). Null when titles are not generated because the title agent is disabled.",
        }),
      ),
      HttpApiEndpoint.post("generate", "/session-title/generate", {
        query: WorkspaceRoutingQuery,
        payload: GenerateTitlePayload,
        success: Schema.Struct({ title: Schema.String, model: SessionTitle.ModelChoice }),
        error: [InvalidRequestError, UpstreamError],
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "sessionTitle.generate",
          summary: "Generate a session title",
          description:
            "Generate a title from a prompt that has not been sent, without creating a session. Closing the request cancels it.",
        }),
      ),
    )
    .annotateMerge(OpenApi.annotations({ title: "sessionTitle", description: "Session title generation routes." }))
    .middleware(InstanceContextMiddleware)
    .middleware(WorkspaceRoutingMiddleware)
    .middleware(Authorization),
)
