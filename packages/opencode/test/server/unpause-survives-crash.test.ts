import { expect, test } from "bun:test"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { tmpdir } from "../fixture/fixture"
import { startEngine } from "../fixture/serve-engine"

/*
 * An unpause clears the pause, and the run that goes on from it begins a moment later. An engine killed in between left
 * the session unpaused with nobody running it, and another unpause did nothing. Here engines are killed just then: a
 * plugin holds the notice of the unpause, which is written after the pause is lifted and before the run.
 */

type Asked = { readonly engine: string; readonly text: string; readonly answer: (events: string) => void }
type Event = { readonly type: string; readonly properties: Record<string, any> }

function inTime<A>(work: Promise<A>, message: string) {
  const { promise, reject } = Promise.withResolvers<never>()
  const timer = setTimeout(() => reject(new Error(message)), 120_000)
  return Promise.race([work, promise]).finally(() => clearTimeout(timer))
}

const chunk = (delta: Record<string, unknown>, finish: string | null) =>
  `data: ${JSON.stringify({ id: "fixture", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
const says = (text: string) => chunk({ role: "assistant", content: text }, null) + chunk({}, "stop") + "data: [DONE]\n\n"
let calls = 0
const uses = (name: string, input: unknown) =>
  chunk({ role: "assistant", tool_calls: [{ index: 0, id: `call_${++calls}`, type: "function", function: { name, arguments: JSON.stringify(input) } }] }, null) +
  chunk({}, "tool_calls") + "data: [DONE]\n\n"
const works = (text: string) => uses("bash", { command: `echo ${text}`, description: "work" })

// A model whose answers the test gives, each engine asking at an address of its own, and the gate of the plugin.
function outside() {
  const asked: Asked[] = []
  const waiting: ((request: Asked) => void)[] = []
  const gates = new Map<string, (open: () => void) => void>()
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(request) {
      const [, engine, name] = new URL(request.url).pathname.split("/")
      const { promise, resolve } = Promise.withResolvers<string>()
      if (engine === "gate") {
        const arrived = gates.get(name!)
        gates.delete(name!)
        arrived?.(() => resolve(""))
        return new Response(arrived ? await promise : "")
      }
      const body: { readonly tools?: unknown; readonly messages: unknown } = await request.json()
      const headers = { "content-type": "text/event-stream" }
      if (!body.tools) return new Response(says("a title"), { headers })
      const next = { engine: engine!, text: JSON.stringify(body.messages), answer: resolve }
      asked.push(next)
      waiting.shift()?.(next)
      return new Response(await promise, { headers })
    },
  })
  return {
    asked,
    /** The next request. Take it before what brings it about. */
    next: (what: string) => inTime(new Promise<Asked>((resolve) => waiting.push(resolve)), `${what}: the model was never asked`),
    /** An unpause has lifted the pause and waits: before its run, or in it, before the row of a summary. */
    lifted: (at: "unpause" | "summary" = "unpause") =>
      inTime(new Promise<() => void>((resolve) => gates.set(at, resolve)), `nothing came to the ${at}`),
    url: (name: string) => new URL(name, server.url).href,
    stop: () => server.stop(true),
  }
}
type Outside = ReturnType<typeof outside>

async function engine(home: string, name: string, { url }: Outside) {
  const plugin = path.join(home, "gate.plugin.ts")
  await Bun.write(plugin, `export default async () => ({
    "chat.message": async (_, { parts }) => {
      if (parts.some((part) => part.metadata?.pause?.action === "unpause")) await fetch(${JSON.stringify(url("/gate/unpause"))})
    },
    "experimental.session.compacting": async () => { await fetch(${JSON.stringify(url("/gate/summary"))}) },
  })`)
  const config = path.join(home, `${name}.json`)
  await Bun.write(config, JSON.stringify({
    model: "test/probe",
    permission: { "*": "allow" },
    plugin: [pathToFileURL(plugin).href],
    provider: { test: {
      npm: "@ai-sdk/openai-compatible",
      options: { baseURL: url(`/${name}/v1`), apiKey: "test" },
      models: { probe: { name: "Probe", tool_call: true, limit: { context: 100000, output: 4096 } } },
    } },
  }))
  const { child, baseURL, errors } = await startEngine(home, config)
  const headers = { "x-opencode-directory": home, "content-type": "application/json" }
  const call = async (method: string, route: string, body?: unknown) => {
    const response = await fetch(new URL(route, baseURL), { method, headers, ...(body !== undefined && { body: JSON.stringify(body) }) })
    if (!response.ok) throw new Error(`${name} ${method} ${route}: ${response.status} ${await response.text()}`)
    return response.status === 204 ? undefined : await response.json()
  }
  const listeners = new Set<(event: Event) => void>()
  const stream = await fetch(new URL("/event", baseURL), { headers })
  void (async () => {
    const reader = stream.body!.pipeThrough(new TextDecoderStream()).getReader()
    let text = ""
    while (true) {
      const { value, done } = await reader.read()
      if (done) return
      text += value
      const events = text.split("\n\n")
      text = events.pop()!
      for (const event of events) for (const listen of listeners) listen(JSON.parse(event.replace(/^data: /, "")))
    }
  })().catch(() => {})
  return {
    errors,
    call,
    kill: async (signal: "SIGKILL" | "SIGTERM" = "SIGKILL") => {
      child.kill(signal)
      await child.exited
    },
    /** The next event that fits. Take it before what brings it about. */
    event: (what: string, fits: (event: Event) => boolean) =>
      inTime(new Promise<void>((resolve) => {
        const listen = (event: Event) => {
          if (!fits(event)) return
          listeners.delete(listen)
          resolve()
        }
        listeners.add(listen)
      }), `${name} never said: ${what}`),
  }
}
type Engine = Awaited<ReturnType<typeof engine>>

const stopped = (id: string) => (event: Event) =>
  event.type === "session.pause.updated" && event.properties.sessionID === id && event.properties.pause?.stoppedAt !== undefined
const ended = (id: string) => (event: Event) => event.type === "session.idle" && event.properties.sessionID === id

/** Runs `work` with engines on one database, and ends them all after it. */
async function withEngines(work: (input: { readonly llm: Outside; readonly open: (name: string) => Promise<Engine> }) => Promise<void>) {
  await using home = await tmpdir({ git: true })
  const llm = outside()
  const engines: Engine[] = []
  const open = async (name: string) => {
    const opened = await engine(home.path, name, llm)
    engines.push(opened)
    return opened
  }
  try {
    await work({ llm, open })
  } catch (error) {
    for (const { kill, errors } of engines) {
      await kill()
      console.error((await errors).slice(-3000))
    }
    throw error
  } finally {
    for (const { kill } of engines) await kill()
    await llm.stop()
  }
}

const prompt = (at: Engine, id: string, text: string) => at.call("POST", `/session/${id}/prompt_async`, { parts: [{ type: "text", text }] })
const paused = async (at: Engine, id: string) => (await at.call("GET", "/session/status"))[id]?.paused
const times = (text: string, words: string) => text.split(words).length - 1

/** A session whose turn stopped in a pause, with what was to come after it. */
async function pausedSession(llm: Outside, first: Engine, kind: "a held prompt" | "a cut turn") {
  const { id } = await first.call("POST", "/session", { title: "Unpaused" })
  const begun = llm.next("the turn")
  await prompt(first, id, "do the work")
  const { answer } = await begun
  await first.call("POST", `/session/${id}/pause`, { source: { kind: "tui" } })
  if (kind === "a held prompt") await prompt(first, id, "sent meanwhile")
  const stops = first.event("the turn stopped", stopped(id))
  answer(kind === "a held prompt" ? says("done") : works("worked-once"))
  await stops
  return id
}

for (const kind of ["a held prompt", "a cut turn"] as const) {
  test(`${kind} survives an engine that dies between the unpause and its run`, () => withEngines(async ({ llm, open }) => {
    const first = await open("first")
    const id = await pausedSession(llm, first, kind)
    const lifted = llm.lifted()
    void first.call("POST", `/session/${id}/unpause`, {}).catch(() => {})
    await lifted
    // While it lives, the pause is over for its clients.
    expect(await paused(first, id)).toBeUndefined()
    const second = await open("second")
    expect(await paused(second, id)).toBeUndefined()
    await first.kill(kind === "a cut turn" ? "SIGTERM" : "SIGKILL")

    expect(await paused(second, id)).toMatchObject({ stoppedAt: expect.any(Number), source: { kind: "tui" } })
    expect((await second.call("GET", `/session/${id}`)).metadata.pause.lifted).toMatchObject({ pid: expect.any(Number) })
    const goesOn = llm.next("the turn that goes on")
    const over = second.event("the turn is over", ended(id))
    await second.call("POST", `/session/${id}/unpause`, {})
    const { engine, text, answer } = await goesOn
    expect(engine).toBe("second")
    expect(times(text, "sent meanwhile")).toBe(kind === "a held prompt" ? 1 : 0)
    expect(times(text, "worked-once\\n")).toBe(kind === "a cut turn" ? 1 : 0)
    // Its step is stored, so the pause is gone for good.
    expect((await second.call("GET", `/session/${id}`)).metadata.pause).toBeNull()
    answer(says("all done"))
    await over
    expect(llm.asked).toHaveLength(2)
  }), 240_000)
}

// A tab that closes ends its sessions first, which interrupts the run while the engine is still there.
test("an unpause is still owed when its engine closes in order before the run has stored anything", () => withEngines(async ({ llm, open }) => {
  const first = await open("first")
  const id = await pausedSession(llm, first, "a held prompt")
  await first.call("POST", `/session/${id}/summarize`, { providerID: "test", modelID: "probe" })
  const running = llm.lifted("summary")
  await first.call("POST", `/session/${id}/unpause`, {})
  await running
  expect(await paused(first, id)).toBeUndefined()
  await first.call("POST", "/global/dispose")
  const pause = { stoppedAt: expect.any(Number), source: { kind: "tui" } }
  expect(await paused(first, id)).toMatchObject(pause)
  expect((await first.call("GET", `/session/${id}`)).metadata.pause).toMatchObject({ ...pause, lifted: { left: true } })
  await first.kill("SIGTERM")

  const second = await open("second")
  expect(await paused(second, id)).toMatchObject(pause)
  const goesOn = llm.next("the held prompt")
  const over = second.event("the turn is over", ended(id))
  await second.call("POST", `/session/${id}/unpause`, {})
  const { engine, text, answer } = await goesOn
  expect(engine).toBe("second")
  expect(times(text, "sent meanwhile")).toBe(1)
  expect((await second.call("GET", `/session/${id}`)).metadata.pause).toBeNull()
  answer(says("all done"))
  await over
  expect(llm.asked).toHaveLength(2)
}), 240_000)

test("a second unpause before the run has begun starts no other run, in this engine or another one", () => withEngines(async ({ llm, open }) => {
  const first = await open("first")
  const second = await open("second")
  const id = await pausedSession(llm, first, "a held prompt")
  const lifted = llm.lifted()
  const unpaused = first.call("POST", `/session/${id}/unpause`, {})
  const goOn = await lifted
  expect((await first.call("GET", `/session/${id}`)).metadata.pause).not.toBeNull()
  for (const engine of [first, second]) expect(await engine.call("POST", `/session/${id}/unpause`, {})).toMatchObject({ changed: false })
  const goesOn = llm.next("the turn that goes on")
  const over = first.event("the turn is over", ended(id))
  goOn()
  await unpaused
  const { engine, answer } = await goesOn
  expect(engine).toBe("first")
  answer(says("all done"))
  await over
  expect(llm.asked).toHaveLength(2)
}), 240_000)

/** A parent and its background subagent, both stopped by the parent's pause at a tool call of their turns. */
async function pausedFamily(llm: Outside, first: Engine) {
  const { id } = await first.call("POST", "/session", { title: "Parent" })
  const begun = llm.next("the parent's turn")
  await prompt(first, id, "delegate the work")
  const both = [llm.next("the parent or the subagent"), llm.next("the other one")]
  const { answer } = await begun
  answer(uses("task", { description: "child work", prompt: "do your part", subagent_type: "general", background: true }))
  const requests = await Promise.all(both)
  const [child]: { readonly id: string }[] = await first.call("GET", `/session/${id}/children`)
  await first.call("POST", `/session/${id}/pause`, { source: { kind: "tui" } })
  const stops = [id, child!.id].map((session) => first.event(`${session} stopped`, stopped(session)))
  for (const { answer } of requests) answer(works("worked-once"))
  await Promise.all(stops)
  return { id, childID: child!.id }
}

test("a subagent cut in the middle of its turn goes on once, when its engine and the one that unpaused its parent died", () => withEngines(async ({ llm, open }) => {
  const first = await open("first")
  const { id, childID } = await pausedFamily(llm, first)
  await first.kill()
  const second = await open("second")
  const lifted = llm.lifted()
  void second.call("POST", `/session/${id}/unpause`, {}).catch(() => {})
  await lifted
  await second.kill()

  const third = await open("third")
  expect(await paused(third, id)).toMatchObject({ stoppedAt: expect.any(Number) })
  expect(await paused(third, childID)).toMatchObject({ root: id, stoppedAt: expect.any(Number) })
  const before = llm.asked.length
  const goOn = [llm.next("one of them goes on"), llm.next("the other goes on")]
  await third.call("POST", `/session/${id}/unpause`, {})
  for (const { engine, text } of await Promise.all(goOn)) {
    expect(engine).toBe("third")
    expect(times(text, "worked-once\\n")).toBe(1)
  }
  expect(llm.asked).toHaveLength(before + 2)
  for (const session of [id, childID]) expect((await third.call("GET", `/session/${session}`)).metadata.pause).toBeNull()
}), 240_000)

test("a subagent that waits in a living engine keeps its pause stored until its next step is", () => withEngines(async ({ llm, open }) => {
  const first = await open("first")
  const { id, childID } = await pausedFamily(llm, first)
  const seen: string[] = []
  const goesOn = first.event("the subagent's pause is gone", ({ type, properties }) => {
    if (type === "message.part.updated" && properties.part.sessionID === childID && properties.part.state?.status === "running") seen.push("runs its tool")
    if (type !== "session.updated" || properties.info.id !== childID) return false
    const { pause } = properties.info.metadata
    if (pause?.lifted) seen.push("lifted")
    return pause === null
  })
  await first.call("POST", `/session/${id}/unpause`, {})
  await goesOn
  expect([...new Set(seen)]).toEqual(["lifted", "runs its tool"])
}), 240_000)
