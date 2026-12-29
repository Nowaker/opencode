import { expect } from "bun:test"
import { Database } from "bun:sqlite"
import { Effect } from "effect"
import { createServer, type Socket } from "node:net"
import { mkdir, realpath } from "node:fs/promises"
import path from "node:path"
import { cliIt, testModelID } from "../../lib/cli-process"
import { pollWithTimeout } from "../../lib/effect"
import { reply } from "../../lib/llm-server"
import { testProviderConfig } from "../../lib/test-provider"

// Real-entry witness: a real TUI in a throwaway tmux server (so TMUX/TMUX_PANE are real), the
// viewer zone delivered over the production socket protocol, and the process itself on UTC, so
// only the wire can make a written UTC time show on the viewer's clock.
const opencode = path.resolve(import.meta.dir, "../../..")
const full = "2026-11-29T05:57Z"
const short = "05:57Z"
const fullInstant = Date.parse("2026-11-29T05:57:00Z")
const prose = `Prose full ${full}; prose short ${short}. Code full \`${full}\` code short \`${short}\`.`
const question = {
  question: `Ship at ${full} or ${short}?`,
  header: "Deploy time",
  options: [
    { label: `At ${short}`, description: `Window opens ${full}` },
    { label: "Later", description: "Pick another time" },
  ],
}
const format = { date: "YYYY-MM-DD", time: "HH:mm" }

// What a written instant shows as on a viewer's clock with the fixture's datetime_format: the time
// and zone on the viewer's day or when it was written without a date, otherwise the date and time.
function shown(instant: number, zone: string, dated = true) {
  const parts = (at: number) =>
    Object.fromEntries(
      new Intl.DateTimeFormat("en-US", {
        timeZone: zone,
        hourCycle: "h23",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        timeZoneName: "short",
      })
        .formatToParts(at)
        .map((part) => [part.type, part.value]),
    )
  const at = parts(instant)
  const today = parts(Date.now())
  const clock = `${at.hour}:${at.minute}`
  if (!dated || (at.year === today.year && at.month === today.month && at.day === today.day))
    return `${clock} ${at.timeZoneName}`
  return `${at.year}-${at.month}-${at.day} ${clock}`
}

// The zone's offset for the short form is that of the message's UTC date.
const shortInstant = (createdAt: number) => Date.parse(`${new Date(createdAt).toISOString().slice(0, 10)}T05:57:00Z`)

const viewerWire = Effect.fnUntraced(function* (socketPath: string) {
  const subscriptions: unknown[] = []
  const clients = new Set<Socket>()
  let zone = "America/Chicago"
  const frame = () => JSON.stringify({ timeZone: zone }) + "\n"
  const server = createServer((socket) => {
    let pending = ""
    socket.on("data", (chunk) => {
      pending += chunk.toString()
      const end = pending.indexOf("\n")
      if (end === -1 || clients.has(socket)) return
      subscriptions.push(JSON.parse(pending.slice(0, end)))
      clients.add(socket)
      socket.write(frame())
    })
    socket.on("close", () => clients.delete(socket))
    socket.on("error", () => clients.delete(socket))
  })
  yield* Effect.acquireRelease(
    Effect.promise(() => new Promise<void>((resolve) => server.listen(socketPath, resolve))),
    () => Effect.promise(() => new Promise<void>((resolve) => {
      for (const client of clients) client.destroy()
      server.close(() => resolve())
    })),
  )
  // The receiver drops a zone not repeated within 20 seconds.
  yield* Effect.acquireRelease(
    Effect.sync(() => setInterval(() => clients.forEach((client) => client.write(frame())), 5_000)),
    (timer) => Effect.sync(() => clearInterval(timer)),
  )
  return {
    subscriptions: () => [...subscriptions],
    setZone: (next: string) => {
      zone = next
      for (const client of clients) client.write(frame())
    },
  }
})

