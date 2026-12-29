import type { TuiTurnErrorCard } from "@opencode-ai/plugin/tui"
import type { AssistantMessage, Message, Part, UserMessage } from "@opencode-ai/sdk/v2"
import { createEffect, onCleanup, untrack } from "solid-js"
import type { FindLeaf } from "./find-corpus"
import { findLeafID } from "./find-corpus"
import { prepareFindBody, type FindPrepareOptions } from "./find-prepare"
import { assistantBodySources, savedContextRowID, userBodySources, type FindBodySource } from "./find-projection"
import { toolOutputRowID } from "./transcript-disclosure"
import type { ToolBodySource } from "./find-tool-body"

export type FindMessageBody = {
  readonly info: Message
  readonly parts: readonly Part[]
}

const partStride = 1024
const loadedBodyBudget = 512 * 1024
const loadedLeafLimit = 2_048

export function findBodyKey(messageID: string, body: Pick<FindBodySource, "key">, subKey: string) {
  return findLeafID({ messageID, kind: "body", blockKey: JSON.stringify([body.key, subKey]) })
}

export function findBodyAnchor(id: string) {
  const leaf: unknown = JSON.parse(id)
  if (!Array.isArray(leaf) || typeof leaf[0] !== "string" || leaf[2] !== "body" || typeof leaf[3] !== "string") return
  const block: unknown = JSON.parse(leaf[3])
  if (!Array.isArray(block) || typeof block[0] !== "string") return
  const split = block[0].lastIndexOf(":")
  if (split === -1) return
  const owner = block[0].slice(0, split)
  const kind = block[0].slice(split + 1)
  if (kind === "output" || kind.startsWith("output.")) return toolOutputRowID(owner)
  if (kind === "context") return block[0]
  if ((kind === "error" || kind === "error.details") && leaf[0] === owner) return `${owner}:error`
  return owner
}

export function findBodyLocation(message: FindMessageBody, body: FindBodySource, ordinal: number) {
  const [partOrdinal, bodyOrdinal] = body.ordinal
  const part = message.info.role === "assistant" ? message.parts[partOrdinal] : undefined
  return {
    messageID: message.info.id,
    anchorID: part && body.key === savedContextRowID(part.id) ? body.key : part && body.kind === "tool-output" ? toolOutputRowID(part.id) : part?.id ?? (message.info.role === "assistant" ? `${message.info.id}:error` : message.info.id),
    ordinal: findBodyOrdinal(partOrdinal, bodyOrdinal, ordinal + ("leaf" in body ? body.leaf ?? 0 : 0)),
  }
}

export function findBodyOrdinal(part: number, body = 0, leaf = 0) {
  return part * 4 * partStride + body * partStride + leaf
}

type ProjectTool = (part: Extract<Part, { type: "tool" }>) => readonly ToolBodySource[]
type ProjectTurnError = (message: AssistantMessage) => TuiTurnErrorCard | undefined

export function chatBodySources(
  message: FindMessageBody,
  localizeUser: (message: UserMessage, parts: readonly Part[]) => boolean,
  tool?: ProjectTool,
  turnError?: ProjectTurnError,
) {
  if (message.info.role === "assistant") {
    const bodies = assistantBodySources(message.info, message.parts, turnError?.(message.info))
    if (!tool) return bodies
    const tools = message.parts.flatMap((part, index): FindBodySource[] => part.type === "tool"
      ? tool(part).map((body) => ({ ...body, ordinal: [index, body.ordinal], mode: "literal" })) : [])
    return [...bodies, ...tools].sort((a, b) => a.ordinal[0] - b.ordinal[0] || a.ordinal[1] - b.ordinal[1])
  }
  return userBodySources(message.info, message.parts, localizeUser(message.info, message.parts))
}

type Options = {
  readonly open: () => boolean
  readonly messages: () => readonly FindMessageBody[]
  readonly localizeUser: Parameters<typeof chatBodySources>[1]
  readonly tool?: ProjectTool
  readonly turnError?: ProjectTurnError
  readonly hasUnindexedToolText?: (part: Extract<Part, { type: "tool" }>) => boolean
  readonly preparation: () => Omit<FindPrepareOptions, "signal" | "budget">
  readonly register: (leaf: Omit<FindLeaf, "target">) => () => void
  readonly projectionCoverage: (value: "empty" | "working" | "complete" | "partial") => void
}

