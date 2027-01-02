import { expect, test } from "bun:test"
import type { AssistantMessage, GlobalEvent, Part, Session, SnapshotFileDiff, Todo, UserMessage } from "@opencode-ai/sdk/v2"
import { tmpdir } from "../../../fixture/fixture"
import { directory, json, mount, wait } from "./sync-fixture"
import { requirePromptHistory } from "../../../../src/routes/session/prompt-target"

const optIn = { transcript: { bound_offscreen_history: true, max_messages: 3 } }
type Harness = Awaited<ReturnType<typeof mount>>

test.each([
  { bounded: true, edge: "all" },
  { bounded: false, edge: "all" },
  { bounded: true, edge: "above" },
  { bounded: false, edge: "above" },
] as const)("undo waits for widened history to be reread after reconnect (%j)", async ({ bounded, edge }) => {
  await using tmp = await tmpdir()
  await Bun.write(`${tmp.path}/kv.json`, "{}")
  const sessionID = "ses_widened_undo"
  const rows = [1, 3, 5, 7, 9, 11].map((created) => prompt(sessionID, created))
  const newest = prompt(sessionID, 13)
  const requested = Promise.withResolvers<void>()
  const response = Promise.withResolvers<void>()
  let reconnected = false
  const { app, sync, delivered, emit } = await mount(async (url, request) => {
    if (url.pathname === "/session/status") return scopedStatus(url, request)
    if (url.pathname === `/session/${sessionID}`) return json(fixtureSession(sessionID))
    if (url.pathname === `/session/${sessionID}/todo` || url.pathname === `/session/${sessionID}/diff`) return json([])
    if (url.pathname !== `/session/${sessionID}/message`) return
    if (reconnected && url.searchParams.get("order") !== "asc") {
      requested.resolve()
      await response.promise
    }
    const stored = reconnected ? [...rows, newest] : rows
    const limit = url.searchParams.get("limit")
    const page = limit === null ? stored : url.searchParams.get("order") === "asc"
      ? stored.slice(0, Number(limit)) : stored.slice(-Number(limit))
    return json(page, { headers: { "x-total-count": String(stored.length) } })
  }, tmp.path, { transcript: { ...optIn.transcript, bound_offscreen_history: bounded, keep_first_prompt: false } })
  const leave = sync.session.hold(sessionID)
  const toast = { show() {}, error() {}, currentToast: null }
  try {
    await sync.session.sync(sessionID)
    await sync.session.load(sessionID, edge, 2)
    expect(requirePromptHistory(sync, toast, sessionID)).toBe(true)
    reconnected = true
    await delivered(() => {
      for (const id of ["evt_connected_undo", "evt_reconnected_undo"])
        emit({ directory, project: "proj_test", payload: { id, type: "server.connected", properties: {} } })
      return "evt_reconnected_undo"
    })
    expect(requirePromptHistory(sync, toast, sessionID)).toBe(false)
    await within(requested.promise, "the widened reconnect read")
    expect(sync.data.message[sessionID]).toEqual((edge === "all" ? rows : [...rows.slice(0, 2), ...rows.slice(-3)]).map((row) => row.info))
    response.resolve()
    await sync.session.sync(sessionID)
    expect(requirePromptHistory(sync, toast, sessionID)).toBe(true)
    const updated = edge === "all" ? [...rows, newest] : [...rows.slice(0, 2), ...rows.slice(-2), newest]
    expect(sync.data.message[sessionID]).toEqual(updated.map((row) => row.info))
    expect(sync.session.hidden(sessionID)).toMatchObject(edge === "all"
      ? { head: 0, count: 0, limit: Infinity } : { head: 2, count: 2, limit: 3 })
  } finally {
    response.resolve()
    leave()
    app.renderer.destroy()
  }
})

test.each([true, false])("a late narrow load error cannot replace a successful Load All (bounded: %s)", async (bounded) => {
  await using tmp = await tmpdir()
  await Bun.write(`${tmp.path}/kv.json`, "{}")
  const sessionID = "ses_load_all_error"
  const rows = [1, 3, 5, 7].map((created) => prompt(sessionID, created))
  const requested = Promise.withResolvers<void>()
  const failed = Promise.withResolvers<Response>()
  let refreshing = false
  const { app, sync, delivered, emit } = await mount((url, request) => {
    if (url.pathname === "/session/status") return scopedStatus(url, request)
    if (url.pathname === `/session/${sessionID}`) return json(fixtureSession(sessionID))
    if (url.pathname === `/session/${sessionID}/todo` || url.pathname === `/session/${sessionID}/diff`) return json([])
    if (url.pathname !== `/session/${sessionID}/message`) return
    const headers = { "x-total-count": String(rows.length) }
    if (!url.searchParams.has("limit")) return json(rows, { headers })
    if (!refreshing) return json(rows.slice(-3), { headers })
    requested.resolve()
    return failed.promise
  }, tmp.path, { transcript: { ...optIn.transcript, bound_offscreen_history: bounded, keep_first_prompt: false } })
  const leave = sync.session.hold(sessionID)
  const error = () => json({ data: { message: "Old connection failed" } }, { status: 400 })
  try {
    await sync.session.sync(sessionID)
    refreshing = true
    await delivered(() => {
      for (const id of ["evt_connected_error", "evt_reconnected_error"])
        emit({ directory, project: "proj_test", payload: { id, type: "server.connected", properties: {} } })
      return "evt_reconnected_error"
    })
    const read = sync.session.sync(sessionID)
    await within(requested.promise, "the narrow reconnect read")
    await sync.session.load(sessionID, "all")
    failed.resolve(error())
    await read
    expect(sync.data.history_error[sessionID]).toBeUndefined()
    expect(sync.data.message[sessionID]).toEqual(rows.map((row) => row.info))
  } finally {
    failed.resolve(error())
    leave()
    app.renderer.destroy()
  }
})

