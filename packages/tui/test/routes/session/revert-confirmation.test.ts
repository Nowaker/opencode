import { expect, test } from "bun:test"
import type { Session } from "@opencode-ai/sdk/v2"
import { createStore, reconcile } from "solid-js/store"
import { revertSession, unrevertSession } from "../../../src/routes/session/revert"

const sessionID = "ses_test"
const older = { messageID: "msg_0001" }
const target = { messageID: "msg_0003", snapshot: "snapshot_3" }

function snapshot(revert: Session["revert"], updated: number): Session {
  return {
    id: sessionID,
    slug: "test",
    projectID: "project",
    directory: ".",
    title: "test",
    version: "1",
    time: { created: 0, updated },
    revert,
  }
}

test.each([
  { action: "undo", event: older, callbacks: 0 },
  { action: "redo", event: older, callbacks: 0 },
  { action: "undo", event: target, callbacks: 1 },
  { action: "redo", event: undefined, callbacks: 1 },
  { action: "undo", event: target, callbacks: 0, foreign: true },
  { action: "redo", event: undefined, callbacks: 0, foreign: true },
] as const)("confirms only the current session operation: %j", async ({ action, event, callbacks, ...options }) => {
  const initial = action === "undo" ? undefined : { ...target }
  const expected = action === "undo" ? target : undefined
  const [store, set] = createStore({ session: [snapshot(initial, 1)] })
  const answer = Promise.withResolvers<{ data: Session }>()
  const confirmed: string[] = []
  const deps = {
    sync: { data: store, set },
    sdk: { client: { session: { revert: () => answer.promise, unrevert: () => answer.promise } } },
    toast: { show: () => {} },
  } as unknown as Pick<Parameters<typeof revertSession>[0], "sync" | "sdk" | "toast">
  const input = { ...deps, sessionID, confirmed: () => confirmed.push(sessionID) }
  const pending = action === "undo"
    ? revertSession({ ...input, messageID: target.messageID, files: true })
    : unrevertSession(input)
  expect(store.session[0].revert).toEqual(action === "undo" ? { messageID: target.messageID } : undefined)

  // session.updated reconciles the full session into the Solid store while the HTTP response is held.
  set("session", 0, reconcile(snapshot(event && { ...event }, 3)))
  expect(store.session[0].revert).toEqual(event)
  expect(confirmed).toHaveLength(0)
  answer.resolve({
    data: { ...snapshot(expected && { ...expected }, 2), id: "foreign" in options ? "ses_other" : sessionID },
  })

  expect(await pending).toBe(!("foreign" in options))
  expect(store.session[0].revert).toEqual(event)
  expect(confirmed).toHaveLength(callbacks)
})
