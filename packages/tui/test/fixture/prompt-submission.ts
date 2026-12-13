import { mock, spyOn } from "bun:test"
import type { TuiPluginApi } from "@opencode-ai/plugin/tui"
import type { Event } from "@opencode-ai/sdk/v2"
import { createTestRenderer } from "@opentui/core/testing"
import { Effect } from "effect"
import { Global } from "@opencode-ai/core/global"
import { tmpdir } from "./fixture"
import { createTuiResolvedConfig } from "./tui-runtime"
import { createEventSource, createFetch, directory, json } from "./tui-sdk"

export const sessionID = "ses_prompt_footer"
const session = {
  id: sessionID,
  title: "Prompt footer",
  slug: sessionID,
  projectID: "proj_test",
  directory,
  version: "0.0.0-test",
  time: { created: 1_700_000_000_000, updated: 1_700_000_000_000 },
}
const model = { providerID: "test", modelID: "model" }

/** How long a prompt still sending waits before the footer says it is submitting. */
export const SLOW_SUBMIT_MS = 400
/** How long an accepted prompt whose exact readback failed waits before reading it again. */
export const READBACK_RETRY_MS = 5_000
// Timers at least this long wait for `advance`; shorter ones (render frames, spinners, the SDK's 100 ms event batch,
// the home screen's 50 ms navigation) stay real, and none of them decides what happens to a submitted prompt.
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
type MessageEvent = Extract<
  Event,
  { type: "message.updated" | "message.removed" | "message.part.updated" | "message.part.removed" }
>

export type Rig = {
  api: TuiPluginApi
  /** Renders until the frame stops changing and returns it. */
  show(): Promise<string>
  /** Resolves once the app has handled the event. */
  emit(payload: MessageEvent): Promise<void>
  /** Fires the held timers due within `ms` and lets what they started run up to its next request. */
  advance(ms: number): Promise<void>
  submit(text: string): void
  /** The next prompt POST, held. */
  post(): Promise<HeldPrompt>
  /** The next exact readback of one message by ID, held. */
  read(): Promise<HeldRead>
  /** The next session history load, held; only with `hydrate`. */
  history(): Promise<Held>
  prompts: Sent[]
  lookups: string[]
}

