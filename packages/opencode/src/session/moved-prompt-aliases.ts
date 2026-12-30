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

/** The old IDs of the prompts that were moved and may still be asked for. */
export function sources(metadata: Readonly<Record<string, unknown>> | undefined) {
  const aliases = metadata?.movedPromptAliases
  return isRecord(aliases) ? Object.keys(aliases).flatMap((id) => Option.toArray(decodeID(id))) : []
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
  return withAliases(metadata ?? {}, Object.fromEntries([...entries].slice(-limit)), answered(metadata))
}

export function retire(metadata: Readonly<Record<string, unknown>> | undefined, targets: ReadonlySet<string>) {
  const aliases = metadata?.movedPromptAliases
  if (!metadata || !isRecord(aliases)) return undefined
  const entries = Object.entries(aliases)
  const pending = entries.filter(([, target]) => typeof target !== "string" || !targets.has(target))
  if (entries.length === pending.length) return undefined
  return withAliases(metadata, Object.fromEntries(pending), answered(metadata))
}

export function finish(metadata: Readonly<Record<string, unknown>> | undefined, read: ReadonlySet<MessageID>) {
  const aliases = metadata?.movedPromptAliases
  if (!metadata || !isRecord(aliases)) return undefined
  const previous = new Set(answered(metadata))
  const pending = Object.fromEntries(Object.entries(aliases).filter(([, target]) =>
    typeof target !== "string" || !previous.has(target)))
  const next = [...read].filter((id) => Object.values(pending).includes(id))
  if (!previous.size && !next.length) return undefined
  return withAliases(metadata, pending, next)
}

function answered(metadata: Readonly<Record<string, unknown>> | undefined): string[] {
  const value = metadata?.answeredMovedPrompts
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : []
}

function withAliases(metadata: Readonly<Record<string, unknown>>, aliases: Readonly<Record<string, unknown>>, answered: readonly string[]) {
  const { movedPromptAliases, answeredMovedPrompts, ...rest } = metadata
  const targets = new Set(Object.values(aliases))
  const retained = answered.filter((id) => targets.has(id))
  return {
    ...rest,
    ...(targets.size && { movedPromptAliases: aliases }),
    ...(retained.length && { answeredMovedPrompts: retained }),
  }
}

export * as MovedPromptAliases from "./moved-prompt-aliases"