export function indexLoadedFindBodies(options: Options) {
  const ready = new Map<string, { body: FindBodySource; message: FindMessageBody; cleanups: readonly (() => void)[]; characters: number; coverage: string }>()
  let active: AbortController | undefined
  let lastPreparation: ReturnType<Options["preparation"]> | undefined
  let queue = Promise.resolve()
  function drop(key: string) {
    const found = ready.get(key)
    if (!found) return
    ready.delete(key)
    for (const cleanup of found.cleanups) cleanup()
  }
  const clear = () => {
    for (const key of ready.keys()) drop(key)
  }
  onCleanup(() => {
    active?.abort()
    clear()
  })
  createEffect(() => {
    active?.abort()
    if (!options.open()) {
      clear()
      options.projectionCoverage("empty")
      return
    }
    const preparation = options.preparation()
    if (lastPreparation !== preparation) clear()
    lastPreparation = preparation
    const abort = new AbortController()
    active = abort
    const sources: { message: FindMessageBody; body: FindBodySource }[] = []
    let sourceBudget = loadedBodyBudget
    let complete = true
    const messages = options.messages()
    for (let index = messages.length - 1; index >= 0; index--) {
      if (sources.length >= loadedLeafLimit || sourceBudget <= 0) {
        complete = false
        break
      }
      const message = messages[index]
      if (unindexedTools(message, options.hasUnindexedToolText)) complete = false
      for (const body of chatBodySources(message, options.localizeUser, options.tool, options.turnError).toReversed()) {
        if ((body.size ?? 0) > sourceBudget) {
          complete = false
          continue
        }
        const size = Math.max(body.text.length, "written" in body ? body.written?.length ?? 0 : 0)
        if (size > sourceBudget || sources.length >= loadedLeafLimit) {
          complete = false
          continue
        }
        sources.push({ message, body })
        sourceBudget -= size
      }
    }
    const current = new Map(sources.map((entry) => [entry.body.key, entry]))
    for (const [key, previous] of ready) {
      const next = current.get(key)
      if (!next || !sameBody(next.body, previous.body) || next.message.info.id !== previous.message.info.id) drop(key)
    }
    options.projectionCoverage(sources.some(({ body }) => !ready.has(body.key)) ? "working" : complete ? "complete" : "partial")
    queue = queue.then(async () => {
      if (abort.signal.aborted) return
      let remaining = loadedBodyBudget
      let leaves = loadedLeafLimit
      for (const { message, body } of sources) {
        if (abort.signal.aborted) return
        const previous = ready.get(body.key)
        if (previous && previous.characters <= remaining && previous.cleanups.length <= leaves) {
          remaining -= previous.characters
          leaves -= previous.cleanups.length
          if (previous.coverage !== "complete") complete = false
          continue
        }
        drop(body.key)
        if (remaining <= 0 || leaves <= 0) {
          complete = false
          continue
        }
        const projected = await prepareFindBody(body, { ...preparation, budget: remaining, signal: abort.signal })
        if (abort.signal.aborted) return
        const cleanups: (() => void)[] = []
        let characters = 0
        for (const [ordinal, shown] of projected.leaves.entries()) {
          if (leaves <= 0) {
            complete = false
            break
          }
          cleanups.push(untrack(() => options.register({
            id: findBodyKey(message.info.id, body, shown.key),
            ...findBodyLocation(message, body, ordinal),
            text: shown.text,
          })))
          remaining -= shown.text.length
          characters += shown.text.length
          leaves--
        }
        const coverage = cleanups.length < projected.leaves.length ? "bounded" : projected.coverage
        if (coverage !== "complete") complete = false
        if (coverage === "complete") ready.set(body.key, { body, message, cleanups, characters, coverage })
        else for (const cleanup of cleanups) cleanup()
      }
      if (!abort.signal.aborted) options.projectionCoverage(complete ? "complete" : "partial")
    }).catch(() => {
      if (!abort.signal.aborted) options.projectionCoverage("partial")
    })
  })
}

function sameBody(left: FindBodySource, right: FindBodySource) {
  return left.mode === right.mode && left.kind === right.kind && left.text === right.text &&
    left.ordinal[0] === right.ordinal[0] && left.ordinal[1] === right.ordinal[1] &&
    ("written" in left ? left.written : undefined) === ("written" in right ? right.written : undefined) &&
    ("createdAt" in left ? left.createdAt : undefined) === ("createdAt" in right ? right.createdAt : undefined)
}

type OlderBodyRecord = { readonly info: AssistantMessage | UserMessage; readonly parts: readonly Part[] }

export async function projectOlderFindBody(
  entry: OlderBodyRecord,
  input: {
    readonly localizeUser: Parameters<typeof chatBodySources>[1]
    readonly tool?: ProjectTool
    readonly turnError?: ProjectTurnError
    readonly hasUnindexedToolText?: Options["hasUnindexedToolText"]
    readonly preparation: Omit<FindPrepareOptions, "signal" | "budget">
  },
  budget: { readonly signal: AbortSignal; readonly maxLeaves: number; readonly maxCharacters: number },
) {
  const leaves: { id: string; text: string }[] = []
  let remaining = budget.maxCharacters
  for (const body of chatBodySources(entry, input.localizeUser, input.tool, input.turnError)) {
    if ((body.size ?? 0) > remaining) return { complete: false, leaves }
    const projected = await prepareFindBody(body, { ...input.preparation, budget: remaining, signal: budget.signal })
    if (projected.coverage !== "complete") return { complete: false, leaves }
    for (const shown of projected.leaves) {
      if (leaves.length === budget.maxLeaves || shown.text.length > remaining) return { complete: false, leaves }
      remaining -= shown.text.length
      leaves.push({ id: findBodyKey(entry.info.id, body, shown.key), text: shown.text })
    }
  }
  return { complete: true, leaves, ...(unindexedTools(entry, input.hasUnindexedToolText) ? { partial: true } : {}) }
}

function unindexedTools(message: FindMessageBody, hasUnindexed?: Options["hasUnindexedToolText"]) {
  return hasUnindexed && message.info.role === "assistant" && message.parts.some((part) => part.type === "tool" && hasUnindexed(part))
}
