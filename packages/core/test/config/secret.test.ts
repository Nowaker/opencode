import { describe, expect, test } from "bun:test"
import { ok } from "node:assert/strict"
import { watch } from "node:fs"
import { access, mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { inspect } from "node:util"
import { Effect } from "effect"
import {
  createSecretResolver,
  isSecretReference,
  resolveValue,
  secretName,
  SecretReferenceError,
} from "@opencode/core/config/secret"
import { tmpdir } from "../fixture/tmpdir"

const keyPath = "providers.example.settings.apiKey"

async function helper(home: string, body: string) {
  const bin = join(home, ".local", "bin")
  await mkdir(bin, { recursive: true })
  await writeFile(join(bin, "vibeterm-config-secret-resolve"), `#!/bin/sh\n${body}\n`, { mode: 0o700 })
}

async function expectReaped(home: string) {
  const pid = Number(await readFile(join(home, "pid"), "utf8"))
  ok(Number.isSafeInteger(pid) && pid > 0)
  expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }))
}

test.each(["a", "A9._-foo", "z".repeat(128)])("extracts the whole pointer name %s", (name) => {
  expect(secretName(`{secret:${name}}`)).toBe(name)
})

test.each([
  ["prefix-{secret:a}", false],
  ["{secret:a}-{secret:b}", false],
  ["{secret:a}\n", false],
  ["{secret:}", true],
  ["{secret:a\n}", true],
  ["{secret:å}", true],
  [`{secret:${"z".repeat(129)}}`, true],
] as const)("does not resolve malformed or embedded pointer %j", (value, envelope) => {
  expect(secretName(value)).toBeUndefined()
  expect(isSecretReference(value)).toBe(envelope)
})

describe("resolveValue", () => {
  test("passes the reference name and key path to the resolver", async () => {
    const calls: string[][] = []
    const value = await Effect.runPromise(
      resolveValue(
        async (name, path) => {
          calls.push([name, path])
          return "fixture-value"
        },
        "{secret:demo}",
        keyPath,
      ),
    )

    expect(value).toBe("fixture-value")
    expect(calls).toEqual([["demo", keyPath]])
  })

  test("fails a malformed reference as invalid without calling the resolver", async () => {
    const calls: string[] = []
    const failure = await Effect.runPromise(
      resolveValue(
        async (name) => {
          calls.push(name)
          return "unused"
        },
        "{secret:../x}",
        keyPath,
      ).pipe(Effect.flip),
    )

    expect(failure).toMatchObject({ path: keyPath, reason: "invalid" })
    expect(calls).toEqual([])
  })

  test("maps an unexpected resolver error to unavailable without its message", async () => {
    const failure = await Effect.runPromise(
      resolveValue(
        async () => {
          throw new Error("fixture-detail")
        },
        "{secret:demo}",
        keyPath,
      ).pipe(Effect.flip),
    )

    expect(failure).toMatchObject({ path: keyPath, reason: "unavailable" })
    expect(inspect(failure)).not.toContain("fixture-detail")
  })
})

