import { expect, test } from "bun:test"
import path from "node:path"

const listed = JSON.stringify(["http://127.0.0.1:3457/v1/messages", "http://127.0.0.1:3460/v1/messages"])

test.each([
  ["the preservation allowlist alone decides where the preference goes", { VIBETERM_MERIDIAN_PRESERVATION_ENDPOINTS: listed }, 5],
  ["without a preservation allowlist nothing newly blocks", { VIBETERM_MERIDIAN_ATTRIBUTION_ENDPOINTS: listed }, 2],
] as const)("%s", async (_name, allowlists, scenarios) => {
  const env: Record<string, string | undefined> = { ...process.env, ...allowlists }
  if (!("VIBETERM_MERIDIAN_PRESERVATION_ENDPOINTS" in allowlists)) delete env.VIBETERM_MERIDIAN_PRESERVATION_ENDPOINTS
  if (!("VIBETERM_MERIDIAN_ATTRIBUTION_ENDPOINTS" in allowlists)) delete env.VIBETERM_MERIDIAN_ATTRIBUTION_ENDPOINTS
  const child = Bun.spawn([process.execPath, "test/fixtures/meridian-dispatch.ts"], {
    cwd: path.resolve(import.meta.dir, "../.."),
    env,
    stdout: "pipe",
    stderr: "pipe",
  })
  try {
    const [code, output, errors] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ])
    if (code !== 0) throw new Error(errors)
    expect(output.trim().split("\n")).toHaveLength(scenarios)
  } finally {
    if (child.exitCode === null) child.kill("SIGTERM")
    await child.exited
  }
}, 15_000)