const tmuxSession = Effect.fnUntraced(function* (home: string, env: Record<string, string>) {
  const socket = path.join(home, "tmux.sock")
  const config = path.join(home, "tmux.conf")
  const launcher = path.join(home, "launch.sh")
  const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`
  const command = [process.execPath, "--no-env-file", "run", "src/boot.ts", home, "--model", testModelID, "--prompt", "Show the times"]
  yield* Effect.promise(() => Promise.all([
    Bun.write(config, "set -g default-terminal tmux-256color\nset -s set-clipboard on\nset -g status off\n"),
    Bun.write(launcher, [
      ...Object.entries(env).map(([key, value]) => `export ${key}=${quote(value)}`),
      `cd ${quote(opencode)}`,
      `exec ${command.map(quote).join(" ")}`,
      "",
    ].join("\n")),
  ]))
  const tmux = (...args: string[]) => {
    const result = Bun.spawnSync(["tmux", "-S", socket, "-f", config, ...args], {
      env: { PATH: process.env.PATH ?? "/usr/bin", HOME: home },
    })
    if (result.exitCode !== 0) throw new Error(`tmux ${args[0]} failed: ${result.stderr.toString()}`)
    return result.stdout.toString()
  }
  yield* Effect.acquireRelease(
    Effect.sync(() => tmux("new-session", "-d", "-s", "witness", "-x", "120", "-y", "40", "sh", launcher)),
    () => Effect.sync(() => Bun.spawnSync(["tmux", "-S", socket, "kill-server"])),
  )
  const [pane, pid] = tmux("display-message", "-p", "-t", "witness", "#{pane_id} #{pid}").trim().split(" ")
  const screen = () => tmux("capture-pane", "-p", "-t", "witness")
  const until = <A>(probe: (text: string) => A | undefined, what: string) =>
    pollWithTimeout(Effect.sync(() => probe(screen())), `TUI did not show ${what}`, "45 seconds").pipe(
      Effect.mapError((error) => new Error(`${error.message}:\n${screen()}`)),
    )
  // SGR mouse reports, 1-based cells, written into the pane's input.
  const mouse = (code: number, x: number, y: number, release = false) =>
    tmux("send-keys", "-t", "witness", "-l", `\x1b[<${code};${x + 1};${y + 1}${release ? "m" : "M"}`)
  return {
    socket,
    pane,
    pid: Number(pid),
    screen,
    until,
    click: (x: number, y: number) => (mouse(0, x, y), mouse(0, x, y, true)),
    drag: (from: [number, number], to: [number, number]) => (
      mouse(0, ...from), mouse(32, ...to), mouse(0, ...to, true)
    ),
    key: (name: string) => tmux("send-keys", "-t", "witness", name),
    // OSC 52 from the app lands in a tmux paste buffer (set-clipboard on): an isolated clipboard.
    buffers: () => tmux("list-buffers").trim(),
    buffer: () => tmux("show-buffer"),
  }
})

function storedTexts(database: string) {
  using db = new Database(database, { readonly: true })
  return db
    .query<{ text: string }, []>("select json_extract(data, '$.text') as text from part where json_extract(data, '$.type') = 'text'")
    .all()
    .map((row) => row.text)
}

function find(text: string, needle: string): [number, number] | undefined {
  const lines = text.split("\n")
  const row = lines.findIndex((line) => line.includes(needle))
  if (row !== -1) return [lines[row]!.indexOf(needle), row]
}

const PROSE_LINE = /Prose full (.+?); prose short (.+?)\. Code full `?([^`\s]+)`? code short `?([^`\s]+?)`?\./

if (process.platform !== "win32") {
  cliIt.live(
    "a real session message and question show written UTC times on the wire viewer's clock",
    ({ home, llm }) =>
      Effect.gen(function* () {
        const directory = yield* Effect.promise(() => realpath(home))
        const database = path.join(directory, "opencode.db")
        const tuiConfig = path.join(directory, "tui.json")
        yield* Effect.promise(() => mkdir(path.join(directory, "tmp")))
        yield* Effect.promise(() => Bun.write(tuiConfig, JSON.stringify({ datetime_format: format })))
        const wire = yield* viewerWire(path.join(directory, "viewer.sock"))

        yield* llm.push(reply().text(prose).tool("question", { questions: [question] }))
        yield* llm.text("Answer received")
        const tui = yield* tmuxSession(directory, {
          PATH: process.env.PATH ?? "/usr/bin",
          HOME: directory,
          PWD: directory,
          TMPDIR: path.join(directory, "tmp"),
          TZ: "UTC",
          LANG: "en_US.UTF-8",
          LC_ALL: "en_US.UTF-8",
          XDG_CONFIG_HOME: path.join(directory, "config"),
          XDG_CACHE_HOME: path.join(directory, "cache"),
          XDG_DATA_HOME: path.join(directory, "data"),
          XDG_STATE_HOME: path.join(directory, "state"),
          OPENCODE_TEST_HOME: directory,
          OPENCODE_DB: database,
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
          VIBETERM_VIEWER_TIME_ZONE_SOCKET: path.join(directory, "viewer.sock"),
        })

        // The seated viewer subscribed for this pane of this tmux server.
        yield* tui.until((text) => (wire.subscriptions().length ? text : undefined), "a viewer-zone subscription")
        expect(wire.subscriptions()[0]).toEqual({ consumer: "viewer-time-zone", version: 1, pane: tui.pane, expectedPid: tui.pid })

        const created = Date.now()
        const chicagoShort = shown(shortInstant(created), "America/Chicago", false)
        // A markdown block first draws its unstyled source; times are converted once highlighting settles.
        const screen = yield* tui.until(
          (text) =>
            text.includes("Ship at") && text.match(PROSE_LINE)?.[1] === shown(fullInstant, "America/Chicago") ? text : undefined,
          "the localized message and question",
        )
        const [, proseFull, proseShort, codeFull, codeShort] = screen.match(PROSE_LINE)!
        expect({ proseFull, proseShort, codeFull, codeShort }).toEqual({
          proseFull: shown(fullInstant, "America/Chicago"),
          proseShort: chicagoShort,
          codeFull: full,
          codeShort: short,
        })
        expect(screen).toContain(`Ship at ${shown(fullInstant, "America/Chicago")} or ${chicagoShort}?`)
        expect(screen).toContain(`At ${chicagoShort}`)
        expect(screen).toContain(`Window opens ${shown(fullInstant, "America/Chicago")}`)
        // Localization is display-only: the stored part keeps what was written.
        expect(storedTexts(database)).toContain(prose)

        // A new zone on the wire redraws the same rows.
        wire.setZone("Asia/Tokyo")
        const tokyo = `Prose full ${shown(fullInstant, "Asia/Tokyo")}; prose short ${shown(shortInstant(created), "Asia/Tokyo", false)}.`
        yield* tui.until((text) => (text.includes(tokyo) ? text : undefined), "the Tokyo redraw")
        wire.setZone("America/Chicago")
        const back = yield* tui.until((text) => (text.includes(`Prose full ${shown(fullInstant, "America/Chicago")};`) ? text : undefined), "the Chicago redraw")

        // Click detail on the short time: what was written and the viewer's clock, with no date and no UTC instant.
        const shortAt = find(back, `prose short ${chicagoShort}`)!
        tui.click(shortAt[0] + "prose short ".length, shortAt[1])
        const detail = yield* tui.until((text) => (text.includes(`Written: ${short}`) ? text : undefined), "the time detail")
        expect(detail).toContain(`Your time: ${chicagoShort} (America/Chicago)`)
        expect(detail).toMatch(/Date: not written\s/)
        expect(detail).not.toContain("UTC: ")
        tui.key("Escape")

        // Copy-on-select of the localized row puts the written source on the (tmux) clipboard.
        const row = find(yield* tui.until((text) => (text.includes(`Written: ${short}`) ? undefined : text), "the detail closing"), "Prose full")!
        // The selection focus is a caret: it ends before the cell it is released on.
        tui.drag(row, [row[0] + `Prose full ${shown(fullInstant, "America/Chicago")}; prose short ${chicagoShort}.`.length, row[1]])
        const copied = yield* tui.until(() => (tui.buffers() ? tui.buffer() : undefined), "a copied selection")
        expect(copied).toBe(`Prose full ${full}; prose short ${short}.`)
      }),
    180_000,
  )
}
