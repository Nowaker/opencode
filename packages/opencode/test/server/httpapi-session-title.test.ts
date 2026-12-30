import { afterEach, expect, test } from "bun:test"
import { Server } from "../../src/server/server"
import { resetDatabase } from "../fixture/db"
import { disposeAllInstances, tmpdir } from "../fixture/fixture"
import { testProviderConfig } from "../lib/test-provider"

afterEach(async () => {
  await disposeAllInstances()
  await resetDatabase()
})

const chunk = (delta: Record<string, string>, finish: string | null) =>
  `data: ${JSON.stringify({ id: "fixture", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
const answer = (text: string) =>
  new Response(chunk({ role: "assistant", content: text }, null) + chunk({}, "stop") + "data: [DONE]\n\n", {
    headers: { "content-type": "text/event-stream" },
  })

type Hit = { model: string; prompt: string; signal: AbortSignal }

async function rig(reply: (hit: Hit) => Response | Promise<Response>, extra: Record<string, unknown> = {}) {
  const hits: Hit[] = []
  const provider = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const body: { model: string; messages: unknown } = await request.json()
      const hit = { model: body.model, prompt: JSON.stringify(body.messages), signal: request.signal }
      hits.push(hit)
      return reply(hit)
    },
  })
  const base = testProviderConfig(new URL("/v1", provider.url).href)
  const model = base.provider.test.models["test-model"]
  const tmp = await tmpdir({
    config: {
      ...base,
      model: "test/test-model",
      provider: {
        test: {
          ...base.provider.test,
          models: Object.fromEntries(["test-model", "small", "picked"].map((id) => [id, { ...model, id, name: id }])),
        },
      },
      ...extra,
    },
  })
  const listener = await Server.listen({ hostname: "127.0.0.1", port: 0 })
  const call = (path: string, init: RequestInit & { json?: unknown } = {}) =>
    fetch(new URL(path, listener.url), {
      ...init,
      ...(init.json !== undefined && { method: "POST", body: JSON.stringify(init.json) }),
      headers: { "content-type": "application/json", "x-opencode-directory": tmp.path },
    })
  return {
    hits,
    call,
    async [Symbol.asyncDispose]() {
      await listener.stop(true)
      await provider.stop(true)
      await tmp[Symbol.asyncDispose]()
    },
  }
}

const read = async (response: Response) => ({ status: response.status, body: await response.json() })
const model = (modelID: string) => ({ providerID: "test", modelID })

test("names the model that writes titles: the title agent's, else small_model, else the prompt's", async () => {
  await using agent = await rig(() => answer("x"), {
    small_model: "test/small",
    agent: { title: { model: "test/picked" } },
  })
  expect(await read(await agent.call("/session-title/model"))).toEqual({
    status: 200,
    body: { model: model("picked") },
  })
  await using small = await rig(() => answer("x"), { small_model: "test/small" })
  expect(await read(await small.call("/session-title/model"))).toEqual({ status: 200, body: { model: model("small") } })
  await using prompt = await rig(() => answer("x"))
  expect(await read(await prompt.call("/session-title/model?providerID=test&modelID=picked"))).toEqual({
    status: 200,
    body: { model: model("picked") },
  })
  await using disabled = await rig(() => answer("x"), { agent: { title: { disable: true } } })
  expect(await read(await disabled.call("/session-title/model"))).toEqual({ status: 200, body: { model: null } })
})

test("generates a title before any session exists, on the configured or the picked model", async () => {
  await using server = await rig(() => answer('**Title:** "Repair the cache"'), { small_model: "test/small" })
  const text = "Explain how to repair the cache."
  expect(
    await read(await server.call("/session-title/generate", { json: { text, model: model("test-model") } })),
  ).toEqual({
    status: 200,
    body: { title: "Repair the cache", model: model("small") },
  })
  expect(
    await read(await server.call("/session-title/generate", { json: { text, titleModel: model("picked") } })),
  ).toEqual({
    status: 200,
    body: { title: "Repair the cache", model: model("picked") },
  })
  expect(server.hits.map((hit) => hit.model)).toEqual(["small", "picked"])
  expect(server.hits.every((hit) => hit.prompt.includes(text))).toBe(true)
  expect(await read(await server.call("/session"))).toEqual({ status: 200, body: [] })
})

test("says why no title came", async () => {
  await using server = await rig(() =>
    Response.json({ error: { message: "Credit balance is too low" } }, { status: 400 }),
  )
  const failed = await read(await server.call("/session-title/generate", { json: { text: "Hello" } }))
  expect(failed.status).toBe(502)
  expect(failed.body.message).toContain("Credit balance is too low")
  expect(await read(await server.call("/session-title/generate", { json: { text: "  " } }))).toMatchObject({
    status: 400,
    body: { message: "There is no prompt text to name" },
  })
  const missing = await read(
    await server.call("/session-title/generate", { json: { text: "Hello", titleModel: model("gone") } }),
  )
  expect(missing.status).toBe(400)
  expect(missing.body.message).toContain("gone")
})

test("closing the request stops the model", async () => {
  const asked = Promise.withResolvers<Hit>()
  const stopped = Promise.withResolvers<void>()
  await using server = await rig((hit) => {
    hit.signal.addEventListener("abort", () => stopped.resolve())
    asked.resolve(hit)
    return new Promise<Response>(() => {})
  })
  const cancel = new AbortController()
  const pending = server.call("/session-title/generate", { json: { text: "Hello" }, signal: cancel.signal })
  await asked.promise
  cancel.abort()
  await expect(pending).rejects.toThrow()
  await stopped.promise
}, 20_000)

test("a session without a title keeps the model picked for it, one with a title has no use for it", async () => {
  await using server = await rig(() => answer("x"))
  const untitled = await read(await server.call("/session", { json: { titleModel: model("picked") } }))
  expect(untitled.body.metadata).toEqual({ titleModel: model("picked") })
  const titled = await read(await server.call("/session", { json: { title: "Mine", titleModel: model("picked") } }))
  expect(titled.body.title).toBe("Mine")
  expect(titled.body.metadata).toBeUndefined()
})
