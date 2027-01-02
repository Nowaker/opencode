import { expect, test } from "bun:test"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { tmpdir } from "../fixture/fixture"
import { startEngine } from "../fixture/serve-engine"

type Asked = { engine: string; text: string; answer: (events: string | Response) => void }
type Event = {
  type: string
  properties: {
    sessionID?: string
    pause?: { stoppedAt?: number }
    part?: { sessionID: string; state?: { status: string } }
    info?: { id: string; metadata?: { pause?: { lifted?: unknown } | null } }
  }
}

const barrierBudget = 120_000
const testBudget = 480_000

function inTime<A>(work: Promise<A>, message: string) {
  const { promise, reject } = Promise.withResolvers<never>()
  const timer = setTimeout(() => reject(new Error(message)), barrierBudget)
  const result = Promise.race([work, promise]).finally(() => clearTimeout(timer))
  void Promise.allSettled([result])
  return result
}

const chunk = (delta: Record<string, unknown>, finish: string | null) =>
  `data: ${JSON.stringify({ id: "fixture", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
const says = (text: string) => chunk({ role: "assistant", content: text }, null) + chunk({}, "stop") + "data: [DONE]\n\n"
const uses = (name: string, input: unknown) =>
  chunk({ role: "assistant", tool_calls: [{ index: 0, id: `call_${crypto.randomUUID()}`, type: "function", function: { name, arguments: JSON.stringify(input) } }] }, null) +
  chunk({}, "tool_calls") + "data: [DONE]\n\n"
const works = () => uses("bash", { command: "echo worked-once", description: "work" })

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
      if (!engine || !name) return new Response(null, { status: 404 })
      const { promise, resolve } = Promise.withResolvers<string | Response>()
      if (engine === "gate") {
        const arrived = gates.get(name)
        gates.delete(name)
        arrived?.(() => resolve(""))
        if (arrived) await promise
        return new Response("")
      }
      const body: { tools?: unknown[]; messages: unknown } = await request.json()
      const headers = { "content-type": "text/event-stream" }
      if (!body.tools?.length) return new Response(says("a title"), { headers })
      const next = { engine, text: JSON.stringify(body.messages), answer: resolve }
      asked.push(next)
      waiting.shift()?.(next)
      const result = await promise
      return result instanceof Response ? result : new Response(result, { headers })
    },
  })
  return {
    asked,
    next: (what: string) => inTime(new Promise<Asked>((resolve) => waiting.push(resolve)), `${what}: the model was never asked`),
    gate: (at: "unpause" | "summary" = "unpause") =>
      inTime(new Promise<() => void>((resolve) => gates.set(at, resolve)), `nothing reached the ${at} gate`),
    url: (name: string) => new URL(name, server.url).href,
    stop: () => server.stop(true),
  }
}
type Outside = ReturnType<typeof outside>

async function engine(home: string, name: string, { url }: Outside) {
  const plugin = path.join(home, `${name}.plugin.ts`)
  // The unpause notice comes after lifting the pause but before admitting the resumed run.
  await Bun.write(plugin, `export default async () => ({
    "chat.message": async (_, { parts }) => {
      if (parts.some((part) => part.metadata?.pause?.action === "unpause")) await fetch(${JSON.stringify(url("/gate/unpause"))})
    },
    "experimental.session.compacting": async () => { await fetch(${JSON.stringify(url("/gate/summary"))}) },
    "experimental.session.step.failed": async (_, output) => {
      output.decision = { kind: "wait", until: Date.now() + 3_600_000, reason: "Fixture provider failure" }
    },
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
    const response = await fetch(new URL(route, baseURL), { method, headers, signal: AbortSignal.timeout(barrierBudget), ...(body !== undefined && { body: JSON.stringify(body) }) })
    if (!response.ok) throw new Error(`${name} ${method} ${route}: ${response.status} ${await response.text()}`)
    return response.status === 204 ? undefined : await response.json()
  }
  const listeners = new Set<(event: Event) => void>()
  const subscription = new AbortController()
  const kill = async (signal: "SIGKILL" | "SIGTERM" = "SIGKILL") => {
    if (child.exitCode === null && child.signalCode === null) child.kill(signal)
    subscription.abort()
    const timer = setTimeout(() => child.kill("SIGKILL"), 5_000)
    try { await child.exited } finally { clearTimeout(timer) }
  }
  try {
    const handshake = setTimeout(() => subscription.abort(new Error(`${name} never opened its event stream`)), barrierBudget)
    const stream = await fetch(new URL("/event", baseURL), { headers, signal: subscription.signal }).finally(() => clearTimeout(handshake))
    if (!stream.ok || !stream.body) throw new Error(`${name} could not subscribe to events: ${stream.status}`)
    const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader()
    const events = (async () => {
      let text = ""
      while (true) {
        const { value, done } = await reader.read()
        if (done) return
        text += value
        const events = text.split("\n\n")
        text = events.pop() ?? ""
        for (const event of events) {
          if (!event.startsWith("data: ")) continue
          const parsed: Event = JSON.parse(event.slice(6))
          for (const listen of listeners) listen(parsed)
        }
      }
    })()
    void Promise.allSettled([events])
  } catch (error) {
    await kill()
    throw error
  }
  return {
    errors, call, kill,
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

async function withEngines(work: (input: { llm: Outside; open: (name: string) => Promise<Engine> }) => Promise<void>) {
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
  } finally {
    await Promise.all(engines.map((engine) => engine.kill()))
    await llm.stop()
  }
}

const prompt = (at: Engine, id: string, text: string) => at.call("POST", `/session/${id}/prompt_async`, { parts: [{ type: "text", text }] })
const paused = async (at: Engine, id: string) => (await at.call("GET", "/session/status"))[id]?.paused
const stored = async (at: Engine, id: string) => (await at.call("GET", `/session/${id}`)).metadata?.pause
const unpause = (at: Engine, id: string) => at.call("POST", `/session/${id}/unpause`, {})
const stopped = (id: string) => (event: Event) =>
  event.type === "session.pause.updated" && event.properties.sessionID === id && event.properties.pause?.stoppedAt !== undefined
const ended = (id: string) => (event: Event) => event.type === "session.idle" && event.properties.sessionID === id
const times = (text: string, words: string) => text.split(words).length - 1
const tuiPause = { stoppedAt: expect.any(Number), source: { kind: "tui" } }

async function pausedSession(llm: Outside, first: Engine, kind: "held prompt" | "cut turn") {
  const { id }: { id: string } = await first.call("POST", "/session", { title: "Unpaused" })
  const begun = llm.next("the turn")
  await prompt(first, id, "do the work")
  const { answer } = await begun
  await first.call("POST", `/session/${id}/pause`, { source: { kind: "tui" } })
  if (kind === "held prompt") await prompt(first, id, "sent meanwhile")
  const stops = first.event("the turn stopped", stopped(id))
  answer(kind === "held prompt" ? says("done") : works())
  await stops
  return id
}

for (const kind of ["held prompt", "cut turn"] as const) {
  test(`${kind} survives an engine that dies between the unpause and its run`, () => withEngines(async ({ llm, open }) => {
    const first = await open("first")
    const id = await pausedSession(llm, first, kind)
    const lifted = llm.gate()
    void Promise.allSettled([unpause(first, id)])
    await lifted
    expect(await paused(first, id)).toBeUndefined()
    const second = await open("second")
    expect(await paused(second, id)).toBeUndefined()
    await first.kill(kind === "cut turn" ? "SIGTERM" : "SIGKILL")

    expect(await paused(second, id)).toMatchObject(tuiPause)
    expect(await stored(second, id)).toMatchObject({ lifted: { pid: expect.any(Number) } })
    const goesOn = llm.next("the turn that goes on")
    await unpause(second, id)
    const request = await goesOn
    expect(request.engine).toBe("second")
    expect(times(request.text, "sent meanwhile")).toBe(kind === "held prompt" ? 1 : 0)
    expect(times(request.text, "worked-once\\n")).toBe(kind === "cut turn" ? 1 : 0)
    expect(await stored(second, id)).toBeNull()
    const over = second.event("the turn is over", ended(id))
    request.answer(says("all done"))
    await over
    expect(llm.asked).toHaveLength(2)
  }), testBudget)
}

test("ordered disposal leaves an unpause owed before compaction writes its summary", () => withEngines(async ({ llm, open }) => {
  const first = await open("first")
  const id = await pausedSession(llm, first, "held prompt")
  await first.call("POST", `/session/${id}/summarize`, { providerID: "test", modelID: "probe" })
  const running = llm.gate("summary")
  await unpause(first, id)
  await running
  expect(await paused(first, id)).toBeUndefined()
  await first.call("POST", "/global/dispose")
  expect(await paused(first, id)).toMatchObject(tuiPause)
  expect(await stored(first, id)).toMatchObject({ ...tuiPause, lifted: { left: true } })
  await first.kill("SIGTERM")
  const second = await open("second")
  expect(await paused(second, id)).toMatchObject(tuiPause)
  const goesOn = llm.next("the held prompt")
  await unpause(second, id)
  const request = await goesOn
  expect(request.engine).toBe("second")
  expect(times(request.text, "sent meanwhile")).toBe(1)
  expect(await stored(second, id)).toBeNull()
  const over = second.event("the turn is over", ended(id))
  request.answer(says("all done"))
  await over
  expect(llm.asked).toHaveLength(2)
}), testBudget)

test("another unpause starts no run while the lifting engine is alive", () => withEngines(async ({ llm, open }) => {
  const first = await open("first")
  const second = await open("second")
  const id = await pausedSession(llm, first, "held prompt")
  const lifted = llm.gate()
  const unpaused = unpause(first, id)
  void Promise.allSettled([unpaused])
  const release = await lifted
  expect(await stored(first, id)).toMatchObject({ lifted: { pid: expect.any(Number) } })
  for (const at of [first, second]) expect(await unpause(at, id)).toMatchObject({ changed: false })
  const goesOn = llm.next("the turn that goes on")
  release()
  await unpaused
  const request = await goesOn
  expect(request.engine).toBe("first")
  const over = first.event("the turn is over", ended(id))
  request.answer(says("all done"))
  await over
  expect(llm.asked).toHaveLength(2)
}), testBudget)

test("Stop from the second engine prevents replay after the lifting engine dies", () => withEngines(async ({ llm, open }) => {
  const first = await open("first")
  const id = await pausedSession(llm, first, "cut turn")
  const lifted = llm.gate()
  void Promise.allSettled([unpause(first, id)])
  await lifted
  const second = await open("second")
  await first.kill()
  expect(await paused(second, id)).toMatchObject(tuiPause)
  expect(await second.call("POST", `/session/${id}/abort?endsTurn=true`)).toBe(true)
  expect(await unpause(second, id)).toMatchObject({ changed: false })
  const next = llm.next("a fresh prompt after Stop")
  await prompt(second, id, "new work after Stop")
  const request = await next
  expect(request.engine).toBe("second")
  expect(request.text).toContain("new work after Stop")
  const over = second.event("the fresh turn is over", ended(id))
  request.answer(says("all done"))
  await over
  expect(llm.asked).toHaveLength(2)
}), testBudget)

test("manual retry of a failed step survives the lifting engine dying", () => withEngines(async ({ llm, open }) => {
  const first = await open("first")
  const { id }: { id: string } = await first.call("POST", "/session", { title: "Failed step" })
  const begun = llm.next("the original step")
  const waiting = first.event("the failed step is waiting", stopped(id))
  await prompt(first, id, "retry this exact input")
  const original = await begun
  original.answer(Response.json({ error: { message: "fixture failure" } }, { status: 400 }))
  await waiting
  const pause = { reason: "Fixture provider failure", error: { code: "step_failed" } }
  expect(await paused(first, id)).toMatchObject(pause)
  const lifted = llm.gate()
  void Promise.allSettled([unpause(first, id)])
  await lifted
  expect(await paused(first, id)).toBeUndefined()
  await first.kill()

  const second = await open("second")
  expect(await paused(second, id)).toMatchObject(pause)
  const retried = llm.next("the retry on the replacement engine")
  await unpause(second, id)
  const retry = await retried
  expect(retry.engine).toBe("second")
  expect(retry.text).toBe(original.text)
  const over = second.event("the retried step is over", ended(id))
  retry.answer(says("all done"))
  await over
  expect(await stored(second, id)).toBeNull()
  expect(llm.asked).toHaveLength(2)
}), testBudget)

test("cross-engine Stop fences an in-flight failed-step retry and keeps its held prompt", () => withEngines(async ({ llm, open }) => {
  const first = await open("first")
  const second = await open("second")
  const { id }: { id: string } = await first.call("POST", "/session", { title: "Stop a lifted wait" })
  const begun = llm.next("the original step")
  const waiting = first.event("the failed step is waiting", stopped(id))
  await prompt(first, id, "input to stop")
  const original = await begun
  original.answer(Response.json({ error: { message: "fixture failure" } }, { status: 400 }))
  await waiting
  await prompt(first, id, "held during the failed step")

  const lifted = llm.gate()
  const unpaused = unpause(first, id)
  void unpaused.catch(() => {})
  const release = await lifted
  expect(await paused(second, id)).toBeUndefined()
  expect(await stored(second, id)).toMatchObject({ lifted: { pid: expect.any(Number) }, error: { code: "step_failed" } })
  expect(await second.call("POST", `/session/${id}/abort?endsTurn=true`)).toBe(true)
  const held = await paused(second, id)
  expect(held?.held).toHaveLength(1)
  expect(held?.error).toBeUndefined()

  const next = llm.next("only the held prompt should reach the provider")
  release()
  await unpaused
  expect(await paused(second, id)).toEqual(held)
  await unpause(second, id)
  const request = await next
  expect(request.engine).toBe("second")
  expect(request.text).not.toBe(original.text)
  expect(times(request.text, "held during the failed step")).toBe(1)
  const over = second.event("the held turn is over", ended(id))
  request.answer(says("all done"))
  await over
  expect(llm.asked).toHaveLength(2)
}), testBudget)

async function pausedFamily(llm: Outside, first: Engine) {
  const { id }: { id: string } = await first.call("POST", "/session", { title: "Parent" })
  const begun = llm.next("the parent's turn")
  await prompt(first, id, "delegate the work")
  const both = [llm.next("parent or subagent"), llm.next("the other turn")]
  const { answer } = await begun
  answer(uses("task", { description: "child work", prompt: "do your part", subagent_type: "general", background: true }))
  const requests = await Promise.all(both)
  const [child]: { id: string }[] = await first.call("GET", `/session/${id}/children`)
  if (!child) throw new Error("the background task did not create a child session")
  await first.call("POST", `/session/${id}/pause`, { source: { kind: "tui" } })
  const stops = [id, child.id].map((session) => first.event(`${session} stopped`, stopped(session)))
  for (const request of requests) request.answer(works())
  await Promise.all(stops)
  return { id, childID: child.id }
}

test("parent and subagent each resume once after both previous engines die", () => withEngines(async ({ llm, open }) => {
  const first = await open("first")
  const { id, childID } = await pausedFamily(llm, first)
  await first.kill()
  const second = await open("second")
  const lifted = llm.gate()
  void Promise.allSettled([unpause(second, id)])
  await lifted
  await second.kill()

  const third = await open("third")
  expect(await paused(third, id)).toMatchObject(tuiPause)
  expect(await paused(third, childID)).toMatchObject({ root: id, stoppedAt: expect.any(Number) })
  const before = llm.asked.length
  const goOn = [llm.next("one turn goes on"), llm.next("the other goes on")]
  await unpause(third, id)
  for (const request of await Promise.all(goOn)) {
    expect(request.engine).toBe("third")
    expect(times(request.text, "worked-once\\n")).toBe(1)
  }
  expect(llm.asked).toHaveLength(before + 2)
  for (const session of [id, childID]) expect(await stored(third, session)).toBeNull()
}), testBudget)

test("the living subagent engine keeps its lifted pause until the next tool step", () => withEngines(async ({ llm, open }) => {
  const first = await open("first")
  const { id, childID } = await pausedFamily(llm, first)
  const seen = new Set<string>()
  const goesOn = first.event("the subagent's pause is gone", ({ type, properties }) => {
    if (type === "message.part.updated" && properties.part?.sessionID === childID && properties.part.state?.status === "running") seen.add("runs its tool")
    if (type !== "session.updated" || properties.info?.id !== childID) return false
    const pause = properties.info.metadata?.pause
    if (pause?.lifted) seen.add("lifted")
    return pause === null
  })
  await unpause(first, id)
  await goesOn
  expect([...seen]).toEqual(["lifted", "runs its tool"])
}), testBudget)
