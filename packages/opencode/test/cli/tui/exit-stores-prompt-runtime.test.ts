import { expect } from "bun:test"
import { Database } from "bun:sqlite"
import { Effect } from "effect"
import { existsSync } from "node:fs"
import { realpath } from "node:fs/promises"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { cliIt } from "../../lib/cli-process"
import { pollWithTimeout } from "../../lib/effect"
import { testProviderConfig } from "../../lib/test-provider"
import { tmuxTui } from "../../lib/tmux-tui"

function freePort() {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() })
  server.stop(true)
  return String(server.port)
}

// With --port the TUI reaches its engine over HTTP, where canceling the request cancels the prompt.
for (const transport of process.platform === "win32" ? [] : ["in this process", "over --port"])
  cliIt.live(
    `a prompt the engine ${transport} is slow to take is stored when the TUI exits meanwhile`,
    ({ home, llm }) =>
      Effect.gen(function* () {
        const directory = yield* Effect.promise(() => realpath(home))
        const plugin = path.join(directory, "slow-engine.js")
        const reached = path.join(directory, "reached")
        const release = path.join(directory, "release")
        yield* Effect.promise(() =>
          Promise.all([
            Bun.write(path.join(directory, "tui.json"), "{}"),
            // Holds the prompt before it is stored, until the test has seen the TUI leave the screen.
            Bun.write(
              plugin,
              `export default async () => ({
                "chat.message": async (_, output) => {
                  if (!output.parts.some((part) => part.text === "carry on")) return
                  await Bun.write(${JSON.stringify(reached)}, "")
                  while (!(await Bun.file(${JSON.stringify(release)}).exists())) await Bun.sleep(5)
                },
              })`,
            ),
          ]),
        )
        yield* llm.text("first-reply")
        yield* llm.text("second-reply")
        const tui = yield* tmuxTui({
          directory,
          llmURL: llm.url,
          prompt: "Start",
          args: transport === "over --port" ? ["--hostname", "127.0.0.1", "--port", freePort()] : [],
          env: {
            OPENCODE_PURE: "0",
            OPENCODE_CONFIG_CONTENT: JSON.stringify({
              ...testProviderConfig(llm.url),
              share: "disabled",
              snapshot: false,
              plugin: [pathToFileURL(plugin).href],
            }),
          },
        })
        // The pane outlives the TUI, so its screen can still be asked about.
        tui.tmux("set-option", "-w", "-t", tui.pane, "remain-on-exit", "on")
        const ask = (format: string) => tui.tmux("display-message", "-p", "-t", tui.pane, format).trim()
        yield* tui.until((screen) => screen.includes("first-reply") || undefined, "first-reply")
        tui.tmux("send-keys", "-t", tui.pane, "-l", "carry on")
        yield* tui.until((screen) => screen.includes("carry on") || undefined, "carry on")
        tui.key("Enter")
        yield* pollWithTimeout(
          Effect.sync(() => existsSync(reached) || undefined),
          "the prompt did not reach the engine",
          "15 seconds",
        )

        process.kill(Number(ask("#{pane_pid}")), "SIGHUP")
        yield* pollWithTimeout(
          Effect.sync(() => ask("#{alternate_on}") === "0" || undefined),
          "the TUI did not leave the screen",
          "15 seconds",
        )
        yield* Effect.promise(() => Bun.write(release, ""))
        yield* pollWithTimeout(
          Effect.sync(() => ask("#{pane_dead}") === "1" || undefined),
          "the TUI did not exit",
          "15 seconds",
        )

        using db = new Database(path.join(directory, "opencode.db"), { readonly: true })
        const stored = db.query("select 1 from part where json_extract(data, '$.text') = 'carry on'").all()
        expect(stored).toHaveLength(1)
      }),
    120_000,
  )
