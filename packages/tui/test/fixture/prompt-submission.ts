import { mock } from "bun:test"
import type { TuiPluginApi } from "@opencode-ai/plugin/tui"
import type { Event, GlobalEvent } from "@opencode-ai/sdk/v2"
import { createTestRenderer } from "@opentui/core/testing"
import { Effect } from "effect"
import { Global } from "@opencode-ai/core/global"
import { tmpdir } from "./fixture"
import { createTuiResolvedConfig } from "./tui-runtime"
import { createEventSource, createFetch, directory, json } from "./tui-sdk"

export const sessionID = "ses_prompt_footer"
export const session = {
  id: sessionID,
  title: "Prompt footer",
  slug: sessionID,
  projectID: "proj_test",
  directory,
  version: "0.0.0-test",
  time: { created: 1_700_000_000_000, updated: 1_700_000_000_000 },
}
/** A second, idle session of the same server. */
export const otherSession = { ...session, id: "ses_prompt_other", slug: "ses_prompt_other", title: "Another session" }
const model = { providerID: "test", modelID: "model" }

/** How long a prompt still sending waits before the footer says it is submitting. */
export const SLOW_SUBMIT_MS = 400
/** How long an accepted prompt whose exact readback failed waits before reading it again. */
export const READBACK_RETRY_MS = 5_000
/** How many exact readbacks an accepted prompt gets, the first one included, before it stops reading. */
export const READBACK_LIMIT = 24
/** How long the SDK waits before it attaches again after its event stream first ends. */
export const SSE_RETRY_MS = 1_000
/** How long the rig waits for something the app must do; only a run that would fail anyway gets this far. */
export const WAIT_MS = 20_000
// While a test body runs, no timer fires on elapsed time. Timers at least HELD_FROM_MS long wait for `advance`. Timers
// from GATED_FROM_MS (the home screen's 50 ms navigation, scroll settling) and the SDK's event batch, whatever its
// delay, fire only when the rig waits on the app. Shorter ones (render frames) stay real; none of them decides what
// happens to a submitted prompt.
const GATED_FROM_MS = 50
const HELD_FROM_MS = 300

export type Sent = { messageID: string; parts: { id?: string; type: string; text?: string; synthetic?: boolean }[] }
export const typed = (sent: Sent) => sent.parts.find((part) => part.type === "text" && !part.synthetic)
export const storedInfo = (sent: Sent, created = session.time.created + 1) => ({
  id: sent.messageID,
  sessionID,
  role: "user" as const,
  agent: "build",
  model,
  time: { created },
})
export const storedText = (sent: Sent) => ({
  id: typed(sent)?.id ?? "",
  sessionID,
  messageID: sent.messageID,
  type: "text" as const,
  text: typed(sent)?.text ?? "",
})
/** The prompt as the server reads it back by ID, stored at `created`. */
export const stored = (sent: Sent, created?: number) => ({ info: storedInfo(sent, created), parts: [storedText(sent)] })
export const notFound = () => json({ name: "NotFoundError", data: { message: "Message not found" } }, { status: 404 })
export const occurrences = (frame: string, text: string) => frame.split(text).length - 1
export const footer = (frame: string) => frame.split("\n").find((line) => line.includes("interrupt"))

/** A request the fake server holds until the test answers it. */
export type Held = {
  url: URL
  /** Resolves once the app has read the response body and run everything that read set off. */
  answer(response: Response): Promise<void>
}
export type HeldPrompt = Held & { sent: Sent }
export type HeldRead = Held & { messageID: string }
type Pushed = Extract<
  Event,
  {
    type:
      | "message.updated"
      | "message.removed"
      | "message.part.updated"
      | "message.part.removed"
      | "session.deleted"
      | "session.status"
      | "permission.asked"
      | "permission.replied"
  }
>

