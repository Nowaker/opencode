import { afterEach, describe, expect, test } from "bun:test"
import fs from "fs/promises"
import os from "os"
import path from "path"
import { ErrorReport } from "../../src/observability/error-report"

const DSN = "http://publickey@127.0.0.1:9/7"
const child = path.join(import.meta.dir, "fixture", "error-report-child.ts")
const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

async function scratch() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "opencode-error-report-"))
  cleanups.push(() => fs.rm(dir, { recursive: true, force: true }))
  return dir
}

async function spooled(dir: string) {
  const names = (await fs.readdir(dir).catch(() => [] as string[])).filter((name) => name.endsWith(".json")).sort()
  return Promise.all(names.map(async (name) => JSON.parse(await Bun.file(path.join(dir, name)).text()) as ErrorReport.SpoolRecord))
}

async function run(scenario: string, dir: string, report: boolean) {
  const proc = Bun.spawn([process.execPath, child, scenario, dir], {
    env: {
      PATH: process.env.PATH,
      HOME: os.homedir(),
      ...(report ? { OPENCODE_ERROR_REPORT_DSN: DSN, OPENCODE_ERROR_REPORTING: "1" } : { NODE_ENV: "test" }),
    },
    stdout: "pipe",
    stderr: "pipe",
  })
  const [code, stdout] = await Promise.all([proc.exited, new Response(proc.stdout).text()])
  return { code, stdout }
}

describe("ErrorReport.dsn", () => {
  test("is off unless a valid DSN is set, and off under bun test unless asked", () => {
    expect(ErrorReport.dsn({})).toBeUndefined()
    expect(ErrorReport.dsn({ OPENCODE_ERROR_REPORT_DSN: "not a url" })).toBeUndefined()
    expect(ErrorReport.dsn({ OPENCODE_ERROR_REPORT_DSN: "https://glitchtip.example/7" })).toBeUndefined()
    expect(ErrorReport.dsn({ OPENCODE_ERROR_REPORT_DSN: DSN })).toBe(DSN)
    expect(ErrorReport.dsn({ OPENCODE_ERROR_REPORT_DSN: DSN, NODE_ENV: "test" })).toBeUndefined()
    expect(ErrorReport.dsn({ OPENCODE_ERROR_REPORT_DSN: DSN, NODE_ENV: "test", OPENCODE_ERROR_REPORTING: "1" })).toBe(DSN)
    expect(ErrorReport.dsn({ OPENCODE_ERROR_REPORT_DSN: DSN, OPENCODE_ERROR_REPORTING: "0" })).toBeUndefined()
  })

  test("names the collector's envelope endpoint", () => {
    expect(ErrorReport.parseDsn("https://key@glitchtip.example/mount/42")).toEqual({
      envelopeUrl: "https://glitchtip.example/mount/api/42/envelope/",
      publicKey: "key",
    })
  })
})

describe("ErrorReport events", () => {
  test("carry the exception chain with home-scrubbed frames and nothing from the environment", () => {
    const home = os.homedir()
    const error = new Error(`failed reading ${home}/secret-project`, { cause: new TypeError("inner") })
    error.stack = [
      `Error: ${error.message}`,
      `    at load (${home}/src/opencode/packages/core/src/a.ts:3:5)`,
      `    at run (/repo/node_modules/effect/dist/b.js:1:1)`,
      `    at main (/$bunfs/root/opencode:10:2)`,
    ].join("\n")

    const event = ErrorReport.buildEvent({
      thrown: error, mechanism: "onuncaughtexception", handled: false, component: "opencode-cli",
      version: "1.2.3", timestampMs: 1_000, root: `${home}/src/opencode`,
    })

    expect(Object.keys(event).sort()).toEqual([
      "contexts", "environment", "event_id", "exception", "level", "logger", "platform", "release", "server_name", "tags", "timestamp",
    ])
    expect(event).toMatchObject({ level: "fatal", logger: "opencode-cli", release: "opencode@1.2.3", tags: { component: "opencode-cli" } })
    expect(Object.keys(event.contexts)).toEqual(["runtime"])
    const [cause, outer] = event.exception.values
    expect(cause).toMatchObject({ type: "TypeError", value: "inner" })
    expect(outer?.value).toBe("failed reading ~/secret-project")
    expect(outer?.stacktrace?.frames.map((frame) => [frame.filename, frame.in_app])).toEqual([
      ["/$bunfs/root/opencode", true],
      ["/repo/node_modules/effect/dist/b.js", false],
      ["packages/core/src/a.ts", true],
    ])
    expect(JSON.stringify(event)).not.toContain(home)
  })
})

