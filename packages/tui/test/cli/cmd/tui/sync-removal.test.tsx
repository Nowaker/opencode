/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import type { GlobalEvent, Message, Part } from "@opencode-ai/sdk/v2"
import { tmpdir } from "../../../fixture/fixture"
import { json, mount, wait } from "./sync-fixture"

/*
 * 2026-12-15, TUI memory investigation: a long-running TUI kept the parts of removed messages and every per-session
 * map of deleted sessions for the life of the process.
 */

const sessionID = "ses_removal"
const session = {
  id: sessionID,
  slug: "removal",
  projectID: "proj_test",
  title: "removal",
  time: { created: 0, updated: 0 },
  version: "1.15.13",
  directory: "/tmp/opencode/packages/opencode",
}

function user(id: string): Message {
  return { id, sessionID, role: "user", agent: "build", model: { providerID: "test", modelID: "model" }, time: { created: 1000 } }
}

function text(messageID: string, id: string): Part {
  return { id, sessionID, messageID, type: "text", text: "hello" }
}

function global(payload: GlobalEvent["payload"]): GlobalEvent {
  return { directory: "/tmp/other", project: "proj_test", payload } as GlobalEvent
}

function serve(url: URL) {
  if (url.pathname === `/session/${sessionID}`) return json(session)
  if (url.pathname === `/session/${sessionID}/todo`) return json([{ content: "todo", status: "pending", priority: "high" }])
  if (url.pathname === `/session/${sessionID}/diff`) return json([])
  if (url.pathname === `/session/${sessionID}/message`)
    return json([{ info: user("msg_0001"), parts: [text("msg_0001", "prt_0001")] }], { headers: { "x-total-count": "1" } })
  return undefined
}

test("a removed message takes its parts with it", async () => {
  await using tmp = await tmpdir()
  await Bun.write(`${tmp.path}/kv.json`, "{}")
  const { app, emit, sync } = await mount(serve, tmp.path)
  try {
    await sync.session.sync(sessionID)
    expect(sync.data.part["msg_0001"]).toHaveLength(1)
    emit(global({ id: "evt_removed", type: "message.removed", properties: { sessionID, messageID: "msg_0001" } }))
    await wait(() => sync.data.message[sessionID].length === 0)
    expect(sync.data.part["msg_0001"]).toBeUndefined()
  } finally {
    app.renderer.destroy()
  }
})

test("a deleted session leaves nothing behind in the store", async () => {
  await using tmp = await tmpdir()
  await Bun.write(`${tmp.path}/kv.json`, "{}")
  const { app, emit, sync } = await mount(serve, tmp.path)
  try {
    await sync.session.sync(sessionID)
    emit(global({ id: "evt_status", type: "session.status", properties: { sessionID, status: { type: "idle" } } }))
    await wait(() => sync.data.session_status[sessionID] !== undefined)
    expect(sync.data.message[sessionID]).toHaveLength(1)
    expect(sync.data.todo[sessionID]).toHaveLength(1)

    emit(global({ id: "evt_deleted", type: "session.deleted", properties: { sessionID, info: session } }))
    await wait(() => sync.session.get(sessionID) === undefined)
    expect(sync.data.message[sessionID]).toBeUndefined()
    expect(sync.data.part["msg_0001"]).toBeUndefined()
    expect(sync.data.todo[sessionID]).toBeUndefined()
    expect(sync.data.session_diff[sessionID]).toBeUndefined()
    expect(sync.data.session_status[sessionID]).toBeUndefined()
    expect(sync.session.hidden(sessionID)).toBeUndefined()
    expect(sync.session.get(sessionID)).toBeUndefined()
  } finally {
    app.renderer.destroy()
  }
})
