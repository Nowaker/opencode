import { messageAsItRan } from "@opencode-ai/core/session/past-fast"
import type { AssistantMessage, Provider } from "@opencode-ai/sdk/v2"

export function parse(value: string) {
  const [providerID, ...modelID] = value.split("/")
  return { providerID, modelID: modelID.join("/") }
}

export function index(list: Provider[] | undefined) {
  return new Map((list ?? []).map((item) => [item.id, item] as const))
}

export function get(list: Provider[] | ReadonlyMap<string, Provider> | undefined, providerID: string, modelID: string) {
  const provider =
    list instanceof Map
      ? list.get(providerID)
      : Array.isArray(list)
        ? list.find((item) => item.id === providerID)
        : undefined
  return provider?.models[modelID]
}

export function name(
  list: Provider[] | ReadonlyMap<string, Provider> | undefined,
  providerID: string,
  modelID: string,
) {
  return get(list, providerID, modelID)?.name ?? modelID
}

/** What to add to a message's model when the provider ran another one than was asked for, else nothing. */
export function ranAs(
  list: Provider[] | ReadonlyMap<string, Provider> | undefined,
  message: AssistantMessage,
  style: "name" | "id" | undefined,
) {
  const ran = messageAsItRan(message).effectiveModelID
  if (!ran || ran === message.modelID) return ""
  return ` (ran as ${style === "id" ? ran : name(list, message.providerID, ran)})`
}

export function label(
  list: Provider[] | ReadonlyMap<string, Provider> | undefined,
  providerID: string,
  modelID: string,
  style: "name" | "id" | undefined,
) {
  if (style === "id") return `${providerID}/${modelID}`
  return name(list, providerID, modelID)
}
