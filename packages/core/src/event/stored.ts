import { SessionV1 } from "@opencode-ai/schema/session-v1"

/**
 * What the event table keeps of a durable event's data. Subscribers and projectors get the event whole; only the
 * stored copy leaves out what its projected row already holds and a replay does not need.
 */
export function storedData(type: string, data: Record<string, unknown>) {
  return type === SessionV1.Event.Updated.type ? withoutExcludedTodoKeys(data) : data
}

/**
 * Vibeterm keeps the text of every todo a session ever had on the session row, up to hundreds of KB, and each session
 * update repeated it in its event. The marker is deliberately not a list Vibeterm can read: a row built from it alone
 * grants no work, where an empty list could start finished work again. On a replay the row's own list wins
 * (MachineProvenance.mergeMetadata).
 */
function withoutExcludedTodoKeys(data: Record<string, unknown>) {
  const info = record(data.info)
  const metadata = record(info.metadata)
  const vibeterm = record(metadata.vibeterm)
  const continuationAuthority = record(vibeterm.continuationAuthority)
  const keys = continuationAuthority.excludedTodoKeys
  if (!Array.isArray(keys) || keys.length === 0) return data
  const excludedTodoKeys = { omitted: "todo texts, kept on the session row", count: keys.length }
  return {
    ...data,
    info: {
      ...info,
      metadata: {
        ...metadata,
        vibeterm: { ...vibeterm, continuationAuthority: { ...continuationAuthority, excludedTodoKeys } },
      },
    },
  }
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}
