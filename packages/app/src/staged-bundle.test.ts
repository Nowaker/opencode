import { expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const app = fileURLToPath(new URL("../", import.meta.url))
const vite = fileURLToPath(new URL("./bin/vite.js", import.meta.resolve("vite/package.json")))
const telemetry = {
  VITE_SENTRY_DSN: "https://00000000000000000000000000000000@sentry-fixture.invalid/1",
  VITE_SENTRY_ENVIRONMENT: "fixture-sentry-environment",
  VITE_SENTRY_RELEASE: "fixture-sentry-release",
} as const
const settings = {
  VITE_OPENCODE_SERVER_HOST: "app-fixture.invalid",
  VITE_DISABLE_DEBUG_BAR: "fixture-debug-bar",
} as const

for (const source of ["inherited env", "dotenv"] as const) {
  test(`staged web bundle excludes Sentry configuration from ${source}`, async () => {
    const bundle = await buildFixture("1", source)

    for (const value of Object.values(telemetry)) expect(bundle).not.toContain(value)
    for (const value of Object.values(settings)) expect(bundle).toContain(value)
  }, 15_000)

  test(`normal web bundle keeps Sentry configuration from ${source}`, async () => {
    const bundle = await buildFixture("0", source)

    for (const value of Object.values(telemetry)) expect(bundle).toContain(value)
    for (const value of Object.values(settings)) expect(bundle).toContain(value)
  }, 15_000)
}

async function buildFixture(staging: "0" | "1", source: "inherited env" | "dotenv") {
  const root = await mkdtemp(join(tmpdir(), "opencode-staged-web-"))
  const values = { ...telemetry, ...settings }
  try {
    await Bun.write(join(root, "index.html"), '<script type="module" src="/entry.js"></script>')
    await Bun.write(
      join(root, "entry.js"),
      `globalThis.fixture = [${Object.keys(values)
        .map((name) => `import.meta.env.${name}`)
        .join(", ")}];`,
    )
    if (source === "dotenv") {
      await Bun.write(
        join(root, ".env.production.local"),
        Object.entries(values)
          .map(([name, value]) => `${name}=${value}`)
          .join("\n"),
      )
    }

    // Use Vite's dotenv loader, not Bun's, and never pass through Sentry upload credentials.
    const build = Bun.spawn(["node", vite, "build", "--config", join(app, "vite.config.ts")], {
      cwd: root,
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        OPENCODE_STAGING_BUILD: staging,
        ...(source === "inherited env" ? values : {}),
      },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 10_000,
    })
    const [exit, stdout, stderr] = await Promise.all([
      build.exited,
      new Response(build.stdout).text(),
      new Response(build.stderr).text(),
    ])
    if (exit !== 0) throw new Error(`Vite fixture build failed (${exit}):\n${stdout}${stderr}`)

    const dist = join(root, "dist")
    const chunks = await Array.fromAsync(new Bun.Glob("**/*.js").scan({ cwd: dist }))
    return (await Promise.all(chunks.map((chunk) => Bun.file(join(dist, chunk)).text()))).join("\n")
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
