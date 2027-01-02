import { mock } from "bun:test"
import type { TuiComposerDraft, TuiPluginApi, TuiPluginStatus } from "@opencode-ai/plugin/tui"
import type { Session } from "@opencode-ai/sdk/v2"
import { createTestRenderer, type MouseButton } from "@opentui/core/testing"
import { Effect } from "effect"
import { Global } from "@opencode-ai/core/global"
import { tmpdir } from "./fixture"
import { createTuiResolvedConfig } from "./tui-runtime"
import { createEventSource, createFetch, directory, json, type FetchHandler } from "./tui-sdk"
import type { ClipboardService } from "../../src/context/clipboard"
import type { BuiltinTuiPlugin } from "../../src/feature-plugins/builtins"
import { pluginMeta, withSlots } from "./sidebar"

const sessionID = "ses_prompt_app"
const session = {
  id: sessionID,
  title: "Prompt app",
  slug: sessionID,
  projectID: "proj_test",
  directory,
  version: "0.0.0-test",
  time: { created: 1_700_000_000_000, updated: 1_700_000_000_000 },
}
const model = { providerID: "test", modelID: "model" }

export async function wait(fn: () => boolean, timeout = 10_000) {
  const start = Date.now()
  while (!fn()) {
    if (Date.now() - start > timeout) throw new Error("timed out waiting for condition")
    await Bun.sleep(10)
  }
}

export type PromptRig = {
  api: TuiPluginApi
  renderer: Awaited<ReturnType<typeof createTestRenderer>>["renderer"]
  press(bytes: string): Promise<void>
  click(x: number, y: number, button?: MouseButton): Promise<void>
  // One turn of the wheel; `drawn` false goes on without waiting for the frame.
  scroll(x: number, y: number, direction: "up" | "down", drawn?: boolean): Promise<void>
  cursor(): { x: number; y: number; visible: boolean }
  frame(): string
  // Renders until the frame stops changing, for layout that follows measured sizes.
  settle(): Promise<string>
  text(): string
  parts(): TuiComposerDraft["parts"]
  paths: string[]
  emit: ReturnType<typeof createEventSource>["emit"]
}