function row(sessionID: string, created = 1) {
  const info = {
    id: `msg_${sessionID}_${created}`,
    sessionID,
    role: "assistant",
    agent: "build",
    modelID: "model",
    providerID: "test",
    mode: "build",
    parentID: `msg_prompt_${sessionID}`,
    path: { cwd: directory, root: directory },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created, completed: created + 1 },
  } satisfies AssistantMessage
  const part = {
    id: `prt_${info.id}`,
    sessionID,
    messageID: info.id,
    type: "text",
    text: `Persisted answer ${sessionID}/${created}\nSecond line.`,
    time: { start: created, end: created + 1 },
  } satisfies Part
  return { info, parts: [part] }
}

function stream({ emit }: Harness) {
  let sequence = 0
  const id = () => `evt_residency_${++sequence}`
  const send = (payload: GlobalEvent["payload"] & { id: string }) => {
    emit({ directory, project: "proj_test", payload })
    return payload.id
  }
  return {
    message(info: AssistantMessage) {
      return send({ id: id(), type: "message.updated", properties: { sessionID: info.sessionID, info } })
    },
    part(part: Part) {
      return send({ id: id(), type: "message.part.updated", properties: { sessionID: part.sessionID, time: 2, part } })
    },
    status(sessionID: string, type: "idle" | "busy") {
      return send({ id: id(), type: "session.status", properties: { sessionID, status: { type } } })
    },
    permission(request: ReturnType<typeof permissionRequest>) {
      return send({ id: id(), type: "permission.asked", properties: request })
    },
    question(request: ReturnType<typeof questionRequest>) {
      return send({ id: id(), type: "question.asked", properties: request })
    },
    moved(sessionID: string) {
      return send({
        id: id(),
        type: "session.next.moved",
        properties: { sessionID, timestamp: 2, location: { directory }, subdirectory: "moved" },
      })
    },
    disposed(other: string) {
      return send({ id: id(), type: "server.instance.disposed", properties: { directory: other } })
    },
    removed(sessionID: string, messageID: string) {
      return send({ id: id(), type: "message.removed", properties: { sessionID, messageID } })
    },
    session(info: Session) {
      return send({ id: id(), type: "session.updated", properties: { sessionID: info.id, info } })
    },
    todos(sessionID: string, todos: Todo[]) {
      return send({ id: id(), type: "todo.updated", properties: { sessionID, todos } })
    },
    diff(sessionID: string, diff: SnapshotFileDiff[]) {
      return send({ id: id(), type: "session.diff", properties: { sessionID, diff } })
    },
  }
}

function prompt(sessionID: string, created: number) {
  const info = {
    id: `msg_${sessionID}_${created}`,
    sessionID,
    role: "user",
    agent: "build",
    model: { providerID: "test", modelID: "model" },
    time: { created },
  } satisfies UserMessage
  const part = { id: `prt_${info.id}`, sessionID, messageID: info.id, type: "text", text: "A stored notice" } satisfies Part
  return { info, parts: [part] }
}

// Rejects instead of hanging when the awaited request never comes.
function within<T>(promise: Promise<T>, label: string, timeout = 2000) {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`timed out waiting for ${label}`)), timeout)),
  ])
}

function permissionRequest(sessionID: string) {
  return { id: "per_residency", sessionID, permission: "edit", patterns: [], metadata: {}, always: [] }
}

function questionRequest(sessionID: string) {
  return { id: "que_residency", sessionID, questions: [] }
}

function fixtureSession(id: string) {
  return { id, title: id, directory, time: { created: 0, updated: 0 }, version: "0.0.0-test" }
}

function liveSession(id: string): Session {
  return { ...fixtureSession(id), slug: id, projectID: "proj_test" }
}

function scopedStatus(url: URL, request: Request, active: Record<string, { type: "busy" }> = {}) {
  const scope = url.searchParams.get("directory") ?? request.headers.get("x-opencode-directory")
  return scope === directory && !url.searchParams.has("workspace") && !request.headers.has("x-opencode-workspace")
    ? json(active)
    : json({ message: "Status requested outside the fixture scope" }, { status: 400 })
}

function expectHistory({ sync }: Harness, sessionID: string, rows: { info: AssistantMessage; parts: Part[] }[]) {
  expect(sync.data.message[sessionID]).toEqual(rows.map(({ info }) => info))
  for (const { info, parts } of rows) expect(sync.data.part[info.id]).toEqual(parts)
}

