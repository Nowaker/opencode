import { expect, mock } from "bun:test"
import { writeFile } from "node:fs/promises"
import type { TuiPluginApi } from "@opencode-ai/plugin/tui"
import type { GlobalEvent, Session } from "@opencode-ai/sdk/v2"
import { InputRenderable, TextAttributes } from "@opentui/core"
import { createTestRenderer } from "@opentui/core/testing"
import { Effect } from "effect"
import { Global } from "@opencode-ai/core/global"
import type { BuiltinTuiPlugin } from "../../src/feature-plugins/builtins"
import type { ApprovedActivitySource } from "../../src/routes/session/approved-action"
import type { BashBackgroundOwner } from "../../src/routes/session/bash-background-action"
import type { NextTurnSource } from "../../src/component/prompt/next-turn"
import { tmpdir } from "./fixture"
import { pluginMeta, withSlots } from "./sidebar"
import { createTuiResolvedConfig } from "./tui-runtime"
import { createEventSource, createFetch, directory, json } from "./tui-sdk"

// A directory to keep the frames each scenario asserts on, as QA evidence.
const evidenceDir = process.env.OPENCODE_APPLY_REVERT_EVIDENCE
export const sessionID = "ses_apply_revert"
const created = 1_700_000_000_000
const model = { providerID: "test", modelID: "model" }
export const session: Session = {
  id: sessionID,
  title: "Apply revert",
  slug: sessionID,
  projectID: "proj_test",
  directory,
  version: "0.0.0-test",
  time: { created, updated: created },
}
const message = (id: string, at: number, text: string, parentID?: string) => ({
  info: parentID
    ? {
        id,
        sessionID,
        role: "assistant",
        parentID,
        mode: "build",
        agent: "build",
        ...model,
        path: { cwd: directory, root: directory },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { created: created + at, completed: created + at + 1 },
        finish: "stop",
      }
    : { id, sessionID, role: "user", agent: "build", model, time: { created: created + at } },
  parts: [{ id: `prt_${id}`, sessionID, messageID: id, type: "text", text, time: { start: created, end: created } }],
})
const transcript = [
  message("msg_0001", 1, "first question"),
  message("msg_0002", 2, "first answer", "msg_0001"),
  message("msg_0003", 4, "second question"),
  message("msg_0004", 5, "second answer", "msg_0003"),
]
export const forkID = "ses_fork"
export const forkPath = `/session/${sessionID}/fork`
export const revertPath = `/session/${sessionID}/revert`
export const summarizePath = `/session/${sessionID}/summarize`
export const applyPath = `/session/${sessionID}/revert/apply`
export const unrevertPath = `/session/${sessionID}/unrevert`
export const autoSwitchPath = `/session/${sessionID}/auto-switch`
export const cybersecPath = `/session/${sessionID}/cybersec-preservation`
// The requests the scenario answers through `rig.gate`, and whose bodies it reads.
const written = (method: string) => method === "POST" || method === "PUT"
// Every route that starts a turn on the server, and with it an LLM call.
const promptPaths = ["message", "prompt_async", "command", "shell"].map((route) => `/session/${sessionID}/${route}`)
export const ENTER = "\r"
const CTRL_P = "\x10"

export type Rig = ReturnType<typeof createRig>

/**
 * Runs the real TUI on a test renderer against a wire-level fake server, whose session is reverted to the second
 * prompt when `reverted`. The POSTs under test wait for the scenario to answer them through `rig.gate`. Once the
 * app exited, every request an action started has been made, so the log proves no turn was ever started, unless
 * the scenario starts `turns` itself.
 */