describe("ErrorReport.flush", () => {
  test("delivers in order, drops what the collector rejects, and keeps the rest when it is down", async () => {
    const dir = await scratch()
    const statuses = [202, 400, 503]
    const bodies: string[] = []
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        bodies.push(`${request.headers.get("x-sentry-auth")}\n${await request.text()}`)
        return new Response(null, { status: statuses.shift() ?? 503 })
      },
    })
    cleanups.push(async () => void server.stop(true))
    const dsn = `http://key@127.0.0.1:${server.port}/9`
    for (const name of ["a", "b", "c", "d"])
      ErrorReport.spool({ schema: 1, dsn, event: ErrorReport.buildEvent({
        thrown: new Error(name), mechanism: "generic", handled: true, component: "test", version: "1", timestampMs: 1, eventId: name.repeat(32),
      }) }, dir)

    expect(await ErrorReport.flush(dir)).toEqual({ delivered: 1, rejected: 1, retained: 2 })
    expect((await spooled(dir)).map((record) => record.event.exception.values[0]?.value)).toEqual(["c", "d"])
    expect(bodies[0]).toContain("sentry_key=key")
    expect(bodies[0]?.split("\n")[1]).toBe(JSON.stringify({ event_id: "a".repeat(32), sent_at: JSON.parse(bodies[0]!.split("\n")[1]!).sent_at }))

    statuses.push(200, 200)
    expect(await ErrorReport.flush(dir)).toEqual({ delivered: 2, rejected: 0, retained: 0 })
    expect(await spooled(dir)).toEqual([])
  })
})

// Each case runs in its own process: the exit is the thing under test.
describe("ErrorReport process hooks", () => {
  test.each([
    ["an uncaught exception", "uncaught", "onuncaughtexception", "Error"],
    ["a rejection nobody handles", "rejection", "onunhandledrejection", "TypeError"],
  ])("%s still exits the process, and its event waits in the spool", async (_name, scenario, mechanism, type) => {
    const dir = await scratch()
    const off = await run(scenario, await scratch(), false)
    const on = await run(scenario, dir, true)

    expect(off.stdout).toBe("not installed\n")
    expect(on.code).toBe(1)
    const records = await spooled(dir)
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({ dsn: DSN, event: { level: "fatal", tags: { mechanism } } })
    expect(records[0]?.event.exception.values.at(-1)?.type).toBe(type)
    expect(JSON.stringify(records[0])).not.toContain(os.homedir())
  })

  test("an uncaught exception the process survives (serve has a handler) is reported as an error, not fatal", async () => {
    const dir = await scratch()
    const result = await run("handled-uncaught", dir, true)

    expect(result.code).toBe(0)
    expect((await spooled(dir)).map((record) => [record.event.level, record.event.exception.values[0]?.mechanism.handled])).toEqual([["error", true]])
  })

  test("a rejection the process handles itself is reported and survived", async () => {
    const dir = await scratch()
    const result = await run("handled-rejection", dir, true)

    expect(result.code).toBe(0)
    expect((await spooled(dir)).map((record) => record.event.level)).toEqual(["error"])
  })

  test.each(["other-reporter-first", "other-reporter-after"])(
    "beside another reporter (%s), an unhandled rejection still exits, reported once",
    async (scenario) => {
      const dir = await scratch()
      const result = await run(scenario, dir, true)

      expect(result.code).toBe(1)
      expect(await spooled(dir)).toHaveLength(1)
    },
  )

  test("an error loop is cut at its per-minute budget", async () => {
    const dir = await scratch()
    const result = await run("burst", dir, true)

    expect(result.code).toBe(0)
    expect(await spooled(dir)).toHaveLength(ErrorReport.MAX_EVENTS_PER_MINUTE)
  })
})
