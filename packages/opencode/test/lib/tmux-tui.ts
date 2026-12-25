import { Effect } from "effect"
import { mkdir } from "node:fs/promises"
import path from "node:path"
import { testModelID } from "./cli-process"
import { pollWithTimeout } from "./effect"
import { testProviderConfig } from "./test-provider"

const opencode = path.resolve(import.meta.dir, "../..")

/**
 * The real TUI in a throwaway tmux server, so TMUX and TMUX_PANE are real, with every store inside `directory`. It sends
 * `prompt` when it starts. `server` is the tmux to run the pane in; the TUI itself always finds its tmux on PATH.
 */
export const tmuxTui = Effect.fnUntraced(function* (input: {
  readonly directory: string
  readonly llmURL: string
  readonly prompt: string
  readonly env?: Record<string, string>
  /** More command line arguments, such as `--port`. */
  readonly args?: readonly string[]
  readonly server?: string
}) {
  const home = input.directory
  const server = input.server ?? "tmux"
  const socket = path.join(home, "tmux.sock")
  const config = path.join(home, "tmux.conf")
  const launcher = path.join(home, "launch.sh")
  const env = {
    PATH: process.env.PATH ?? "/usr/bin",
    HOME: home,
    PWD: home,
    TMPDIR: path.join(home, "tmp"),
    TZ: "UTC",
    LANG: "en_US.UTF-8",
    LC_ALL: "en_US.UTF-8",
    XDG_CONFIG_HOME: path.join(home, "config"),
    XDG_CACHE_HOME: path.join(home, "cache"),
    XDG_DATA_HOME: path.join(home, "data"),
    XDG_STATE_HOME: path.join(home, "state"),
    OPENCODE_TEST_HOME: home,
    OPENCODE_DB: path.join(home, "opencode.db"),
    OPENCODE_TOOLS_DATA_DIR: path.join(home, "tools"),
    OPENCODE_PLUGINS_DATA_DIR: path.join(home, "plugins"),
    OPENCODE_CONFIG_CONTENT: JSON.stringify({ ...testProviderConfig(input.llmURL), share: "disabled", snapshot: false }),
    OPENCODE_TUI_CONFIG: path.join(home, "tui.json"),
    OPENCODE_AUTH_CONTENT: "{}",
    OPENCODE_PURE: "1",
    OPENCODE_DISABLE_PROJECT_CONFIG: "1",
    OPENCODE_DISABLE_AUTOUPDATE: "1",
    OPENCODE_DISABLE_MODELS_FETCH: "1",
    OPENCODE_MODELS_PATH: path.join(opencode, "test/tool/fixtures/models-api.json"),
    BUN_RUNTIME_TRANSPILER_CACHE_PATH: path.join(home, "bun-cache"),
    npm_config_offline: "true",
    ...input.env,
  }
  const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`
  const command = [process.execPath, "--no-env-file", "run", "src/boot.ts", home, "--model", testModelID, "--prompt", input.prompt, ...(input.args ?? [])]
  yield* Effect.promise(() => Promise.all([
    mkdir(path.join(home, "tmp")),
    Bun.write(config, "set -g default-terminal tmux-256color\nset -s set-clipboard on\nset -g status off\n"),
    Bun.write(launcher, [
      ...Object.entries(env).map(([key, value]) => `export ${key}=${quote(value)}`),
      `cd ${quote(opencode)}`,
      `exec ${command.map(quote).join(" ")}`,
      "",
    ].join("\n")),
  ]))
  const tmux = (...args: string[]) => {
    const result = Bun.spawnSync([server, "-S", socket, "-f", config, ...args], { env: { PATH: env.PATH, HOME: home } })
    if (result.exitCode !== 0) throw new Error(`tmux ${args[0]} failed: ${result.stderr.toString()}`)
    return result.stdout.toString()
  }
  yield* Effect.acquireRelease(
    Effect.sync(() =>
      Number(tmux("new-session", "-d", "-P", "-F", "#{pane_pid}", "-s", "witness", "-x", "120", "-y", "40", "sh", launcher)),
    ),
    (tui) => Effect.gen(function* () {
      Bun.spawnSync([server, "-S", socket, "kill-server"])
      // It still writes its state on the way out, into a directory the test is about to remove.
      yield* pollWithTimeout(
        Effect.sync(() => (running(tui) ? undefined : true)),
        "the TUI outlived its tmux server",
        "15 seconds",
      )
    }).pipe(Effect.orDie),
  )
  const [pane, pid] = tmux("display-message", "-p", "-t", "witness", "#{pane_id} #{pid}").trim().split(" ")
  const screen = () => tmux("capture-pane", "-p", "-t", "witness")
  const until = <A>(probe: (text: string) => A | undefined, what: string) =>
    pollWithTimeout(Effect.sync(() => probe(screen())), `TUI did not show ${what}`, "45 seconds").pipe(
      Effect.mapError((error) => new Error(`${error.message}:\n${screen()}`)),
    )
  return {
    tmux,
    pane,
    pid: Number(pid),
    until,
    key: (name: string) => tmux("send-keys", "-t", "witness", name),
    /** A terminal attached to the server, as a person's is; what is written to it is typed. */
    attach: Effect.acquireRelease(
      Effect.sync(() =>
        Bun.spawn([server, "-S", socket, "attach-session", "-t", "witness"], {
          env: { PATH: env.PATH, HOME: home, TERM: "xterm-256color", LC_ALL: env.LC_ALL },
          terminal: { cols: 120, rows: 40 },
        }),
      ),
      (client) => Effect.promise(async () => {
        client.kill("SIGKILL")
        await client.exited
        client.terminal?.close()
      }),
    ),
  }
})

function running(pid: number) {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}
