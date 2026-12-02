import { expect, mock, test } from "bun:test"
import type { TuiPluginApi } from "@opencode-ai/plugin/tui"
import type { GlobalEvent } from "@opencode-ai/sdk/v2"
import { createTestRenderer } from "@opentui/core/testing"
import { Effect } from "effect"
import { Global } from "@opencode-ai/core/global"
import { tmpdir } from "../fixture/fixture"
import { createTuiResolvedConfig } from "../fixture/tui-runtime"
import { createEventSource, createFetch, directory, json } from "../fixture/tui-sdk"

const sessionID = "ses_prompt_footer"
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

async function wait(fn: () => boolean | Promise<boolean>, timeout = 10_000) {
  const start = Date.now()
  while (!(await fn())) {
    if (Date.now() - start > timeout) throw new Error("timed out waiting for condition")
    await Bun.sleep(10)
  }
}

type Sent = { messageID: string; parts: { id?: string; type: string; text?: string; synthetic?: boolean }[] }
const typed = (sent: Sent) => sent.parts.find((part) => part.type === "text" && !part.synthetic)
const storedInfo = (sent: Sent) => ({
  id: sent.messageID,
  sessionID,
  role: "user" as const,
  agent: "build",
  model,
  time: { created: session.time.created + 1 },
})
const storedText = (sent: Sent) => ({
  id: typed(sent)?.id ?? "",
  sessionID,
  messageID: sent.messageID,
  type: "text" as const,
  text: typed(sent)?.text ?? "",
})
const occurrences = (frame: string, text: string) => frame.split(text).length - 1

type Rig = {
  api: TuiPluginApi
  frame(): string
  footer(): string | undefined
  render(): Promise<void>
  until(fn: () => boolean): Promise<void>
  emit(payload: GlobalEvent["payload"]): void
  submit(text: string): void
  prompts: Sent[]
  lookups: string[]
}

