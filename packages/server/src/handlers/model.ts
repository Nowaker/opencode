import { ModelListResponse } from "@opencode-ai/protocol/groups/model"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { Api } from "../api"
import { catalogResponse } from "./catalog-response"

export const modelList = catalogResponse(ModelListResponse, (snapshot) => snapshot.models)

export const ModelHandler = HttpApiBuilder.group(Api, "server.model", (handlers) => handlers.handle("model.list", modelList))