export async function withApp(
  options: {
    width: number
    /** Rows of the terminal; 40 unless a scenario needs more on screen at once. */
    height?: number
    reverted?: boolean
    mode?: "dark" | "light"
    turns?: boolean
    /** A second primary agent, `plan`, a subagent, `explore`, and a second model, `other`, with variants, to choose between. */
    choices?: boolean
    /** Every agent is pinned to `other` at `high`, which the engine applies to a prompt that names no variant. */
    pinned?: boolean
    /** Providers the server lists after `test`, to search and tell apart in a model list. */
    providers?: readonly { id: string; name: string; models: readonly { id: string; name: string; release_date: string }[] }[]
    /** Models the user had marked as favorites before the TUI started. */
    favorites?: readonly { providerID: string; modelID: string }[]
    /** Agents and models, by name or ID, the server no longer lists; read on every request, so a test can add to it. */
    gone?: string[]
    /** What model.json holds; a pipe, so that reading it takes until `after`. */
    lateModels?: { value: unknown; after: Promise<void> }
    /** The session behind `forkID` is a subagent of this one, whose screen has no prompt. */
    subagent?: boolean
    /** Answers `GET /session/{id}/auto-switch`; without it the engine is an older one that does not advertise it. */
    autoSwitch?: () => Response
    /** Answers `GET /session/{id}/cybersec-preservation`; without it the engine does not advertise it. */
    cybersecPreservation?: () => Response
    /** An engine that ignores `cut` and `exact`, as v2 and older ones do. */
    withoutMessageCut?: boolean
    /** The embedded owner's approved action activity; without it the TUI runs with no owner capability. */
    approvedAction?: ApprovedActivitySource
    /** The owner's move of a running Bash command to the background; without it the TUI offers none. */
    bashBackground?: BashBackgroundOwner
    /** The owner's next-turn override; without it the TUI offers none. */
    nextTurn?: NextTurnSource
    /** Built-in plugins to load, such as sidebar sections; the rig loads none by default. */
    plugins?: BuiltinTuiPlugin[]
    /** tui.json settings the scenario runs under, beside the defaults. */
    config?: Parameters<typeof createTuiResolvedConfig>[0]
    history?: (url: URL, messages: readonly (typeof transcript)[number][]) => Response | Promise<Response>
    forkHistory?: (messages: readonly (typeof transcript)[number][]) => Response
    /** The agent and model the server has on the session's row; none without it. */
    row?: Pick<Session, "agent" | "model">
    /** Messages the server holds that no page of `history` returned yet. */
    unread?: readonly { readonly info: { readonly id: string } }[]
    /** A message the server fails to read by its ID. */
    unreadable?: string
  },
  body: (rig: Rig) => Promise<void>,
) {
  await using tmp = await tmpdir()
  await Bun.write(`${tmp.path}/kv.json`, JSON.stringify(options.mode ? { theme_mode_lock: options.mode } : {}))
  if (options.favorites) await Bun.write(`${tmp.path}/model.json`, JSON.stringify({ favorite: options.favorites }))
  if (options.lateModels) {
    const { value, after } = options.lateModels
    await Bun.$`mkfifo ${tmp.path}/model.json`
    void after.then(() => writeFile(`${tmp.path}/model.json`, JSON.stringify(value)))
  }
  const setup = await createTestRenderer({ width: options.width, height: options.height ?? 40, useThread: false, autoFocus: false })
  const core = await import("@opentui/core")
  mock.module("@opentui/core", () => ({
    ...core,
    // The app's own mouse settings reach the test renderer, so its selections behave as they do on a terminal.
    createCliRenderer: async (config: { selectionStartsAnywhere?: boolean }) => {
      setup.renderer.selectionStartsAnywhere = config.selectionStartsAnywhere ?? false
      return setup.renderer
    },
  }))
  const server = {
    session: { ...session, ...options.row, revert: options.reverted ? { messageID: "msg_0003" } : undefined },
    messages: transcript,
  }
  const events = createEventSource()
  const requests: { method: string; path: string; search: string; body?: string }[] = []
  const gates = new Map<string, PromiseWithResolvers<Response>[]>()
  const checks = new Set<() => void>()
  const check = () => checks.forEach((run) => run())
  const calls = createFetch((url) => {
    if (url.pathname === "/session") return json([server.session])
    if (url.pathname === `/session/${sessionID}`) return json(server.session)
    // The empty session a fork leaves for.
    if (url.pathname === `/session/${forkID}`) return json({ ...server.session, id: forkID, ...(options.subagent ? { parentID: sessionID } : {}) })
    if (url.pathname === `/session/${forkID}/message`) return options.forkHistory?.(server.messages) ?? json([])
    if (url.pathname === `/session/${forkID}/todo` || url.pathname === `/session/${forkID}/diff`) return json([])
    if (url.pathname === `/session/${sessionID}/message`) return options.history?.(url, server.messages) ?? json(server.messages)
    if (url.pathname.startsWith(`/session/${sessionID}/message/`)) {
      if (options.unreadable && url.pathname.endsWith(`/${options.unreadable}`)) return json({}, { status: 500 })
      const found = [...server.messages, ...(options.unread ?? [])].find((item) => url.pathname.endsWith(`/${item.info.id}`))
      return found ? json(found) : json({ name: "NotFoundError", data: { message: "no such message" } }, { status: 404 })
    }
    if (url.pathname === `/session/${sessionID}/todo` || url.pathname === `/session/${sessionID}/diff`) return json([])
    if (url.pathname === "/global/health")
      return json({
        healthy: true,
        version: "0.0.0-test",
        sessionUnpauseSelection: true,
        ...(options.withoutMessageCut ? {} : { messageCut: 1 }),
        ...(options.autoSwitch ? { autoSwitch: 1 } : {}),
        ...(options.cybersecPreservation ? { cybersecPreservation: 1 } : {}),
      })
    if (url.pathname === autoSwitchPath && options.autoSwitch) return options.autoSwitch()
    if (url.pathname === cybersecPath && options.cybersecPreservation) return options.cybersecPreservation()
    if (url.pathname === "/agent")
      return json(
        ["build", ...(options.choices ? ["plan", "explore"] : [])].filter((name) => !options.gone?.includes(name)).map((name) => ({
          name,
          mode: name === "explore" ? "subagent" : "primary",
          permission: [],
          options: {},
          hidden: false,
          ...(options.pinned ? { model: { providerID: model.providerID, modelID: "other" }, variant: "high" } : {}),
        })),
      )
    if (url.pathname === "/config/providers")
      return json({
        providers: [
          {
            id: model.providerID,
            name: "Test",
            source: "config",
            env: [],
            options: {},
            models: {
              [model.modelID]: { id: model.modelID, name: "Model", providerID: model.providerID },
              ...(options.choices && !options.gone?.includes("other")
                ? {
                    other: {
                      id: "other",
                      name: "Other",
                      providerID: model.providerID,
                      variants: { high: {}, max: {} },
                    },
                  }
                : {}),
            },
          },
          ...(options.providers ?? []).map((provider) => ({
            id: provider.id,
            name: provider.name,
            source: "config",
            env: [],
            options: {},
            models: Object.fromEntries(provider.models.map((item) => [item.id, { ...item, providerID: provider.id }])),
          })),
        ],
        default: { [model.providerID]: model.modelID },
      })
  })
  const fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init)
      const call = {
        method: request.method,
        path: new URL(request.url).pathname,
        search: new URL(request.url).search,
        ...(written(request.method) ? { body: await request.clone().text() } : {}),
      }
      requests.push(call)
      check()
      if (!written(call.method)) return calls.fetch(input, init)
      const gate = gates.get(call.path)?.shift()
      const response = await (gate?.promise ?? json({ message: `unexpected ${call.method} ${call.path}` }, { status: 500 }))
      queueMicrotask(check)
      return response
    },
    { preconnect: globalThis.fetch.preconnect },
  )
  // What the TUI copied, in order; the system clipboard is left alone.
  const copied: string[] = []
  const clipboard = {
    async write(text: string) {
      copied.push(text)
    },
  }
  const started = Promise.withResolvers<TuiPluginApi>()

  try {
    const { run } = await import("../../src/app")
    const task = Effect.runPromise(
      run({
        url: "http://test",
        directory,
        config: createTuiResolvedConfig({
          plugin_enabled: {},
          ...options.config,
          transcript: {
            bound_offscreen_history: process.env.OPENCODE_TEST_BOUND_OFFSCREEN_HISTORY === "1",
            ...options.config?.transcript,
          },
        }),
        fetch,
        events: events.source,
        approvedAction: options.approvedAction,
        bashBackground: options.bashBackground,
        nextTurn: options.nextTurn,
        clipboard,
        args: { continue: true },
        pluginHost: {
          async start(input) {
            const host = input.runtime.setupSlots(input.api)
            for (const plugin of options.plugins ?? [])
              await plugin.tui(withSlots(input.api, host, plugin.id), undefined, pluginMeta(plugin.id))
            started.resolve(input.api)
          },
          async dispose() {},
        },
      }).pipe(
        Effect.provide(
          Global.layerWith({
            home: tmp.path,
            data: tmp.path,
            cache: tmp.path,
            config: tmp.path,
            state: tmp.path,
            tmp: tmp.path,
            bin: tmp.path,
            log: tmp.path,
            repos: tmp.path,
          }),
        ),
      ),
    )
    const api = await started.promise
    // Checks rerun on each drawn frame, focus change, fetch and synced event: the moments the TUI can change.
    setup.renderer.on("frame", check)
    setup.renderer.on("focused_renderable", check)
    for (const type of ["session.updated", "session.status", "message.removed"] as const)
      api.event.on(type, () => queueMicrotask(check))
    const rig = createRig({ api, setup, server, requests, gates, checks, copied, emit: events.emit })
    await body(rig)
    // A prompt closed with text in it hands that text to the next one mounted, which is the next test's.
    const { generation, sha256, partsSha256 } = api.prompt.snapshot()
    api.prompt.replace({ generation, sha256, partsSha256, correlationId: "empty", text: "" })
    api.keymap.dispatchCommand("app.exit")
    await task
    setup.renderer.off("frame", check)
    setup.renderer.off("focused_renderable", check)
    if (!options.turns)
      expect(requests.filter((call) => call.method === "POST" && promptPaths.includes(call.path))).toEqual([])
    return rig
  } finally {
    if (!setup.renderer.isDestroyed) setup.renderer.destroy()
    mock.restore()
  }
}

