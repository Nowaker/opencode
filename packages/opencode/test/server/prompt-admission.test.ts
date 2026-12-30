import { expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { tmpdir } from "../fixture/fixture"
import { MessageID, PartID } from "../../src/session/schema"

const REFUSAL = "prompt not sent: ENOSPC writing continuation claim"

// Boot the production routes with a real plugin and private HOME/database.
// The optional binary runs the same proof against the installed artifact.
async function fixture(guardedAnswerID?: MessageID) {
  const tmp = await tmpdir({ git: true })
  const plugin = path.join(tmp.path, "admission.js")
  await Bun.write(plugin, `export default async () => {
    let attempts = 0
    return {
    "chat.message": async (input, output) => {
      if (input.messageID && input.messageID === ${JSON.stringify(guardedAnswerID)}) {
        output.parts.push({ id: ${JSON.stringify(PartID.ascending())}, sessionID: input.sessionID,
          messageID: input.messageID, type: "text", text: "", ignored: true, synthetic: true, metadata: {
            vibetermInboxReceipt: { version: 1, partIds: output.parts.map(part => part.id) },
            vibetermInboxRouteGuard: {
              version: 1, sessionID: input.sessionID, messageID: input.messageID, expected: { kind: "unpaused" },
            },
          },
        })
      }
      if (output.parts.some(part => part.text === "reject"))
        throw new Error("Admission fixture rejected the selected profile")
      if (output.parts.some(part => part.text === "refuse"))
        throw Object.assign(new Error(${JSON.stringify(REFUSAL)}), { promptRefusal: true })
      if (output.parts.some(part => part.text === "reject-once") && attempts++ === 0) {
        await Bun.write(${JSON.stringify(path.join(tmp.path, "ready"))}, "")
        while (!(await Bun.file(${JSON.stringify(path.join(tmp.path, "release"))}).exists())) await Bun.sleep(10)
        throw new Error("Admission fixture rejected once")
      }
      if (output.parts.some(part => part.text === "hold")) {
        await Bun.write(${JSON.stringify(path.join(tmp.path, "ready"))}, "")
        while (!(await Bun.file(${JSON.stringify(path.join(tmp.path, "release"))}).exists())) await Bun.sleep(10)
      }
    }
    }
  }`)
  await Bun.write(
    path.join(tmp.path, "opencode.json"),
    JSON.stringify({
      model: "test/probe",
      plugin: [pathToFileURL(plugin).href],
      provider: {
        test: {
          npm: "@ai-sdk/openai-compatible",
          options: { baseURL: "http://127.0.0.1:1/v1" },
          models: { probe: { name: "Probe", limit: { context: 16384, output: 1024 } } },
        },
      },
    }),
  )
  const databasePath = path.join(tmp.path, "admission.db")
  const child = Bun.spawn(
    [
      ...(process.env.OPENCODE_PROMPT_PROBE_BINARY
        ? [process.env.OPENCODE_PROMPT_PROBE_BINARY]
        : [process.execPath, "run", "src/boot.ts"]),
      "serve",
      "--hostname",
      "127.0.0.1",
      "--port",
      "0",
    ],
    {
      cwd: path.resolve(import.meta.dir, "../.."),
      env: {
        PATH: process.env.PATH,
        HOME: tmp.path,
        XDG_CONFIG_HOME: path.join(tmp.path, "config"),
        XDG_DATA_HOME: path.join(tmp.path, "data"),
        XDG_CACHE_HOME: path.join(tmp.path, "cache"),
        XDG_STATE_HOME: path.join(tmp.path, "state"),
        OPENCODE_TOOLS_DATA_DIR: path.join(tmp.path, "tools"),
        OPENCODE_PLUGINS_DATA_DIR: path.join(tmp.path, "plugins"),
        OPENCODE_CONFIG: path.join(tmp.path, "opencode.json"),
        OPENCODE_DB: databasePath,
        OPENCODE_DISABLE_PROJECT_CONFIG: "1",
        OPENCODE_DISABLE_DEFAULT_PLUGINS: "1",
        OPENCODE_TEST_HOME: tmp.path,
        OPENCODE_TEST_MANAGED_CONFIG_DIR: path.join(tmp.path, "managed"),
        OPENCODE_DISABLE_MODELS_FETCH: "1",
        npm_config_offline: "true",
        VIBETERM_MACHINE_ID: "admission-fixture",
      },
      stdout: "pipe",
      stderr: "pipe",
    },
  )
  const errors = new Response(child.stderr).text()
  const reader = child.stdout.getReader()
  const output = { text: "" }
  const decoder = new TextDecoder()
  try {
    const baseURL = await (async () => {
      while (true) {
        const next = await reader.read()
        if (next.done) throw new Error(`isolated admission server exited: ${await errors}`)
        output.text += decoder.decode(next.value)
        const match = output.text.match(/opencode server listening on (http:\/\/127\.0\.0\.1:\d+)/)
        if (match?.[1]) return match[1]
      }
    })()
    void (async () => {
      while (!(await reader.read()).done) {}
    })()
    const request = (pathname: string, body?: unknown) =>
      fetch(new URL(pathname, baseURL), {
        method: body === undefined ? "GET" : "POST",
        headers: { "Content-Type": "application/json", "x-opencode-directory": tmp.path },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(45_000),
      }).catch((cause: unknown) => {
        throw new Error(`admission fixture request failed: ${pathname}`, { cause })
      })
    const created = await request("/session", { title: "Admission proof" })
    const session = await created.json()
    if (typeof session.id !== "string") throw new Error("fixture session was not created")
    return {
      sessionID: session.id,
      databasePath,
      directory: tmp.path,
      request: (suffix: string, body?: unknown) => request(`/session/${session.id}${suffix}`, body),
      health: () => request("/global/health"),
      quiescence: () => request("/global/quiescence"),
      events: async () => {
        const reader = (await request("/event")).body!.pipeThrough(new TextDecoderStream()).getReader()
        const seen: { type: string; properties: Record<string, any> }[] = []
        const buffer = { text: "" }
        const until = async (match: (event: (typeof seen)[number]) => boolean) => {
          while (true) {
            const found = seen.find(match)
            if (found) return found
            const next = await reader.read()
            if (next.done) throw new Error("event stream ended")
            buffer.text += next.value
            const frames = buffer.text.split("\n\n")
            buffer.text = frames.pop() ?? ""
            seen.push(...frames.flatMap((frame) => frame.split("\n").filter((line) => line.startsWith("data: "))
              .map((line) => JSON.parse(line.slice(6)))))
          }
        }
        await until((event) => event.type === "server.connected")
        return { seen, until, close: () => reader.cancel() }
      },
      async [Symbol.asyncDispose]() {
        await Bun.write(path.join(tmp.path, "release"), "")
        child.kill("SIGTERM")
        await child.exited
        await errors
        await tmp[Symbol.asyncDispose]()
      },
    }
  } catch (error) {
    child.kill("SIGTERM")
    await child.exited
    await tmp[Symbol.asyncDispose]()
    throw error
  }
}

test("async prompt rejects a throwing chat.message hook before durable admission", async () => {
  await using server = await fixture()
  const response = await server.request("/prompt_async", {
    messageID: MessageID.ascending(),
    parts: [{ type: "text", text: "reject" }],
    noReply: true,
  })
  expect(response.status).toBe(400)
  expect(await response.json()).toEqual({
    name: "PromptAdmissionError",
    data: { message: "Admission fixture rejected the selected profile", possiblyAccepted: false },
  })
  expect(await (await server.request("/message")).json()).toEqual([])
}, 60_000)

test("a chat.message promptRefusal refuses only that prompt with its own message and no session error", async () => {
  await using server = await fixture()
  const events = await server.events()
  const response = await server.request("/prompt_async", {
    messageID: MessageID.ascending(),
    parts: [{ type: "text", text: "refuse" }],
    noReply: true,
  })
  expect(response.status).toBe(400)
  expect(await response.json()).toEqual({
    name: "PromptAdmissionError",
    data: { message: REFUSAL, possiblyAccepted: false },
  })
  expect(await (await server.request("/message")).json()).toEqual([])
  const deadline = Date.now() + 20_000
  while ((await (await server.quiescence()).json()).active !== 0) {
    if (Date.now() > deadline) throw new Error("refused admission never settled")
    await Bun.sleep(10)
  }

  // The session is not marked: the next prompt is admitted, and the refusal published no session.error before it.
  const messageID = MessageID.ascending()
  const accepted = await server.request("/prompt_async", {
    messageID,
    parts: [{ type: "text", text: "after refusal" }],
    noReply: true,
  })
  expect(accepted.status, await accepted.clone().text()).toBe(204)
  await events.until((event) => event.type === "message.updated" && event.properties.info?.id === messageID)
  await events.close()
  expect(events.seen.filter((event) => event.type === "session.error")).toEqual([])
  expect(await (await server.request("/message")).json()).toMatchObject([
    { info: { id: messageID, role: "user" }, parts: [{ text: "after refusal" }] },
  ])
}, 60_000)

test("the synchronous prompt route returns a promptRefusal as PromptAdmissionError", async () => {
  await using server = await fixture()
  const response = await server.request("/message", {
    messageID: MessageID.ascending(),
    parts: [{ type: "text", text: "refuse" }],
    noReply: true,
  })
  expect(response.status).toBe(400)
  expect(await response.json()).toEqual({
    name: "PromptAdmissionError",
    data: { message: REFUSAL, possiblyAccepted: false },
  })
  expect(await (await server.request("/message")).json()).toEqual([])
}, 60_000)

test("an image that cannot be read is refused with its reason, and nothing is stored", async () => {
  await using server = await fixture()
  const response = await server.request("/message", {
    messageID: MessageID.ascending(),
    parts: [
      { type: "text", text: "look" },
      { type: "file", mime: "image/png", filename: "broken.png", url: "data:image/png;base64,bm90IGFuIGltYWdl" },
    ],
    noReply: true,
  })
  expect(response.status).toBe(400)
  expect(await response.json()).toEqual({
    name: "PromptAdmissionError",
    data: { message: "Image could not be decoded", possiblyAccepted: false },
  })
  expect(await (await server.request("/message")).json()).toEqual([])
}, 60_000)

test("a chat.message hook throwing a plain Error is not a typed refusal on the synchronous route", async () => {
  await using server = await fixture()
  const response = await server.request("/message", {
    messageID: MessageID.ascending(),
    parts: [{ type: "text", text: "reject" }],
    noReply: true,
  })
  expect(response.status).toBe(500)
  expect(await (await server.request("/message")).json()).toEqual([])
}, 60_000)

test("concurrent duplicate rejection never retries the rejected admission in the background", async () => {
  await using server = await fixture()
  const input = {
    messageID: MessageID.ascending(),
    parts: [{ type: "text", text: "reject-once" }],
    noReply: true,
  }
  const first = server.request("/prompt_async", input)
  const deadline = Date.now() + 20_000
  while (!(await Bun.file(path.join(server.directory, "ready")).exists())) {
    if (Date.now() > deadline) throw new Error("admission hook never started")
    await Bun.sleep(10)
  }
  const second = server.request("/prompt_async", input)
  while ((await (await server.quiescence()).json()).active < 4) {
    if (Date.now() > deadline) throw new Error("duplicate admission worker never started")
    await Bun.sleep(10)
  }
  await Bun.write(path.join(server.directory, "release"), "")
  const responses = await Promise.all([first, second])
  expect(responses.map((response) => response.status)).toEqual([400, 400])
  while ((await (await server.quiescence()).json()).active !== 0) {
    if (Date.now() > deadline) throw new Error("admission workers never settled")
    await Bun.sleep(10)
  }
  expect(await (await server.request("/message")).json()).toEqual([])
}, 60_000)

test("async noReply acknowledgement stores the user and all parts", async () => {
  await using server = await fixture()
  const messageID = MessageID.ascending()
  const response = await server.request("/prompt_async", {
    messageID,
    parts: [{ type: "text", text: "first" }, { type: "text", text: "second" }],
    noReply: true,
  })
  expect(response.status).toBe(204)
  expect(await (await server.request("/message")).json()).toMatchObject([
    { info: { id: messageID, role: "user" }, parts: [{ text: "first" }, { text: "second" }] },
  ])
}, 60_000)

for (const [kind, route] of [["manual pause", "/prompt_async"], ["route park", "/prompt_async"], ["manual pause", "/message"]] as const) {
  test(`guarded waking answer refuses a ${kind} without admitting or unpausing, and ${route} says why`, async () => {
    const messageID = MessageID.ascending()
    await using server = await fixture(messageID)
    expect((await server.request("/prompt_async", { parts: [{ type: "text", text: "seed profile" }], noReply: true })).status)
      .toBe(204)
    const before = await (await server.request("/message")).json()
    const pause = {
      at: Date.now(), mode: "soft", state: "paused", source: { kind: "api", client: "fixture" },
      ...(kind === "route park" && {
        error: {
          code: "no_routable_account", message: "parked another route", api_error: {},
          model: { providerID: "test", modelID: "other-route" },
        },
      }),
    }
    using db = new Database(server.databasePath)
    db.run("UPDATE session SET metadata = json_set(coalesce(metadata, '{}'), '$.pause', json(?)) WHERE id = ?", [
      JSON.stringify(pause), server.sessionID,
    ])

    const response = await server.request(route, {
      messageID, parts: [{ type: "text", text: "waking answer" }],
    })

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({
      name: "PromptAdmissionError",
      data: { message: "Session paused before admission", possiblyAccepted: false },
    })
    expect(await (await server.request("/message")).json()).toEqual(before)
    expect((await (await server.request("")).json()).metadata.pause).toEqual(pause)
  }, 60_000)
}

test("an async prompt whose run is refused after it was accepted reports the refusal as a session error", async () => {
  await using server = await fixture()
  using db = new Database(server.databasePath)
  db.run("PRAGMA busy_timeout = 5000")
  // A journal that does not read back: the run refuses the prompt after its admission succeeded.
  db.run("UPDATE session SET metadata = json_set(coalesce(metadata, '{}'), '$.parkedChildResubmissions', json('{}')) WHERE id = ?", [
    server.sessionID,
  ])
  const events = await server.events()
  const response = await server.request("/prompt_async", { parts: [{ type: "text", text: "accepted, then refused" }] })
  expect(response.status).toBe(204)
  const { properties } = await events.until((event) =>
    event.type === "session.error" && event.properties.sessionID === server.sessionID)
  await events.close()
  expect(properties.error).toMatchObject({ name: "UnknownError", data: { message: "Parked child handoff delivery is unconfirmed" } })
}, 60_000)

test("pause and unpause each update the session metadata once", async () => {
  await using server = await fixture()
  using db = new Database(server.databasePath)
  const claim = { sessionID: server.sessionID, token: "fixture-claim" }
  db.run("UPDATE session SET metadata = json_set(coalesce(metadata, '{}'), '$.vibeterm.approvedCallbackClaim', json(?)) WHERE id = ?", [
    JSON.stringify(claim), server.sessionID,
  ])
  db.exec(`
    CREATE TABLE pause_metadata_writes (session_id TEXT NOT NULL);
    CREATE TRIGGER count_pause_metadata_write AFTER UPDATE OF metadata ON session
    BEGIN
      INSERT INTO pause_metadata_writes VALUES (NEW.id);
    END;
  `)
  const count = db.query<{ count: number }, [string]>("SELECT count(*) AS count FROM pause_metadata_writes WHERE session_id = ?")
  const storedClaim = db.query<{ claim: string }, [string]>("SELECT json_extract(metadata, '$.vibeterm.approvedCallbackClaim') AS claim FROM session WHERE id = ?")

  const paused = await server.request("/pause", { reason: "Hold at the boundary" })
  expect(paused.status).toBe(200)
  expect(await paused.json()).toMatchObject({ changed: true, pause: { reason: "Hold at the boundary" } })
  const pauseWrites = count.get(server.sessionID)?.count
  expect(storedClaim.get(server.sessionID)?.claim).toBe(JSON.stringify(claim))

  const unpaused = await server.request("/unpause", {})
  expect(unpaused.status).toBe(200)
  expect(await unpaused.json()).toMatchObject({ changed: true })
  const totalWrites = count.get(server.sessionID)?.count

  expect([pauseWrites, totalWrites]).toEqual([1, 2])
  expect(storedClaim.get(server.sessionID)?.claim).toBe(JSON.stringify(claim))
}, 60_000)

test("owner health advertises the atomic unpaused admission capability", async () => {
  await using server = await fixture()
  const response = await server.health()
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({ healthy: true, "inbox.admission.unpaused-guard.v1": true })
}, 60_000)

test("owner health says that a switched turn can go on after its own tool calls", async () => {
  await using server = await fixture()
  expect(await (await server.health()).json()).toMatchObject({ "session.auto-switch.continues-after-tool-call.v1": true })
}, 60_000)

test("owner health advertises timed pause storage and the pause route keeps the first deadline", async () => {
  await using server = await fixture()
  expect(await (await server.health()).json()).toMatchObject({ "session.pause.until.v1": true })
  const until = Date.now() + 60_000
  const paused = await server.request("/pause", { until })
  expect(paused.status).toBe(200)
  expect(await paused.json()).toMatchObject({ changed: true, pause: { until } })
  const repeated = await server.request("/pause", { until: until + 60_000 })
  expect(repeated.status).toBe(200)
  expect(await repeated.json()).toMatchObject({ changed: false, pause: { until } })
  expect(await (await server.request("")).json()).toMatchObject({ metadata: { pause: { until } } })
}, 60_000)

test("owner health advertises only the admission-time archived unpause capability", async () => {
  await using server = await fixture()
  const response = await server.health()
  expect(response.status).toBe(200)
  const health = await response.json()
  const key = "session.unpause.archived-guard.v2"
  expect(health).toMatchObject({ healthy: true, [key]: true })
  expect(Object.keys(health).filter((name) => name.startsWith("session.unpause.archived-guard."))).toEqual([key])
}, 60_000)

test("async admission reports a staged transfer as rejected while history is readable", async () => {
  await using server = await fixture()
  const original = await server.request("/prompt_async", { parts: [{ type: "text", text: "existing" }], noReply: true })
  expect(original.status).toBe(204)
  const before = await (await server.request("/message")).json()
  using db = new Database(server.databasePath)
  db.run("PRAGMA busy_timeout = 5000")
  db.run("UPDATE session SET metadata = json_set(coalesce(metadata, '{}'), '$.vibeterm.transferPending', json(?)) WHERE id = ?", [
    JSON.stringify({ sessionId: server.sessionID, jobId: "job", machineId: "admission-fixture", sourceMachineId: "source" }),
    server.sessionID,
  ])

  const response = await server.request("/prompt_async", {
    messageID: MessageID.ascending(), parts: [{ type: "text", text: "must not persist" }], noReply: true,
  })

  expect(response.status).toBe(400)
  expect(await response.json()).toMatchObject({ name: "PromptAdmissionError", data: { possiblyAccepted: false } })
  expect(await (await server.request("/message")).json()).toEqual(before)
}, 60_000)

test("session actions return the typed transfer-home conflict without changing history or releasing the pause", async () => {
  await using server = await fixture()
  expect((await server.request("/pause", {})).status).toBe(200)
  using db = new Database(server.databasePath)
  db.run("PRAGMA busy_timeout = 5000")
  db.run("UPDATE session SET metadata = json_set(coalesce(metadata, '{}'), '$.vibeterm.transferHome', json(?)) WHERE id = ?", [
    JSON.stringify({
      sessionId: server.sessionID, jobId: "job", at: 1, machineId: "other-host", machine: "other-host",
      sourceMachineId: "admission-fixture", source: "fixture",
    }),
    server.sessionID,
  ])
  const before = await (await server.request("/message")).json()

  for (const [route, body] of [
    ["/message", { parts: [{ type: "text", text: "must not persist" }], noReply: true }],
    ["/shell", { agent: "build", command: "true" }],
    ["/command", { command: "init", arguments: "" }],
    ["/summarize", { providerID: "test", modelID: "probe" }],
    ["/send-now", {}],
    ["/unpause", { source: { kind: "tui", machine: "admission-fixture" } }],
  ] as const) {
    const response = await server.request(route, body)
    expect(response.status, `${route}: ${await response.clone().text()}`).toBe(409)
    expect(await response.json(), route).toEqual({
      code: "execution-home-elsewhere",
      sessionId: server.sessionID,
      machineId: "other-host",
      machine: "other-host",
      hostname: null,
      message: expect.any(String),
    })
  }
  expect(await (await server.request("/message")).json()).toEqual(before)
  expect((await (await server.request("")).json()).metadata.pause).toMatchObject({ state: "paused" })
}, 60_000)

test("async prompt cannot acknowledge while its admission hook is held", async () => {
  await using server = await fixture()
  const received = { response: false }
  const pending = server.request("/prompt_async", {
    parts: [{ type: "text", text: "hold" }], noReply: true,
  }).then((response) => {
    received.response = true
    return response
  })
  const deadline = Date.now() + 20_000
  while (!(await Bun.file(path.join(server.directory, "ready")).exists())) {
    if (Date.now() > deadline) throw new Error("admission hook never started")
    await Bun.sleep(10)
  }
  try {
    expect(await (await server.request("/message")).json()).toEqual([])
    expect(received.response).toBe(false)
  } finally {
    await Bun.write(path.join(server.directory, "release"), "")
    expect((await pending).status).toBe(204)
  }
}, 60_000)

test("a failed second part rolls back async admission and the same prompt can be retried", async () => {
  await using server = await fixture()
  const messageID = MessageID.ascending()
  const input = {
    messageID,
    parts: [{ type: "text", text: "first" }, { type: "text", text: "reject this part" }],
    noReply: true,
  }
  using db = new Database(server.databasePath)
  db.run(`CREATE TRIGGER reject_prompt_part BEFORE INSERT ON part
    WHEN json_extract(NEW.data, '$.text') = 'reject this part'
    BEGIN SELECT RAISE(ABORT, 'prompt part rejected'); END`)
  const response = await server.request("/prompt_async", input)
  expect(response.status, await response.clone().text()).toBe(400)
  expect(await response.json()).toMatchObject({ name: "PromptAdmissionError", data: { possiblyAccepted: false } })
  expect(await (await server.request("/message")).json()).toEqual([])

  db.run("DROP TRIGGER reject_prompt_part")
  const retried = await server.request("/prompt_async", input)
  expect(retried.status, await retried.text()).toBe(204)
  expect(await (await server.request("/message")).json()).toMatchObject([
    { info: { id: messageID, role: "user" }, parts: [{ text: "first" }, { text: "reject this part" }] },
  ])
}, 120_000)