test.each(["enabled", "default", "wrong scope"] as const)("settled durable residency: %s", async (mode) => {
  await using tmp = await tmpdir()
  const sessionID = "ses_cold"
  const initial = row(sessionID)
  const durable = { ...initial, parts: [{ ...initial.parts[0], text: "Exact durable answer\nSecond line, punctuation!" }] }
  let reads = 0
  let confirmations = 0
  const harness = await mount((url, request) => {
    if (url.pathname === "/session/status") {
      confirmations++
      return scopedStatus(url, request)
    }
    if (url.pathname === `/session/${sessionID}`)
      return json({ ...fixtureSession(sessionID), directory: mode === "wrong scope" ? `${directory}/moved` : directory })
    if (url.pathname === `/session/${sessionID}/message`) {
      reads++
      return json([reads === 1 ? initial : durable])
    }
    if (url.pathname === `/session/${sessionID}/todo` || url.pathname === `/session/${sessionID}/diff`) return json([])
  }, tmp.path, mode === "default" ? undefined : optIn)
  const { sync, app } = harness
  const events = stream(harness)
  try {
    const leaveInitial = sync.session.hold(sessionID)
    await sync.session.sync(sessionID)
    expectHistory(harness, sessionID, [initial])
    await harness.delivered(() => events.status(sessionID, "idle"))
    const beforeRelease = confirmations
    leaveInitial()
    if (mode !== "enabled") {
      // Release queues confirmation, so the first poll precedes HTTP and the next observes the immediate response.
      if (mode === "wrong scope") await wait(() => confirmations > beforeRelease)
      expect(reads).toBe(1)
      expectHistory(harness, sessionID, [initial])
      return
    }

    await wait(() => sync.data.message[sessionID] === undefined)
    expect(sync.data.message[sessionID]).toBeUndefined()
    expect(sync.data.part[initial.info.id]).toBeUndefined()
    expect(reads).toBe(1)

    const leave = sync.session.hold(sessionID)
    try {
      await sync.session.sync(sessionID)
      expect(reads).toBe(2)
      expectHistory(harness, sessionID, [durable])
    } finally {
      leave()
    }
  } finally {
    app.renderer.destroy()
  }
})

test("offscreen sweeps keep holds, busy and unfinished history, and pending requests", async () => {
  await using tmp = await tmpdir()
  const held = row("ses_held")
  const busy = row("ses_busy")
  const unfinished = row("ses_unfinished")
  const unresolved = { ...unfinished.info, time: { created: 1 } }
  const openText = { ...unfinished.parts[0], text: "Still streaming", time: { start: 1 } }
  const earlyPart = { ...row("ses_part_before_info").parts[0], text: "Part before its message", time: { start: 1 } }
  const terminalOrphan = row(earlyPart.sessionID, 5).parts[0]
  const askingPermission = row("ses_permission")
  const askingQuestion = row("ses_question")
  const cold = row(earlyPart.sessionID, 3)
  const hydrated = [held, busy, askingPermission, askingQuestion]
  const harness = await mount((url, request) => {
    if (url.pathname === "/session/status") return scopedStatus(url, request, { [busy.info.sessionID]: { type: "busy" } })
    for (const entry of hydrated) {
      const path = `/session/${entry.info.sessionID}`
      if (url.pathname === path) return json(fixtureSession(entry.info.sessionID))
      if (url.pathname === `${path}/message`) return json([entry])
      if (url.pathname === `${path}/todo` || url.pathname === `${path}/diff`) return json([])
    }
  }, tmp.path, optIn)
  const { sync, app } = harness
  const events = stream(harness)
  try {
    const leaveRoute = sync.session.hold(held.info.sessionID)
    const releaseConsumer = sync.session.hold(held.info.sessionID)
    const permission = permissionRequest(askingPermission.info.sessionID)
    const question = questionRequest(askingQuestion.info.sessionID)
    await harness.delivered(() => {
      events.status(busy.info.sessionID, "busy")
      events.permission(permission)
      return events.question(question)
    })
    await Promise.all(hydrated.map(({ info }) => sync.session.sync(info.sessionID)))
    await harness.delivered(() => {
      events.part(openText)
      events.message(unresolved)
      events.part(earlyPart)
      events.part(terminalOrphan)
      return events.status(earlyPart.sessionID, "idle")
    })
    await Promise.resolve()
    expect(sync.data.part[earlyPart.messageID]).toEqual([earlyPart])
    expect(sync.data.part[terminalOrphan.messageID]).toEqual([terminalOrphan])
    expect(sync.data.message[earlyPart.sessionID]).toBeUndefined()
    await harness.delivered(() => {
      events.message(cold.info)
      events.part(cold.parts[0])
      let last = ""
      for (const { info } of [held, unfinished, askingPermission, askingQuestion, cold]) last = events.status(info.sessionID, "idle")
      return last
    })
    leaveRoute()
    await Promise.resolve()
    expectHistory(harness, cold.info.sessionID, [cold])
    for (const entry of [held, busy, askingPermission, askingQuestion]) expectHistory(harness, entry.info.sessionID, [entry])
    expectHistory(harness, unfinished.info.sessionID, [{ info: unresolved, parts: [openText] }])
    expect(sync.data.part[earlyPart.messageID]).toEqual([earlyPart])
    expect(sync.data.part[terminalOrphan.messageID]).toEqual([terminalOrphan])
    expect(sync.data.permission[permission.sessionID]).toEqual([permission])
    expect(sync.data.question[question.sessionID]).toEqual([question])

    releaseConsumer()
    await wait(() => sync.data.message[held.info.sessionID] === undefined)
    expect(sync.data.part[held.info.id]).toBeUndefined()
  } finally {
    app.renderer.destroy()
  }
})

