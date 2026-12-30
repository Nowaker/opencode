import { expect } from "bun:test"
import { Effect } from "effect"
import { chmod, mkdir, realpath } from "node:fs/promises"
import path from "node:path"
import { cliIt, testModelID } from "../../lib/cli-process"
import { pollWithTimeout } from "../../lib/effect"
import { testProviderConfig } from "../../lib/test-provider"

const opencode = path.resolve(import.meta.dir, "../../..")
const noWorker = path.resolve(import.meta.dir, "../../fixture/no-instant-worker.ts")
const tmux = Bun.which("tmux")
const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`

if (process.platform !== "win32" && tmux) {
  cliIt.live(
    "what is typed and pasted while tmux does not answer at startup is all in the prompt",
    ({ home, llm }) =>
      Effect.gen(function* () {
        const directory = yield* Effect.promise(() => realpath(home))
        const socket = path.join(directory, "s")
        const asked = path.join(directory, "asked")
        const silent = path.join(directory, "silent-tmux")
        const launcher = path.join(directory, "launch.sh")
        const tuiConfig = path.join(directory, "tui.json")
        const run = (...args: string[]) => {
          const result = Bun.spawnSync([tmux, "-S", socket, "-f", "/dev/null", ...args], {
            env: { PATH: process.env.PATH ?? "/usr/bin", HOME: directory, LANG: "en_US.UTF-8" },
          })
          if (result.exitCode !== 0) throw new Error(`tmux ${args[0]} failed: ${result.stderr.toString()}`)
          return result.stdout.toString()
        }
        const env: Record<string, string> = {
          PATH: process.env.PATH ?? "/usr/bin",
          HOME: directory,
          PWD: directory,
          TMPDIR: path.join(directory, "tmp"),
          LANG: "en_US.UTF-8",
          XDG_CONFIG_HOME: path.join(directory, "config"),
          XDG_CACHE_HOME: path.join(directory, "cache"),
          XDG_DATA_HOME: path.join(directory, "data"),
          XDG_STATE_HOME: path.join(directory, "state"),
          OPENCODE_TEST_HOME: directory,
          OPENCODE_DB: path.join(directory, "opencode.db"),
          OPENCODE_TOOLS_DATA_DIR: path.join(directory, "tools"),
          OPENCODE_PLUGINS_DATA_DIR: path.join(directory, "plugins"),
          OPENCODE_CONFIG_CONTENT: JSON.stringify({ ...testProviderConfig(llm.url), share: "disabled", snapshot: false }),
          OPENCODE_TUI_CONFIG: tuiConfig,
          OPENCODE_AUTH_CONTENT: "{}",
          OPENCODE_PURE: "1",
          OPENCODE_DISABLE_PROJECT_CONFIG: "1",
          OPENCODE_DISABLE_AUTOUPDATE: "1",
          OPENCODE_DISABLE_MODELS_FETCH: "1",
          OPENCODE_MODELS_PATH: path.join(opencode, "test/tool/fixtures/models-api.json"),
          BUN_RUNTIME_TRANSPILER_CACHE_PATH: path.join(directory, "bun-cache"),
          npm_config_offline: "true",
          VIBETERM_TMUX_BIN: silent,
        }
        const command = [process.execPath, "--no-env-file", `--preload=${noWorker}`, "src/boot.ts", directory, "--model", testModelID]
        const client = `${quote(tmux)} -S ${quote(socket)}`
        yield* Effect.promise(async () => {
          await mkdir(path.join(directory, "tmp"), { recursive: true })
          // Without the startup screen, text on screen is in the real prompt.
          await Bun.write(tuiConfig, JSON.stringify({ startup: { instant_prompt: false } }))
          // Types and pastes while opencode waits for it, then never answers.
          await Bun.write(silent, [
            "#!/bin/sh",
            "trap '' TERM",
            `${client} send-keys -t typing -l 'typed '`,
            `${client} set-buffer 'pasted ' \\; paste-buffer -p -t typing`,
            `${client} send-keys -t typing -l 'meanwhile'`,
            `echo "$@" >> ${quote(asked)}`,
            "exec sleep 600",
            "",
          ].join("\n"))
          await chmod(silent, 0o755)
          await Bun.write(launcher, [
            ...Object.entries(env).map(([key, value]) => `export ${key}=${quote(value)}`),
            `cd ${quote(opencode)}`,
            `exec ${command.map(quote).join(" ")}`,
            "",
          ].join("\n"))
        })
        yield* Effect.acquireRelease(
          Effect.sync(() => run("new-session", "-d", "-s", "typing", "-x", "100", "-y", "30", "sh", launcher)),
          () => Effect.sync(() => Bun.spawnSync([tmux, "-S", socket, "kill-server"])),
        )
        const screen = () => run("capture-pane", "-p", "-t", "typing")
        const until = <A>(probe: () => A | undefined | Promise<A | undefined>, what: string) =>
          pollWithTimeout(Effect.promise(async () => probe()), what, "45 seconds").pipe(
            Effect.mapError((error) => new Error(`${error.message}:\n${screen()}`)),
          )

        yield* until(async () => (await Bun.file(asked).exists()) || undefined, "opencode did not ask tmux")
        run("send-keys", "-t", "typing", "-l", " and after")
        const prompt = yield* until(() => screen().match(/┃ +(.*and after)/)?.[1], "the prompt did not show what was typed")
        expect(prompt).toBe("typed pasted meanwhile and after")
      }),
    180_000,
  )
}
