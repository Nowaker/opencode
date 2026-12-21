import { expect } from "bun:test"
import { Effect } from "effect"
import { existsSync, readFileSync, realpathSync, renameSync, unlinkSync } from "node:fs"
import path from "node:path"
import { cliIt, testModelID } from "../../lib/cli-process"
import { pollWithTimeout } from "../../lib/effect"
import { testProviderConfig } from "../../lib/test-provider"

const root = path.resolve(import.meta.dir, "../../..")
const startup = "STARTUPCONTROL"
const transcript = (prefix: string) => Array.from({ length: 100 }, (_, n) => `${prefix}${n}`).join("\n\n")

const launch = Effect.fnUntraced(function* (home: string, provider: string) {
  const file = (name: string) => path.join(home, name)
  const config = file("tui.json")
  const socket = file("tmux.sock")
  const launcher = file("launch.sh")
  const tmuxConfig = file("tmux.conf")
  const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`
  const env = {
    HOME: home,
    PATH: process.env.PATH ?? "/usr/bin",
    LANG: "en_US.UTF-8",
    TMPDIR: home,
    XDG_CONFIG_HOME: file("config"),
    XDG_CACHE_HOME: file("cache"),
    XDG_DATA_HOME: file("data"),
    XDG_STATE_HOME: file("state"),
    OPENCODE_TEST_HOME: home,
    OPENCODE_DB: file("opencode.db"),
    OPENCODE_TOOLS_DATA_DIR: file("tools"),
    OPENCODE_PLUGINS_DATA_DIR: file("plugins"),
    VIBETERM_SETTINGS: file("settings.json"),
    OPENCODE_CONFIG_CONTENT: JSON.stringify({ ...testProviderConfig(provider), share: "disabled", snapshot: false }),
    OPENCODE_TUI_CONFIG: config,
    OPENCODE_AUTH_CONTENT: "{}",
    OPENCODE_DISABLE_PROJECT_CONFIG: "1",
    OPENCODE_DISABLE_AUTOUPDATE: "1",
    OPENCODE_DISABLE_AUTOCOMPACT: "1",
    OPENCODE_DISABLE_MODELS_FETCH: "1",
    OPENCODE_MODELS_PATH: path.join(root, "test/tool/fixtures/models-api.json"),
    BUN_RUNTIME_TRANSPILER_CACHE_PATH: file("bun-cache"),
    npm_config_offline: "true",
    NATIVE_ACTIVITY_TEST_DIR: home,
  }
  const argv = [process.execPath, "--no-env-file", "run", "src/boot.ts", home, "--model", testModelID, "--prompt", startup]
  yield* Effect.promise(() => Promise.all([
    Bun.write(config, JSON.stringify({ plugin: [path.join(root, "test/fixture/native-activity-probe.ts")] })),
    Bun.write(tmuxConfig, "set -g default-terminal tmux-256color\nset -g status off\nset -g remain-on-exit on\n"),
    Bun.write(launcher, `${Object.entries(env).map(([key, value]) => `export ${key}=${quote(value)}`).join("\n")}\ncd ${quote(root)}\nexec ${argv.map(quote).join(" ")}\n`),
  ]))
  const invoke = (...args: string[]) => Bun.spawnSync(["tmux", "-S", socket, "-f", tmuxConfig, ...args], {
    env: { HOME: home, PATH: env.PATH },
  })
  const tmux = (...args: string[]) => {
    const result = invoke(...args)
    if (result.exitCode !== 0) throw new Error(`scratch tmux ${args[0]}: ${result.stderr.toString()}`)
    return result.stdout.toString()
  }
  yield* Effect.acquireRelease(
    Effect.sync(() => tmux("new-session", "-d", "-s", "activity", "-x", "120", "-y", "40", "/bin/sh", launcher)),
    () => Effect.sync(() => invoke("kill-server")),
  )
  const screen = () => tmux("capture-pane", "-pt", "activity")
  const until = <A>(probe: () => A | undefined, what: string) =>
    pollWithTimeout(Effect.sync(probe), `Expected ${what}`, "25 seconds").pipe(
      Effect.mapError((error) => new Error(`${error.message}:\n${screen()}`)),
    )
  const read = (name: string) => existsSync(file(name)) ? readFileSync(file(name), "utf8") || undefined : undefined
  return {
    until,
    read,
    visible: (what: string, match = (text: string) => text.includes(what)) => until(() => {
      const text = screen()
      return match(text) ? text : undefined
    }, what),
    key: (key: string) => tmux("send-keys", "-t", "activity", key),
    input: (text: string) => tmux("send-keys", "-lt", "activity", text),
    paste: (text: string) => {
      tmux("set-buffer", "-b", "activity", text)
      tmux("paste-buffer", "-p", "-d", "-b", "activity", "-t", "activity")
    },
    command: Effect.fnUntraced(function* (command: string) {
      yield* Effect.promise(() => Bun.write(file("request.next"), command))
      renameSync(file("request.next"), file("request"))
      const result = yield* until(() => read("done"), `plugin command ${command}`)
      unlinkSync(file("done"))
      expect(result).toBe(command)
    }),
    events: () => (read("events") ?? "").split("\n").filter(Boolean).map((line): unknown => JSON.parse(line)),
  }
})

if (process.platform !== "win32") {
  cliIt.live("native PTY activity reports editor and scroll input without reporting injected or automatic changes", ({ home, llm }) =>
    Effect.gen(function* () {
      yield* llm.text(transcript("INITIALROW"))
      const tui = yield* launch(realpathSync(home), llm.url)
      expect(yield* tui.until(() => tui.read("capability"), "activity observer registration")).toBe("present")
      yield* tui.visible("INITIALROW99")
      yield* tui.command("route")
      const sessionID = tui.read("session")
      expect(sessionID).toMatch(/^ses_/)

      let count = 0
      const silent = (control: string) => expect(tui.events().slice(count), control).toEqual([])
      const observe = Effect.fnUntraced(function* (kind: string, session: string | null) {
        yield* tui.until(() => tui.events().length > count ? true : undefined, `${kind} activity`)
        expect(tui.events().slice(count)).toEqual([
          { kind, sessionID: session, atMs: expect.any(Number), keys: ["atMs", "kind", "sessionID"] },
        ])
        count++
      })
      silent("startup --prompt, session sync and sticky initial follow")

      tui.key("Up")
      yield* tui.visible("startup prompt restored to the composer", (text) => text.includes(startup) && text.includes("INITIALROW99"))
      silent("prompt history recall")
      yield* tui.command("append")
      yield* tui.visible(`APPENDCONTROL${startup}`)
      silent("injected append")
      yield* tui.command("replace")
      yield* tui.visible("REPLACECONTROL", (text) => text.includes("REPLACECONTROL") && !text.includes("APPENDCONTROL"))
      silent("plugin prompt.replace")
      yield* tui.command("stash")
      yield* tui.visible("stashed draft removed", (text) => !text.includes("REPLACECONTROL"))
      silent("prompt stash")
      yield* tui.command("pop")
      yield* tui.visible("REPLACECONTROL")
      silent("prompt stash restore")

      tui.input("Z")
      yield* tui.visible("REPLACECONTROLZ")
      yield* observe("prompt-draft", sessionID ?? null)

      tui.paste("PASTECONTROL")
      yield* tui.visible("REPLACECONTROLZPASTECONTROL")
      silent("legacy tmux paste-buffer -p")
      yield* llm.text(transcript("GROWTHROW"))
      tui.key("Enter")
      yield* tui.visible("sticky growth moved beyond the old tail", (text) => text.includes("GROWTHROW99") && !text.includes("INITIALROW99"))
      silent("Enter, sync and sticky follow of later response")

      const away = () => tui.visible("transcript viewport moved off the tail", (text) => text.includes("GROWTHROW") && !text.includes("GROWTHROW99"))
      yield* tui.command("page-up")
      yield* away()
      silent("programmatic page-up")
      yield* tui.command("last")
      yield* tui.visible("GROWTHROW99")
      silent("programmatic return to tail")

      tui.key("PPage")
      yield* away()
      yield* observe("transcript-scroll", sessionID ?? null)
      yield* tui.command("last")
      const bottom = yield* tui.visible("GROWTHROW99")
      silent("programmatic return after keyboard scroll")

      const row = bottom.split("\n").findIndex((line) => line.includes("GROWTHROW99"))
      tui.input(`\x1b[<64;20;${row + 1}M`)
      yield* away()
      yield* observe("transcript-scroll", sessionID ?? null)

      yield* tui.command("home")
      yield* tui.visible("home composer", (text) => !text.includes("GROWTHROW"))
      silent("route change to home")
      tui.input("Q")
      yield* tui.visible("unsent home draft", (text) => /^\s*[┃│▌▎]?\s*Q\s*$/m.test(text))
      yield* observe("prompt-draft", null)
    }), 150_000)
}