// Runs the TUI in a session whose turn is running, or on the home screen with `home`. Every prompt POST, exact
// readback and, with `hydrate`, history load waits for the test to answer it.
export async function whileRunning(
  options: {
    config?: Parameters<typeof createTuiResolvedConfig>[0]
    home?: boolean
    hydrate?: boolean
    height?: number
  },
  body: (rig: Rig) => Promise<void>,
) {
  await using tmp = await tmpdir()
  await Bun.write(`${tmp.path}/kv.json`, "{}")
  const setup = await createTestRenderer({ width: 120, height: options.height ?? 24, useThread: false })
  const core = await import("@opentui/core")
  mock.module("@opentui/core", () => ({ ...core, createCliRenderer: async () => setup.renderer }))
  const events = createEventSource()
  const prompts: Sent[] = []
  const lookups: string[] = []
  const posts = queue<HeldPrompt>()
  const reads = queue<HeldRead>()
  const loads = queue<Held>()
  const calls = createFetch(async (url, request) => {
    if (url.pathname === "/session") return json(request.method === "POST" ? session : [session])
    if (url.pathname === "/session/status") return json({ [sessionID]: { type: "busy" } })
    if (url.pathname === `/session/${sessionID}`) return json(session)
    if (url.pathname === `/session/${sessionID}/message` && url.searchParams.has("limit")) {
      if (!options.hydrate) return json([])
      const load = withhold(url)
      loads.put(load.held)
      return load.response
    }
    if (url.pathname === `/session/${sessionID}/message`) {
      const sent: Sent = await request.clone().json()
      prompts.push(sent)
      const post = withhold(url)
      posts.put({ ...post.held, sent })
      return post.response
    }
    if (url.pathname.startsWith(`/session/${sessionID}/message/`)) {
      const messageID = url.pathname.split("/").at(-1) ?? ""
      lookups.push(messageID)
      const read = withhold(url)
      reads.put({ ...read.held, messageID })
      return read.response
    }
    if (url.pathname === `/session/${sessionID}/todo` || url.pathname === `/session/${sessionID}/diff`) return json([])
    if (url.pathname === "/agent")
      return json([{ name: "build", mode: "primary", permission: [], options: {}, hidden: false }])
    if (url.pathname === "/config/providers")
      return json({
        providers: [
          {
            id: model.providerID,
            name: "Test",
            source: "config",
            env: [],
            options: {},
            models: { [model.modelID]: { id: model.modelID, name: "Model", providerID: model.providerID } },
          },
        ],
        default: { [model.providerID]: model.modelID },
      })
  })
  const started = Promise.withResolvers<TuiPluginApi>()
  const { run } = await import("../../src/app")
  const show = async (passes = 8): Promise<string> => {
    await setup.renderOnce()
    const before = setup.captureCharFrame()
    await setup.renderOnce()
    const after = setup.captureCharFrame()
    return before === after || passes === 0 ? after : show(passes - 1)
  }

  try {
    const task = Effect.runPromise(
      run({
        url: "http://test",
        directory,
        config: createTuiResolvedConfig({ plugin_enabled: {}, ...options.config }),
        fetch: calls.fetch,
        events: events.source,
        args: options.home ? {} : { continue: true },
        pluginHost: {
          async start(input) {
            input.runtime.setupSlots(input.api)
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
    // Startup is answered at once, so turns of the host loop bring it up; no step waits on elapsed time.
    const ready = async (turns: number): Promise<void> => {
      const frame = await show()
      if ((options.home || footer(frame)?.includes("esc interrupt")) && api.prompt.snapshot().ready) return
      if (turns === 0) throw new Error("the TUI never became ready")
      await turn()
      return ready(turns - 1)
    }
    await ready(1_000)
    using timers = controlTimers()
    try {
      await body({
        api,
        show,
        emit(payload) {
          // The app's own handlers subscribed first, so they have run when this one sees the event.
          const handled = new Promise<void>((resolve) => {
            const off = api.event.on(payload.type, (event) => {
              if (event !== payload) return
              off()
              resolve()
            })
          })
          events.emit({ directory, project: "proj_test", payload })
          return handled
        },
        async advance(ms) {
          timers.advance(ms)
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
        post: posts.take,
        read: reads.take,
        history: loads.take,
        prompts,
        lookups,
      })
    } finally {
      api.keymap.dispatchCommand("app.exit")
      await task
    }
  } finally {
    if (!setup.renderer.isDestroyed) setup.renderer.destroy()
    mock.restore()
  }
}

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
  return { response: response.promise, held }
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

// Holds the timers armed while a test body runs that are at least HELD_FROM_MS long, so prompt deadlines fire only
// when the test advances this clock, in due order, each timer they arm included.
function controlTimers() {
  const real = { set: globalThis.setTimeout, clear: globalThis.clearTimeout }
  const held = new Map<unknown, { handle: ReturnType<typeof setTimeout>; due: number; run: () => void }>()
  const clock = { now: 0 }
  const set = spyOn(globalThis, "setTimeout").mockImplementation(
    Object.assign((...args: Parameters<typeof setTimeout>) => {
      const [handler, delay = 0, ...rest] = args
      if (typeof handler !== "function" || delay < HELD_FROM_MS) return real.set(...args)
      // A real timer that never fires stands in as the handle, so clearTimeout, unref and refresh work on it as usual.
      const handle = real.set(() => {}, 2_147_483_647)
      held.set(handle, { handle, due: clock.now + delay, run: () => handler(...rest) })
      return handle
    }, real.set),
  )
  const clear = spyOn(globalThis, "clearTimeout").mockImplementation(
    Object.assign((...args: Parameters<typeof clearTimeout>) => {
      held.delete(args[0])
      real.clear(...args)
    }, real.clear),
  )
  const fire = (until: number) => {
    const next = [...held.values()].filter((timer) => timer.due <= until).sort((a, b) => a.due - b.due)[0]
    if (!next) return
    held.delete(next.handle)
    real.clear(next.handle)
    clock.now = next.due
    next.run()
    fire(until)
  }
  return {
    advance(ms: number) {
      const until = clock.now + ms
      fire(until)
      clock.now = until
    },
    [Symbol.dispose]() {
      set.mockRestore()
      clear.mockRestore()
      for (const timer of held.values()) real.clear(timer.handle)
      held.clear()
    },
  }
}