export type Rig = {
  api: TuiPluginApi
  input: Awaited<ReturnType<typeof createTestRenderer>>["mockInput"]
  /** Renders until the frame stops changing and returns it. */
  show(): Promise<string>
  /** Changes the terminal's width. */
  resize(width: number): void
  /** Publishes the event (over the HTTP event stream with `sse`) and resolves once the app has handled it. */
  emit(payload: Pushed): Promise<void>
  /** Fires the held timers due within `ms` and lets what they started run up to its next request. */
  advance(ms: number): Promise<void>
  submit(text: string): void
  /** The next prompt POST, held. */
  post(): Promise<HeldPrompt>
  /** The next exact readback of one message by ID, held. */
  read(): Promise<HeldRead>
  /** The next session history load, held; only with `hydrate`. */
  history(): Promise<Held>
  /** With `sse`: the server ends the open event stream; resolves once the SDK is waiting to attach again. */
  disconnect(): Promise<void>
  /** With `sse`: resolves once the next `/global/event` request has attached a fresh, empty stream. */
  attached(): Promise<void>
  prompts: Sent[]
  lookups: string[]
  /** Every `/global/event` request, with `sse`. */
  streams: URL[]
}

// Runs the TUI in a session whose turn is running, or on the home screen with `home`. Every prompt POST, exact
// readback and, with `hydrate`, history load waits for the test to answer it. With `sse` no event source is injected:
// the SDK subscribes to `/global/event` itself and the fake server streams events over that response.
export async function whileRunning(
  options: {
    config?: Parameters<typeof createTuiResolvedConfig>[0]
    home?: boolean
    hydrate?: boolean
    height?: number
    width?: number
    sse?: boolean
    /** Plugins that take a while to start, as real ones do: agents and models are loaded before the prompt mounts. */
    slowPlugins?: boolean
    /** Answers `GET /session/{id}`; the session itself without it. */
    session?: () => Response | Promise<Response>
    /** A second agent, `deep`, that brings a model of its own, `other`. */
    secondAgent?: boolean
    /** The variant `build` is pinned to with its model, which then has `high` and `max`. */
    pinned?: string
    /** Answers `GET /command`, the server's own commands; none without it. */
    commands?: () => Response | Promise<Response>
    /** Receives the body of each server command the TUI runs. */
    onCommand?: (body: string) => void
    /** Runs when the TUI shuts its plugins down. */
    onDispose?: (api: TuiPluginApi) => void | Promise<void>
    /** Told, before the server answers the prompts still open, whether the exit waits for them. */
    onExit?: (waits: boolean) => void
  },
  body: (rig: Rig) => Promise<void>,
) {
  await using tmp = await tmpdir()
  await Bun.write(`${tmp.path}/kv.json`, "{}")
  const setup = await createTestRenderer({ width: options.width ?? 120, height: options.height ?? 24, useThread: false })
  const core = await import("@opentui/core")
  mock.module("@opentui/core", () => ({ ...core, createCliRenderer: async () => setup.renderer }))
  const events = createEventSource()
  const prompts: Sent[] = []
  const lookups: string[] = []
  const streams: URL[] = []
  const posts = queue<HeldPrompt>()
  const unanswered: ((response: Response) => void)[] = []
  const reads = queue<HeldRead>()
  const loads = queue<Held>()
  const attaches = queue<URL>()
  const live = { stream: undefined as ReadableStreamDefaultController<Uint8Array> | undefined }
  const calls = createFetch(async (url, request) => {
    if (options.sse && url.pathname === "/global/event") {
      streams.push(url)
      attaches.put(url)
      // Each attach starts empty: nothing published while no stream was open is replayed.
      const own = { stream: undefined as ReadableStreamDefaultController<Uint8Array> | undefined }
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            own.stream = controller
            live.stream = controller
          },
          cancel() {
            if (live.stream === own.stream) live.stream = undefined
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      )
    }
    const at = `/session/${url.pathname.startsWith(`/session/${otherSession.id}`) ? otherSession.id : sessionID}`
    if (url.pathname === `${at}/command` && options.onCommand) {
      options.onCommand(await request.clone().text())
      return json({ info: storedInfo({ messageID: "msg_command", parts: [] }), parts: [] })
    }
    if (url.pathname === "/command" && options.commands) return options.commands()
    if (url.pathname === "/session") return json(request.method === "POST" ? session : [session, otherSession])
    if (url.pathname === "/session/status") return json({ [sessionID]: { type: "busy" } })
    if (url.pathname === `/session/${otherSession.id}`) return json(otherSession)
    if (url.pathname === `/session/${sessionID}/fork`) return json(otherSession)
    if (url.pathname === `/session/${sessionID}`) return options.session ? options.session() : json(session)
    if (url.pathname === `${at}/message` && url.searchParams.has("limit")) {
      if (!options.hydrate || at !== `/session/${sessionID}`) return json([])
      const load = withhold(url)
      loads.put(load.held)
      return load.response
    }
    if (url.pathname === `${at}/message`) {
      const sent: Sent = await request.clone().json()
      prompts.push(sent)
      const post = withhold(url)
      unanswered.push(post.answer)
      posts.put({ ...post.held, sent })
      return post.response
    }
    if (url.pathname.startsWith(`${at}/message/`)) {
      const messageID = url.pathname.split("/").at(-1) ?? ""
      lookups.push(messageID)
      const read = withhold(url)
      reads.put({ ...read.held, messageID })
      return read.response
    }
    if (url.pathname === `${at}/todo` || url.pathname === `${at}/diff`) return json([])
    if (url.pathname === "/agent")
      return json([
        { name: "build", mode: "primary", permission: [], options: {}, hidden: false, ...(options.pinned ? { model, variant: options.pinned } : {}) },
        ...(options.secondAgent
          ? [{ name: "deep", mode: "primary", permission: [], options: {}, hidden: false, model: { providerID: model.providerID, modelID: "other" } }]
          : []),
      ])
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
              [model.modelID]: { id: model.modelID, name: "Model", providerID: model.providerID, ...(options.pinned ? { variants: { high: {}, max: {} } } : {}) },
              ...(options.secondAgent ? { other: { id: "other", name: "Other", providerID: model.providerID } } : {}),
            },
          },
        ],
        default: { [model.providerID]: model.modelID },
      })
  })
  const publish = (payload: Pushed) => {
    const event: GlobalEvent = { directory, project: "proj_test", payload }
    if (!options.sse) return events.emit(event)
    if (!live.stream) throw new Error("no event stream is attached")
    live.stream.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`))
  }
  const started = Promise.withResolvers<TuiPluginApi>()
  const plugins: { api?: TuiPluginApi } = {}
  const { run } = await import("../../src/app")
  const show = async (passes = 8): Promise<string> => {
    await setup.renderOnce()
    const before = setup.captureCharFrame()
    await setup.renderOnce()
    const after = setup.captureCharFrame()
    return before === after || passes === 0 ? after : show(passes - 1)
  }
  // Installed before the app starts, so the SDK's event batch keeps this clock's timer functions.
  using timers = controlTimers()
  // Turns the host loop, firing the gated timers and event batches due at each turn, until `done` settles. A slow host
  // needs more turns, so only time ends the wait; the error shows the prompt, to tell a late answer from a lost key.
  const until = async <T>(done: Promise<T>, what: string): Promise<T> => {
    const state = { settled: false }
    const watched = done.finally(() => {
      state.settled = true
    })
    const deadline = performance.now() + WAIT_MS
    while (!state.settled) {
      if (performance.now() > deadline) throw new Error(`${what} never happened\n${await show()}`)
      timers.pump()
      await turn()
    }
    return watched
  }

  try {
    const task = Effect.runPromise(
      run({
        url: "http://test",
        directory,
        config: createTuiResolvedConfig({ plugin_enabled: {}, ...options.config }),
        fetch: calls.fetch,
        events: options.sse ? undefined : events.source,
        args: options.home ? {} : { continue: true },
        pluginHost: {
          async start(input) {
            for (let turns = options.slowPlugins ? 100 : 0; turns > 0; turns--) await turn()
            input.runtime.setupSlots(input.api)
            plugins.api = input.api
            started.resolve(input.api)
          },
          async dispose() {
            if (plugins.api) await options.onDispose?.(plugins.api)
          },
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
    // Startup is answered at once, so turns of the host loop bring it up; no step waits on elapsed time.
    const deadline = performance.now() + WAIT_MS
    while (true) {
      const frame = await show()
      if ((options.home || footer(frame)?.includes("esc interrupt")) && api.prompt.snapshot().ready) break
      if (performance.now() > deadline) throw new Error(`the TUI never became ready\n${frame}`)
      await turn()
    }
    if (options.sse) await until(attaches.take(), "the SDK's event stream to attach")
    timers.hold()
    try {
      await body({
        api,
        input: setup.mockInput,
        show,
        resize: (width) => setup.resize(width, options.height ?? 24),
        emit(payload) {
          // The app's own handlers subscribed first, so they have run when this one sees the event.
          const handled = new Promise<void>((resolve) => {
            const off = api.event.on(payload.type, (event) => {
              if (event !== payload && !(options.sse && sameEvent(event, payload))) return
              off()
              resolve()
            })
          })
          publish(payload)
          return until(handled, `the app to handle ${payload.type} ${payload.id}`)
        },
        async advance(ms) {
          timers.advance(ms)
          timers.pump()
          await turn()
        },
        submit(text) {
          const snapshot = api.prompt.snapshot()
          const guard = { generation: snapshot.generation, correlationId: `submit ${text}` }
          const replaced = api.prompt.replace({ ...guard, sha256: snapshot.sha256, partsSha256: snapshot.partsSha256, text })
          const submitted = api.prompt.submit({
            ...guard,
            sha256: replaced.snapshot.sha256,
            partsSha256: replaced.snapshot.partsSha256,
          })
          if (submitted.status !== "submitted") throw new Error(`the composer refused "${text}": ${submitted.status}`)
        },
        async disconnect() {
          const stream = live.stream
          if (!stream) throw new Error("no event stream is attached")
          // The SDK reads the end of its stream, then waits its first backoff before attaching again.
          const waiting = timers.armed(SSE_RETRY_MS)
          live.stream = undefined
          stream.close()
          await until(waiting, "the SDK to wait before attaching its event stream again")
        },
        async attached() {
          await until(attaches.take(), "the SDK to attach its event stream again")
        },
        post: () => until(posts.take(), "a prompt POST"),
        read: () => until(reads.take(), "an exact readback"),
        history: () => until(loads.take(), "a history load"),
        prompts,
        lookups,
        streams,
      })
    } finally {
      timers.release()
      api.keymap.dispatchCommand("app.exit")
      if (options.onExit) {
        const exit = { done: false }
        void task.finally(() => (exit.done = true)).catch(() => {})
        // Nothing but an answer or the held timer ends the wait, so more turns never make it look finished.
        for (let turns = 100; turns > 0; turns--) await turn()
        options.onExit(!exit.done)
      }
      // The app gives a prompt still being sent time to be stored, on a timer held here. The server ends that wait.
      unanswered.forEach((answer) => answer(new Response(null, { status: 503 })))
      await task
    }
  } finally {
    if (!setup.renderer.isDestroyed) setup.renderer.destroy()
    mock.restore()
  }
}

// An event read from the HTTP stream is parsed from JSON, so it is a copy of the published payload, never the object.
const sameEvent = (event: unknown, payload: Pushed) =>
  typeof event === "object" && event !== null && "id" in event && event.id === payload.id

// Every promise continuation already queued runs before the host's next macrotask.
const turn = () => new Promise((resolve) => setImmediate(resolve))

// The server's side of one held request: the app's fetch waits on `response` until the test answers.
function withhold(url: URL) {
  const response = Promise.withResolvers<Response>()
  const held: Held = {
    url,
    async answer(reply) {
      const read = Promise.withResolvers<void>()
      const text = reply.text.bind(reply)
      // The SDK reads every body, success or error, with text().
      reply.text = async () => {
        const body = await text()
        read.resolve()
        return body
      }
      response.resolve(reply)
      await read.promise
      await turn()
    },
  }
  return { response: response.promise, answer: response.resolve, held }
}

// Hands withheld requests to the test in arrival order, whether the test asks before or after one arrives.
function queue<Item>() {
  const arrived: Item[] = []
  const waiting: ((item: Item) => void)[] = []
  return {
    put(item: Item) {
      const take = waiting.shift()
      if (!take) return void arrived.push(item)
      take(item)
    },
    take(): Promise<Item> {
      const item = arrived.shift()
      if (item !== undefined) return Promise.resolve(item)
      return new Promise((resolve) => waiting.push(resolve))
    },
  }
}

type Timer = { handle: ReturnType<typeof setTimeout>; delay: number; due: number; run: () => void }

// The test's clock. It is installed before the app starts because the SDK's event batch keeps the setTimeout and
// clearTimeout it finds when it initializes; `hold` then installs the gate every later global lookup reaches. Through
// startup both pass every timer to the real clock. While the body runs, held timers fire on `advance` in due order (the
// ones they arm included), and gated timers, which include every short timer the event batch arms, fire on `pump`.
// The batch itself reads the real Date.now, so a pushed event either flushes at once or arms a gated timer; either way
// it reaches the app by the end of the next pump. From `release` (app exit) gated timers run on the real clock again.
function controlTimers() {
  const real = { set: globalThis.setTimeout, clear: globalThis.clearTimeout }
  const phase = { current: "startup" as "startup" | "body" | "exit" }
  const clock = { now: 0 }
  const gated = new Map<unknown, Timer>()
  const held = new Map<unknown, Timer>()
  const waits = new Set<{ delay: number; resolve: () => void }>()
  // Timers shorter than `floor` run on the real clock; the event batch's timer functions gate every delay.
  const lane = (floor: number) => (delay: number) => {
    if (phase.current === "startup") return undefined
    if (delay >= HELD_FROM_MS) return held
    if (phase.current === "body" && delay >= floor) return gated
    return undefined
  }
  const timer = (choose: (delay: number) => Map<unknown, Timer> | undefined) =>
    Object.assign((...args: Parameters<typeof setTimeout>) => {
      const [handler, delay = 0, ...rest] = args
      if (typeof handler !== "function") return real.set(...args)
      const target = choose(delay)
      if (!target) return real.set(...args)
      // A real timer that never fires stands in as the handle, so clearTimeout, unref and refresh work on it as usual.
      const handle = real.set(() => {}, 2_147_483_647)
      target.set(handle, { handle, delay, due: clock.now + delay, run: () => handler(...rest) })
      if (target === held)
        waits.forEach((wait) => {
          if (wait.delay !== delay) return
          waits.delete(wait)
          wait.resolve()
        })
      return handle
    }, real.set)
  const clear = Object.assign((...args: Parameters<typeof clearTimeout>) => {
    gated.delete(args[0])
    held.delete(args[0])
    real.clear(...args)
  }, real.clear)
  Object.assign(globalThis, { setTimeout: timer(lane(0)), clearTimeout: clear })
  const fire = (until: number) => {
    const next = [...held.values()].filter((timer) => timer.due <= until).sort((a, b) => a.due - b.due)[0]
    if (!next) return
    held.delete(next.handle)
    real.clear(next.handle)
    clock.now = next.due
    next.run()
    fire(until)
  }
  const drop = (pending: Map<unknown, Timer>) => {
    pending.forEach((timer) => real.clear(timer.handle))
    pending.clear()
  }
  return {
    /** From here on the body runs: global lookups reach the gate, and the event batch's timers wait for `pump`. */
    hold() {
      phase.current = "body"
      Object.assign(globalThis, { setTimeout: timer(lane(GATED_FROM_MS)) })
    },
    /** Fires the gated timers armed so far, shortest first; the ones they arm wait for the next pump. */
    pump() {
      if (phase.current !== "body") return
      ;[...gated.values()]
        .sort((a, b) => a.delay - b.delay)
        .forEach((timer) => {
          if (!gated.delete(timer.handle)) return
          real.clear(timer.handle)
          timer.run()
        })
    },
    advance(ms: number) {
      const until = clock.now + ms
      fire(until)
      clock.now = until
    },
    /** Resolves once a held timer of exactly `delay` is armed. */
    armed(delay: number) {
      const armed = Promise.withResolvers<void>()
      waits.add({ delay, resolve: armed.resolve })
      return armed.promise
    },
    release() {
      phase.current = "exit"
      drop(gated)
    },
    [Symbol.dispose]() {
      Object.assign(globalThis, { setTimeout: real.set, clearTimeout: real.clear })
      drop(gated)
      drop(held)
    },
  }
}
