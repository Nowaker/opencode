import { Array, Order, pipe } from "effect"
import type { ProviderRecord } from "./catalog"
import { ModelV2 } from "./model"
import type { ProviderV2 } from "./provider"

export function projectModel(model: ModelV2.Info, provider: ProviderV2.Info) {
  const api =
    model.api.type === "native" && !model.api.url && Object.keys(model.api.settings).length === 0
      ? { ...provider.api, id: model.api.id }
      : model.api.type === "aisdk" && provider.api.type === "aisdk" && !model.api.url
        ? { ...model.api, url: provider.api.url, settings: { ...provider.api.settings, ...model.api.settings } }
        : model.api.type === "aisdk" && provider.api.type === "aisdk"
          ? { ...model.api, settings: { ...provider.api.settings, ...model.api.settings } }
          : model.api
  const request = {
    headers: { ...provider.request.headers, ...model.request.headers },
    body: { ...provider.request.body, ...model.request.body },
    variant: model.request.variant,
  }
  return ModelV2.Info.make({
    ...model,
    api,
    request,
  })
}

export function projectModels(records: Iterable<ProviderRecord>) {
  return pipe(
    Array.fromIterable(records),
    Array.flatMap((record) =>
      Array.fromIterable(record.models.values()).map((model) => projectModel(model, record.provider)),
    ),
    Array.sortWith((item) => item.time.released, Order.flip(Order.Number)),
  )
}
