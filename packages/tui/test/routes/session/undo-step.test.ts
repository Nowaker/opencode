import { expect, test } from "bun:test"
import type { Message, Part } from "@opencode-ai/sdk/v2"
import { isUndoStep } from "../../../src/routes/session/undo-step"
import { delivered, omoNotice, partsOf } from "../../fixture/user-messages"

const user = (noReply?: boolean): Message => ({
  id: "msg_1",
  sessionID: "ses_test",
  role: "user",
  agent: "build",
  model: { providerID: "test", modelID: "model" },
  time: { created: 1 },
  ...(noReply !== undefined && { noReply }),
})
const step = (parts: Parameters<typeof partsOf>[1], noReply?: boolean) => isUndoStep(user(noReply), partsOf("msg_1", parts))
const own = (part: Record<string, unknown>) => isUndoStep(user(), [{ id: "prt_1", messageID: "msg_1", sessionID: "ses_test", ...part } as Part])

const fromSession = { call: "vibeterm_prompt_session", from_session: "ses_other" }

test.each([
  ["typed text", [{ text: "fix it" }]],
  ["typed text that quotes a notice", [{ text: omoNotice("result").text }]],
  ["typed text beside a notice", [omoNotice("result"), { text: "and this?" }]],
  ["a prompt sent from Portal", [delivered({ call: "vibeterm_api_prompt" }, "fix it")]],
  ["an answered question", [delivered({ call: "vibeterm_async_question" }, "yes")]],
  ["a delivery whose sender is not on the list", [delivered({ call: "something_new" }, "fix it")]],
  ["a prompt from another session", [delivered(fromSession, "fix it")]],
  ["a scheduled prompt", [delivered({ call: "vibeterm_schedule_prompt", reason: "scheduled" }, "check it")]],
  ["a session's first prompt from the one that spawned it", [delivered({ call: "vibeterm_spawn_session" }, "fix it")]],
])("%s is an undo step", (_name, parts) => {
  expect(step(parts)).toBe(true)
  expect(step(parts, false)).toBe(true)
})

test("what a person queued for the next turn is an undo step, although it starts none", () => {
  expect(step([delivered({ call: "vibeterm_api_queue_prompt" }, "and then this")], true)).toBe(true)
})

test.each([
  ["a background task's result", [omoNotice("result")]],
  ["a command's end", [delivered({ call: "vibeterm_bash_exit", status: "completed" }, "ok")]],
  ["the word that another session finished", [delivered({ call: "vibeterm_prompt_session", reason: "finished", job_id: "job_1" }, "done")]],
  ["combined notices", [delivered({ call: "vibeterm_coalesced_notices" }, "two notices")]],
  ["the note about a stopped turn", [delivered({ call: "vibeterm-api", stopped_turn: "msg_0" }, "stopped")]],
  ["OMO's reminder beside its hidden record", [{ text: "", synthetic: true, ignored: true, metadata: { omoParentWake: "1" } }, { text: "results wait" }]],
  ["an automatic continuation", [{ text: "go on", synthetic: true, metadata: { compaction_continue: true } }]],
  ["OMO's own continuation of a background task", [{ text: "go on", metadata: { omoInternal: true } }]],
  ["a text only the reader sees", [{ text: "forked", ignored: true }]],
])("%s is no undo step, whether or not it started a turn", (_name, parts) => {
  expect(step(parts)).toBe(false)
  expect(step(parts, false)).toBe(false)
  expect(step(parts, true)).toBe(false)
})

test("a prompt from another session that started no turn is no undo step", () => {
  const queued = [delivered({ ...fromSession, wake: "never" }, "for later")]
  expect(step(queued, true)).toBe(false)
  // Without the server's mark, as on older rows, the delivery's own record says so.
  expect(step(queued)).toBe(false)
  expect(step([delivered({ ...fromSession, wake: "later" }, "for later")])).toBe(false)
  // One that was given a turn after all did start it.
  expect(step(queued, false)).toBe(true)
})

test("an old note between sessions is a step when it started a turn, not when it was queued", () => {
  const note = (delivery: string) => step([delivered({ call: "vibeterm_notify_session", session_id: "ses_other", delivery }, "look at this")])
  expect(note("delivered, and a turn was started so you would read it now")).toBe(true)
  expect(note("your turn was STOPPED deliberately so you would read this before it acted")).toBe(true)
  expect(note("queued without starting a turn - you read it at the next tool step of a running turn, or on your next turn")).toBe(false)
  expect(note("queued without starting a turn - you are reading it on your next turn")).toBe(false)
})

test("a command a person ran is a step, also when its output is hidden from the model", () => {
  expect(step([{ text: "ran", metadata: { tool_command: true } }], true)).toBe(true)
  expect(step([{ text: "ran", ignored: true, metadata: { tool_command: true } }], true)).toBe(true)
})

test("an AI's answer to a question is a step only when it started a turn", () => {
  const answer = [delivered({ call: "vibeterm_async_question", answered_by: "ai" }, "yes")]
  expect(step(answer, false)).toBe(true)
  expect(step(answer, true)).toBe(false)
})

test("a message counts when any of the deliveries joined in it asked for the turn", () => {
  const queued = delivered({ ...fromSession, wake: "never" }, "for later")
  expect(step([queued, delivered(fromSession, "now")])).toBe(true)
  expect(step([queued, delivered({ call: "vibeterm_bash_exit", status: "completed" }, "ok")])).toBe(false)
})

test("messages without typed text follow what was asked", () => {
  expect(own({ type: "file", mime: "image/png", url: "data:," })).toBe(true)
  expect(own({ type: "subtask", prompt: "look", description: "look", agent: "explore" })).toBe(true)
  expect(own({ type: "text", text: "ran", synthetic: true, metadata: { shell_command: true } })).toBe(true)
  expect(own({ type: "compaction", auto: false })).toBe(true)
  expect(own({ type: "compaction", auto: true })).toBe(false)
  // Its parts have not arrived yet. To pass over it could take back a prompt too many.
  expect(isUndoStep(user(), [])).toBe(true)
})

test("an answer is never an undo step", () => {
  expect(isUndoStep({ ...user(), role: "assistant" } as Message, partsOf("msg_1", [{ text: "done" }]))).toBe(false)
})