test("revisiting during reread keeps the final route's history and its newer live text", async () => {
  await using tmp = await tmpdir()
  const sessionID = "ses_revisited"
  const stored = row(sessionID)
  const pending = Promise.withResolvers<Response>()
  let reads = 0
  const harness = await mount((url, request) => {
    if (url.pathname === "/session/status") return scopedStatus(url, request)
    if (url.pathname === `/session/${sessionID}`) return json(fixtureSession(sessionID))
    if (url.pathname === `/session/${sessionID}/message`) return ++reads === 1 ? json([stored]) : pending.promise
    if (url.pathname === `/session/${sessionID}/todo` || url.pathname === `/session/${sessionID}/diff`) return json([])
  }, tmp.path, optIn)
  const { sync, app } = harness
  const events = stream(harness)
  try {
    const leaveInitialRoute = sync.session.hold(sessionID)
    await sync.session.sync(sessionID)
    await harness.delivered(() => events.status(sessionID, "idle"))
    expectHistory(harness, sessionID, [stored])
    leaveInitialRoute()
    await wait(() => sync.data.message[sessionID] === undefined)

    const leaveReopenedRoute = sync.session.hold(sessionID)
    const reopen = sync.session.sync(sessionID)
    await wait(() => reads === 2)
    leaveReopenedRoute()
    const leaveOtherRoute = sync.session.hold("ses_other_route")
    await Promise.resolve()
    leaveOtherRoute()
    const leaveFinalRoute = sync.session.hold(sessionID)
    const final = sync.session.sync(sessionID)
    const live = { ...stored.parts[0], text: "Newer than the in-flight response" }
    await harness.delivered(() => events.part(live))
    pending.resolve(json([stored]))
    await Promise.all([reopen, final])
    expect(reads).toBe(2)
    expectHistory(harness, sessionID, [{ ...stored, parts: [live] }])
    leaveFinalRoute()
  } finally {
    pending.resolve(json([stored]))
    app.renderer.destroy()
  }
})

test("explicitly paged history is released once its session is left", async () => {
  await using tmp = await tmpdir()
  const sessionID = "ses_paged"
  const rows = [1, 3, 5, 7].map((created) => row(sessionID, created))
  let reads = 0
  const harness = await mount((url, request) => {
    if (url.pathname === "/session/status") return scopedStatus(url, request)
    if (url.pathname === `/session/${sessionID}`) return json(fixtureSession(sessionID))
    if (url.pathname === `/session/${sessionID}/message`) {
      reads++
      return json(url.searchParams.has("limit") ? rows.slice(-3) : rows, { headers: { "x-total-count": "4" } })
    }
    if (url.pathname === `/session/${sessionID}/todo` || url.pathname === `/session/${sessionID}/diff`) return json([])
  }, tmp.path, { transcript: { ...optIn.transcript, keep_first_prompt: false } })
  const { sync, app } = harness
  const events = stream(harness)
  try {
    const leave = sync.session.hold(sessionID)
    await sync.session.sync(sessionID)
    expectHistory(harness, sessionID, rows.slice(-3))
    await sync.session.load(sessionID, "all")
    expectHistory(harness, sessionID, rows)
    await harness.delivered(() => events.status(sessionID, "idle"))
    leave()
    await wait(() => sync.data.message[sessionID] === undefined)
    for (const { info } of rows) expect(sync.data.part[info.id]).toBeUndefined()

    const leaveReopened = sync.session.hold(sessionID)
    await sync.session.sync(sessionID)
    expect(reads).toBe(3)
    expectHistory(harness, sessionID, rows.slice(-3))
    leaveReopened()
  } finally {
    app.renderer.destroy()
  }
})

test("history that ran live is released once settled: a turn on screen and a subagent never opened", async () => {
  await using tmp = await tmpdir()
  const routeID = "ses_live_route"
  const stored = row(routeID, 1)
  const turn = row(routeID, 3)
  const child = row("ses_live_child", 1)
  let reads = 0
  const harness = await mount((url, request) => {
    if (url.pathname === "/session/status") return scopedStatus(url, request)
    if (url.pathname === `/session/${routeID}`) return json(fixtureSession(routeID))
    if (url.pathname === `/session/${routeID}/message`) {
      reads++
      return json([stored])
    }
    if (url.pathname === `/session/${routeID}/todo` || url.pathname === `/session/${routeID}/diff`) return json([])
  }, tmp.path, optIn)
  const { sync, app } = harness
  const events = stream(harness)
  try {
    const leave = sync.session.hold(routeID)
    await sync.session.sync(routeID)
    // Both turns stream first; the subagent's session is never synced and is unknown to the session list.
    await harness.delivered(() => {
      events.status(routeID, "busy")
      events.status(child.info.sessionID, "busy")
      events.message({ ...turn.info, time: { created: 3 } })
      events.part({ ...turn.parts[0], time: { start: 3 } })
      events.message({ ...child.info, time: { created: 1 } })
      return events.part({ ...child.parts[0], time: { start: 1 } })
    })
    await harness.delivered(() => {
      events.part(turn.parts[0])
      events.message(turn.info)
      events.part(child.parts[0])
      events.message(child.info)
      events.status(routeID, "idle")
      return events.status(child.info.sessionID, "idle")
    })
    await wait(() => sync.data.message[child.info.sessionID] === undefined)
    expect(sync.data.part[child.info.id]).toBeUndefined()
    expectHistory(harness, routeID, [stored, turn])

    leave()
    await wait(() => sync.data.message[routeID] === undefined)
    expect(sync.data.part[turn.info.id]).toBeUndefined()
    expect(sync.session.hydrated(routeID)).toBe(false)
    expect(reads).toBe(1)
  } finally {
    app.renderer.destroy()
  }
})

test("a disposal during the first read reads again instead of leaving the session blank", async () => {
  await using tmp = await tmpdir()
  const sessionID = "ses_reread"
  const stored = row(sessionID)
  const first = Promise.withResolvers<Response>()
  let reads = 0
  const harness = await mount((url, request) => {
    if (url.pathname === "/session/status") return scopedStatus(url, request)
    if (url.pathname === `/session/${sessionID}`) return json(fixtureSession(sessionID))
    if (url.pathname === `/session/${sessionID}/message`) return ++reads === 1 ? first.promise : json([stored])
    if (url.pathname === `/session/${sessionID}/todo` || url.pathname === `/session/${sessionID}/diff`) return json([])
  }, tmp.path, optIn)
  const { sync, app, emit } = harness
  const leave = sync.session.hold(sessionID)
  try {
    const opening = sync.session.sync(sessionID)
    await wait(() => reads === 1)
    // Another directory's instance going away still invalidates every read in flight.
    await harness.delivered(() => {
      const other = `${directory}/other`
      emit({ directory: other, project: "proj_test", payload: { id: "evt_disposed_other", type: "server.instance.disposed", properties: { directory: other } } })
      return "evt_disposed_other"
    })
    first.resolve(json([stored]))
    await opening
    expect(reads).toBe(2)
    expectHistory(harness, sessionID, [stored])
    expect(sync.session.hydrated(sessionID)).toBe(true)
  } finally {
    first.resolve(json([stored]))
    leave()
    app.renderer.destroy()
  }
})

