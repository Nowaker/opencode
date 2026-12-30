import { expect } from "bun:test"
import { Database } from "bun:sqlite"
import { Effect } from "effect"
import { createServer, type Socket } from "node:net"
import { realpath } from "node:fs/promises"
import path from "node:path"
import { cliIt } from "../../lib/cli-process"
import { reply } from "../../lib/llm-server"
import { tmuxTui } from "../../lib/tmux-tui"

// Real-entry witness: a real TUI in a throwaway tmux server (so TMUX/TMUX_PANE are real), the
// viewer zone delivered over the production socket protocol, and the process itself on UTC, so
// only the wire can make a written UTC time show on the viewer's clock.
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

const tmuxSession = Effect.fnUntraced(function* (input: Parameters<typeof tmuxTui>[0]) {
  const tui = yield* tmuxTui(input)
  // SGR mouse reports, 1-based cells, written into the pane's input.
  const mouse = (code: number, x: number, y: number, release = false) =>
    tui.tmux("send-keys", "-t", tui.pane, "-l", `\x1b[<${code};${x + 1};${y + 1}${release ? "m" : "M"}`)
  return {
    ...tui,
    click: (x: number, y: number) => (mouse(0, x, y), mouse(0, x, y, true)),
    drag: (from: [number, number], to: [number, number]) => (
      mouse(0, ...from), mouse(32, ...to), mouse(0, ...to, true)
    ),
    // OSC 52 from the app lands in a tmux paste buffer (set-clipboard on): an isolated clipboard.
    buffers: () => tui.tmux("list-buffers").trim(),
    buffer: () => tui.tmux("show-buffer"),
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
        yield* Effect.promise(() => Bun.write(path.join(directory, "tui.json"), JSON.stringify({ datetime_format: format })))
        const wire = yield* viewerWire(path.join(directory, "viewer.sock"))

        yield* llm.push(reply().text(prose).tool("question", { questions: [question] }))
        yield* llm.text("Answer received")
        const tui = yield* tmuxSession({
          directory,
          llmURL: llm.url,
          prompt: "Show the times",
          env: { VIBETERM_VIEWER_TIME_ZONE_SOCKET: path.join(directory, "viewer.sock") },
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
