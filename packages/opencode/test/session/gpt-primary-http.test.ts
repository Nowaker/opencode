import { expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { createOpencodeClient } from "@opencode-ai/sdk/v2"
import { mkdir } from "node:fs/promises"
import path from "node:path"
import { isRecord } from "@/util/record"
import { tmpdir } from "../fixture/fixture"
import { createProviderFixture } from "../fixture/phase2-provider-fixture"

const sisyphus = "Sisyphus - ultraworker"
const hephaestus = "Hephaestus - Deep Agent"
const sisyphusMarker = "<fixture-sisyphus>"
const hephaestusMarker = "<fixture-hephaestus>"
const gpt = "gpt-6.2-sol"
const claude = "claude-opus-4-6"
const timeout = 45_000

test("v1 GPT prompts use Hephaestus without changing model or effort; Claude keeps Sisyphus", async () => {
  await using home = await tmpdir({ init: async (dir) => {
    const config = path.join(dir, "config", "opencode")
    await mkdir(path.join(config, "node_modules"), { recursive: true })
    await Bun.write(path.join(config, "package-lock.json"), JSON.stringify({
      packages: { "": { dependencies: { "@opencode-ai/plugin": "0.0.0-fixture" } } },
    }))
  } })
  const provider = createProviderFixture(gpt)
  const baseURL = new URL("/v1", provider.url).href
  const databasePath = path.join(home.path, "opencode.db")
  const model = { name: "Fixture model", reasoning: true, limit: { context: 100_000, output: 10_000 } }
  const child = Bun.spawn(
    [process.execPath, "--no-env-file", "run", path.resolve(import.meta.dir, "../../src/index.ts"), "--print-logs", "serve",
      "--hostname", "127.0.0.1", "--port", "0"],
    {
      cwd: home.path,
      env: {
        HOME: home.path,
        USERPROFILE: home.path,
        XDG_CACHE_HOME: path.join(home.path, "cache"),
        XDG_CONFIG_HOME: path.join(home.path, "config"),
        XDG_DATA_HOME: path.join(home.path, "data"),
        XDG_STATE_HOME: path.join(home.path, "state"),
        OPENCODE_TOOLS_DATA_DIR: path.join(home.path, "tools"),
        OPENCODE_PLUGINS_DATA_DIR: path.join(home.path, "plugins"),
        OPENCODE_TEST_HOME: home.path,
        OPENCODE_TEST_MANAGED_CONFIG_DIR: path.join(home.path, "managed"),
        OPENCODE_DB: databasePath,
        OPENCODE_DISABLE_AUTOUPDATE: "1",
        OPENCODE_DISABLE_AUTOCOMPACT: "1",
        OPENCODE_DISABLE_DEFAULT_PLUGINS: "1",
        OPENCODE_DISABLE_MODELS_FETCH: "1",
        OPENCODE_DISABLE_PROJECT_CONFIG: "1",
        OPENCODE_DISABLE_EXTERNAL_SKILLS: "1",
        OPENCODE_DISABLE_LSP_DOWNLOAD: "1",
        OPENCODE_AUTH_CONTENT: "{}",
        OPENCODE_CONFIG_CONTENT: JSON.stringify({
          enabled_providers: ["openai", "anthropic"],
          provider: {
            openai: {
              npm: "@ai-sdk/openai",
              options: { apiKey: "fixture-only", baseURL },
              models: { [gpt]: { ...model, variants: { high: { reasoningEffort: "high" } } } },
            },
            anthropic: {
              npm: "@ai-sdk/anthropic",
              api: baseURL,
              options: { apiKey: "fixture-only" },
              models: { [claude]: model },
            },
          },
          agent: {
            [sisyphus]: { mode: "primary", prompt: sisyphusMarker },
            [hephaestus]: { mode: "primary", prompt: hephaestusMarker },
          },
          snapshot: false,
          formatter: false,
          lsp: false,
        }),
      },
      stdin: "ignore",
      stderr: "pipe",
      stdout: "pipe",
      signal: AbortSignal.timeout(timeout - 2_000),
    },
  )
  const errors = new Response(child.stderr).text()
  const stdout = child.stdout.pipeThrough(new TextDecoderStream()).getReader()
  let passed = false
  try {
    let output = ""
    let address: string | undefined
    while (!address) {
      const next = await stdout.read()
      if (next.done) throw new Error(`Isolated OpenCode did not listen: ${await errors}`)
      output += next.value
      address = output.match(/opencode server listening on (http:\/\/127\.0\.0\.1:\d+)/)?.[1]
    }
    const api = createOpencodeClient({ baseUrl: address, directory: home.path })
    const call = { throwOnError: true, signal: AbortSignal.timeout(timeout - 3_000) } as const
    const cases = [
      { wire: "anthropic", modelID: claude, submitted: sisyphus, agent: sisyphus, variant: "high", marker: sisyphusMarker },
      { wire: "openai", modelID: gpt, submitted: sisyphus, agent: hephaestus, variant: "high", marker: hephaestusMarker },
      { wire: "openai", modelID: gpt, submitted: "sisyphus", agent: hephaestus, variant: "high", marker: hephaestusMarker },
      { wire: "anthropic", modelID: claude, submitted: hephaestus, agent: sisyphus, variant: "high", marker: sisyphusMarker },
    ] as const

    for (const row of cases) {
      const { data: session } = await api.session.create({ title: "Primary agent routing fixture" }, call)
      const index = provider.captured.length
      const reply = "Fixture streamed reply"
      provider.enqueue(row.wire, reply)
      const selectedModel = { providerID: row.wire, modelID: row.modelID }
      const { data: result } = await api.session.prompt({
        sessionID: session.id,
        agent: row.submitted,
        model: selectedModel,
        variant: row.variant,
        parts: [{ type: "text", text: "Reply with the fixture response." }],
      }, call)
      expect(result.info.error).toBeUndefined()
      expect(result.parts.flatMap((part) => part.type === "text" ? [part.text] : [])).toEqual([reply])

      const requests = provider.captured.slice(index)
      expect(requests.map(({ wire, body }) => ({ wire, model: body.model }))).toEqual([
        { wire: row.wire, model: row.modelID },
      ])
      const body = requests[0]?.body
      const system = JSON.stringify(row.wire === "anthropic" ? body?.system : [
        body?.instructions,
        Array.isArray(body?.input) ? body.input.filter((item: unknown) =>
          isRecord(item) && (item.role === "system" || item.role === "developer")) : [],
      ])
      expect([sisyphusMarker, hephaestusMarker].filter((marker) => system?.includes(marker))).toEqual([row.marker])
      if (row.wire === "openai") expect(body?.reasoning).toMatchObject({ effort: row.variant })

      using db = new Database(databasePath, { readonly: true })
      const message = db.query<{ data: string }, [string, string]>(
        "SELECT data FROM message WHERE session_id = ? AND id = ?",
      )
      const assistant = message.get(session.id, result.info.id)
      const user = message.get(session.id, result.info.parentID)
      const persisted = JSON.parse(assistant?.data ?? "null")
      expect(persisted).toMatchObject({
        role: "assistant", agent: row.agent, mode: row.agent, ...selectedModel, variant: row.variant,
        parentID: result.info.parentID, finish: "stop",
      })
      expect(JSON.parse(user?.data ?? "null")).toMatchObject({
        role: "user", agent: row.agent, model: { ...selectedModel, variant: row.variant },
      })
      const { data: profile } = await api.session.get({ sessionID: session.id }, call)
      expect(profile).toMatchObject({ agent: row.agent, model: { id: row.modelID, providerID: row.wire, variant: row.variant } })
      console.info(JSON.stringify({
        sessionID: session.id, assistantID: result.info.id, requestedAgent: row.submitted,
        agent: persisted.agent, providerID: persisted.providerID, modelID: persisted.modelID, variant: persisted.variant,
        finish: persisted.finish,
      }))
    }

    const { data: old } = await api.session.create({ title: "Saved GPT profile from before the fix" }, call)
    const sol = { providerID: "openai", modelID: gpt }
    {
      using db = new Database(databasePath)
      expect(db.run("UPDATE session SET agent = ?, model = ? WHERE id = ?", [
        sisyphus, JSON.stringify({ id: gpt, providerID: "openai", variant: "high" }), old.id,
      ]).changes).toBe(1)
    }
    provider.enqueue("openai", "Answered using the saved GPT profile")
    const { data: inherited } = await api.session.prompt({
      sessionID: old.id,
      agent: sisyphus,
      model: { providerID: "anthropic", modelID: claude },
      variant: "high",
      parts: [{ type: "text", text: "Queued notification\n<!-- OMO_INTERNAL_INITIATOR -->" }],
    }, call)
    expect(inherited.info).toMatchObject({ agent: hephaestus, ...sol, variant: "high", finish: "stop" })
    expect(inherited.info.error).toBeUndefined()
    expect(provider.unexpected).toEqual([])
    passed = true
  } finally {
    if (child.exitCode === null) child.kill(9)
    await child.exited
    await stdout.cancel()
    const stderr = await errors
    if (!passed) console.error(stderr.slice(-8_000))
    await provider.close()
  }
}, timeout)
