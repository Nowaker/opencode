import { expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { tmpdir } from "../fixture/fixture"
import { createOpencodeClient } from "../../../sdk/js/src/v2/client"
import { MessageID } from "../../src/session/schema"

/*
 * The live case on m4max (2026-12-02): a paused session's background subagents waited for its unpause and held the
 * engine busy, so no restart could replace it. Their waiting now counts as parked, the engine can be sealed and
 * replaced, and the replacement resumes them on unpause and reports to the parent once.
 */

type Body = { readonly messages?: readonly { readonly role: string; readonly content?: unknown }[]; readonly tools?: unknown }

function fakeProvider(marker: string) {
  const hits: string[] = []
  const chunk = (delta: Record<string, unknown>, finish: string | null) =>
    `data: ${JSON.stringify({ id: "fixture", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
  const text = (value: string) =>
    chunk({ role: "assistant", content: value }, null) + chunk({}, "stop") + "data: [DONE]\n\n"
  const tool = (name: string, input: unknown) =>
    chunk(
      {
        role: "assistant",
        tool_calls: [{ index: 0, id: `call_${name}_${hits.length}`, type: "function", function: { name, arguments: JSON.stringify(input) } }],
      },
      null,
    ) +
    chunk({}, "tool_calls") +
    "data: [DONE]\n\n"
  const answer = (body: Body) => {
    const messages = body.messages ?? []
    const all = JSON.stringify(messages)
    const first = JSON.stringify(messages.find((msg) => msg.role === "user") ?? "")
    const toolResults = messages.some((msg) => msg.role === "tool")
    if (!body.tools) return ["helper", text("Fixture title")] as const
    if (first.includes("CHILDPROMPT")) {
      if (!toolResults)
        return ["child-tool", tool("bash", {
          command: `while [ ! -f '${marker}' ]; do sleep 0.05; done; echo child-tool-done`,
          description: "wait for the marker",
        })] as const
      return ["child-done", text("child done: roster fixed")] as const
    }
    if (first.includes("DELEGATE")) {
      if (all.includes("Background task completed")) return ["parent-ack", text("parent ack")] as const
      if (!toolResults)
        return ["parent-task", tool("task", {
          description: "child work",
          prompt: "CHILDPROMPT",
          subagent_type: "general",
          background: true,
        })] as const
      return ["parent-waiting", text("parent waiting")] as const
    }
    if (first.includes("Set up the parent turn") && all.includes("durable new answer"))
      return ["recovery-ack", text("recovered")] as const
    if (first.includes("RECOVERY_NEW")) return ["recovery-new", text("durable new answer")] as const
    if (first.includes("RECOVERY_OLD")) return ["recovery-old", text("durable old answer")] as const
    return ["other", text("Fixture reply")] as const
  }
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (request.method !== "POST" || new URL(request.url).pathname !== "/v1/chat/completions")
        return new Response(null, { status: 404 })
      const body: Body & { readonly stream?: boolean } = await request.json()
      const [kind, stream] = answer(body)
      hits.push(kind)
      if (!body.stream)
        return Response.json({
          id: "fixture", object: "chat.completion", created: 1,
          choices: [{ index: 0, message: { role: "assistant", content: "Fixture title" }, finish_reason: "stop" }],
        })
      return new Response(stream, { headers: { "content-type": "text/event-stream" } })
    },
  })
  return { baseURL: new URL("/v1", server.url).href, hits, stop: () => server.stop(true) }
}

async function startEngine(home: string, config: string, machine?: string) {
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    // The test preload sets OPENCODE_DB=:memory:; both engines must share the one database file, as on a machine.
    if (
      key.startsWith("OPENCODE_CONFIG") ||
      key === "OPENCODE_TUI_CONFIG" ||
      key === "OPENCODE_SERVER_PASSWORD" ||
      key === "OPENCODE_DB"
    )
      delete env[key]
  }
  const child = Bun.spawn([process.execPath, "run", "src/boot.ts", "serve", "--hostname", "127.0.0.1", "--port", "0"], {
    cwd: path.resolve(import.meta.dir, "../.."),
    env: {
      ...env,
      HOME: home,
      XDG_CONFIG_HOME: path.join(home, "config"),
      XDG_DATA_HOME: path.join(home, "data"),
      XDG_CACHE_HOME: path.join(home, "cache"),
      XDG_STATE_HOME: path.join(home, "state"),
      OPENCODE_TOOLS_DATA_DIR: path.join(home, "tools"),
      OPENCODE_PLUGINS_DATA_DIR: path.join(home, "plugins"),
      OPENCODE_CONFIG: config,
      OPENCODE_DB: path.join(home, "opencode.db"),
      ...(machine && { VIBETERM_MACHINE_ID: machine }),
      OPENCODE_DISABLE_PROJECT_CONFIG: "1",
      OPENCODE_DISABLE_AUTOUPDATE: "1",
      OPENCODE_EXPERIMENTAL_BACKGROUND_SUBAGENTS: "true",
      OPENCODE_TEST_HOME: home,
      OPENCODE_TEST_MANAGED_CONFIG_DIR: path.join(home, "managed"),
    },
    stdout: "pipe",
    stderr: "pipe",
  })
  const errors = new Response(child.stderr).text()
  const reader = child.stdout.getReader()
  const decoder = new TextDecoder()
  let output = ""
  while (true) {
    const next = await reader.read()
    if (next.done) throw new Error(`isolated server exited: ${await errors}`)
    output += decoder.decode(next.value)
    const match = output.match(/opencode server listening on (http:\/\/127\.0\.0\.1:\d+)/)
    if (match?.[1]) {
      reader.releaseLock()
      void child.stdout.pipeTo(new WritableStream())
      return { child, baseURL: match[1], errors }
    }
  }
}

const started = Date.now()
let lastStatusLog = 0
const step = (name: string) => console.error(`[parked-replacement +${Math.round((Date.now() - started) / 1000)}s] ${name}`)

async function until<A>(read: () => Promise<A | undefined>, message: string, timeout = 240_000): Promise<A> {
  step(`waiting: ${message}`)
  const deadline = Date.now() + timeout
  while (true) {
    const value = await read()
    if (value !== undefined) {
      step(`done: ${message}`)
      return value
    }
    if (Date.now() > deadline) throw new Error(message)
    await Bun.sleep(50)
  }
}

/*
 * Retires the engine the way Vibeterm's restart owner does, through the plugin capability: seal it (refused while
 * anything is active), then commit, after which the process may be ended. The HTTP API has no commit.
 */
function retirementPlugin(request: string, result: string) {
  return `export default async (input) => {
    const control = input.ownerQuiescence
    const timer = setInterval(async () => {
      if (!(await Bun.file(${JSON.stringify(request)}).exists()) || (await Bun.file(${JSON.stringify(result)}).exists())) return
      const acquired = control.acquire()
      const committed = acquired.status === "acquired" && control.commit(acquired.lease)
      await Bun.write(${JSON.stringify(result)}, JSON.stringify({ acquisition: acquired.status, committed, status: control.status() }))
    }, 50)
    timer.unref?.()
    return {}
  }`
}

test("a paused background subagent is parked, survives engine replacement, and reports to its parent once", async () => {
  await using tmp = await tmpdir({ git: true })
  const marker = path.join(tmp.path, "release")
  const provider = fakeProvider(marker)
  const config = path.join(tmp.path, "opencode.json")
  const retire = path.join(tmp.path, "retire")
  const retired = path.join(tmp.path, "retired.json")
  const plugin = path.join(tmp.path, "retirement-plugin.js")
  await Bun.write(plugin, retirementPlugin(retire, retired))
  await Bun.write(config, JSON.stringify({
    model: "test/probe",
    plugin: [pathToFileURL(plugin).href],
    permission: { "*": "allow" },
    provider: {
      test: {
        npm: "@ai-sdk/openai-compatible",
        options: { baseURL: provider.baseURL, apiKey: "test" },
        models: { probe: { name: "Probe", tool_call: true, limit: { context: 100000, output: 4096 } } },
      },
    },
  }))
  const engines: Awaited<ReturnType<typeof startEngine>>[] = []
  try {
    const first = await startEngine(tmp.path, config)
    engines.push(first)
    const client = createOpencodeClient({ baseUrl: first.baseURL, directory: tmp.path })
    const parent = (await client.session.create({ title: "Parent" }, { throwOnError: true })).data.id
    await client.session.prompt({ sessionID: parent, parts: [{ type: "text", text: "DELEGATE the work" }] }, { throwOnError: true })
    const childID = await until(async () => {
      const children = await client.session.children({ sessionID: parent }, { throwOnError: true })
      return children.data[0]?.id
    }, "the background subagent never appeared")
    await until(async () => (provider.hits.includes("child-tool") ? true : undefined), "the subagent never started its tool")

    await client.session.pause({ sessionID: parent }, { throwOnError: true })
    await Bun.write(marker, "")
    const parked = await until(async () => {
      const status = (await client.global.quiescence.status({ throwOnError: true })).data
      return status.active === 0 && status.parked > 0 ? status : undefined
    }, "the subagent waiting for the unpause never counted as parked")
    expect(parked.parked).toBeGreaterThan(0)
    const childPause = (await client.session.get({ sessionID: childID }, { throwOnError: true })).data.metadata?.pause
    expect(childPause).toMatchObject({ root: parent, state: "paused", waiter: { pid: first.child.pid } })
    expect(typeof (childPause as { stoppedAt?: unknown }).stoppedAt).toBe("number")
    const childMetadata = (await client.session.get({ sessionID: childID }, { throwOnError: true })).data.metadata
    expect(childMetadata?.backgroundTask).toMatchObject({ parentSessionID: parent, description: "child work" })

    await Bun.write(retire, "")
    const retirement = await until(async () =>
      (await Bun.file(retired).exists()) ? (await Bun.file(retired).json()) as { acquisition: string; committed: boolean; status: { sealed: boolean; parked: number } } : undefined,
      "the engine never answered the retirement")
    expect(retirement).toMatchObject({ acquisition: "acquired", committed: true, status: { sealed: true } })
    expect(retirement.status.parked).toBeGreaterThan(0)
    step(`sealed; replacing engine; calls so far ${provider.hits.join(",")}`)
    first.child.kill("SIGTERM")
    await Promise.race([first.child.exited, Bun.sleep(60_000).then(() => {
      throw new Error("the retired engine did not exit on SIGTERM")
    })])
    expect(provider.hits.filter((hit) => hit === "child-done")).toHaveLength(0)

    const second = await startEngine(tmp.path, config)
    engines.push(second)
    const replaced = createOpencodeClient({ baseUrl: second.baseURL, directory: tmp.path })
    await replaced.session.unpause({ sessionID: parent }, { throwOnError: true })
    const results = async () =>
      (await replaced.session.messages({ sessionID: parent }, { throwOnError: true })).data.flatMap((msg) =>
        msg.parts.filter((part) => part.type === "text" && part.metadata?.backgroundTaskResult !== undefined),
      )
    const delivered = await until(async () => ((await results()).length ? await results() : undefined),
      "the parent never received the resumed subagent's result")
    await until(async () => (provider.hits.includes("parent-ack") ? true : undefined), "the parent never answered the result")
    await until(async () => {
      const status = (await replaced.session.status({}, { throwOnError: true })).data
      const settled = status?.[parent]?.type !== "busy" && status?.[childID]?.type !== "busy"
      if (!settled && Date.now() - lastStatusLog > 20_000) {
        lastStatusLog = Date.now()
        step(`status ${JSON.stringify({ parent: status?.[parent], child: status?.[childID] })}`)
      }
      return settled ? true : undefined
    }, "the sessions never went idle")
    // A second unpause has no pause to clear, so it resumes nothing and cannot deliver again.
    expect((await replaced.session.unpause({ sessionID: parent }, { throwOnError: true })).data).toMatchObject({ changed: false })

    expect(delivered).toHaveLength(1)
    expect(await results()).toHaveLength(1)
    const part = delivered[0]
    expect(part.type === "text" && part.text).toContain("Background task completed: child work")
    expect(part.type === "text" && part.text).toContain("child done: roster fixed")
    expect(provider.hits.filter((hit) => hit === "child-done")).toHaveLength(1)
    expect(provider.hits.filter((hit) => hit === "parent-ack")).toHaveLength(1)
    const childPauseAfter = (await replaced.session.get({ sessionID: childID }, { throwOnError: true })).data.metadata?.pause
    expect(childPauseAfter ?? null).toBeNull()
    console.log(
      `engine replacement: parked=${parked.parked} active=${parked.active}; sealed and replaced; one result delivered; calls=${provider.hits.join(",")}`,
    )
  } catch (error) {
    step(`failed; calls ${provider.hits.join(",")}`)
    for (const engine of engines) {
      if (engine.child.exitCode === null) engine.child.kill("SIGTERM")
      console.error((await engine.errors).slice(-4000))
    }
    throw error
  } finally {
    await Bun.write(marker, "")
    for (const engine of engines) {
      if (engine.child.exitCode === null) engine.child.kill("SIGTERM")
      await engine.child.exited
    }
    provider.stop()
  }
}, 900_000)

test("distinct prompt IDs admit the same native background result only once", async () => {
  await using tmp = await tmpdir({ git: true })
  const provider = fakeProvider(path.join(tmp.path, "unused-release"))
  try {
    const config = path.join(tmp.path, "opencode.json")
    await Bun.write(config, JSON.stringify({
      model: "test/probe",
      provider: { test: {
        npm: "@ai-sdk/openai-compatible",
        options: { baseURL: provider.baseURL, apiKey: "test" },
        models: { probe: { name: "Probe", tool_call: true, limit: { context: 100000, output: 4096 } } },
      } },
    }))
    const engine = await startEngine(tmp.path, config)
    try {
      const client = createOpencodeClient({ baseUrl: engine.baseURL, directory: tmp.path })
      const parent = (await client.session.create({ title: "Parent" }, { throwOnError: true })).data.id
      const child = (await client.session.create({ title: "Child", parentID: parent }, { throwOnError: true })).data.id
      const answer = (await client.session.prompt({
        sessionID: child,
        parts: [{ type: "text", text: "RECOVERY_NEW" }],
      }, { throwOnError: true })).data
      const marker = { sessionID: child, messageID: answer.info.id }
      const report = (messageID: string) => client.session.prompt({
        sessionID: parent,
        messageID,
        noReply: true,
        parts: [{
          type: "text",
          synthetic: true,
          text: "Background task completed: durable new answer",
          metadata: { backgroundTaskResult: marker },
        }],
      }, { throwOnError: true })
      const deliveries = async () =>
        (await client.session.messages({ sessionID: parent }, { throwOnError: true })).data.flatMap((message) =>
          message.parts.flatMap((part) => part.type === "text" && part.metadata?.backgroundTaskResult !== undefined
            ? [{ promptID: message.info.id, marker: part.metadata.backgroundTaskResult }]
            : []),
        )

      const first = MessageID.ascending()
      const retry = MessageID.ascending()
      expect(retry).not.toBe(first)
      await report(first)
      expect(await deliveries()).toEqual([{ promptID: first, marker }])
      await report(retry)
      expect(await deliveries()).toEqual([{ promptID: first, marker }])
    } finally {
      if (engine.child.exitCode === null) engine.child.kill("SIGTERM")
      await engine.child.exited
    }
  } finally {
    provider.stop()
  }
}, 900_000)

for (const destination of [false, true]) {
  test(`unpause recovers a held native result once in ${destination ? "a fresh engine on the destination copy" : "the same engine"}`, async () => {
    await using source = await tmpdir({ git: true })
    await using copy = await tmpdir()
    const provider = fakeProvider(path.join(source.path, "unused-release"))
    const config = path.join(source.path, "opencode.json")
    await Bun.write(config, JSON.stringify({
      model: "test/probe",
      permission: { "*": "allow" },
      provider: { test: {
        npm: "@ai-sdk/openai-compatible",
        options: { baseURL: provider.baseURL, apiKey: "test" },
        models: { probe: { name: "Probe", tool_call: true, limit: { context: 100000, output: 4096 } } },
      } },
    }))
    const engines: Awaited<ReturnType<typeof startEngine>>[] = []
    try {
      const first = await startEngine(source.path, config, "source-fixture")
      engines.push(first)
      const client = createOpencodeClient({ baseUrl: first.baseURL, directory: source.path })
      await exerciseRecovery()

      async function exerciseRecovery() {
        const db = new Database(path.join(source.path, "opencode.db"))
        try {
          db.run("PRAGMA busy_timeout = 5000")
          const create = async (title: string) => (await client.session.create({ title }, { throwOnError: true })).data.id
          const answer = async (sessionID: string, text: string) =>
            (await client.session.prompt({ sessionID, parts: [{ type: "text", text }] }, { throwOnError: true })).data
          const parent = await create("Parent")
          await answer(parent, "Set up the parent turn")
          // Attach finished turns at the storage boundary: no launch callback or parent task tool part can deliver them.
          const attachFinishedChild = (id: string, description: string) => {
            expect(db.run(`UPDATE session SET parent_id = ?, metadata = json_set(coalesce(metadata, '{}'),
              '$.backgroundTask', json(?)) WHERE id = ?`, [parent, JSON.stringify({ parentSessionID: parent, jobID: id, description }), id]).changes).toBe(1)
          }
          const old = await create("Old child")
          const oldAnswer = await answer(old, "RECOVERY_OLD")
          expect(oldAnswer.parts).toContainEqual(expect.objectContaining({ type: "text", text: "durable old answer" }))
          attachFinishedChild(old, "old work")
          await client.session.pause({ sessionID: parent }, { throwOnError: true })
          const paused = (await client.session.get({ sessionID: parent }, { throwOnError: true })).data.metadata?.pause
          expect(paused).toMatchObject({ state: "paused" })
          const hold = { sessionId: parent, root: parent, jobId: "fixture-transfer", machineId: "source-fixture",
            target: "destination", targetMachineId: "destination-fixture" }
          expect(db.run("UPDATE session SET metadata = json_set(metadata, '$.vibeterm.transferSourceHold', json(?)) WHERE id = ?",
            [JSON.stringify(hold), parent]).changes).toBe(1)
          const child = await create("New child")
          const childAnswer = await answer(child, "RECOVERY_NEW")
          expect(childAnswer.parts).toContainEqual(expect.objectContaining({ type: "text", text: "durable new answer" }))

          attachFinishedChild(child, "new work")

          const results = async (engineClient: typeof client) =>
            (await engineClient.session.messages({ sessionID: parent }, { throwOnError: true })).data.flatMap((msg) =>
              msg.parts.filter((part) => part.type === "text" && part.metadata?.backgroundTaskResult !== undefined),
            )
          expect(await results(client)).toHaveLength(0)
          const removeHold = (target: Database) => target.run(
            "UPDATE session SET metadata = json_remove(metadata, '$.vibeterm.transferSourceHold') WHERE id = ?", [parent])
          if (destination) {
            const copiedDB = path.join(copy.path, "opencode.db")
            db.run("VACUUM INTO ?", [copiedDB])
            const target = new Database(copiedDB)
            try {
              expect(removeHold(target).changes).toBe(1)
              for (const id of [parent, old, child]) {
                const home = { sessionId: id, jobId: hold.jobId, machineId: hold.targetMachineId, sourceMachineId: hold.machineId,
                  machine: hold.target, source: "source", at: Date.now(), epoch: 1 }
                expect(target.run("UPDATE session SET metadata = json_set(metadata, '$.vibeterm.transferHome', json(?)) WHERE id = ?",
                  [JSON.stringify(home), id]).changes).toBe(1)
              }
            } finally {
              target.close()
            }
            first.child.kill("SIGTERM")
            await first.child.exited
            engines.push(await startEngine(copy.path, config, hold.targetMachineId))
          } else {
            expect(removeHold(db).changes).toBe(1)
          }
          const active = createOpencodeClient({ baseUrl: (engines.at(-1) ?? first).baseURL, directory: source.path })
          expect((await active.session.unpause({ sessionID: parent }, { throwOnError: true })).data).toMatchObject({ changed: true })
          await until(async () => (await results(active)).length > 0 ? true : undefined,
            "unpause did not deliver the durable child answer", 15_000)
          await until(async () => {
            const status = (await active.session.status({}, { throwOnError: true })).data
            return provider.hits.includes("recovery-ack") && status[parent]?.type !== "busy" ? true : undefined
          }, "the parent did not process the recovered answer and go idle", 15_000)
          expect((await active.session.unpause({ sessionID: parent }, { throwOnError: true })).data).toMatchObject({ changed: false })
          expect(await results(active)).toEqual([expect.objectContaining({
            type: "text",
            text: expect.stringContaining("durable new answer"),
            metadata: expect.objectContaining({ backgroundTaskResult: { sessionID: child, messageID: childAnswer.info.id } }),
          })])
          expect(provider.hits.filter((hit) => hit === "recovery-new")).toHaveLength(1)
          expect(provider.hits.filter((hit) => hit === "recovery-old")).toHaveLength(1)
          expect(provider.hits.filter((hit) => hit === "recovery-ack")).toHaveLength(1)
        } finally {
          db.close()
        }
      }
    } finally {
      for (const engine of engines) {
        if (engine.child.exitCode === null) engine.child.kill("SIGTERM")
        await engine.child.exited
      }
      provider.stop()
    }
  }, 900_000)
}
