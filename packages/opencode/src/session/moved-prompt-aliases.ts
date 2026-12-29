import { Option, Schema } from "effect"
import { isRecord } from "@/util/record"
import { MessageID } from "./schema"

const limit = 50
const decodeID = Schema.decodeUnknownOption(MessageID)

export function resolve(metadata: Readonly<Record<string, unknown>> | undefined, id: MessageID) {
  const aliases = metadata?.movedPromptAliases
  if (!isRecord(aliases) || !Object.hasOwn(aliases, id)) return undefined
  const target = Option.getOrUndefined(decodeID(aliases[id]))
  return target !== id ? target : undefined
}

export function find(metadata: Readonly<Record<string, unknown>> | undefined, id: MessageID) {
  const aliases = metadata?.movedPromptAliases
  if (!isRecord(aliases)) return undefined
  return resolve(metadata, id) ?? (Object.values(aliases).includes(id) ? id : undefined)
}

export function advance(metadata: Readonly<Record<string, unknown>> | undefined, moves: ReadonlyMap<string, MessageID>) {
  const previous = metadata?.movedPromptAliases
  const entries = new Map<string, MessageID>()
  if (isRecord(previous)) {
    for (const key of Object.keys(previous).slice(-limit)) {
      const id = Option.getOrUndefined(decodeID(key))
      const target = id && resolve(metadata, id)
      if (id && target) entries.set(id, moves.get(target) ?? target)
    }
  }
  for (const [id, target] of moves) {
    entries.delete(id)
    entries.set(id, target)
  }
  return Object.fromEntries([...entries].slice(-limit))
}

export * as MovedPromptAliases from "./moved-prompt-aliases"
