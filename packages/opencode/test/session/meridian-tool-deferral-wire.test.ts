import { expect, test } from "bun:test"
import { mkdir } from "node:fs/promises"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { z } from "zod"
import { tmpdir } from "../fixture/fixture"
import { createProviderFixture } from "../fixture/phase2-provider-fixture"

const cli = path.resolve(import.meta.dir, "../../src/index.ts")
const reply = "Fixture streamed reply"
const timeout = 40_000
const toolsOnWire = z.array(z.record(z.string(), z.unknown()))

type Route = "meridian" | "direct"
type Scenario = {
  readonly label: string
  readonly providerID: "anthropic" | "anthropic-restricted" | "openai"
  readonly modelRoute: Route | "env"
  readonly baseOverride?: Route
  readonly toolDeferral?: boolean
  readonly deferred: boolean
}

const scenarios: readonly Scenario[] = [
  {
    label: "plain Anthropic on the trusted route",
    providerID: "anthropic", modelRoute: "meridian", deferred: false,
  },
  {
    label: "plain Anthropic when baseURL overrides a trusted model URL with a direct route",
    providerID: "anthropic", modelRoute: "meridian", baseOverride: "direct", deferred: true,
  },
  {
    label: "plain Anthropic when baseURL overrides a direct model URL with the trusted route",
    providerID: "anthropic", modelRoute: "direct", baseOverride: "meridian", deferred: false,
  },
  {
    label: "plain Anthropic when only the SDK environment points to the trusted route",
    providerID: "anthropic", modelRoute: "env", deferred: false,
  },
  {
    label: "plain Anthropic on the trusted route with toolDeferral: true",
    providerID: "anthropic", modelRoute: "meridian", toolDeferral: true, deferred: true,
  },
  {
    label: "plain Anthropic on a direct route with toolDeferral: false",
    providerID: "anthropic", modelRoute: "direct", toolDeferral: false, deferred: false,
  },
  {
    label: "a different Anthropic provider ID on the trusted route",
    providerID: "anthropic-restricted", modelRoute: "meridian", deferred: true,
  },
  {
    label: "OpenAI Responses on the trusted route",
    providerID: "openai", modelRoute: "meridian", deferred: true,
  },
]

test.each(scenarios)("serializes plugin tool deferral for $label (deferred: $deferred)", async (row) => {
  await using home = await tmpdir()
  const configDir = path.join(home.path, "config", "opencode")
  await mkdir(path.join(configDir, "node_modules"), { recursive: true })
  // The fixture plugin has no imports, so boot need not install a plugin SDK.
  await Bun.write(path.join(configDir, "package-lock.json"), JSON.stringify({
    packages: { "": { dependencies: { "@opencode-ai/plugin": "0.0.0-fixture" } } },
  }))
  const plugin = path.join(home.path, "deferral.mjs")
  await Bun.write(plugin, `export default async () => ({
    "tool.deferral": async ({ toolID }, output) => {
      if (toolID === "webfetch") output.deferred = true
    },
  })`)

  const wire = row.providerID === "openai" ? "openai" : "anthropic"
  const modelID = wire === "openai" ? "gpt-deferral-fixture" : "claude-deferral-fixture"
  const meridian = createProviderFixture(modelID)
  const direct = createProviderFixture(modelID)
  await using receivers = {
    meridian,
    direct,
    async [Symbol.asyncDispose]() {
      await Promise.all([meridian.close(), direct.close()])
    },
  }
  const route = row.baseOverride ?? (row.modelRoute === "env" ? "meridian" : row.modelRoute)
  const receiver = receivers[route]
  const other = receivers[route === "meridian" ? "direct" : "meridian"]
  const resource = wire === "openai" ? "/v1/responses" : "/v1/messages"
  const config = {
    enabled_providers: [row.providerID],
    snapshot: false,
    formatter: false,
    lsp: false,
    plugin: [pathToFileURL(plugin).href],
    provider: {
      [row.providerID]: {
        npm: `@ai-sdk/${wire}`,
        whitelist: [modelID],
        options: {
          apiKey: "fixture-only",
          baseURL: row.baseOverride && new URL("/v1", receivers[row.baseOverride].url).href,
          toolDeferral: row.toolDeferral,
        },
        models: {
          [modelID]: {
            name: "Tool deferral fixture",
            provider: { api: row.modelRoute === "env" ? "" : new URL("/v1", receivers[row.modelRoute].url).href },
            limit: { context: 100_000, output: 10_000 },
          },
        },
      },
    },
  }
  receiver.enqueue(wire, reply)

  const child = Bun.spawn([
    process.execPath, "--no-env-file", "run", cli, "run", "--agent", "build",
    "--title", "Tool deferral fixture", "--model", `${row.providerID}/${modelID}`,
    "Reply without calling a tool.",
  ], {
    cwd: home.path,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: home.path,
      USERPROFILE: home.path,
      XDG_CACHE_HOME: path.join(home.path, "cache"),
      XDG_CONFIG_HOME: path.join(home.path, "config"),
      XDG_DATA_HOME: path.join(home.path, "data"),
      XDG_STATE_HOME: path.join(home.path, "state"),
      OPENCODE_TEST_HOME: home.path,
      OPENCODE_TEST_MANAGED_CONFIG_DIR: path.join(home.path, "managed"),
      OPENCODE_DISABLE_AUTOUPDATE: "1",
      OPENCODE_DISABLE_AUTOCOMPACT: "1",
      OPENCODE_DISABLE_DEFAULT_PLUGINS: "1",
      OPENCODE_DISABLE_MODELS_FETCH: "1",
      OPENCODE_DISABLE_PROJECT_CONFIG: "1",
      OPENCODE_DISABLE_EXTERNAL_SKILLS: "1",
      OPENCODE_DISABLE_LSP_DOWNLOAD: "1",
      OPENCODE_AUTH_CONTENT: "{}",
      OPENCODE_CONFIG_CONTENT: JSON.stringify(config),
      ...(row.modelRoute === "env" && { ANTHROPIC_BASE_URL: new URL("/v1", meridian.url).href }),
      VIBETERM_MERIDIAN_ATTRIBUTION_ENDPOINTS: JSON.stringify([
        new URL(resource, meridian.url).href,
      ]),
    },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    signal: AbortSignal.timeout(timeout - 2_000),
  })
  const [exit, stdout, stderr] = await Promise.all([
    child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
  ])

  expect({ exit, stderr }).toMatchObject({ exit: 0 })
  expect(stdout.trim()).toBe(reply)
  expect(other.captured).toEqual([])
  expect([...receiver.unexpected, ...other.unexpected]).toEqual([])
  expect(receiver.captured.map((request) => ({
    method: request.method, path: request.path, model: request.body.model,
  }))).toEqual([{ method: "POST", path: resource, model: modelID }])
  const tools = toolsOnWire.parse(receiver.captured[0]?.body.tools)
  const schema = wire === "openai" ? "parameters" : "input_schema"
  const fetchTool = tools.find((tool) => tool.name === "webfetch")
  const readTool = tools.find((tool) => tool.name === "read")
  expect(fetchTool).toMatchObject({
    [schema]: { type: "object", properties: { url: { type: "string" } }, required: expect.arrayContaining(["url"]) },
  })
  expect(readTool).toMatchObject({ [schema]: { properties: { filePath: { type: "string" } } } })
  expect(fetchTool?.defer_loading === true).toBe(row.deferred)
  expect(readTool?.defer_loading === true).toBe(false)
  if (wire === "openai") {
    expect(tools.filter((tool) => tool.type === "tool_search")).toHaveLength(1)
  }
}, timeout)