test("a move during the first read reads again instead of leaving the session blank", async () => {
  await using tmp = await tmpdir()
  const sessionID = "ses_moved_read"
  const stored = row(sessionID)
  const first = Promise.withResolvers<Response>()
  const asked = Promise.withResolvers<void>()
  let reads = 0
  const harness = await mount((url, request) => {
    if (url.pathname === "/session/status") return scopedStatus(url, request)
    if (url.pathname === `/session/${sessionID}`) return json(fixtureSession(sessionID))
    if (url.pathname === `/session/${sessionID}/message`) {
      if (++reads > 1) return json([stored])
      asked.resolve()
      return first.promise
    }
    if (url.pathname === `/session/${sessionID}/todo` || url.pathname === `/session/${sessionID}/diff`) return json([])
  }, tmp.path, optIn)
  const { sync, app } = harness
  const events = stream(harness)
  const leave = sync.session.hold(sessionID)
  try {
    const opening = sync.session.sync(sessionID)
    await within(asked.promise, "the first history read")
    await harness.delivered(() => events.moved(sessionID))
    first.resolve(json([stored]))
    await opening
    expect(reads).toBe(2)
    expectHistory(harness, sessionID, [stored])
    expect(sync.session.hydrated(sessionID)).toBe(true)
  } finally {
    first.resolve(json([stored]))
    leave()
    app.renderer.destroy()
  }
})

test("a burst of disposals after loading rereads each held session at most twice and keeps its rows", async () => {
  await using tmp = await tmpdir()
  const sessions = ["ses_burst_a", "ses_burst_b"].map((sessionID) => {
    const reread = Promise.withResolvers<Response>()
    const asked = Promise.withResolvers<void>()
    return { sessionID, stored: row(sessionID), reads: 0, reread, asked }
  })
  const harness = await mount((url, request) => {
    if (url.pathname === "/session/status") return scopedStatus(url, request)
    for (const session of sessions) {
      const path = `/session/${session.sessionID}`
      if (url.pathname === path) return json(fixtureSession(session.sessionID))
      if (url.pathname === `${path}/message`) {
        if (++session.reads !== 2) return json([session.stored])
        session.asked.resolve()
        return session.reread.promise
      }
      if (url.pathname === `${path}/todo` || url.pathname === `${path}/diff`) return json([])
    }
  }, tmp.path, optIn)
  const { sync, app } = harness
  const events = stream(harness)
  const leaves = sessions.map(({ sessionID }) => sync.session.hold(sessionID))
  try {
    await Promise.all(sessions.map(({ sessionID }) => sync.session.sync(sessionID)))
    const rows = sessions.map(({ stored }) => ({
      message: sync.data.message[stored.info.sessionID]![0],
      part: sync.data.part[stored.info.id]![0],
    }))
    // The first disposal starts one reread per held session; the rest of the burst lands while it runs,
    // which leaves that reread stale and costs exactly one more, however long the burst is.
    await harness.delivered(() => events.disposed(`${directory}/other-1`))
    await within(Promise.all(sessions.map(({ asked }) => asked.promise)), "the held sessions' rereads")
    await harness.delivered(() => {
      events.disposed(`${directory}/other-2`)
      events.disposed(`${directory}/other-3`)
      return events.disposed(`${directory}/other-4`)
    })
    for (const session of sessions) session.reread.resolve(json([session.stored]))
    await Promise.all(sessions.map(({ sessionID }) => sync.session.sync(sessionID)))
    sessions.forEach(({ sessionID, stored, reads }, index) => {
      expect(reads).toBe(3)
      expect(sync.session.hydrated(sessionID)).toBe(true)
      expectHistory(harness, sessionID, [stored])
      expect(sync.data.message[sessionID]![0]).toBe(rows[index].message)
      expect(sync.data.part[stored.info.id]![0]).toBe(rows[index].part)
    })
  } finally {
    for (const session of sessions) session.reread.resolve(json([session.stored]))
    for (const leave of leaves) leave()
    app.renderer.destroy()
  }
})

test("a session ending with a stored user message is released once idle", async () => {
  await using tmp = await tmpdir()
  const sessionID = "ses_trailing_prompt"
  const answer = row(sessionID, 1)
  const notice = prompt(sessionID, 3)
  const harness = await mount((url, request) => {
    if (url.pathname === "/session/status") return scopedStatus(url, request)
    if (url.pathname === `/session/${sessionID}`) return json(fixtureSession(sessionID))
    if (url.pathname === `/session/${sessionID}/message`) return json([answer, notice])
    if (url.pathname === `/session/${sessionID}/todo` || url.pathname === `/session/${sessionID}/diff`) return json([])
  }, tmp.path, optIn)
  const { sync, app } = harness
  const events = stream(harness)
  try {
    const leave = sync.session.hold(sessionID)
    await sync.session.sync(sessionID)
    expect(sync.data.message[sessionID]?.map((message) => message.id)).toEqual([answer.info.id, notice.info.id])
    await harness.delivered(() => events.status(sessionID, "idle"))
    leave()
    await wait(() => sync.data.message[sessionID] === undefined)
    expect(sync.data.part[notice.info.id]).toBeUndefined()
  } finally {
    app.renderer.destroy()
  }
})