describe.skipIf(process.platform === "win32")("native secret resolver", () => {
  test("rejects invalid names and pre-aborted calls without invoking the executable", async () => {
    await using home = await tmpdir()
    await helper(home.path, ": > invoked")
    const resolve = createSecretResolver({ home: home.path })

    for (const name of ["", "-flag", "../fixture", "a/b", "a;false", "a\n", "a\0", "z".repeat(129)]) {
      await expect(resolve(name, keyPath)).rejects.toMatchObject({ path: keyPath, reason: "invalid" })
    }
    await expect(resolve("demo", keyPath, AbortSignal.abort())).rejects.toMatchObject({ reason: "unavailable" })

    await expect(access(join(home.path, "invoked"))).rejects.toMatchObject({ code: "ENOENT" })
  })

  test("returns the exact UTF-8 payload from the fixed helper in its account home", async () => {
    await using home = await tmpdir()
    await helper(
      home.path,
      `
      [ "$#" = 1 ] && [ "$1" = demo.A-1_ ] && [ "$PWD" = "$HOME" ] || exit 2
      if IFS= read -r input; then exit 4; fi
      printf '\\357\\273\\277 \\t\\342\\230\\203\\r\\n\\n'
    `,
    )

    await expect(createSecretResolver({ home: home.path })("demo.A-1_", keyPath)).resolves.toBe("\uFEFF \t☃\r\n\n")
  })

  test("returns an empty string on successful empty stdout", async () => {
    await using home = await tmpdir()
    await helper(home.path, "exit 0")

    await expect(createSecretResolver({ home: home.path })("demo", keyPath)).resolves.toBe("")
  })

  test.each([
    [2, "invalid"],
    [3, "not-found"],
    [4, "unavailable"],
    [5, "invalid"],
    [12, "unavailable"],
  ] as const)("maps helper exit %i to %s without disclosing its streams or name", async (code, reason) => {
    await using home = await tmpdir()
    await helper(home.path, `printf fixture-stdout; printf fixture-stderr >&2; exit ${code}`)

    const failure: unknown = await createSecretResolver({ home: home.path })("fixture-secret-name", keyPath).catch(
      (error: unknown) => error,
    )

    ok(failure instanceof SecretReferenceError)
    expect(failure).toMatchObject({ name: "SecretReferenceError", path: keyPath, reason })
    expect(failure.cause).toBeUndefined()
    expect(inspect(failure)).not.toMatch(/fixture-(?:stdout|stderr|secret-name)/)
  })

  test("reports a missing executable as unavailable", async () => {
    await using home = await tmpdir()

    await expect(createSecretResolver({ home: home.path })("demo", keyPath)).rejects.toMatchObject({
      path: keyPath,
      reason: "unavailable",
    })
  })

  test("keeps absolute PATH entries and backend session context without searching relative PATH entries", async () => {
    await using home = await tmpdir()
    const tools = join(home.path, "tools")
    await mkdir(tools)
    await writeFile(join(home.path, "fixture-tool"), "#!/bin/sh\nprintf wrong\n", { mode: 0o700 })
    await writeFile(join(tools, "fixture-tool"), "#!/bin/sh\nprintf '%s' \"$DBUS_SESSION_BUS_ADDRESS\"\n", {
      mode: 0o700,
    })
    await helper(home.path, "exec fixture-tool")
    const path = process.env.PATH
    const dbus = process.env.DBUS_SESSION_BUS_ADDRESS

    const result = (() => {
      process.env.PATH = `:.:relative:${tools}:/usr/bin:/bin`
      process.env.DBUS_SESSION_BUS_ADDRESS = "unix:path=/fixture-bus"
      try {
        return createSecretResolver({ home: home.path })("demo", keyPath)
      } finally {
        if (path === undefined) delete process.env.PATH
        else process.env.PATH = path
        if (dbus === undefined) delete process.env.DBUS_SESSION_BUS_ADDRESS
        else process.env.DBUS_SESSION_BUS_ADDRESS = dbus
      }
    })()

    await expect(result).resolves.toBe("unix:path=/fixture-bus")
  })

  test("rejects success output that is not UTF-8", async () => {
    await using home = await tmpdir()
    await helper(home.path, "printf '\\303('")

    await expect(createSecretResolver({ home: home.path })("demo", keyPath)).rejects.toMatchObject({
      reason: "invalid",
    })
  })

  test("accepts exactly one MiB of raw stdout", async () => {
    await using home = await tmpdir()
    await helper(home.path, "exec /usr/bin/head -c 1048576 /dev/zero")

    const value = await createSecretResolver({ home: home.path })("demo", keyPath)

    expect(value).toHaveLength(1_048_576)
    expect(/[^\0]/.test(value)).toBe(false)
  })

  test("rejects stdout one byte above the raw limit", async () => {
    await using home = await tmpdir()
    await helper(home.path, "printf '\\303\\251'; exec /usr/bin/head -c 1048575 /dev/zero")

    await expect(createSecretResolver({ home: home.path })("demo", keyPath)).rejects.toMatchObject({
      reason: "invalid",
    })
  })

  test("kills and reaps a TERM-ignoring helper before rejecting a timeout", async () => {
    await using home = await tmpdir()
    await writeFile(
      join(home.path, "hold.js"),
      `
      import { writeFileSync } from "node:fs"
      process.on("SIGTERM", () => writeFileSync("term", ""))
      writeFileSync("pid", String(process.pid))
      setTimeout(() => writeFileSync("finished", ""), 2000)
    `,
    )
    await helper(home.path, `exec '${process.execPath.replaceAll("'", "'\\''")}' ./hold.js`)
    const resolve = createSecretResolver({ home: home.path, timeoutMs: 300 })

    await expect(resolve("demo", keyPath)).rejects.toMatchObject({ path: keyPath, reason: "unavailable" })

    await expectReaped(home.path)
    await expect(access(join(home.path, "term"))).rejects.toMatchObject({ code: "ENOENT" })
    await expect(access(join(home.path, "finished"))).rejects.toMatchObject({ code: "ENOENT" })
  })

  test("aborting a running helper reaps it without exposing the abort reason", async () => {
    await using home = await tmpdir()
    await helper(home.path, `printf '%s' "$$" > pid.new; /bin/mv pid.new pid; exec /bin/sleep 2`)
    const controller = new AbortController()
    const watcher = watch(home.path, (_event, filename) => {
      if (filename === "pid") controller.abort(Error("fixture-abort-reason"))
    })

    try {
      const failure: unknown = await createSecretResolver({ home: home.path })(
        "demo",
        keyPath,
        controller.signal,
      ).catch((error: unknown) => error)

      ok(failure instanceof SecretReferenceError)
      expect(failure).toMatchObject({ path: keyPath, reason: "unavailable" })
      expect(inspect(failure)).not.toContain("fixture-abort-reason")
      await expectReaped(home.path)
    } finally {
      watcher.close()
    }
  })
})
