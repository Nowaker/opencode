import { expect, mock, setDefaultTimeout, test } from "bun:test"
import type { TuiPluginApi } from "@opencode-ai/plugin/tui"
import { createTestRenderer } from "@opentui/core/testing"
import { Effect } from "effect"
import { Global } from "@opencode-ai/core/global"
import type { Info } from "../../../src/config"
import { tmpdir } from "../../fixture/fixture"
import { createTuiResolvedConfig } from "../../fixture/tui-runtime"
import { createEventSource, createFetch, directory, json } from "../../fixture/tui-sdk"

// Each case starts the whole app, which took over 5 s at load average 140.
setDefaultTimeout(30_000)

const sessionID = "ses_jump_bottom"
const session = {
  id: sessionID,
  title: "Jump to bottom",
  slug: sessionID,
  projectID: "proj_test",
  directory,
  version: "0.0.0-test",
  time: { created: 1_700_000_000_000, updated: 1_700_000_000_000 },
}
const model = { providerID: "test", modelID: "model" }

const transcript = Array.from({ length: 30 }, (_, index) => {
  const id = `msg_${String(index).padStart(4, "0")}`
  return {
    info: { id, sessionID, role: "user", agent: "build", model, time: { created: session.time.created + index } },
    parts: [
      {
        id: `prt_${String(index).padStart(4, "0")}`,
        sessionID,
        messageID: id,
        type: "text",
        text: [`turn ${index} opening`, `turn ${index} middle`, `turn ${index} closing`].join("\n"),
      },
    ],
  }
})

async function wait(fn: () => boolean, timeout = 5000) {
  const start = Date.now()
  while (!fn()) {
    if (Date.now() - start > timeout) throw new Error("timed out waiting for condition")
    await Bun.sleep(10)
  }
}

async function scrollUp(config: Info, act: (view: View) => Promise<void>) {
  await using tmp = await tmpdir()
  await Bun.write(`${tmp.path}/kv.json`, "{}")
  const setup = await createTestRenderer({ width: 80, height: 24, useThread: false })
  const core = await import("@opentui/core")
  mock.module("@opentui/core", () => ({ ...core, createCliRenderer: async () => setup.renderer }))
  const events = createEventSource()
  const calls = createFetch((url) => {
    if (url.pathname === "/session") return json([session])
    if (url.pathname === `/session/${sessionID}`) return json(session)
    if (url.pathname === `/session/${sessionID}/message`) return json(transcript)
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
  const frame = () => setup.captureCharFrame()

  try {
    const { run } = await import("../../../src/app")
    const task = Effect.runPromise(
      run({
        url: "http://test",
        directory,
        config: createTuiResolvedConfig({ plugin_enabled: {}, ...config }),
        fetch: calls.fetch,
        events: events.source,
        args: { continue: true },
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
    // The indicator follows the scroll position read on a drawn frame, so a change shows on the frame after it.
    const render = async () => {
      await setup.renderOnce()
      await setup.renderOnce()
    }
    const until = (fn: (frame: string) => boolean) =>
      wait(() => {
        void render()
        return fn(frame())
      })
    await until((value) => value.includes("turn 29 closing") && api.prompt.snapshot().ready)
    // Opening a session jumps to the bottom 50 ms later; let that land before scrolling up.
    await Bun.sleep(150)
    await render()
    expect(frame()).not.toContain("go to bottom")

    api.keymap.dispatchCommand("session.page.up")
    api.keymap.dispatchCommand("session.page.up")
    await act({ api, frame, render, until, emit: events.emit })
    api.keymap.dispatchCommand("app.exit")
    await task
  } finally {
    if (!setup.renderer.isDestroyed) setup.renderer.destroy()
    mock.restore()
  }
}

type View = {
  api: TuiPluginApi
  frame: () => string
  render: () => Promise<void>
  until: (fn: (frame: string) => boolean) => Promise<void>
  emit: ReturnType<typeof createEventSource>["emit"]
}

test("a scrolled-up transcript shows go to bottom, and messages_last hides it at the bottom", async () => {
  await scrollUp({}, async (view) => {
    await view.until((frame) => frame.includes("⇊ go to bottom ⇊"))
    expect(view.frame()).not.toContain("new output below")
    expect(view.frame()).not.toContain("turn 29 closing")

    view.api.keymap.dispatchCommand("session.last")
    await view.until((frame) => frame.includes("turn 29 closing"))
    await view.render()
    expect(view.frame()).not.toContain("go to bottom")
  })
})

test("output written while scrolled up marks the line as new output below", async () => {
  await scrollUp({}, async (view) => {
    await view.until((frame) => frame.includes("⇊ go to bottom ⇊"))
    view.emit({
      directory,
      project: "proj_test",
      payload: {
        id: "evt_new_output",
        type: "message.part.updated",
        properties: {
          sessionID,
          part: {
            id: "prt_0029",
            sessionID,
            messageID: "msg_0029",
            type: "text",
            text: "turn 29 closing, edited",
          },
          time: Date.now(),
        },
      },
    })
    await view.until((frame) => frame.includes("⇊ new output below · go to bottom ⇊"))
  })
})

test("transcript.jump_to_bottom false shows no line while scrolled up", async () => {
  await scrollUp({ transcript: { jump_to_bottom: false } }, async (view) => {
    await view.until((frame) => !frame.includes("turn 29 closing"))
    await view.render()
    await view.render()
    expect(view.frame()).not.toContain("go to bottom")
  })
})
