import { expect, test } from "bun:test"
import { createOpencodeClient } from "@opencode-ai/sdk/v2"
import { mkdir } from "node:fs/promises"
import path from "node:path"
import { tmpdir } from "../fixture/fixture"
import { createProviderFixture } from "../fixture/phase2-provider-fixture"

const timeout = 60_000
const answer = "Answered by the tier"

const routes = [
  { providerID: "anthropic-unrestricted", modelID: "claude-tier-fixture", npm: "@ai-sdk/anthropic", wire: "anthropic", resource: "/v1/messages", variant: { effort: "high" } },
  { providerID: "openai-unrestricted", modelID: "gpt-tier-fixture", npm: "@ai-sdk/openai", wire: "openai", resource: "/v1/responses", variant: { reasoningEffort: "high" } },
] as const

// A real server, because the tier's trusted address, the refusal and the stored pause only meet there.
test.each([
  ...routes.map((route) => ({ ...route, name: `an empty tier parks the session: ${route.providerID}`, takenOver: false })),
  { ...routes[0], name: "a person's pause takes over the park of an empty tier", takenOver: true },
])("$name, and unpause sends the same step again", async ({ takenOver, ...route }) => {
  const fixture = createProviderFixture(route.modelID)
  const attempts: { path: string; tier: string | null; body: { model?: unknown } }[] = []
  await using gateway = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url)
      const text = await request.text()
      attempts.push({ path: url.pathname, tier: request.headers.get("x-meridian-loaner-tier"), body: JSON.parse(text) })
      if (attempts.length === 1) {
        return Response.json(
          { error: { code: "loaner_tier_unavailable", reason: "tier_empty", message: "No eligible profile" } },
          { status: 503, headers: { "x-meridian-loaner-tier-refusal": "tier_empty" } },
        )
      }
      return fetch(new URL(route.resource, fixture.url), { method: "POST", headers: { "content-type": "application/json" }, body: text })
    },
  })
  await using home = await tmpdir({ init: async (dir) => {
    const config = path.join(dir, "config", "opencode")
    await mkdir(path.join(config, "node_modules"), { recursive: true })
    await Bun.write(path.join(config, "package-lock.json"), JSON.stringify({
      packages: { "": { dependencies: { "@opencode-ai/plugin": "0.0.0-fixture" } } },
    }))
    const base = JSON.stringify(`${gateway.url.origin}/v1`)
    await Bun.write(path.join(dir, "policy.mjs"),
      `export const readAutoSwitchMeridianTrust = () => ({ claudeBaseURL: ${base}, chatgptBaseURL: ${base} })\n`)
  } })
  const provider = {
    [route.providerID]: {
      npm: route.npm,
      options: {
        apiKey: "fixture-only",
        baseURL: `${gateway.url.origin}/loaner-tiers/v1/v1`,
        headers: { "x-meridian-loaner-tier": "unrestricted" },
      },
      models: { [route.modelID]: {
        name: "Tier model", reasoning: true, limit: { context: 100_000, output: 10_000 }, variants: { high: route.variant },
      } },
    },
  }
  const child = Bun.spawn(
    [process.execPath, "--no-env-file", "run", path.resolve(import.meta.dir, "../../src/index.ts"), "serve", "--hostname", "127.0.0.1", "--port", "0"],
    {
      cwd: home.path,
      env: {
        HOME: home.path,
        USERPROFILE: home.path,
        XDG_CACHE_HOME: path.join(home.path, "cache"),
        XDG_CONFIG_HOME: path.join(home.path, "config"),
        XDG_DATA_HOME: path.join(home.path, "data"),
        XDG_STATE_HOME: path.join(home.path, "state"),
        OPENCODE_TEST_HOME: home.path,
        OPENCODE_TEST_MANAGED_CONFIG_DIR: path.join(home.path, "managed"),
        OPENCODE_DB: path.join(home.path, "opencode.db"),
        OPENCODE_DISABLE_AUTOUPDATE: "1",
        OPENCODE_DISABLE_AUTOCOMPACT: "1",
        OPENCODE_DISABLE_DEFAULT_PLUGINS: "1",
        OPENCODE_DISABLE_MODELS_FETCH: "1",
        OPENCODE_DISABLE_PROJECT_CONFIG: "1",
        OPENCODE_DISABLE_EXTERNAL_SKILLS: "1",
        OPENCODE_DISABLE_LSP_DOWNLOAD: "1",
        OPENCODE_AUTH_CONTENT: "{}",
        OPENCODE_CONFIG_CONTENT: JSON.stringify({
          provider, enabled_providers: [route.providerID], snapshot: false, formatter: false, lsp: false,
        }),
        VIBETERM_AUTO_SWITCH_POLICY_MODULE: path.join(home.path, "policy.mjs"),
      },
      stdin: "ignore",
      stderr: "pipe",
      stdout: "pipe",
      signal: AbortSignal.timeout(timeout - 2_000),
    },
  )
  const errors = new Response(child.stderr).text()
  const stdout = child.stdout.pipeThrough(new TextDecoderStream()).getReader()
  try {
    let output = ""
    let baseUrl: string | undefined
    while (!baseUrl) {
      const next = await stdout.read()
      if (next.done) throw new Error(`Isolated OpenCode did not listen: ${await errors}`)
      output += next.value
      baseUrl = output.match(/opencode server listening on (http:\/\/127\.0\.0\.1:\d+)/)?.[1]
    }
    const api = createOpencodeClient({ baseUrl, directory: home.path })
    const call = { throwOnError: true, signal: AbortSignal.timeout(timeout - 3_000) } as const
    const sessionID = (await api.session.create({ title: "Tier park" }, call)).data.id
    await api.session.prompt({
      sessionID, agent: "build", model: { providerID: route.providerID, modelID: route.modelID }, variant: "high",
      parts: [{ type: "text", text: "Reply with the fixture response." }],
    }, call)

    const parked = await api.session.get({ sessionID }, call)
    expect(parked.data.metadata?.pause).toMatchObject({
      state: "paused",
      source: { kind: "api", client: "loaner_tier_unavailable" },
      error: {
        code: "loaner_tier_unavailable",
        model: { providerID: route.providerID, modelID: route.modelID, variant: "high" },
      },
    })
    const replies = async () => (await api.session.messages({ sessionID }, call)).data.filter((message) => message.info.role === "assistant")
    expect(await replies()).toEqual([])
    expect(attempts).toHaveLength(1)

    if (takenOver) {
      const source = { kind: "api", client: "portal" } as const
      const taken = (await api.session.pause({ sessionID, source }, call)).data
      expect(taken).toMatchObject({ changed: true, pause: { source, error: { code: "loaner_tier_unavailable" } } })
      // Without the refused route, a prompt on another one does not lift the person's pause.
      expect(taken.pause.error?.model).toBeUndefined()
    }

    fixture.enqueue(route.wire, answer)
    const events = await api.event.subscribe({}, { signal: call.signal })
    const connected = Promise.withResolvers<void>()
    const idle = (async () => {
      for await (const event of events.stream) {
        if (event.type === "server.connected") connected.resolve()
        if (event.type === "session.idle" && event.properties.sessionID === sessionID) return
      }
      throw new Error("The event stream ended before the session was idle")
    })()
    await Promise.race([connected.promise, idle])
    await api.session.unpause({ sessionID }, call)
    await idle

    expect((await replies()).map((message) => message.parts.flatMap((part) => part.type === "text" ? [part.text] : []))).toEqual([[answer]])
    expect((await api.session.get({ sessionID }, call)).data.metadata?.pause ?? undefined).toBeUndefined()
    expect(attempts.map(({ path, tier }) => ({ path, tier }))).toEqual(Array(2).fill({
      path: `/loaner-tiers/v1${route.resource}`, tier: "unrestricted",
    }))
    expect(attempts[1]?.body).toEqual(attempts[0]?.body)
  } finally {
    if (child.exitCode === null) child.kill(9)
    await child.exited
    await stdout.cancel()
    await errors
    await fixture.close()
  }
}, timeout)
