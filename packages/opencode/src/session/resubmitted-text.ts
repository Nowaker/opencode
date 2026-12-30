import type { TextPart } from "@opencode-ai/core/v1/session"
import { Effect } from "effect"
import { MessageV2 } from "./message-v2"
import type { MessageID, SessionID } from "./schema"

export type ResubmittedText = Readonly<Pick<TextPart, "type" | "text" | "synthetic" | "ignored">>

export class UnsupportedResubmissionSource extends Error {
  override readonly name = "UnsupportedResubmissionSource"

  constructor(readonly messageID: MessageID) {
    super(`Message ${messageID} is not an original user message with supported text`)
  }
}

export const resolveResubmittedText = Effect.fn("resolveResubmittedText")(function* (input: {
  sessionID: SessionID
  messageID: MessageID
}) {
  const { info, parts } = yield* MessageV2.get(input)
  const unsupported = () => Effect.fail(new UnsupportedResubmissionSource(input.messageID))
  if (info.role !== "user" || info.resubmittedFrom !== undefined) return yield* unsupported()

  const texts: ResubmittedText[] = []
  for (const part of parts) {
    if (part.type !== "text" || part.sessionID !== input.sessionID || typeof part.text !== "string") {
      return yield* unsupported()
    }
    const { type, text, synthetic, ignored } = part
    // Old metadata is not input to the new turn, even when it binds this exact text.
    texts.push({ type, text, synthetic, ignored })
  }
  if (!texts.some((part) => !part.ignored && part.text !== "")) return yield* unsupported()
  const result: readonly ResubmittedText[] = texts
  return result
})