test("sessions released together on one route share one status request", async () => {
  await using tmp = await tmpdir()
  const rows = [row("ses_shared_a"), row("ses_shared_b")]
  let confirmations = 0
  const harness = await mount((url, request) => {
    if (url.pathname === "/session/status") {
      confirmations++
      return scopedStatus(url, request)
    }
    for (const entry of rows) {
      const path = `/session/${entry.info.sessionID}`
      if (url.pathname === path) return json(fixtureSession(entry.info.sessionID))
      if (url.pathname === `${path}/message`) return json([entry])
      if (url.pathname === `${path}/todo` || url.pathname === `${path}/diff`) return json([])
    }
  }, tmp.path, optIn)
  const { sync, app } = harness
  const events = stream(harness)
  try {
    await wait(() => sync.status === "complete")
    const leaves = rows.map(({ info }) => sync.session.hold(info.sessionID))
    await Promise.all(rows.map(({ info }) => sync.session.sync(info.sessionID)))
    await harness.delivered(() => {
      events.status(rows[0].info.sessionID, "idle")
      return events.status(rows[1].info.sessionID, "idle")
    })
    const before = confirmations
    for (const leave of leaves) leave()
    await wait(() => rows.every(({ info }) => sync.data.message[info.sessionID] === undefined))
    expect(confirmations - before).toBe(1)
  } finally {
    app.renderer.destroy()
  }
})

test("an event during the status check sweeps once more instead of keeping settled history", async () => {
  await using tmp = await tmpdir()
  const sessionID = "ses_swept_again"
  const stored = row(sessionID)
  let released = false
  const check = Promise.withResolvers<Response>()
  const checking = Promise.withResolvers<void>()
  const harness = await mount((url, request) => {
    if (url.pathname === "/session/status") {
      if (!released) return scopedStatus(url, request)
      released = false
      checking.resolve()
      return check.promise
    }
    if (url.pathname === `/session/${sessionID}`) return json(fixtureSession(sessionID))
    if (url.pathname === `/session/${sessionID}/message`) return json([stored])
    if (url.pathname === `/session/${sessionID}/todo` || url.pathname === `/session/${sessionID}/diff`) return json([])
  }, tmp.path, optIn)
  const { sync, app } = harness
  const events = stream(harness)
  try {
    await wait(() => sync.status === "complete")
    const leave = sync.session.hold(sessionID)
    await sync.session.sync(sessionID)
    await harness.delivered(() => events.status(sessionID, "idle"))
    released = true
    leave()
    await within(checking.promise, "the release's status check")
    await harness.delivered(() => events.status(sessionID, "idle"))
    check.resolve(json({}))
    await wait(() => sync.data.message[sessionID] === undefined)
    expect(sync.data.part[stored.info.id]).toBeUndefined()
  } finally {
    check.resolve(json({}))
    app.renderer.destroy()
  }
})

test("a reread keeps the session, todos and changed files that live updates wrote during it", async () => {
  await using tmp = await tmpdir()
  const sessionID = "ses_reread_writes"
  const stored = row(sessionID)
  const reread = Promise.withResolvers<Response>()
  const asked = Promise.withResolvers<void>()
  let reads = 0
  const harness = await mount((url, request) => {
    if (url.pathname === "/session/status") return scopedStatus(url, request)
    if (url.pathname === `/session/${sessionID}`) return json(fixtureSession(sessionID))
    if (url.pathname === `/session/${sessionID}/message`) {
      if (++reads !== 2) return json([stored])
      asked.resolve()
      return reread.promise
    }
    if (url.pathname === `/session/${sessionID}/todo` || url.pathname === `/session/${sessionID}/diff`) return json([])
  }, tmp.path, optIn)
  const { sync, app } = harness
  const events = stream(harness)
  const files = [{ file: "src/a.ts", additions: 2, deletions: 1, status: "modified" as const }]
  const todos = [{ content: "Write the test", status: "in_progress", priority: "high" }]
  const leave = sync.session.hold(sessionID)
  try {
    await sync.session.sync(sessionID)
    await harness.delivered(() => events.diff(sessionID, files))
    await harness.delivered(() => events.disposed(`${directory}/other`))
    await within(asked.promise, "the reread")
    // An undo while the reread runs: the server's older answer must not bring the undone messages back.
    await harness.delivered(() => {
      events.session({ ...liveSession(sessionID), revert: { messageID: stored.info.id } })
      return events.todos(sessionID, todos)
    })
    reread.resolve(json([stored]))
    await sync.session.sync(sessionID)
    expect(reads).toBe(2)
    expect(sync.session.get(sessionID)?.revert?.messageID).toBe(stored.info.id)
    expect(sync.data.todo[sessionID]).toEqual(todos)
    expect(sync.data.session_diff[sessionID]).toEqual(files)
  } finally {
    reread.resolve(json([stored]))
    leave()
    app.renderer.destroy()
  }
})

