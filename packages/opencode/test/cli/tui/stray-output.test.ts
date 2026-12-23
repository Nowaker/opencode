import { expect } from "bun:test"
import { Effect } from "effect"
import { mkdir, readdir, readFile, realpath, rm } from "node:fs/promises"
import path from "node:path"
import { stripVTControlCharacters } from "node:util"
import { cliIt, testModelID } from "../../lib/cli-process"
import { pollWithTimeout } from "../../lib/effect"
import { testProviderConfig } from "../../lib/test-provider"

const opencode = path.resolve(import.meta.dir, "../../..")
const markers = ["warning", "console", "stderr"].flatMap((kind) => [`stray-worker-${kind}-marker`, `stray-tui-${kind}-marker`])
const finalReply = "Stray output fixture finished"
const tmux = Bun.which("tmux")

const shellQuote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`

// Everything under the fixture home that the TUI wrote as a log.
async function logText(directory: string) {
  const root = path.join(directory, "data", "opencode", "log")
  const files = await readdir(root).catch(() => [])
  const texts = await Promise.all(files.map((file) => readFile(path.join(root, file), "utf8").catch(() => "")))
  return texts.join("\n")
}

if (process.platform !== "win32" && tmux) {
  cliIt.live(
    "a running TUI writes no warning, console line or stray stderr to the terminal, and logs all of them",
    ({ home, llm }) => Effect.gen(function* () {
      const directory = yield* Effect.promise(() => realpath(home))
      yield* Effect.promise(() => mkdir(path.join(directory, "tmp"), { recursive: true }))
      const done = path.join(directory, "tui-emitted")
      const raw = path.join(directory, "terminal.raw")
      const tuiConfig = path.join(directory, "tui.json")
      yield* Effect.promise(() => Bun.write(tuiConfig, JSON.stringify({
        plugin: [new URL("../../fixture/stray-output-tui.ts", import.meta.url).href],
      })))
      yield* llm.tool("stray_output", {})
      yield* llm.text(finalReply)

      const llmOrigin = new URL(llm.url).origin
      const env: Record<string, string> = {
        PATH: process.env.PATH ?? "",
        HOME: directory,
        PWD: directory,
        TMPDIR: path.join(directory, "tmp"),
        XDG_CONFIG_HOME: path.join(directory, "config"),
        XDG_CACHE_HOME: path.join(directory, "cache"),
        XDG_DATA_HOME: path.join(directory, "data"),
        XDG_STATE_HOME: path.join(directory, "state"),
        OPENCODE_TEST_HOME: directory,
        OPENCODE_TEST_MANAGED_CONFIG_DIR: path.join(directory, "managed"),
        OPENCODE_DB: path.join(directory, "opencode.db"),
        OPENCODE_TOOLS_DATA_DIR: path.join(directory, "tools"),
        OPENCODE_PLUGINS_DATA_DIR: path.join(directory, "plugins"),
        OPENCODE_CONFIG_CONTENT: JSON.stringify({
          ...testProviderConfig(llm.url),
          enabled_providers: ["test"],
          plugin: [new URL("../../fixture/stray-output-server.ts", import.meta.url).href],
          permission: { "*": "allow" },
          share: "disabled",
          snapshot: false,
        }),
        OPENCODE_TUI_CONFIG: tuiConfig,
        OPENCODE_AUTH_CONTENT: "{}",
        OPENCODE_DISABLE_PROJECT_CONFIG: "1",
        OPENCODE_DISABLE_DEFAULT_PLUGINS: "1",
        OPENCODE_DISABLE_EXTERNAL_SKILLS: "1",
        OPENCODE_DISABLE_AUTOUPDATE: "1",
        OPENCODE_DISABLE_AUTOCOMPACT: "1",
        OPENCODE_DISABLE_MODELS_FETCH: "1",
        OPENCODE_MODELS_PATH: path.join(opencode, "test/tool/fixtures/models-api.json"),
        BUN_RUNTIME_TRANSPILER_CACHE_PATH: path.join(directory, "bun-cache"),
        npm_config_offline: "true",
        npm_config_registry: llmOrigin,
        BUN_CONFIG_REGISTRY: llmOrigin,
        NATIVE_OWNER_TEST_ORIGINS: llmOrigin,
        STRAY_OUTPUT_TUI_DONE: done,
        TERM: "xterm-256color",
      }
      const script = path.join(directory, "run.sh")
      yield* Effect.promise(() => Bun.write(script, [
        "#!/bin/sh",
        // From the package, so bun reads its bunfig (the Solid JSX preload); the project is the argument.
        `cd ${shellQuote(opencode)}`,
        ...Object.entries(env).map(([key, value]) => `export ${key}=${shellQuote(value)}`),
        `exec ${[process.execPath, "--no-env-file", "--no-install",
          `--preload=${path.join(opencode, "test/fixture/native-owner-network.ts")}`,
          path.join(opencode, "src/boot.ts"), directory, "--model", testModelID, "--prompt", "Run the stray output fixture",
        ].map(shellQuote).join(" ")}`,
        "",
      ].join("\n")))

      // A throwaway tmux server: the TUI owns a real terminal, and the pane is what a person would see.
      const socket = `stray-output-${process.pid}-${Date.now()}`
      const run = (...args: string[]) => {
        const result = Bun.spawnSync([tmux!, "-L", socket, "-f", "/dev/null", ...args], { stdout: "pipe", stderr: "pipe" })
        if (result.exitCode !== 0) throw new Error(`tmux ${args[0]} failed: ${result.stderr.toString()}`)
        return result.stdout.toString()
      }
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          run("new-session", "-d", "-s", "tui", "-x", "120", "-y", "30", "sleep 600")
          run("set-option", "-g", "remain-on-exit", "on")
          run("pipe-pane", "-o", "-t", "tui", `cat >> ${shellQuote(raw)}`)
          run("respawn-pane", "-k", "-t", "tui", `sh ${shellQuote(script)}`)
          return run("display-message", "-p", "#{socket_path}").trim()
        }),
        // A server that died first never removes its socket file.
        (socketPath) => Effect.promise(async () => {
          Bun.spawnSync([tmux!, "-L", socket, "kill-server"], { stdout: "ignore", stderr: "ignore" })
          await rm(socketPath, { force: true })
        }),
      )
      const screen = () => run("capture-pane", "-p", "-t", "tui")
      // What the pane showed and the terminal received, for a failure message.
      const evidence = async () =>
        `pane ${run("display-message", "-p", "-t", "tui", "dead=#{pane_dead} status=#{pane_dead_status}").trim()}\n` +
        `screen:\n${screen()}\nterminal tail:\n${stripVTControlCharacters(await readFile(raw, "utf8").catch(() => "")).slice(-3000)}`

      yield* pollWithTimeout(
        Effect.promise(async () => (await Bun.file(done).exists()) || undefined),
        "the TUI plugin never saw the stray_output tool finish",
        "60 seconds",
      ).pipe(Effect.catch((error) => Effect.promise(evidence).pipe(Effect.flatMap((text) => Effect.fail(new Error(`${error.message}\n${text}`))))))
      yield* pollWithTimeout(
        Effect.sync(() => screen().includes(finalReply) || undefined),
        "the TUI never rendered the final reply",
        "30 seconds",
      ).pipe(Effect.catch((error) => Effect.promise(evidence).pipe(Effect.flatMap((text) => Effect.fail(new Error(`${error.message}\n${text}`))))))

      const visible = screen()
      const written = stripVTControlCharacters(yield* Effect.promise(() => readFile(raw, "utf8").catch(() => "")))
      expect(markers.filter((marker) => visible.includes(marker))).toEqual([])
      expect(markers.filter((marker) => written.includes(marker))).toEqual([])

      const logged = yield* pollWithTimeout(
        Effect.promise(async () => {
          const text = await logText(directory)
          return markers.every((marker) => text.includes(marker)) ? text : undefined
        }),
        "the log is missing stray output",
        "15 seconds",
      ).pipe(Effect.catch(() => Effect.promise(() => logText(directory))))
      expect(markers.filter((marker) => !logged.includes(marker))).toEqual([])
    }),
    180_000,
  )
}
