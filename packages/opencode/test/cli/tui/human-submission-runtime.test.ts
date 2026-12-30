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

function pauseNotices(database: string) {
  using db = new Database(database, { readonly: true })
  return db
    .query<{ action: string; origin: string }, []>(
      "select data ->> '$.metadata.pause.action' as action, data ->> '$.metadata.pause.source.origin' as origin from part where data ->> '$.metadata.pause.source.kind' = 'tui' order by time_created, id",
    )
    .all()
    .map((row) => [row.action, row.origin])
}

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

      cliIt.live(
        `/pause and /unpause by Enter from ${enter}, the palette and a click on the button, in ${server}`,
        ({ home, llm }) =>
          Effect.gen(function* () {
            const directory = yield* Effect.promise(() => realpath(home))
            yield* Effect.promise(() => Bun.write(path.join(directory, "tui.json"), "{}"))
            yield* llm.text("first-reply")
            const tui = yield* tmuxTui({ directory, llmURL: llm.url, prompt: "Start", server })
            const measures = tui.tmux("display-message", "-p", "#{input_provenance_version}").trim() === "1"
            const client = yield* tui.attach
            const typed = (text: string) => client.terminal?.write(text)
            const sent = (...args: string[]) => tui.tmux("send-keys", "-t", tui.pane, ...args)
            const cursor = () => Number(tui.tmux("input-coverage", "-t", tui.pane).match(/cursor (\d+)/)?.[1])
            // Runs `act` and waits until tmux has written the fences it leads to, 47 bytes each.
            const fences = Effect.fnUntraced(function* (count: number, act: () => void) {
              const before = measures ? cursor() : 0
              act()
              if (!measures) return
              yield* pollWithTimeout(
                Effect.sync(() => cursor() > before + 47 * count || undefined),
                `tmux wrote fewer than ${count} fences`,
                "15 seconds",
              )
            })
            const paused = (screen: string) => /paused +\/unpause/.test(screen)
            const press = () => (enter === "send-keys" ? sent("Enter") : typed("\r"))
            // Only the submitting key counts, so the text comes from the other source.
            const write = (text: string) => (enter === "send-keys" ? typed(text) : sent("-l", text))

            yield* tui.until((screen) => screen.includes("first-reply") || undefined, "first-reply")
            yield* fences(1, () => write("/"))
            write("pause")
            yield* tui.until((screen) => screen.includes("Pause after this step") || undefined, "the /pause entry")
            // One fence closes the measurement of this Enter, one opens the next.
            yield* fences(2, press)
            yield* tui.until((screen) => paused(screen) || undefined, "paused")
            write("/unpause")
            yield* tui.until((screen) => screen.includes("Unpause session") || undefined, "the /unpause entry")
            press()
            yield* tui.until((screen) => !paused(screen) || undefined, "unpaused")

            // The palette's Enter picks a command from a list; it says nothing about the pause itself.
            typed("\x10")
            yield* tui.until((screen) => screen.includes("Commands") || undefined, "the palette")
            typed("Pause after this step")
            yield* tui.until((screen) => screen.split("Pause after this step").length > 2 || undefined, "the palette entry")
            yield* fences(1, press)
            yield* tui.until((screen) => paused(screen) || undefined, "paused from the palette")

            const button = yield* tui.until((screen) => {
              const lines = screen.split("\n")
              const y = lines.findIndex(paused)
              return y === -1 ? undefined : { x: lines[y].indexOf("/unpause") + 3, y: y + 1 }
            }, "the button")
            typed(`\x1b[<0;${button.x};${button.y}M\x1b[<0;${button.x};${button.y}m`)
            yield* tui.until((screen) => !paused(screen) || undefined, "unpaused by the button")

            const origin = !measures ? "unknown" : enter === "send-keys" ? "untrusted" : "human"
            const clicked = measures ? "human" : "unknown"
            // An origin is recorded after its action, and measurements finish in the order of their keys.
            const notices = yield* pollWithTimeout(
              Effect.sync(() => {
                const found = pauseNotices(path.join(directory, "opencode.db"))
                return found.length === 4 && found[3][1] === clicked ? found : undefined
              }),
              "not every pause action left its notice",
              "15 seconds",
            )
            expect(notices).toEqual([
              ["pause", origin],
              ["unpause", origin],
              ["pause", "unknown"],
              ["unpause", clicked],
            ])
          }),
        120_000,
      )
    }
  }
}