test("removed and missed messages take their parts along, so the session is still released", async () => {
  await using tmp = await tmpdir()
  const sessionID = "ses_removed_parts"
  const kept = row(sessionID, 1)
  const removed = row(sessionID, 3)
  const missed = row(sessionID, 5)
  const reread = Promise.withResolvers<void>()
  let reads = 0
  const harness = await mount((url, request) => {
    if (url.pathname === "/session/status") return scopedStatus(url, request)
    if (url.pathname === `/session/${sessionID}`) return json(fixtureSession(sessionID))
    if (url.pathname === `/session/${sessionID}/message`) {
      if (++reads === 2) reread.resolve()
      return json(reads === 1 ? [kept, removed] : [kept])
    }
    if (url.pathname === `/session/${sessionID}/todo` || url.pathname === `/session/${sessionID}/diff`) return json([])
  }, tmp.path, optIn)
  const { sync, app } = harness
  const events = stream(harness)
  try {
    const leave = sync.session.hold(sessionID)
    await sync.session.sync(sessionID)
    await harness.delivered(() => events.removed(sessionID, removed.info.id))
    expect(sync.data.part[removed.info.id]).toBeUndefined()
    // A message that arrives live and is deleted while its removal is missed: the reread no longer serves it.
    await harness.delivered(() => {
      events.message(missed.info)
      return events.part(missed.parts[0])
    })
    await harness.delivered(() => events.disposed(`${directory}/other`))
    await within(reread.promise, "the reread")
    await sync.session.sync(sessionID)
    expectHistory(harness, sessionID, [kept])
    expect(sync.data.part[missed.info.id]).toBeUndefined()
    await harness.delivered(() => events.status(sessionID, "idle"))
    leave()
    await wait(() => sync.data.message[sessionID] === undefined)
    expect(sync.data.part[kept.info.id]).toBeUndefined()
  } finally {
    app.renderer.destroy()
  }
})

test("a finished part of a hidden message does not keep the session, and release drops it", async () => {
  await using tmp = await tmpdir()
  const sessionID = "ses_hidden_update"
  const rows = [1, 3, 5, 7].map((created) => row(sessionID, created))
  const harness = await mount((url, request) => {
    if (url.pathname === "/session/status") return scopedStatus(url, request)
    if (url.pathname === `/session/${sessionID}`) return json(fixtureSession(sessionID))
    if (url.pathname === `/session/${sessionID}/message`)
      return json(rows.slice(-3), { headers: { "x-total-count": "4" } })
    if (url.pathname === `/session/${sessionID}/todo` || url.pathname === `/session/${sessionID}/diff`) return json([])
  }, tmp.path, { transcript: { ...optIn.transcript, keep_first_prompt: false } })
  const { sync, app } = harness
  const events = stream(harness)
  try {
    const leave = sync.session.hold(sessionID)
    await sync.session.sync(sessionID)
    expect(sync.session.hidden(sessionID)?.count).toBe(1)
    await harness.delivered(() => events.part({ ...rows[0].parts[0], text: "Edited while hidden" }))
    await harness.delivered(() => events.status(sessionID, "idle"))
    leave()
    await wait(() => sync.data.message[sessionID] === undefined)
    expect(sync.data.part[rows[0].info.id]).toBeUndefined()
  } finally {
    app.renderer.destroy()
  }
})

test("a finished part of a new message whose creation was missed survives a reconnect reread", async () => {
  await using tmp = await tmpdir()
  const sessionID = "ses_missed_creation"
  const rows = [1, 3, 5, 7].map((created) => row(sessionID, created))
  const fresh = row(sessionID, 9)
  const reread = Promise.withResolvers<Response>()
  const asked = Promise.withResolvers<void>()
  let reads = 0
  const page = (list: typeof rows) => json(list.slice(-3), { headers: { "x-total-count": String(list.length) } })
  const harness = await mount((url, request) => {
    if (url.pathname === "/session/status") return scopedStatus(url, request)
    if (url.pathname === `/session/${sessionID}`) return json(fixtureSession(sessionID))
    if (url.pathname === `/session/${sessionID}/message`) {
      if (++reads === 1) return page(rows)
      asked.resolve()
      return reread.promise
    }
    if (url.pathname === `/session/${sessionID}/todo` || url.pathname === `/session/${sessionID}/diff`) return json([])
  }, tmp.path, { transcript: { ...optIn.transcript, keep_first_prompt: false } })
  const { sync, app, emit } = harness
  const events = stream(harness)
  const leave = sync.session.hold(sessionID)
  try {
    await sync.session.sync(sessionID)
    expect(sync.session.hidden(sessionID)?.count).toBe(1)
    await harness.delivered(() => {
      for (const id of ["evt_connect_missed", "evt_reconnect_missed"])
        emit({ directory, project: "proj_test", payload: { id, type: "server.connected", properties: {} } })
      return "evt_reconnect_missed"
    })
    await within(asked.promise, "the reconnect reread")
    // The new message's creation was lost with the old connection; only its finished part arrives.
    await harness.delivered(() => events.part(fresh.parts[0]))
    reread.resolve(page([...rows, fresh]))
    await sync.session.sync(sessionID)
    expectHistory(harness, sessionID, [rows[2], rows[3], fresh])
  } finally {
    reread.resolve(page([...rows, fresh]))
    leave()
    app.renderer.destroy()
  }
})

