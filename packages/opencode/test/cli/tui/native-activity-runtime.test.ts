import { expect } from "bun:test"
import { Database, SQLiteError } from "bun:sqlite"
import { Effect } from "effect"
import { existsSync, readFileSync, realpathSync, renameSync, unlinkSync } from "node:fs"
import path from "node:path"
import { cliIt, testModelID } from "../../lib/cli-process"
import { pollWithTimeout } from "../../lib/effect"
import { testProviderConfig } from "../../lib/test-provider"

const root = path.resolve(import.meta.dir, "../../..")
const startup = "STARTUPCONTROL"
const transcript = (prefix: string) => Array.from({ length: 100 }, (_, n) => `${prefix}${n}`).join("\n\n")

const launch = Effect.fnUntraced(function* (home: string, provider: string, seed = true) {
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
    VIBETERM_MACHINE_ID: crypto.randomUUID(),
    VIBETERM_MACHINE_ID_PATH: file("machine-id"),
    VIBETERM_HOST_SHARED_DIR: file("shared"),
    VIBETERM_CONFIG: file("vibeterm.json"),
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
    ...(process.env.NATIVE_ACTIVITY_TOOLS_ROOT ? { NATIVE_ACTIVITY_TOOLS_ROOT: process.env.NATIVE_ACTIVITY_TOOLS_ROOT } : {}),
  }
  const argv = [process.execPath, "--no-env-file", "run", "src/boot.ts", home, "--model", testModelID, ...(seed ? ["--prompt", startup] : [])]
  const plugin = [path.join(root, "test/fixture/native-activity-probe.ts")]
  const tools = process.env.NATIVE_ACTIVITY_TOOLS_ROOT
  let collector: string | undefined
  if (tools) {
    plugin.unshift(path.join(tools, "opencode-vibeterm-route-plugin/index.ts"))
    yield* Effect.promise(() => Promise.all([
      Bun.write(env.VIBETERM_SETTINGS, JSON.stringify({ activity: { collect: true } })),
      Bun.write(env.VIBETERM_CONFIG, JSON.stringify({ directories: [home] })),
    ]))
    const migrated = Bun.spawnSync([
      process.execPath, "--no-env-file", "-e",
      `const { defaultCollectorPath, openCollector } = await import(process.argv[1]); const file = defaultCollectorPath(); openCollector(file).close(); console.log(file)`,
      path.join(tools, "_lib/vibeterm-collector/schema.ts"),
    ], { cwd: home, env })
    if (migrated.exitCode !== 0) throw new Error(`Scratch collector migration failed: ${migrated.stderr.toString()}`)
    collector = migrated.stdout.toString().trim()
    if (!collector.startsWith(`${env.OPENCODE_TOOLS_DATA_DIR}/`)) throw new Error("Expected an isolated collector path")
  }
  yield* Effect.promise(() => Promise.all([
    Bun.write(config, JSON.stringify({ plugin })),
    Bun.write(tmuxConfig, "set -g default-terminal tmux-256color\nset -g status off\nset -g remain-on-exit on\nset -g mouse on\nset -g destroy-unattached on\n"),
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
  // The person's terminal. It starts the server, which ends with it: a killed test run closes this terminal, and
  // destroy-unattached then takes the session, its OpenCode and the server along.
  const person = yield* Effect.acquireRelease(
    Effect.sync(() =>
      Bun.spawn(["tmux", "-S", socket, "-f", tmuxConfig, "new-session", "-s", "activity", "/bin/sh", launcher], {
        env: { HOME: home, PATH: env.PATH, LANG: env.LANG, TERM: "xterm-256color" },
        terminal: { cols: 120, rows: 40 },
      }),
    ),
    (client) =>
      Effect.sync(() => {
        invoke("kill-server")
        client.terminal?.close()
        client.kill()
      }),
  )
  yield* pollWithTimeout(
    Effect.sync(() => (invoke("has-session", "-t", "activity").exitCode === 0 ? true : undefined)),
    "Expected the scratch tmux session",
    "25 seconds",
  )
  const screen = () => tmux("capture-pane", "-pt", "activity")
  const until = <A>(probe: () => A | undefined, what: string, deadline: "25 seconds" | "60 seconds" = "25 seconds") =>
    pollWithTimeout(Effect.sync(probe), `Expected ${what}`, deadline).pipe(
      Effect.mapError((error) => new Error(`${error.message}:\n${screen()}`)),
    )
  const read = (name: string) => existsSync(file(name)) ? readFileSync(file(name), "utf8") || undefined : undefined
  return {
    collectorRows: collector ? () => {
      using db = new Database(collector, { readonly: true })
      return db.query<{ gesture: string; origin_machine_id: string }, []>(
        "SELECT gesture, origin_machine_id FROM activity_human_gesture ORDER BY seq",
      ).all().map((row) => ({ origin: row.origin_machine_id, gesture: JSON.parse(row.gesture) }))
    } : undefined,
    machineID: env.VIBETERM_MACHINE_ID,
    until,
    read,
    visible: (what: string, match = (text: string) => text.includes(what)) => until(() => {
      const text = screen()
      return match(text) ? text : undefined
    }, what),
    /** Keys and mouse reports as the terminal sends them. tmux send-keys would skip the terminal, so nobody pressed them. */
    press: (bytes: string) => person.terminal?.write(bytes),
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
  if (process.env.NATIVE_ACTIVITY_COLD === "1") for (const mode of ["Home draft", "session scroll"] as const) {
    cliIt.live(`cold first gesture: ${mode}`, ({ home, llm }) => Effect.gen(function* () {
      const directory = realpathSync(home)
      const session = mode === "session scroll"
      if (session) yield* llm.text(transcript("INITIALROW"))
      const tui = yield* launch(directory, llm.url, session)
      expect(yield* tui.until(() => tui.read("capability"), "native observer", "60 seconds")).toBe("present")
      const rows = tui.collectorRows
      if (!rows) throw new Error("Cold qualification requires the real Tools checkout")
      if (session) yield* tui.visible("INITIALROW99")
      yield* tui.command("append")
      yield* tui.visible("APPENDCONTROL")
      yield* tui.command("replace")
      yield* tui.visible("REPLACECONTROL", (screen) => screen.includes("REPLACECONTROL") && !screen.includes("APPENDCONTROL"))
      tui.press("\x1b[F")
      tui.paste("PASTECONTROL")
      yield* tui.visible("REPLACECONTROLPASTECONTROL")
      if (session) {
        yield* tui.command("page-up")
        yield* tui.visible("programmatic scroll", (screen) => screen.includes("INITIALROW") && !screen.includes("INITIALROW99"))
        yield* tui.command("last")
        yield* tui.visible("INITIALROW99")
        yield* tui.command("route")
      }
      expect(tui.events()).toEqual([])
      const sessionID = session ? tui.read("session") : null
      if (session && !sessionID) throw new Error("Missing session route")
      const kind = session ? "transcript-scroll" : "prompt-draft"
      if (session) {
        tui.press("\x1b[5~")
        yield* tui.visible("keyboard scroll", (screen) => screen.includes("INITIALROW") && !screen.includes("INITIALROW99"))
      } else {
        tui.press("Z")
        yield* tui.visible("REPLACECONTROLPASTECONTROLZ")
      }
      expect(tui.events()).toEqual([{ kind, sessionID, atMs: expect.any(Number), keys: ["atMs", "kind", "sessionID"] }])
      const recorded = yield* tui.until(() => {
        try {
          const found = rows()
          return found.length ? found : undefined
        } catch (error) {
          if (error instanceof SQLiteError && /^SQLITE_(BUSY|LOCKED)(_|$)/.test(error.code ?? "")) return undefined
          throw error
        }
      }, `first ${mode} collector row`)
      using db = new Database(path.join(directory, "opencode.db"), { readonly: true })
      const stored = sessionID ? db.query<{ directory: string; projectId: string }, [string]>(
        "SELECT directory, project_id AS projectId FROM session WHERE id = ?",
      ).get(sessionID) : null
      if (session) expect(stored?.directory).toBe(directory)
      expect(recorded).toEqual([{ origin: tui.machineID, gesture: {
        id: expect.stringMatching(/^[0-9a-f-]{36}$/), version: 1, surface: "tui", kind,
        atMs: Reflect.get(Object(tui.events()[0]), "atMs"),
        context: session ? { kind: "session", sessionId: sessionID, ...stored } : { kind: "global" },
      } }])
    }), 150_000)
  }
  cliIt.live("native PTY activity reports editor and scroll input without reporting injected or automatic changes", ({ home, llm }) =>
    Effect.gen(function* () {
      yield* llm.text(transcript("INITIALROW"))
      const directory = realpathSync(home)
      const tui = yield* launch(directory, llm.url)
      expect(yield* tui.until(() => tui.read("capability"), "activity observer registration", "60 seconds")).toBe("present")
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

      tui.press("\x1b[A")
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

      tui.press("Z")
      yield* tui.visible("REPLACECONTROLZ")
      yield* observe("prompt-draft", sessionID ?? null)

      tui.paste("PASTECONTROL")
      yield* tui.visible("REPLACECONTROLZPASTECONTROL")
      silent("legacy tmux paste-buffer -p")
      yield* llm.text(transcript("GROWTHROW"))
      tui.press("\r")
      yield* tui.visible("sticky growth moved beyond the old tail", (text) => text.includes("GROWTHROW99") && !text.includes("INITIALROW99"))
      silent("Enter, sync and sticky follow of later response")

      const away = () => tui.visible("transcript viewport moved off the tail", (text) => text.includes("GROWTHROW") && !text.includes("GROWTHROW99"))
      yield* tui.command("page-up")
      yield* away()
      silent("programmatic page-up")
      yield* tui.command("last")
      yield* tui.visible("GROWTHROW99")
      silent("programmatic return to tail")

      tui.press("\x1b[5~")
      yield* away()
      yield* observe("transcript-scroll", sessionID ?? null)
      yield* tui.command("last")
      const bottom = yield* tui.visible("GROWTHROW99")
      silent("programmatic return after keyboard scroll")

      const row = bottom.split("\n").findIndex((line) => line.includes("GROWTHROW99"))
      tui.press(`\x1b[<64;20;${row + 1}M`)
      yield* away()
      yield* observe("transcript-scroll", sessionID ?? null)

      yield* tui.command("last")
      yield* tui.visible("GROWTHROW99")
      yield* tui.command("previous-message")
      yield* away()
      silent("programmatic message navigation")
      yield* tui.command("last")
      yield* tui.visible("GROWTHROW99")
      const tail = () => tui.visible("GROWTHROW99")
      for (const [bytes, arrived] of [
        ["\x07", away], // ctrl+g: back to where the last jump started
        ["\x1b\x07", tail], // ctrl+alt+g: last message
        ["\x1b[1;5A", away], // ctrl+up: previous message
        ["\x1b[1;5B", tail], // ctrl+down: next message
      ] as const) {
        tui.press(bytes)
        yield* arrived()
        yield* observe("transcript-scroll", sessionID ?? null)
      }

      tui.press("\x10") // ctrl+p: command palette
      yield* tui.visible("Commands")
      silent("opening a dialog")
      tui.press("\x1b\x02") // ctrl+alt+b: page up, which closes the dialog
      yield* tui.visible("page up from a dialog", (text) => !text.includes("Commands") && !text.includes("GROWTHROW99"))
      yield* observe("transcript-scroll", sessionID ?? null)

      yield* tui.command("home")
      yield* tui.visible("home composer", (text) => !text.includes("GROWTHROW"))
      silent("route change to home")
      tui.press("Q")
      yield* tui.visible("unsent home draft", (text) => /^\s*[┃│▌▎]?\s*Q\s*$/m.test(text))
      yield* observe("prompt-draft", null)
      const readRows = tui.collectorRows
      if (!readRows) return
      using db = new Database(path.join(directory, "opencode.db"), { readonly: true })
      const stored = db.query<{ directory: string; projectId: string }, [string]>(
        "SELECT directory, project_id AS projectId FROM session WHERE id = ?",
      ).get(sessionID ?? "")
      expect(stored?.directory).toBe(directory)
      expect(stored?.projectId).toEqual(expect.any(String))
      // The recorder stores the start of an activity, then one event per 15 s, separately for each kind and session.
      const recorded = new Map<string, number>()
      const kept = tui.events().map((event) => Object(event)).filter(({ kind, sessionID, atMs }) => {
        const last = recorded.get(`${kind} ${sessionID}`)
        if (last !== undefined && atMs - last < 15_000) return false
        recorded.set(`${kind} ${sessionID}`, atMs)
        return true
      })
      const rows = yield* tui.until(() => {
        try {
          const current = readRows()
          return current.length === kept.length ? current : undefined
        } catch (error) {
          if (error instanceof SQLiteError && /^SQLITE_(BUSY|LOCKED)(_|$)/.test(error.code ?? "")) return undefined
          throw error
        }
      }, `${kept.length} gestures in the scratch collector`)
      expect(rows).toEqual(kept.map((event) => ({
        origin: tui.machineID,
        gesture: {
          id: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
          version: 1,
          surface: "tui",
          kind: event.kind,
          atMs: event.atMs,
          context: event.sessionID === null ? { kind: "global" } : { kind: "session", sessionId: sessionID, ...stored },
        },
      })))
      expect(new Set(rows.map(({ gesture }) => gesture.id)).size).toBe(kept.length)
    }), 150_000)
}
