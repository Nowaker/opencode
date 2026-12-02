import { expect, test } from "bun:test"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { tmpdir } from "../fixture/fixture"
import { createOpencodeClient } from "../../../sdk/js/src/v2/client"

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

async function startEngine(home: string, config: string) {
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
