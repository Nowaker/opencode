import { expect } from "bun:test"
import { Effect } from "effect"
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { cliIt, testModelID } from "../../lib/cli-process"
import { pollWithTimeout } from "../../lib/effect"
import { testProviderConfig } from "../../lib/test-provider"

type Line = { start: number; text?: string; ready?: boolean; started?: true; ended?: true; drawn?: true; replaced?: string }

// Bun's test terminal uses a POSIX PTY.
if (process.platform !== "win32") {
  cliIt.live(
    "Restart after a crash ends the plugins and starts them on the new screens",
    ({ home, llm }) =>
      Effect.gen(function* () {
        const root = path.resolve(import.meta.dir, "../../..")
        const log = path.join(home, "probe.log")
        const config = path.join(home, "tui.json")
        yield* Effect.promise(() => Bun.write(config, JSON.stringify({ plugin: [path.join(root, "test/fixture/crash-restart-probe.ts")] })))
        let output = ""
        const decoder = new TextDecoder()
        const child = yield* Effect.acquireRelease(
          Effect.sync(() =>
            Bun.spawn([process.execPath, "run", "src/boot.ts", home, "--model", testModelID], {
              cwd: root,
              env: {
                ...process.env,
                HOME: home,
                PWD: home,
                XDG_DATA_HOME: path.join(home, "data"),
                XDG_CACHE_HOME: path.join(home, "cache"),
                XDG_CONFIG_HOME: path.join(home, "config"),
                XDG_STATE_HOME: path.join(home, "state"),
                OPENCODE_TEST_HOME: home,
                OPENCODE_DB: path.join(home, "opencode.db"),
                OPENCODE_CONFIG_CONTENT: JSON.stringify(testProviderConfig(llm.url)),
                OPENCODE_TUI_CONFIG: config,
                OPENCODE_AUTH_CONTENT: "{}",
                OPENCODE_DISABLE_PROJECT_CONFIG: "1",
                OPENCODE_DISABLE_AUTOUPDATE: "1",
                OPENCODE_DISABLE_MODELS_FETCH: "1",
                CRASH_RESTART_LOG: log,
                TERM: "xterm-256color",
              },
              terminal: { cols: 120, rows: 40, data: (_, bytes) => void (output += decoder.decode(bytes, { stream: true })) },
            }),
          ),
          (child) =>
            Effect.promise(async () => {
              child.kill("SIGKILL")
              await child.exited
              child.terminal?.close()
            }),
        )
        const terminal = child.terminal
        if (!terminal) return yield* Effect.fail(new Error("test PTY did not open"))
        const lines = (): Line[] => existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []
        const until = (what: string, holds: () => boolean) =>
          pollWithTimeout(Effect.sync(() => holds() || undefined), `Expected ${what}`, "120 seconds").pipe(
            Effect.mapError((error) => new Error(`${error.message}\n${readable(lines())}\n${JSON.stringify(output.slice(-2000))}`)),
          )

        yield* until("a ready prompt", () => lines().some((line) => line.ready))
        terminal.write("crash now")
        yield* until("the crash screen", () => output.includes("Restart"))
        terminal.write("r")
        yield* until("the plugin on the new screens", () => lines().some((line) => line.start === 2 && line.ready && line.text === "crash now"))
        terminal.write(" again")
        yield* until("the plugin's own text in the new prompt", () => lines().some((line) => line.start === 2 && line.text === "from the plugin"))

        const said = lines()
        expect(said.filter((line) => line.started).map((line) => line.start)).toEqual([1, 2])
        expect(said.findIndex((line) => line.start === 1 && line.ended)).toBeLessThan(said.findIndex((line) => line.start === 2))
        expect(said.findLastIndex((line) => line.start === 1)).toBeLessThan(said.findIndex((line) => line.start === 2))
        expect(said.some((line) => line.start === 2 && line.drawn)).toBe(true)
        expect(said.flatMap((line) => line.replaced ?? [])).toEqual(["accepted"])
      }),
    400_000,
  )
}

const readable = (lines: Line[]) => lines.map((line) => JSON.stringify(line)).join("\n")
