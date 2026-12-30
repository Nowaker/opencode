import { expect, test } from "bun:test"
import { createOpencodeClient } from "@opencode-ai/sdk/v2"
import path from "node:path"
import { tmpdir } from "../../fixture/fixture"
import { testProviderConfig } from "../../lib/test-provider"

const cli = path.resolve(import.meta.dir, "../../../src/index.ts")
const modelID = "test-model"

function fakeRoute(providerID: string) {
  const reply = `reply from ${providerID}`
  const hits: { path: string; body: unknown }[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const pathname = new URL(request.url).pathname
      if (request.method !== "POST" || pathname !== "/v1/chat/completions") return new Response(null, { status: 404 })
      hits.push({ path: pathname, body: await request.json() })
      const chunk = (delta: Record<string, string>, finish: string | null) =>
        `data: ${JSON.stringify({ id: providerID, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
      return new Response(chunk({ role: "assistant", content: reply }, null) + chunk({}, "stop") + "data: [DONE]\n\n", {
        headers: { "content-type": "text/event-stream" },
      })
    },
  })
  return {
    providerID,
    reply,
    hits,
    baseURL: new URL("/v1", server.url).href,
    [Symbol.asyncDispose]: () => server.stop(true),
  }
}

test("v1 sends ordinary prompts from one session to the selected fake routes A and B", async () => {
  await using home = await tmpdir()
  await using a = fakeRoute("fake-a")
  await using b = fakeRoute("fake-b")
  const routes = [a, b]
  const config = {
    formatter: false,
    lsp: false,
    snapshot: false,
    permission: "deny",
    enabled_providers: routes.map((route) => route.providerID),
    provider: Object.fromEntries(routes.map((route) => {
      const provider = testProviderConfig(route.baseURL).provider.test
      return [route.providerID, { ...provider, id: route.providerID }]
    })),
  }
  const scratch = (name: string) => path.join(home.path, name)
  const child = Bun.spawn([process.execPath, "--no-env-file", "run", cli, "serve", "--hostname", "127.0.0.1", "--port", "0"], {
    cwd: home.path,
    env: {
      PATH: process.env.PATH,
      HOME: home.path,
      XDG_CONFIG_HOME: scratch("config"),
      XDG_DATA_HOME: scratch("data"),
      XDG_STATE_HOME: scratch("state"),
      XDG_CACHE_HOME: scratch("cache"),
      OPENCODE_TOOLS_DATA_DIR: scratch("vibeterm-tools"),
      OPENCODE_PLUGINS_DATA_DIR: scratch("vibeterm-plugins"),
      VIBETERM_SETTINGS: scratch("settings.json"),
      OPENCODE_TEST_HOME: home.path,
      OPENCODE_TEST_MANAGED_CONFIG_DIR: scratch("managed"),
      OPENCODE_DB: scratch("engine.db"),
      OPENCODE_CONFIG_CONTENT: JSON.stringify(config),
      OPENCODE_AUTH_CONTENT: "{}",
      OPENCODE_PURE: "1",
      OPENCODE_DISABLE_PROJECT_CONFIG: "1",
      OPENCODE_DISABLE_AUTOUPDATE: "1",
      OPENCODE_DISABLE_AUTOCOMPACT: "1",
      OPENCODE_DISABLE_MODELS_FETCH: "1",
    },
    stdin: "ignore", stdout: "pipe", stderr: "pipe", signal: AbortSignal.timeout(35_000),
  })
  const errors = new Response(child.stderr).text()
  const stdout = child.stdout.pipeThrough(new TextDecoderStream()).getReader()
  try {
    let output = ""
    let baseUrl: string | undefined
    while (!baseUrl) {
      const next = await stdout.read()
      if (next.done) throw new Error(`Scratch v1 engine did not listen: ${await errors}`)
      output += next.value
      baseUrl = output.match(/opencode server listening on (http:\/\/127\.0\.0\.1:\d+)/)?.[1]
    }
    const api = createOpencodeClient({ baseUrl, directory: home.path })
    const call = { throwOnError: true, signal: AbortSignal.timeout(20_000) } as const
    const session = await api.session.create({ title: "Fake route baseline" }, call)
    const submit = (providerID: string, text: string) => api.session.prompt({
      sessionID: session.data.id, model: { providerID, modelID }, parts: [{ type: "text", text }],
    }, call)

    const evidence = []
    for (const route of routes) {
      const text = `ordinary input for ${route.providerID}`
      const result = await submit(route.providerID, text)
      expect(result.data.info).toMatchObject({ providerID: route.providerID, modelID })
      expect(result.data.info.error).toBeUndefined()
      expect(result.data.parts).toContainEqual(expect.objectContaining({ type: "text", text: route.reply }))
      expect(route.hits).toEqual([{ path: "/v1/chat/completions", body: expect.objectContaining({
        model: modelID,
        messages: expect.arrayContaining([expect.objectContaining({ role: "user", content: text })]),
      }) }])
      evidence.push({ providerID: route.providerID, baseURL: route.baseURL, reply: route.reply, requests: route.hits })
    }
    expect(routes.map((route) => route.hits.length)).toEqual([1, 1])
    if (process.env.OPENCODE_TEST_LINKED_ROUTE_EVIDENCE === "1") {
      console.info(JSON.stringify({ sessionID: session.data.id, routes: evidence }))
    }
  } finally {
    if (child.exitCode === null) child.kill(9)
    await child.exited
    await stdout.cancel()
    await errors
  }
}, 40_000)