// Runs the TUI in a session whose turn is running, or on the home screen with `home`, and hands the
// test its prompt to type and click in. `plugins` are built-in plugins to load, such as the home tips.
export async function withPrompt(
  body: (rig: PromptRig) => Promise<void>,
  options?: {
    width?: number
    height?: number
    config?: Parameters<typeof createTuiResolvedConfig>[0]
    home?: boolean
    // `--prompt`, on the home screen unless `args` opens a session.
    prompt?: string
    args?: { sessionID?: string; continue?: boolean; fork?: boolean }
    // Runs as soon as plugins could, with the home screen shown before the server's data is there (OPENCODE_FAST_BOOT).
    // `press` types without waiting for a frame.
    starting?: (rig: { api: TuiPluginApi; press(bytes: string): void; render(): Promise<void> }) => Promise<void>
    // The screen it starts on has no prompt to wait for.
    noPrompt?: boolean
    plugins?: BuiltinTuiPlugin[]
    // The TUI plugins the host says it loaded.
    status?: TuiPluginStatus[]
    kv?: Record<string, unknown>
    session?: Partial<Session>
    fetch?: FetchHandler
    // Without one the TUI writes the real clipboard of the machine the test runs on.
    clipboard?: ClipboardService
  },
) {
  await using tmp = await tmpdir()
  await Bun.write(`${tmp.path}/kv.json`, JSON.stringify(options?.kv ?? {}))
  const setup = await createTestRenderer({
    width: options?.width ?? 120,
    height: options?.height ?? 24,
    useThread: false,
  })
  // Answers the colour query as a dark terminal does. Unanswered, every start waits a second for it.
  setup.renderer.stdin.emit("data", Buffer.from("\x1b]10;#ffffff\x07\x1b]11;#000000\x07"))
  const core = await import("@opentui/core")
  mock.module("@opentui/core", () => ({ ...core, createCliRenderer: async () => setup.renderer }))
  const paths: string[] = []
  const events = createEventSource()
  const chat = { ...session, ...options?.session }
  const calls = createFetch(async (url, request) => {
    paths.push(url.pathname)
    const overridden = await options?.fetch?.(url, request)
    if (overridden) return overridden
    if (url.pathname === "/session") return json([chat])
    if (url.pathname === "/session/status") return json({ [sessionID]: { type: "busy" } })
    if (url.pathname === `/session/${sessionID}`) return json(chat)
    if (url.pathname === `/session/${sessionID}/message`) return url.searchParams.has("limit") ? json([]) : json({})
    if (url.pathname.startsWith(`/session/${sessionID}/message/`))
      return json({ name: "NotFoundError", data: { message: "Message not found" } }, { status: 404 })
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
  const fastBoot = process.env.OPENCODE_FAST_BOOT
  if (options?.starting) process.env.OPENCODE_FAST_BOOT = "1"
  const { run } = await import("../../src/app")
  const render = async () => {
    await setup.renderOnce()
    await setup.renderOnce()
  }

  try {
    const task = Effect.runPromise(
      run({
        url: "http://test",
        directory,
        config: createTuiResolvedConfig({ plugin_enabled: {}, ...options?.config }),
        fetch: calls.fetch,
        events: events.source,
        clipboard: options?.clipboard,
        args: options?.prompt ? { prompt: options.prompt, ...options.args } : options?.home ? {} : { continue: true },
        pluginHost: {
          async start(input) {
            const host = input.runtime.setupSlots(input.api)
            for (const plugin of options?.plugins ?? [])
              await plugin.tui(withSlots(input.api, host, plugin.id), undefined, pluginMeta(plugin.id))
            input.runtime.update({ status: options?.status })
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
    await options?.starting?.({ api, render, press: (bytes) => void setup.renderer.stdin.emit("data", Buffer.from(bytes)) })
    await wait(() => {
      void render()
      return options?.noPrompt || api.prompt.snapshot().ready
    })
    const press = async (bytes: string) => {
      setup.renderer.stdin.emit("data", Buffer.from(bytes))
      await Bun.sleep(30)
      await render()
    }
    try {
      await body({
        api,
        renderer: setup.renderer,
        press,
        async click(x, y, button) {
          await setup.mockMouse.click(x, y, button)
          await Bun.sleep(30)
          await render()
        },
        async scroll(x, y, direction, drawn = true) {
          await setup.mockMouse.scroll(x, y, direction)
          if (!drawn) return
          await Bun.sleep(30)
          await render()
        },
        cursor() {
          const { x, y, visible } = setup.renderer.getCursorState()
          return { x, y, visible }
        },
        frame: () => setup.captureCharFrame(),
        async settle() {
          let last = ""
          for (let attempt = 0; attempt < 50; attempt++) {
            await Bun.sleep(10)
            await render()
            const frame = setup.captureCharFrame()
            if (frame === last) return frame
            last = frame
          }
          return last
        },
        text: () => api.prompt.read().input,
        parts: () => JSON.parse(JSON.stringify(api.prompt.read().parts)),
        paths,
        emit: events.emit,
      })
    } finally {
      // A prompt that unmounts with text hands it to the next one mounted in this process, in any test file.
      // Ctrl+C outside the prompt closes the TUI, which still reads as what the prompt held then.
      for (let attempt = 0; !setup.renderer.isDestroyed && api.prompt.read().input; attempt++) {
        if (attempt === 5) throw new Error("the prompt kept its text")
        await press("\x03")
      }
    }
    api.keymap.dispatchCommand("app.exit")
    await task
  } finally {
    if (!setup.renderer.isDestroyed) setup.renderer.destroy()
    mock.restore()
    if (fastBoot === undefined) delete process.env.OPENCODE_FAST_BOOT
    if (fastBoot !== undefined) process.env.OPENCODE_FAST_BOOT = fastBoot
  }
}