test("a finished part of a new message is kept after loading a page above", async () => {
  await using tmp = await tmpdir()
  const sessionID = "ses_paged_missed"
  const rows = [1, 3, 5, 7, 9].map((created) => row(sessionID, created))
  const fresh = row(sessionID, 11)
  const harness = await mount((url, request) => {
    if (url.pathname === "/session/status") return scopedStatus(url, request)
    if (url.pathname === `/session/${sessionID}`) return json(fixtureSession(sessionID))
    if (url.pathname === `/session/${sessionID}/message`) {
      const limit = Number(url.searchParams.get("limit"))
      const list = url.searchParams.get("order") === "asc" ? rows.slice(0, limit) : rows.slice(-limit)
      return json(list, { headers: { "x-total-count": String(rows.length) } })
    }
    if (url.pathname === `/session/${sessionID}/todo` || url.pathname === `/session/${sessionID}/diff`) return json([])
  }, tmp.path, { transcript: { ...optIn.transcript, keep_first_prompt: false } })
  const { sync, app } = harness
  const events = stream(harness)
  const leave = sync.session.hold(sessionID)
  try {
    await sync.session.sync(sessionID)
    await sync.session.load(sessionID, "above", 1)
    expect(sync.session.hidden(sessionID)?.count).toBe(1)
    await harness.delivered(() => events.part(fresh.parts[0]))
    expect(sync.data.part[fresh.info.id]).toEqual(fresh.parts)
    await harness.delivered(() => events.message(fresh.info))
    expect(sync.data.message[sessionID]?.at(-1)).toEqual(fresh.info)
  } finally {
    leave()
    app.renderer.destroy()
  }
})

test("a reread that hangs on one held session does not stop rereads of the others", async () => {
  await using tmp = await tmpdir()
  const stuck = { sessionID: "ses_hung", stored: row("ses_hung"), reads: 0, hang: Promise.withResolvers<void>() }
  const moving = { sessionID: "ses_reread_on", stored: row("ses_reread_on"), reads: 0, asked: [1, 2, 3].map(() => Promise.withResolvers<void>()) }
  const harness = await mount(async (url, request) => {
    if (url.pathname === "/session/status") return scopedStatus(url, request)
    for (const session of [stuck, moving]) {
      const path = `/session/${session.sessionID}`
      if (url.pathname === path) return json(fixtureSession(session.sessionID))
      if (url.pathname === `${path}/todo` || url.pathname === `${path}/diff`) return json([])
    }
    if (url.pathname === `/session/${stuck.sessionID}/message`) {
      if (++stuck.reads === 2) await stuck.hang.promise
      return json([stuck.stored])
    }
    if (url.pathname === `/session/${moving.sessionID}/message`) {
      moving.asked[moving.reads++]?.resolve()
      return json([moving.stored])
    }
  }, tmp.path, optIn)
  const { sync, app } = harness
  const events = stream(harness)
  const leaves = [stuck, moving].map(({ sessionID }) => sync.session.hold(sessionID))
  try {
    await Promise.all([stuck, moving].map(({ sessionID }) => sync.session.sync(sessionID)))
    await harness.delivered(() => events.disposed(`${directory}/other-1`))
    await within(moving.asked[1].promise, "the first reread")
    await sync.session.sync(moving.sessionID)
    await harness.delivered(() => events.disposed(`${directory}/other-2`))
    await within(moving.asked[2].promise, "the second reread")
    await sync.session.sync(moving.sessionID)
    expect(sync.session.hydrated(moving.sessionID)).toBe(true)
    expect(sync.session.hydrated(stuck.sessionID)).toBe(false)
    expect(stuck.reads).toBe(2)
    await harness.delivered(() => events.disposed(`${directory}/other-3`))
    expect(stuck.reads).toBe(2)
    const recovered = sync.session.sync(stuck.sessionID)
    stuck.hang.resolve()
    await recovered
    expect(stuck.reads).toBe(3)
    expect(sync.session.hydrated(stuck.sessionID)).toBe(true)
  } finally {
    stuck.hang.resolve()
    for (const leave of leaves) leave()
    app.renderer.destroy()
  }
})

test("a reconnect refresh cannot narrow history after explicit load all finishes", async () => {
  await using tmp = await tmpdir()
  const sessionID = "ses_paged_reconnect"
  const rows = [1, 3, 5, 7].map((created) => row(sessionID, created))
  const narrow = () => json(rows.slice(-3), { headers: { "x-total-count": "4" } })
  const refresh = Promise.withResolvers<Response>()
  let narrowReads = 0
  const harness = await mount((url, request) => {
    if (url.pathname === "/session/status") return scopedStatus(url, request)
    if (url.pathname === `/session/${sessionID}`) return json(fixtureSession(sessionID))
    if (url.pathname === `/session/${sessionID}/message`) {
      if (!url.searchParams.has("limit")) return json(rows, { headers: { "x-total-count": "4" } })
      return ++narrowReads === 1 ? narrow() : refresh.promise
    }
    if (url.pathname === `/session/${sessionID}/todo` || url.pathname === `/session/${sessionID}/diff`) return json([])
  }, tmp.path, { transcript: { ...optIn.transcript, keep_first_prompt: false } })
  const { sync, app, emit, delivered } = harness
  const leave = sync.session.hold(sessionID)
  try {
    await sync.session.sync(sessionID)
    expectHistory(harness, sessionID, rows.slice(-3))
    expect(sync.session.hidden(sessionID)?.count).toBe(1)

    await delivered(() => {
      for (const id of ["evt_connect_paged", "evt_reconnect_paged"])
        emit({ directory, project: "proj_test", payload: { id, type: "server.connected", properties: {} } })
      return "evt_reconnect_paged"
    })
    expect(sync.session.resident(sessionID)).toBe(false)
    const refreshing = sync.session.sync(sessionID)
    await wait(() => narrowReads === 2)
    await sync.session.load(sessionID, "all")
    expectHistory(harness, sessionID, rows)
    expect(sync.session.hidden(sessionID)?.count).toBe(0)

    refresh.resolve(narrow())
    await refreshing
    expectHistory(harness, sessionID, rows)
    expect(sync.session.hidden(sessionID)?.count).toBe(0)
  } finally {
    refresh.resolve(narrow())
    leave()
    app.renderer.destroy()
  }
})
