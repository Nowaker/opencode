import { expect, test } from "bun:test"
import type { Part, SessionStatus } from "@opencode-ai/sdk/v2"
import { createHistoryResidency, settledPart } from "../../src/context/history-residency"

const route = { directory: "/project" }
// Runs every microtask and promise reaction queued so far.
const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

function residency(answers: (() => Promise<Record<string, SessionStatus> | undefined>)[]) {
  const scheduled: (() => void)[] = []
  const cancelled: (() => void)[] = []
  const dropped: string[] = []
  let asked = 0
  const history = createHistoryResidency({
    releasable: () => route,
    confirm: () => answers[asked++]!(),
    drop: (id) => dropped.push(id),
    schedule: (run) => {
      scheduled.push(run)
      return () => cancelled.push(run)
    },
  })
  history.entry("ses_a")
  return { history, scheduled, cancelled, dropped, asked: () => asked }
}

test("a failed status request is asked once more, and its answer releases the history", async () => {
  const state = residency([() => Promise.reject(new Error("timed out")), () => Promise.resolve({})])
  state.history.sweep("ses_a")
  await settle()
  expect(state.dropped).toEqual([])
  expect(state.scheduled).toHaveLength(1)
  state.scheduled[0]()
  await settle()
  expect(state.asked()).toBe(2)
  expect(state.dropped).toEqual(["ses_a"])
})

test("a status request that keeps failing is asked exactly twice and keeps the history", async () => {
  const state = residency([() => Promise.resolve(undefined), () => Promise.reject(new Error("timed out"))])
  state.history.sweep("ses_a")
  await settle()
  state.scheduled[0]()
  await settle()
  expect(state.asked()).toBe(2)
  expect(state.scheduled).toHaveLength(1)
  expect(state.dropped).toEqual([])
})

test("dispose cancels a pending retry, and a retry that runs anyway asks nothing", async () => {
  const state = residency([() => Promise.reject(new Error("timed out")), () => Promise.resolve({})])
  state.history.sweep("ses_a")
  await settle()
  state.history.dispose()
  expect(state.cancelled).toEqual(state.scheduled)
  state.scheduled[0]()
  await settle()
  expect(state.asked()).toBe(1)
  expect(state.dropped).toEqual([])
})

test.each([
  ["text", undefined, true],
  ["text", null, true],
  ["text", { start: 1 }, false],
  ["text", { start: 1, end: null }, false],
  ["text", { start: 1, end: 2 }, true],
  ["reasoning", null, false],
  ["reasoning", { start: 1, end: null }, false],
  ["reasoning", { start: 1, end: 2 }, true],
])("a %s part with time %j is settled: %p", (type, time, settled) => {
  expect(settledPart({ id: "prt_a", sessionID: "ses_a", messageID: "msg_a", type, text: "", time } as unknown as Part)).toBe(settled)
})
