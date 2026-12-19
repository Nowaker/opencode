import { expect, test } from "bun:test"
import type { SessionV1 } from "@opencode-ai/core/v1/session"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { RecoveryPointerProjection } from "@/session/recovery-pointer-projection"
import { MessageID, PartID, SessionID } from "@/session/schema"

const sessionID = SessionID.make("ses_pointers")
const model = { providerID: ProviderV2.ID.make("openai"), modelID: ModelV2.ID.make("gpt-6.2-sol") }
const [a, b, c] = ["1", "2", "3"].map((n) => `00000000-0000-0000-0000-00000000000${n}`)
const marker = "\n<!-- OMO_INTERNAL_INITIATOR -->"

// The exact text oh-my-openagent's recoveryPointerText() stores, with its internal initiator marker.
const pointerText = (runID: string, suffix = marker) =>
  `<system-reminder>\n[BACKGROUND TASK RESULTS ABOVE]\nA background task notice above still needs your attention.\n<resume-run-id>${runID}</resume-run-id>\n</system-reminder>${suffix}`

let counter = 0
function text(messageID: MessageID, value: string, key?: string): SessionV1.TextPart {
  return {
    id: PartID.make(`prt_${++counter}`), sessionID, messageID, type: "text", text: value,
    ...(key ? { metadata: { omoParentWake: key.repeat(64) } } : {}),
  }
}

function user(id: string, parts: (messageID: MessageID) => SessionV1.Part[]): SessionV1.WithParts {
  const messageID = MessageID.make(id)
  return { info: { role: "user", id: messageID, sessionID, time: { created: 1 }, agent: "build", model }, parts: parts(messageID) }
}

const ids = (value: string) => [...value.matchAll(/<resume-run-id>(.*?)<\/resume-run-id>/g)].map(([, id]) => id)

test("a burst of adjacent keyed pointers in one row becomes one reminder with each run ID once", () => {
  const burst = user("msg_burst", (id) => [
    text(id, pointerText(b), "b"), text(id, pointerText(b), "c"), text(id, pointerText(c), "d"), text(id, "Fresh task result"),
  ])
  const stored = structuredClone(burst)

  const [projected] = RecoveryPointerProjection.project([burst])

  expect(projected.parts).toHaveLength(2)
  const combined = projected.parts[0]
  if (combined.type !== "text") throw new Error("expected text")
  expect(ids(combined.text)).toEqual([b, c])
  expect(combined.text.match(/\[BACKGROUND TASK RESULTS ABOVE\]/g)).toHaveLength(1)
  expect(combined.text.endsWith(`</system-reminder>${marker}`)).toBe(true)
  expect(projected.parts[1]).toBe(burst.parts[3])
  expect(burst).toEqual(stored)
})

test("a pointer never moves across other input, another row or a different marker", () => {
  const split = user("msg_split", (id) => [text(id, pointerText(b), "b"), text(id, "Human request"), text(id, pointerText(c), "c")])
  const noReply = user("msg_noreply", (id) => [
    text(id, pointerText(a), "a"), text(id, pointerText(b, `${marker}\n<!-- OMO_INTERNAL_NOREPLY -->`), "b"),
  ])
  const nextRow = user("msg_next", (id) => [text(id, pointerText(a), "c")])
  const history = [user("msg_single", (id) => [text(id, pointerText(a), "a")]), split, noReply, nextRow]

  expect(RecoveryPointerProjection.project(history)).toEqual(history)
})

test("pointers without an exact receipt key or exact text are left as written", () => {
  const unkeyed = user("msg_unkeyed", (id) => [text(id, pointerText(a)), text(id, pointerText(a))])
  const shortKey = user("msg_short", (id) => [text(id, pointerText(a), "a"), { ...text(id, pointerText(b)), metadata: { omoParentWake: "abc" } }])
  const edited = user("msg_edited", (id) => [text(id, pointerText(a), "a"), text(id, `${pointerText(b)}\nextra`, "b")])
  const ignored = user("msg_ignored", (id) => [text(id, pointerText(a), "a"), { ...text(id, pointerText(b), "b"), ignored: true }])

  const history = [unkeyed, shortKey, edited, ignored]
  expect(RecoveryPointerProjection.project(history)).toEqual(history)
})
