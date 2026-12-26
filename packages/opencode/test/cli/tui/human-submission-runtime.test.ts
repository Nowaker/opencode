import { expect } from "bun:test"
import { Database } from "bun:sqlite"
import { Effect } from "effect"
import { realpath } from "node:fs/promises"
import path from "node:path"
import { cliIt } from "../../lib/cli-process"
import { pollWithTimeout } from "../../lib/effect"
import { tmuxTui } from "../../lib/tmux-tui"

// The tmux that keeps input provenance may not be the installed one; name a build of it here to run both.
const built = process.env.OPENCODE_TEST_PROVENANCE_TMUX

function unpauseSources(database: string) {
  using db = new Database(database, { readonly: true })
  return db
    .query<{ source: string }, []>(
      "select json_extract(data, '$.metadata.pause.source') as source from part where json_extract(data, '$.metadata.pause.action') = 'unpause'",
    )
    .all()
    .map((row) => JSON.parse(row.source))
}

if (process.platform !== "win32") {
  for (const server of ["tmux", ...(built ? [built] : [])]) {
    for (const enter of ["an attached terminal", "send-keys"]) {
      cliIt.live(
        `a prompt sent to a paused session by Enter from ${enter} in ${server}`,
        ({ home, llm }) =>
          Effect.gen(function* () {
            const directory = yield* Effect.promise(() => realpath(home))
            yield* Effect.promise(() => Bun.write(path.join(directory, "tui.json"), "{}"))
            yield* llm.text("first-reply")
            const tui = yield* tmuxTui({ directory, llmURL: llm.url, prompt: "Start", server })
            const provenance = tui.tmux("display-message", "-p", "#{input_provenance_version}").trim()
            if (server === built) expect(provenance).toBe("1")
            const client = yield* tui.attach
            const typed = (text: string) => client.terminal?.write(text)
            const sent = (...args: string[]) => tui.tmux("send-keys", "-t", tui.pane, ...args)
            const shown = (text: string) => tui.until((screen) => screen.includes(text) || undefined, text)

            yield* shown("first-reply")
            typed("/pause")
            yield* shown("/pause")
            const cursor = () => Number(tui.tmux("input-coverage", "-t", tui.pane).match(/cursor (\d+)/)?.[1])
            const before = provenance === "1" ? cursor() : 0
            typed("\r")
            yield* tui.until((screen) => /paused +\/unpause/.test(screen) || undefined, "paused")
            // A key read before the opening fence proves nothing. The fence is 47 bytes, far longer than an Enter.
            if (provenance === "1")
              yield* pollWithTimeout(
                Effect.sync(() => cursor() > before + 47 || undefined),
                "tmux wrote no opening fence",
                "15 seconds",
              )

            // Only the submitting key counts, so each case gets its text from the other source.
            yield* llm.text("second-reply")
            if (enter === "send-keys") typed("carry on")
            if (enter !== "send-keys") sent("-l", "carry on")
            yield* shown("carry on")
            if (enter === "send-keys") sent("Enter")
            if (enter !== "send-keys") typed("\r")
            const screen = yield* tui.until((text) => (text.includes("second-reply") ? text : undefined), "second-reply")

            const human = enter !== "send-keys" && provenance === "1"
            expect(unpauseSources(path.join(directory, "opencode.db"))).toEqual([
              { kind: "api", client: "prompt", ...(human && { origin: "human" }) },
            ])
            // The TUI drops the fence it asked for.
            expect(screen).not.toContain("9997")
            expect(screen).not.toContain("fence")
          }),
        120_000,
      )
    }
  }
}
