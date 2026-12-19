// IMPORTANT: Set env vars BEFORE any imports from src/ directory
// xdg-basedir reads env vars at import time, so we must set these first
import os from "os"
import path from "path"
import fs from "fs/promises"
import { existsSync } from "fs"
import { setTimeout as sleep } from "node:timers/promises"
import { afterAll, mock } from "bun:test"

// On a Vibeterm host, a whole suite on the user's own machine (an aiAccess hint with idleSeconds, such as a
// laptop) waits while they are active, as Vibeterm's own test runs do; one or two named files go ahead. Exit 75
// means they stayed active: the message names the machines to run it on instead.
const userMachineWait = Bun.which("vibeterm-user-machine-wait")
if (userMachineWait) {
  const waited = Bun.spawnSync([userMachineWait, "--for-test-run"], { stdio: ["ignore", "inherit", "inherit"] })
  if (waited.exitCode === 75) process.exit(75)
}

// A TMPDIR inside a repository (Vibeterm gives agent shells <project>/.vibeterm/tmp) puts every test instance
// in that project, whose config and instructions then load into the tests.
const insideRepository = (start: string) => {
  for (let at = path.resolve(start); ; at = path.dirname(at)) {
    if (existsSync(path.join(at, ".git"))) return true
    if (path.dirname(at) === at) return false
  }
}
if (process.platform !== "win32" && insideRepository(os.tmpdir()))
  process.env["TMPDIR"] = existsSync("/var/tmp") ? "/var/tmp" : "/tmp"

// Set XDG env vars FIRST, before any src/ imports
const dir = path.join(os.tmpdir(), "opencode-test-data-" + process.pid)
await fs.mkdir(dir, { recursive: true })
afterAll(async () => {
  const { AppRuntime } = await import("../src/effect/app-runtime")
  await AppRuntime.dispose()

  const busy = (error: unknown) =>
    typeof error === "object" && error !== null && "code" in error && error.code === "EBUSY"
  const rm = async (left: number): Promise<void> => {
    Bun.gc(true)
    await sleep(100)
    return fs.rm(dir, { recursive: true, force: true }).catch((error) => {
      if (!busy(error)) throw error
      if (left <= 1 && process.platform !== "win32") throw error
      if (left <= 1) return
      return rm(left - 1)
    })
  }

  // Windows can keep SQLite WAL handles alive until GC finalizers run, so we
  // force GC and retry teardown to avoid flaky EBUSY in test cleanup.
  await rm(30)
})

process.env["XDG_DATA_HOME"] = path.join(dir, "share")
process.env["XDG_CACHE_HOME"] = path.join(dir, "cache")
process.env["XDG_CONFIG_HOME"] = path.join(dir, "config")
process.env["XDG_STATE_HOME"] = path.join(dir, "state")
process.env["OPENCODE_MODELS_PATH"] = path.join(import.meta.dir, "tool", "fixtures", "models-api.json")
process.env["OPENCODE_EXPERIMENTAL_EVENT_SYSTEM"] = "true"
process.env["OPENCODE_EXPERIMENTAL_WORKSPACES"] = "true"

// Set test home directory to isolate tests from user's actual home directory
// This prevents tests from picking up real user configs/skills from ~/.claude/skills
const testHome = path.join(dir, "home")
await fs.mkdir(testHome, { recursive: true })
process.env["OPENCODE_TEST_HOME"] = testHome
process.env["HOME"] = testHome
process.env["USERPROFILE"] = testHome
// Bun's direct homedir consumer can retain the process-start home after env changes.
const isolatedOs = { ...os, homedir: () => testHome }
const osModule = () => ({ ...isolatedOs, default: isolatedOs })
mock.module("os", osModule)
mock.module("node:os", osModule)

// Set test managed config directory to isolate tests from system managed settings
const testManagedConfigDir = path.join(dir, "managed")
process.env["OPENCODE_TEST_MANAGED_CONFIG_DIR"] = testManagedConfigDir

// Write the cache version file to prevent global/index.ts from clearing the cache
const cacheDir = path.join(dir, "cache", "opencode")
await fs.mkdir(cacheDir, { recursive: true })
await fs.writeFile(path.join(cacheDir, "version"), "14")

// Config loading installs @opencode-ai/plugin into the global config directory in the background unless
// node_modules exists and package-lock.json already lists it; without this every test instance runs that npm install.
const globalConfigDir = path.join(dir, "config", "opencode")
await fs.mkdir(path.join(globalConfigDir, "node_modules"), { recursive: true })
await fs.writeFile(
  path.join(globalConfigDir, "package-lock.json"),
  JSON.stringify({ packages: { "": { dependencies: { "@opencode-ai/plugin": "*" } } } }),
)

// Clear provider and server auth env vars to ensure clean test state
delete process.env["ANTHROPIC_API_KEY"]
delete process.env["OPENAI_API_KEY"]
delete process.env["GOOGLE_API_KEY"]
delete process.env["GOOGLE_GENERATIVE_AI_API_KEY"]
delete process.env["AZURE_OPENAI_API_KEY"]
delete process.env["AWS_ACCESS_KEY_ID"]
delete process.env["AWS_PROFILE"]
delete process.env["AWS_REGION"]
delete process.env["AWS_BEARER_TOKEN_BEDROCK"]
delete process.env["OPENROUTER_API_KEY"]
delete process.env["LLM_GATEWAY_API_KEY"]
delete process.env["GROQ_API_KEY"]
delete process.env["MISTRAL_API_KEY"]
delete process.env["PERPLEXITY_API_KEY"]
delete process.env["TOGETHER_API_KEY"]
delete process.env["XAI_API_KEY"]
delete process.env["DEEPSEEK_API_KEY"]
delete process.env["FIREWORKS_API_KEY"]
delete process.env["CEREBRAS_API_KEY"]
delete process.env["SAMBANOVA_API_KEY"]
delete process.env["OPENCODE_SERVER_PASSWORD"]
delete process.env["OPENCODE_SERVER_USERNAME"]
delete process.env["OPENCODE_EXPERIMENTAL"]
delete process.env["OPENCODE_ENABLE_EXPERIMENTAL_MODELS"]
// A run started from an opencode shell inherits that session's config; its plugins then load into every test.
delete process.env["OPENCODE_CONFIG"]
delete process.env["OPENCODE_CONFIG_DIR"]
delete process.env["OPENCODE_CONFIG_CONTENT"]
delete process.env["OPENCODE_TUI_CONFIG"]
delete process.env["OTEL_EXPORTER_OTLP_ENDPOINT"]
delete process.env["OTEL_EXPORTER_OTLP_HEADERS"]
delete process.env["OTEL_RESOURCE_ATTRIBUTES"]

// Use in-memory sqlite
process.env["OPENCODE_DB"] = ":memory:"

// Now safe to import from src/
const { initProjectors } = await import("../src/server/projectors")

initProjectors()