// Runs the TUI in a session whose turn is running, or on the home screen with `home`. Every prompt the composer
// sends is answered by `answer`; with `hydrate`, loading the session's messages finds every sent prompt stored, and
// with `stored`, so does looking one up by its ID.
async function whileRunning(
  options: {
    answer: () => Promise<Response>
    config?: Parameters<typeof createTuiResolvedConfig>[0]
    home?: boolean
    hydrate?: boolean
    stored?: boolean
  },
  body: (rig: Rig) => Promise<void>,
) {
  await using tmp = await tmpdir()
  await Bun.write(`${tmp.path}/kv.json`, "{}")
  const setup = await createTestRenderer({ width: 120, height: 24, useThread: false })
  const core = await import("@opentui/core")
  mock.module("@opentui/core", () => ({ ...core, createCliRenderer: async () => setup.renderer }))
  const events = createEventSource()
  const prompts: Sent[] = []
  const lookups: string[] = []
  const calls = createFetch(async (url, request) => {
    if (url.pathname === "/session") return json(request.method === "POST" ? session : [session])
    if (url.pathname === "/session/status") return json({ [sessionID]: { type: "busy" } })
    if (url.pathname === `/session/${sessionID}`) return json(session)
    if (url.pathname === `/session/${sessionID}/message`) {
      if (url.searchParams.has("limit"))
        return json(options.hydrate ? prompts.map((sent) => ({ info: storedInfo(sent), parts: [storedText(sent)] })) : [])
      prompts.push(await request.clone().json())
      return options.answer()
    }
    if (url.pathname.startsWith(`/session/${sessionID}/message/`)) {
      const messageID = url.pathname.split("/").at(-1) ?? ""
      lookups.push(messageID)
      const sent = options.stored ? prompts.find((item) => item.messageID === messageID) : undefined
      if (sent) return json({ info: storedInfo(sent), parts: [storedText(sent)] })
      return json({ name: "NotFoundError", data: { message: "Message not found" } }, { status: 404 })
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
  const render = async () => {
    await setup.renderOnce()
    await setup.renderOnce()
  }
  const footer = () =>
    setup
      .captureCharFrame()
      .split("\n")
      .find((line) => line.includes("interrupt"))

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
    const until = (fn: () => boolean) =>
      wait(async () => {
        await render()
        return fn()
      })
    await until(() => (options.home || Boolean(footer()?.includes("esc interrupt"))) && api.prompt.snapshot().ready)
    try {
      await body({
        api,
        frame: () => setup.captureCharFrame(),
        footer,
        render,
        until,
        emit: (payload) => events.emit({ directory, project: "proj_test", payload }),
        submit(text) {
          const snapshot = api.prompt.snapshot()
          const guard = { generation: snapshot.generation, correlationId: "prompt-footer" }
          const replaced = api.prompt.replace({ ...guard, sha256: snapshot.sha256, partsSha256: snapshot.partsSha256, text })
          expect(
            api.prompt.submit({ ...guard, sha256: replaced.snapshot.sha256, partsSha256: replaced.snapshot.partsSha256 })
              .status,
          ).toBe("submitted")
        },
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

// Sends a prompt while a turn is running and returns the footer row once `expected` shows in it.
async function footerWhileRunning(
  answer: () => Promise<Response>,
  expected: string,
  config: Parameters<typeof createTuiResolvedConfig>[0] = {},
) {
  const shown = { line: undefined as string | undefined }
  await whileRunning({ answer, config }, async (rig) => {
    rig.submit("second prompt")
    await rig.until(() => Boolean(rig.footer()?.includes(expected)))
    shown.line = rig.footer()
  })
  return shown.line
}

test("a prompt still sending shows two spaces after esc interrupt", async () => {
  const held = Promise.withResolvers<Response>()
  const line = await footerWhileRunning(() => held.promise, "Submitting prompt").finally(() =>
    held.resolve(json({}, { status: 502 })),
  )
  expect(line).toMatch(/esc interrupt {2}\S+ Submitting prompt/)
})

test("a rejected prompt's notice shows two spaces after esc interrupt", async () => {
  const line = await footerWhileRunning(
    async () => json({ name: "UnknownError", data: { message: "database is locked" } }, { status: 500 }),
    "Not sent",
  )
  expect(line).toMatch(/esc interrupt {2}Not sent \(database is locked\)/)
})

test("an unconfirmed prompt's notice shows two spaces after esc interrupt", async () => {
  const line = await footerWhileRunning(async () => new Response("bad gateway", { status: 502 }), "may not have")
  expect(line).toMatch(/esc interrupt {2}Prompt may not have been received/)
})

test("a running turn shows the sliding scanner by default", async () => {
  const held = Promise.withResolvers<Response>()
  const line = await footerWhileRunning(() => held.promise, "Submitting prompt").finally(() =>
    held.resolve(json({}, { status: 502 })),
  )
  expect(line).toMatch(/^ +[■⬝]{8} +esc interrupt/)
})

test("busy_indicator spinner shows one spinner cell instead of the scanner", async () => {
  const held = Promise.withResolvers<Response>()
  const line = await footerWhileRunning(() => held.promise, "Submitting prompt", { busy_indicator: "spinner" }).finally(
    () => held.resolve(json({}, { status: 502 })),
  )
  expect(line).toMatch(/^ +[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] +esc interrupt/)
  expect(line).not.toMatch(/[■⬝]/)
})

test("a submitted prompt shows once as SUBMITTING until its stored text part replaces it with the stored row", async () => {
  const held = Promise.withResolvers<Response>()
  const text = "alpha preview prompt"
  await whileRunning({ answer: () => held.promise }, async (rig) => {
    rig.submit(text)
    await rig.until(() => rig.frame().includes("SUBMITTING") && rig.prompts.length === 1)
    expect(occurrences(rig.frame(), text)).toBe(1)
    expect(rig.api.prompt.read().input).toBe("")
    const sent = rig.prompts[0]

    // The stored message arrives before its text part: its row draws nothing yet, so the preview stays.
    rig.emit({ id: "evt_info", type: "message.updated", properties: { sessionID, info: storedInfo(sent) } })
    await rig.until(() => rig.api.state.session.messages(sessionID).some((message) => message.id === sent.messageID))
    await rig.render()
    expect(rig.frame()).toContain("SUBMITTING")
    expect(occurrences(rig.frame(), text)).toBe(1)

    const part = { id: "evt_part", type: "message.part.updated" as const, properties: { sessionID, part: storedText(sent), time: 1 } }
    rig.emit(part)
    await rig.until(() => !rig.frame().includes("SUBMITTING") && occurrences(rig.frame(), text) === 1)

    const updated = { ...storedInfo(sent), time: { created: session.time.created + 2 } }
    rig.emit({ id: "evt_info_again", type: "message.updated", properties: { sessionID, info: updated } })
    rig.emit({ ...part, id: "evt_part_again" })
    await rig.until(() => rig.api.state.session.messages(sessionID).some((message) =>
      message.id === sent.messageID && message.time.created === updated.time.created))
    expect(occurrences(rig.frame(), text)).toBe(1)
    expect(rig.frame()).not.toContain("SUBMITTING")
    expect(rig.prompts).toHaveLength(1)
  }).finally(() => held.resolve(json({})))
})

test("a prompt found stored when its session loads shows as the stored row, not SUBMITTING", async () => {
  const held = Promise.withResolvers<Response>()
  const text = "beta hydrated prompt"
  await whileRunning({ answer: () => held.promise, home: true, hydrate: true }, async (rig) => {
    rig.submit(text)
    // Still being submitted, as the footer says, while the transcript already draws the stored row.
    await rig.until(
      () =>
        Boolean(rig.footer()?.includes("Submitting prompt")) &&
        occurrences(rig.frame(), text) === 1 &&
        !rig.frame().includes("SUBMITTING"),
    )
    expect(rig.prompts).toHaveLength(1)
  }).finally(() => held.resolve(json({})))
})

test("a rejected prompt leaves the transcript and comes back to the composer above newer typing", async () => {
  const held = Promise.withResolvers<Response>()
  const text = "gamma rejected prompt"
  await whileRunning({ answer: () => held.promise }, async (rig) => {
    rig.submit(text)
    await rig.until(() => rig.frame().includes("SUBMITTING") && occurrences(rig.frame(), text) === 1)
    const snapshot = rig.api.prompt.snapshot()
    rig.api.prompt.replace({
      generation: snapshot.generation,
      correlationId: "prompt-footer",
      sha256: snapshot.sha256,
      partsSha256: snapshot.partsSha256,
      text: "newer words",
    })
    held.resolve(json({ name: "UnknownError", data: { message: "database is locked" } }, { status: 500 }))
    await rig.until(() => rig.api.prompt.read().input.includes(text) && !rig.frame().includes("SUBMITTING"))
    const input = rig.api.prompt.read().input
    expect(input.indexOf(text)).toBeLessThan(input.indexOf("newer words"))
    expect(rig.frame()).toContain("Not sent (database is locked)")
    // Only the composer holds it now.
    expect(occurrences(rig.frame(), text)).toBe(1)
    expect(rig.prompts).toHaveLength(1)
  })
})

test("a prompt that may not have been received shows once as UNCONFIRMED", async () => {
  const text = "delta unconfirmed prompt"
  await whileRunning({ answer: async () => new Response("bad gateway", { status: 502 }) }, async (rig) => {
    rig.submit(text)
    await rig.until(() => rig.frame().includes("UNCONFIRMED") && Boolean(rig.footer()?.includes("may not have")))
    expect(occurrences(rig.frame(), text)).toBe(1)
    expect(rig.frame()).not.toContain("SUBMITTING")
    expect(rig.prompts).toHaveLength(1)
  })
})

const stored = (rig: Rig) => rig.api.state.session.messages(sessionID).some((item) => item.id === rig.prompts[0]?.messageID)

test("a prompt received with none of its events shows as the stored row read back once by ID", async () => {
  const text = "epsilon missed events prompt"
  await whileRunning({ answer: async () => json({}), stored: true }, async (rig) => {
    rig.submit(text)
    await rig.until(
      () =>
        stored(rig) &&
        occurrences(rig.frame(), text) === 1 &&
        !rig.frame().includes("SUBMITTING") &&
        !rig.footer()?.includes("Submitting prompt"),
    )
    expect(rig.api.state.part(rig.prompts[0].messageID).map((part) => part.id)).toEqual([storedText(rig.prompts[0]).id])
    expect(rig.lookups).toEqual([rig.prompts[0].messageID])
    expect(rig.prompts).toHaveLength(1)
  })
})

test("a prompt found stored after a gateway error shows as the stored row, not UNCONFIRMED", async () => {
  const text = "zeta gateway prompt"
  await whileRunning({ answer: async () => new Response("bad gateway", { status: 502 }), stored: true }, async (rig) => {
    rig.submit(text)
    await rig.until(() => stored(rig) && occurrences(rig.frame(), text) === 1 && !rig.frame().includes("SUBMITTING"))
    expect(rig.frame()).not.toContain("UNCONFIRMED")
    expect(rig.footer() ?? "").not.toContain("may not have")
    expect(rig.lookups).toContain(rig.prompts[0].messageID)
    expect(rig.prompts).toHaveLength(1)
  })
})
