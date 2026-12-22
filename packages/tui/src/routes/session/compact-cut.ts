import type { Message, OpencodeClient, Part } from "@opencode-ai/sdk/v2"

const ANSWER_TIMEOUT_MS = 10_000

/**
 * Rejects unless the server compacts and reverts at a chosen message. One that doesn't ignores the fields that ask for
 * it, and would summarize the whole conversation or revert the whole turn instead.
 */
export async function requireMessageCut(client: OpencodeClient) {
  const late = Promise.withResolvers<never>()
  const request = new AbortController()
  // Raced as well as aborted: a TUI that reaches its server through a worker never passes the signal on.
  const timer = setTimeout(() => {
    late.reject(new Error("The server did not say in time whether it can stop at a chosen message. Nothing was changed"))
    request.abort()
  }, ANSWER_TIMEOUT_MS)
  const health = await Promise.race([client.global.health({ signal: request.signal }), late.promise]).finally(() =>
    clearTimeout(timer),
  )
  if (!health.data) throw new Error("Could not ask the server whether it can stop at a chosen message")
  if (health.data.messageCut !== 1) throw new Error("This server cannot stop at a chosen message. Nothing was changed")
}

/**
 * Which sides of a message the session can be compacted at: `before` summarizes everything older and keeps the message,
 * `after` summarizes it too. Neither is offered for what an earlier compaction already summarized.
 */
export function compactSides(messages: Message[], parts: Record<string, Part[] | undefined>, messageID: string) {
  const failed = new Set(
    messages.flatMap((message) =>
      message.role === "assistant" && message.summary && message.error ? [message.id, message.parentID] : [],
    ),
  )
  const compaction = (message: Message) => (parts[message.id] ?? []).find((part) => part.type === "compaction")
  const summary = messages.findLastIndex(
    (message) => message.role === "assistant" && message.summary && message.finish && !message.error,
  )
  const summarized = messages[summary]
  const request =
    summarized?.role === "assistant" ? messages.find((message) => message.id === summarized.parentID) : undefined
  const kept = request && compaction(request)?.tail_start_id
  const tail = kept ? messages.findIndex((message) => message.id === kept) : -1
  const start = tail === -1 ? summary + 1 : tail
  const active = messages
    .slice(start)
    .filter(
      (message) =>
        !failed.has(message.id) && !compaction(message) && !(message.role === "assistant" && message.summary),
    )
  const index = active.findIndex((message) => message.id === messageID)
  return { before: index > 0, after: index !== -1 }
}