export const rgb = (color: { r: number; g: number; b: number }) => [color.r, color.g, color.b].map((value) => Math.round(value * 255))

/** The revert card's text with its border and wrapping removed. */
export function cardText(frame: string) {
  const lines = frame.split("\n")
  const top = lines.findIndex((line) => line.includes("message reverted"))
  return lines
    .slice(
      top,
      lines.findIndex((line, index) => index > top && !line.includes("┃")),
    )
    .map((line) => line.replaceAll("┃", " ").trim())
    .join(" ")
    .replace(/\s+/g, " ")
}

function createRig(input: {
  api: TuiPluginApi
  setup: Awaited<ReturnType<typeof createTestRenderer>>
  server: { session: Session; messages: typeof transcript }
  requests: { method: string; path: string; search: string; body?: string }[]
  gates: Map<string, PromiseWithResolvers<Response>[]>
  checks: Set<() => void>
  copied: string[]
  emit: (event: GlobalEvent) => void
}) {
  const renderer = input.setup.renderer
  const frame = () => input.setup.captureCharFrame()
  const updates = { count: 0 }
  // Waits for the signal `start` subscribes to; the timeout only breaks a hung run and reports the last frame.
  const signal = (label: string, start: (done: () => void) => () => void) =>
    new Promise<void>((resolve, reject) => {
      const state = { settled: false, stop: () => {} }
      const finish = (error?: Error) => {
        if (state.settled) return
        state.settled = true
        clearTimeout(timer)
        state.stop()
        if (error) return reject(error)
        resolve()
      }
      const timer = setTimeout(() => finish(new Error(`timed out waiting for ${label}\n${frame()}`)), 15_000)
      const stop = start(() => finish())
      if (state.settled) return stop()
      state.stop = stop
    })
  const until = (label: string, probe: () => boolean) =>
    signal(label, (done) => {
      const run = () => probe() && done()
      input.checks.add(run)
      run()
      renderer.requestRender()
      return () => input.checks.delete(run)
    })
  // The stdin parser may hold a key back, so a press is done once the renderer dispatched every key in it.
  // Listening first sees each key before a handler can stop it.
  const press = (keys: string) =>
    signal(`${JSON.stringify(keys)} to be dispatched`, (done) => {
      const left = { count: keys.length }
      const seen = () => --left.count === 0 && done()
      renderer.keyInput.prependListener("keypress", seen)
      renderer.stdin.emit("data", Buffer.from(keys))
      return () => renderer.keyInput.off("keypress", seen)
    })
  const emit = (payload: GlobalEvent["payload"]) => input.emit({ directory, project: "proj_test", payload })
  const updated = (revert: Session["revert"]) => {
    input.server.session = { ...input.server.session, revert }
    const id = `evt_session_${++updates.count}`
    emit({ id, type: "session.updated", properties: { sessionID, info: input.server.session } })
  }
  return {
    api: input.api,
    mouse: input.setup.mockMouse,
    copied: input.copied,
    frame,
    until,
    press,
    /** A bracketed paste, which raises no keypress to wait for: wait for what it leaves in the prompt. */
    paste: (text: string) => void renderer.stdin.emit("data", Buffer.from(`\x1b[200~${text}\x1b[201~`)),
    filterFocused: () => renderer.currentFocusedRenderable instanceof InputRenderable,
    emit,
    updated,
    posts: (path: string, method = "POST") =>
      input.requests.filter((call) => call.method === method && call.path === path).length,
    bodies: (path: string, method = "POST") =>
      input.requests.flatMap((call) => (call.method === method && call.path === path ? [JSON.parse(call.body ?? "null")] : [])),
    /** The query of each POST to `path`. */
    queries: (path: string) =>
      input.requests.flatMap((call) => (call.method === "POST" && call.path === path ? [new URLSearchParams(call.search)] : [])),
    /** Holds the next POST or PUT to `path` until the scenario answers it. */
    gate(path: string) {
      const gate = Promise.withResolvers<Response>()
      input.gates.set(path, [...(input.gates.get(path) ?? []), gate])
      return gate
    },
    /** The foreground of one cell as 0-255 RGB, to tell which color a bar or label is drawn in. */
    cellColor(x: number, y: number) {
      const line = input.setup.captureSpans().lines[y]
      let column = 0
      for (const span of line?.spans ?? []) {
        if (column + span.width > x) return [span.fg.r, span.fg.g, span.fg.b].map((value) => Math.round(value * 255))
        column += span.width
      }
      throw new Error(`no cell at ${x},${y}:\n${frame()}`)
    },
    // `row` picks the line by another text on it, for a label that shows on more than one line.
    async click(label: string, row?: string) {
      const lines = frame().split("\n")
      const y = lines.findIndex((line) => line.includes(label) && (row === undefined || line.includes(row)))
      if (y === -1) throw new Error(`"${label}" is not on screen:\n${frame()}`)
      await input.setup.mockMouse.click(lines[y].indexOf(label) + 1, y, undefined, { delayMs: 0 })
    },
    /** Opens Message Actions from the button in the footer of the message or tool call `text` belongs to. */
    async actions(text: string) {
      const lines = frame().split("\n")
      const start = lines.findIndex((line) => line.includes(text))
      const y = lines.findIndex((line, index) => index >= start && line.includes("[ actions ]"))
      if (start === -1 || y === -1) throw new Error(`no actions button under "${text}":\n${frame()}`)
      await input.setup.mockMouse.click(lines[y].indexOf("[ actions ]") + 2, y, undefined, { delayMs: 0 })
      await until("the message menu", () => frame().includes("Message Actions"))
    },
    draft() {
      const snapshot = input.api.prompt.snapshot()
      return { sha256: snapshot.sha256, partsSha256: snapshot.partsSha256, input: input.api.prompt.read().input }
    },
    setDraft(text: string, promptParts?: ReturnType<TuiPluginApi["prompt"]["read"]>["parts"]) {
      const snapshot = input.api.prompt.snapshot()
      const guard = { generation: snapshot.generation, sha256: snapshot.sha256, partsSha256: snapshot.partsSha256 }
      expect(input.api.prompt.replace({ ...guard, correlationId: crypto.randomUUID(), text, promptParts }).status).toBe("accepted")
    },
    // Assistant text renders after the rest, moving what is below it, so the layout is final only once it shows.
    ready: (text: string) =>
      until(
        `"${text}", the first answer and a ready composer`,
        () => frame().includes(text) && frame().includes("first answer") && input.api.prompt.snapshot().ready,
      ),
    async palette(filter: string, found: boolean) {
      await press(CTRL_P)
      // The filter takes focus a tick after the dialog mounts; keys typed before that are lost.
      await until("the palette filter", () => renderer.currentFocusedRenderable instanceof InputRenderable)
      await press(filter)
      await until(`"${filter}" ${found ? "found" : "not found"}`, () => {
        const shown = frame()
        return shown.includes(filter) && shown.includes("No results found") !== found
      })
    },
    async closePalette() {
      input.api.ui.dialog.clear()
      await until("the palette to close", () => !frame().includes("Commands"))
    },
    /** What the server emits once applying a revert deleted the reverted messages, synced. */
    applied() {
      input.server.messages = transcript.slice(0, 2)
      emit({ id: "evt_removed_3", type: "message.removed", properties: { sessionID, messageID: "msg_0003" } })
      emit({ id: "evt_removed_4", type: "message.removed", properties: { sessionID, messageID: "msg_0004" } })
      updated(undefined)
      const synced = () =>
        input.api.state.session.messages(sessionID).length === 2 && !input.api.state.session.get(sessionID)?.revert
      return until(
        "the applied revert to sync and its card to go",
        () => synced() && !frame().includes("message reverted"),
      )
    },
    messageIDs: () => input.api.state.session.messages(sessionID).map((item) => item.id),
    hasBackground(text: string, row: string, color: Parameters<typeof rgb>[0]) {
      const expected = rgb(color).join(",")
      return input.setup.captureSpans().lines.some((line) =>
        line.spans.map((span) => span.text).join("").includes(row) &&
        line.spans.some((span) => span.text.includes(text) && rgb(span.bg).join(",") === expected),
      )
    },
    /** The cells drawn on `color` on the first line that holds `row`, as [column, width] pairs. */
    backgroundCells(row: string, color: Parameters<typeof rgb>[0]) {
      const expected = rgb(color).join(",")
      const line = input.setup.captureSpans().lines.find((item) => item.spans.map((span) => span.text).join("").includes(row))
      let column = 0
      return (line?.spans ?? []).flatMap((span) => {
        const start = column
        column += span.width
        return rgb(span.bg).join(",") === expected ? [[start, span.width]] : []
      })
    },
    /** The first drawn span holding `text` on the line that also holds `row`. */
    span(text: string, row = text) {
      const line = input.setup
        .captureSpans()
        .lines.find((item) => item.spans.map((span) => span.text).join("").includes(row) && item.spans.some((span) => span.text.includes(text)))
      return line?.spans.find((item) => item.text.includes(text))
    },
    /** That span's foreground, as 0-255 RGB. */
    fg(text: string, row = text) {
      const span = this.span(text, row)
      return span && rgb(span.fg)
    },
    /** The text of every crossed-out span on screen. */
    struck: () =>
      input.setup
        .captureSpans()
        .lines.flatMap((line) => line.spans)
        .filter((span) => (span.attributes & TextAttributes.STRIKETHROUGH) !== 0)
        .map((span) => span.text),
    theme: () => input.api.theme.current,
    async evidence(name: string) {
      if (!evidenceDir) return
      const span = input.setup
        .captureSpans()
        .lines.flatMap((line) => line.spans)
        .find((item) => item.text.includes("pply revert"))
      const color = span && [span.fg.r, span.fg.g, span.fg.b].map((value) => Math.round(value * 255))
      await Bun.write(`${evidenceDir}/${name}.txt`, `${frame()}\napply action fg: ${JSON.stringify(color)}\n`)
    },
  }
}
