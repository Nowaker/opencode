import { describe, expect, test } from "bun:test"
import { messageAsItRan, PAST_FAST_BEFORE_MS } from "@opencode-ai/core/session/past-fast"
import cases from "./past-fast-cases.json"

interface Case {
  readonly name: string
  readonly message: Readonly<Record<string, unknown>>
  /** The end date to use; without it the real one. Null: none. */
  readonly before?: number | null
  readonly ran?: string
  readonly cost?: number
}

describe("messageAsItRan", () => {
  for (const { name, message, before = PAST_FAST_BEFORE_MS, ran, cost } of cases as readonly Case[])
    test(name, () => {
      const shown = messageAsItRan(message, before)
      if (ran === undefined || cost === undefined) return expect(shown).toBe(message)
      expect(shown).toEqual({ ...message, effectiveModelID: ran, cost: expect.closeTo(cost, 12) })
    })
})
