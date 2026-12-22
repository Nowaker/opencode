import { expect, mock, setDefaultTimeout, test } from "bun:test"
import type { TuiPluginApi } from "@opencode-ai/plugin/tui"
import type { GlobalEvent } from "@opencode-ai/sdk/v2"
import { createTestRenderer } from "@opentui/core/testing"
import { Effect } from "effect"
import { Global } from "@opencode-ai/core/global"
import type { Info } from "../../../src/config"
import { tmpdir } from "../../fixture/fixture"
import { createTuiResolvedConfig } from "../../fixture/tui-runtime"
import { createEventSource, createFetch, directory, json, type FetchHandler } from "../../fixture/tui-sdk"

// The first test in the file also pays for starting the whole app.
setDefaultTimeout(30_000)

const sessionID = "ses_transcript_filter"
const created = 1_700_000_000_000
const session = {
  id: sessionID,
  title: "Filter fixture",
  slug: sessionID,
  projectID: "proj_test",
  directory,
  version: "0.0.0-test",
  time: { created, updated: created },
}
const model = { providerID: "test", modelID: "model" }
const assistantInfo = (id: string, finish: string) => ({
  id,
  sessionID,
  role: "assistant",
  parentID: "msg_0001",
  mode: "build",
  agent: "build",
  ...model,
  path: { cwd: directory, root: directory },
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: created + 2, completed: created + 3 },
  finish,
})
const part = (messageID: string, index: number, body: Record<string, unknown>) => ({
  id: `prt_${messageID}_${index}`,
  sessionID,
  messageID,
  ...body,
})
const tool = (messageID: string, index: number, name: string, input: Record<string, unknown>, metadata = {}) =>
  part(messageID, index, {
    type: "tool",
    callID: `call_${index}`,
    tool: name,
    state: {
      status: "completed",
      input,
      output: "ok",
      title: name,
      metadata,
      time: { start: created, end: created + 1 },
    },
  })
const todos = [{ status: "completed", content: "first todo", priority: "high" }]

const transcript = [
  {
    info: { id: "msg_0001", sessionID, role: "user", agent: "build", model, time: { created } },
    parts: [part("msg_0001", 0, { type: "text", text: "inspect the repo" })],
  },
  {
    info: assistantInfo("msg_0002", "tool-calls"),
    parts: [
      part("msg_0002", 0, {
        type: "reasoning",
        text: "**Planning**\n\nlook around",
        time: { start: created, end: created + 1 },
      }),
      part("msg_0002", 1, { type: "text", text: "Looking around first", time: { start: created, end: created } }),
      tool("msg_0002", 2, "read", { filePath: `${directory}/alpha.ts` }),
      tool("msg_0002", 3, "bash", { command: "bun test" }, { output: "3 pass" }),
      tool("msg_0002", 4, "webfetch", { url: "https://example.com/fetched" }),
      tool("msg_0002", 5, "todowrite", { todos }, { todos }),
      tool("msg_0002", 6, "io_github_example_devtools-mcp_take_screenshot", {}),
    ],
  },
  {
    info: assistantInfo("msg_0003", "stop"),
    parts: [
      part("msg_0003", 0, { type: "text", text: "All done final answer", time: { start: created, end: created } }),
    ],
  },
]

async function wait(fn: () => boolean, timeout = 10_000) {
  const start = Date.now()
  while (!fn()) {
    if (Date.now() - start > timeout) throw new Error("timed out waiting for condition")
    await Bun.sleep(10)
  }
}

type Rig = {
  api: TuiPluginApi
  emit(payload: GlobalEvent["payload"]): void
  frame(): string
  press(bytes: string): Promise<void>
  click(label: string): Promise<void>
  render(): Promise<void>
}

async function withSession(
  body: (rig: Rig) => Promise<void>,
  options: {
    width: number
    height?: number
    config?: Info
    kv?: Record<string, unknown>
    until?: string
    messages?: typeof transcript
    fetch?: FetchHandler
  },
) {
  await using tmp = await tmpdir()
  await Bun.write(`${tmp.path}/kv.json`, JSON.stringify(options.kv ?? {}))
  const setup = await createTestRenderer({ width: options.width, height: options.height ?? 40, useThread: false })
  const events = createEventSource()
  const core = await import("@opentui/core")
  mock.module("@opentui/core", () => ({ ...core, createCliRenderer: async () => setup.renderer }))
  const calls = createFetch((url, request) => {
    const response = options.fetch?.(url, request)
    if (response) return response
    if (url.pathname === "/session") return json([session])
    if (url.pathname === `/session/${sessionID}`) return json(session)
    if (url.pathname === `/session/${sessionID}/message`) return json(options.messages ?? transcript)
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
  const render = async () => {
    await setup.renderOnce()
    await setup.renderOnce()
  }

  try {
    const { run } = await import("../../../src/app")
    const task = Effect.runPromise(
      run({
        url: "http://test",
        directory,
        config: createTuiResolvedConfig({ plugin_enabled: {}, ...options.config }),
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
    await wait(() => {
      void render()
      return frame().includes(options.until ?? "inspect the repo") && api.prompt.snapshot().ready
    })
    await Bun.sleep(150)
    await render()
    await body({
      api,
      emit: (payload) => events.emit({ directory, project: session.projectID, payload }),
      frame,
      render,
      async press(bytes) {
        setup.renderer.stdin.emit("data", Buffer.from(bytes))
        await Bun.sleep(30)
        await render()
      },
      async click(label) {
        const lines = frame().split("\n")
        const y = lines.findIndex((line) => line.includes(label))
        if (y === -1) throw new Error(`"${label}" is not on screen:\n${frame()}`)
        await setup.mockMouse.click(lines[y].indexOf(label) + 1, y)
        await Bun.sleep(30)
        await render()
      },
    })
    api.keymap.dispatchCommand("app.exit")
    await task
  } finally {
    if (!setup.renderer.isDestroyed) setup.renderer.destroy()
    mock.restore()
  }
}

test("resumes with oversized assistant Markdown shown literally and the composer mounted", async () => {
  const finalLine = "**end of large answer**"
  const longAnswer = `${"> quoted transcript body\n\n".repeat(4_100)}${finalLine}`
  await withSession(
    async ({ api, frame, render }) => {
      await render()
      expect(api.prompt.snapshot()).toMatchObject({ ready: true, sessionID })
      expect(frame()).toContain(finalLine)
    },
    {
      width: 120,
      until: "end of large answer",
      messages: [
        ...transcript.slice(0, -1),
        { info: assistantInfo("msg_0003", "stop"), parts: [part("msg_0003", 0, { type: "text", text: longAnswer })] },
      ],
    },
  )
})

const ENTER = "\r"
const SPACE = " "
const kindsInOrder = [
  "Prompts",
  "VT-forwarded prompts",
  "Machine messages",
  "Question answers",
  "Final answers",
  "Questions",
  "Errors",
  "Notices",
  "Todos",
  "Subagents",
  "Progress notes",
  "File actions",
  "Tool calls",
  "Tool outputs",
  "Compaction markers",
  "Turn footers",
]

async function openFilter(rig: Rig) {
  rig.api.keymap.dispatchCommand("session.transcript_filter")
  await wait(() => {
    void rig.render()
    return rig.frame().includes("Chat visibility")
  })
}

for (const width of [40, 80, 160]) {
  test(`the dialog lists every kind in order of importance at ${width} columns`, async () => {
    await withSession(
      async (rig) => {
        expect(rig.frame()).toContain("Thought: Planning")
        await openFilter(rig)
        const frame = rig.frame()
        const rows = kindsInOrder.map((label) => frame.indexOf(`[x] ${label}`))
        expect(rows.every((row) => row >= 0)).toBe(true)
        expect(rows).toEqual(rows.toSorted((a, b) => a - b))
        expect(frame.indexOf("Thinking")).toBeLessThan(rows[0])
        expect(frame.indexOf("Tools baseline")).toBeLessThan(rows[0])
        expect(frame.split("\n").every((line) => line.length <= width)).toBe(true)
        expect(frame).toContain("space change")
      },
      { width, height: 60 },
    )
  })
}

test("unticking thinking, keeping only bash and hiding file actions update the transcript live", async () => {
  await withSession(
    async (rig) => {
      await openFilter(rig)
      await rig.press(SPACE)
      // At 160 columns the transcript's left edge stays visible beside the dialog.
      expect(rig.frame()).not.toContain("Thought: Planning")
      await rig.click("[x] Tool calls")
      expect(rig.frame()).toContain("[ ] Tool calls")
      expect(rig.frame()).toContain("[ ] webfetch")
      await rig.click("[ ] bash")
      expect(rig.frame()).toContain("[x] bash")
      await rig.click("[x] File actions")
      expect(rig.frame()).toContain("[ ] Reads")
      await rig.press(ENTER)
      await wait(() => !rig.frame().includes("Chat visibility"))
      const frame = rig.frame()
      expect(frame).toContain("bun test")
      expect(frame).not.toContain("example.com/fetched")
      expect(frame).toContain("▸ Tool call: webfetch")
      expect(frame).not.toContain("alpha.ts")
      expect(frame).toContain("▸ Tool call: read")
      expect(frame).not.toContain("Thought: Planning")
      expect(frame).toContain("▸ Thinking")
      expect(frame).toContain("first todo")
      expect(frame).toContain("All done final answer")
    },
    { width: 160, height: 60 },
  )
})

test("a long tool name is cut in the middle, so tools sharing a prefix stay apart", async () => {
  await withSession(
    async (rig) => {
      await openFilter(rig)
      await rig.click("[x] Tool calls")
      const row = rig
        .frame()
        .split("\n")
        .find((line) => line.includes("take_screenshot"))
      expect(row).toContain("io_github_")
      expect(row).toContain("…")
    },
    { width: 80, height: 60 },
  )
})

test("transcript.show in tui.json compacts progress and thinking from the start", async () => {
  await withSession(
    async (rig) => {
      expect(rig.frame()).not.toContain("Thought: Planning")
      expect(rig.frame()).not.toContain("Looking around first")
      expect(rig.frame()).toContain("▸ Thinking")
      expect(rig.frame()).toContain("▸ Progress note")
      expect(rig.frame()).toContain("All done final answer")
    },
    { width: 80, config: { transcript: { show: { thinking: false, notes: false } } } },
  )
})

test("a transcript with every applicable kind compacted shows stubs, not the empty fallback", async () => {
  await withSession(
    async (rig) => {
      expect(rig.frame()).not.toContain("Everything here is hidden by the transcript filter")
      expect(rig.frame()).not.toContain("inspect the repo")
      expect(rig.frame()).not.toContain("All done final answer")
      expect(rig.frame()).toContain("▸ Prompt")
      expect(rig.frame()).toContain("▸ Final answer")
      expect(rig.frame()).toContain("▸ Turn footer")
    },
    {
      width: 160,
      until: "▸ Final answer",
      config: {
        transcript: {
          show: {
            prompts: false,
            answers: false,
            questions: false,
            errors: false,
            notices: false,
            todos: false,
            subagents: false,
            notes: false,
            file_actions: false,
            tools: false,
            thinking: false,
            compaction: false,
            footers: false,
          },
        },
      },
    },
  )
})

test("clicking a compact prompt restores its message and keeps the draft caret", async () => {
  await withSession(
    async (rig) => {
      await rig.press("draft")
      await rig.press("\x1b[D")
      await rig.click("▸ Prompt")
      expect(rig.frame()).toContain("inspect the repo")
      expect(rig.frame()).not.toContain("Chat visibility")
      await rig.click("▾ Prompt")
      expect(rig.frame()).not.toContain("inspect the repo")
      await rig.press("X")
      expect(rig.frame()).toContain("drafXt")
      await rig.click("▸ Prompt")
      expect(rig.frame()).toContain("inspect the repo")
      await rig.click("[ actions ]")
      expect(rig.frame()).toContain("Message Actions")
    },
    { width: 120, height: 60, until: "▸ Prompt", config: { transcript: { show: { prompts: false } } } },
  )
})

test("a compact native question call and its human answer disclose independently", async () => {
  await withSession(
    async (rig) => {
      expect(rig.frame()).toContain("▸ Question call")
      expect(rig.frame()).not.toContain("Continue with review?")
      expect(rig.frame()).toContain("Human chose review")
      await rig.click("▸ Question call")
      expect(rig.frame()).toContain("Continue with review?")
      expect(rig.frame().match(/Human chose review/g)).toHaveLength(1)
    },
    {
      width: 120,
      height: 60,
      config: { transcript: { show: { questions: false } } },
      messages: [
        ...transcript.slice(0, 1),
        {
          info: assistantInfo("msg_0002", "tool-calls"),
          parts: [
            tool(
              "msg_0002",
              0,
              "question",
              { questions: [{ question: "Continue with review?" }] },
              { answers: [["Human chose review"]] },
            ),
          ],
        },
      ],
    },
  )
})

test("compacting shell output keeps its command and clicking reveals only the output", async () => {
  await withSession(
    async (rig) => {
      expect(rig.frame()).toContain("bun test")
      expect(rig.frame()).toContain("▸ Tool output")
      expect(rig.frame()).not.toContain("3 pass")
      await rig.click("▸ Tool output")
      expect(rig.frame()).toContain("3 pass")
      await rig.click("▾ Tool output")
      expect(rig.frame()).not.toContain("3 pass")
      expect(rig.frame()).toContain("bun test")
    },
    {
      width: 120,
      height: 60,
      kv: { transcript_filter: { tool_outputs: { shown: false } } },
      messages: [
        ...transcript.slice(0, 1),
        {
          info: assistantInfo("msg_0002", "tool-calls"),
          parts: [tool("msg_0002", 0, "bash", { command: "bun test" }, { output: "3 pass" })],
        },
      ],
    },
  )
})

test("a stale open reasoning part is settled and opaque thinking has no reveal", async () => {
  await withSession(
    async (rig) => {
      expect(rig.frame()).toContain("▸ Thinking")
      expect(rig.frame()).toMatch(/^\s*Thinking unavailable\s*$/m)
      expect(rig.frame()).not.toContain("Stale title")
      await rig.click("▸ Thinking")
      expect(rig.frame()).toContain("Thought: Stale title")
      await wait(() => {
        void rig.render()
        return rig.frame().includes("Readable reasoning")
      })
      expect(rig.frame()).not.toContain("Thinking: Stale title")
    },
    {
      width: 120,
      config: { transcript: { show: { thinking: false } } },
      messages: [
        ...transcript.slice(0, 1),
        {
          info: assistantInfo("msg_0002", "stop"),
          parts: [
            part("msg_0002", 0, {
              type: "reasoning",
              text: "**Stale title**\n\nReadable reasoning",
              time: { start: created },
            }),
            part("msg_0002", 1, { type: "reasoning", text: "[REDACTED]", time: { start: created } }),
          ],
        },
      ],
    },
  )
})

test("compact thinking shows a live header until the reasoning settles", async () => {
  await withSession(
    async (rig) => {
      const messageID = "msg_0002"
      const reasoning = {
        id: "prt_live_reasoning",
        sessionID,
        messageID,
        type: "reasoning" as const,
        text: "**Live title**\n\nLive thinking body",
      }
      rig.emit({ id: "evt_busy", type: "session.status", properties: { sessionID, status: { type: "busy" } } })
      rig.emit({
        id: "evt_assistant",
        type: "message.updated",
        properties: {
          sessionID,
          info: { ...assistantInfo(messageID, "stop"), role: "assistant", finish: undefined, time: { created } },
        },
      })
      rig.emit({
        id: "evt_active_reasoning",
        type: "message.part.updated",
        properties: { sessionID, time: created, part: { ...reasoning, time: { start: created } } },
      })
      await wait(() => {
        void rig.render()
        return rig.frame().includes("Thinking: Live title")
      })
      expect(rig.frame()).not.toContain("Live thinking body")
      rig.emit({
        id: "evt_settled_reasoning",
        type: "message.part.updated",
        properties: { sessionID, time: created, part: { ...reasoning, time: { start: created, end: created + 1 } } },
      })
      await wait(() => {
        void rig.render()
        return rig.frame().includes("▸ Thinking")
      })
      expect(rig.frame()).not.toContain("Live title")
      await rig.click("▸ Thinking")
      expect(rig.frame()).toContain("Thought: Live title")
    },
    { width: 120, config: { transcript: { show: { thinking: false } } }, messages: transcript.slice(0, 1) },
  )
})

test("prose before a tool stays a progress note even when later prose is final", async () => {
  await withSession(
    async (rig) => {
      expect(rig.frame()).toContain("▸ Progress note")
      expect(rig.frame()).not.toContain("Looking around first")
      expect(rig.frame()).toContain("All done final answer")
      await rig.click("▸ Progress note")
      expect(rig.frame()).toContain("Looking around first")
    },
    {
      width: 120,
      height: 60,
      config: { transcript: { show: { notes: false } } },
      messages: [
        ...transcript.slice(0, 1),
        {
          info: assistantInfo("msg_0002", "stop"),
          parts: [...transcript[1].parts, part("msg_0002", 8, { type: "text", text: "All done final answer" })],
        },
      ],
    },
  )
})

test("unclassified streaming text stays visible until a subsequent tool identifies it as an interim note", async () => {
  await withSession(
    async (rig) => {
      const messageID = "msg_0002"
      rig.emit({ id: "evt_busy", type: "session.status", properties: { sessionID, status: { type: "busy" } } })
      rig.emit({
        id: "evt_assistant",
        type: "message.updated",
        properties: {
          sessionID,
          info: { ...assistantInfo(messageID, "stop"), role: "assistant", finish: undefined, time: { created } },
        },
      })
      rig.emit({
        id: "evt_text",
        type: "message.part.updated",
        properties: {
          sessionID,
          time: created,
          part: { id: "prt_0001", sessionID, messageID, type: "text", text: "Streaming plan text" },
        },
      })
      await wait(() => {
        void rig.render()
        return rig.frame().includes("Streaming plan text")
      })
      rig.emit({
        id: "evt_tool",
        type: "message.part.updated",
        properties: {
          sessionID,
          time: created,
          part: {
            id: "prt_0002",
            sessionID,
            messageID,
            type: "tool",
            tool: "webfetch",
            callID: "call_live",
            state: { status: "pending", input: {}, raw: "" },
          },
        },
      })
      await wait(() => {
        void rig.render()
        return rig.frame().includes("▸ Progress note") && rig.frame().includes("Fetching from the web")
      })
      expect(rig.frame()).not.toContain("Streaming plan text")
    },
    { width: 120, config: { transcript: { show: { notes: false } } }, messages: transcript.slice(0, 1) },
  )
})

test("revealing a task again does not retry a failed child history load", async () => {
  const childID = "ses_child_fixture"
  let attempts = 0
  await withSession(
    async (rig) => {
      await wait(() => attempts === 1)
      await rig.press("\x18f")
      await wait(() => rig.frame().includes("Chat visibility"))
      await rig.click("Tools baseline")
      await rig.click("Tools baseline")
      await rig.press(ENTER)
      await rig.click("▸ Subagent task")
      expect(rig.frame()).toContain("Read the fixture")
      expect(attempts).toBe(1)
    },
    {
      width: 120,
      height: 52,
      fetch(url) {
        if (url.pathname !== `/session/${childID}`) return
        attempts++
        return new Response("fixture child unavailable", { status: 500 })
      },
      messages: [
        ...transcript.slice(0, 1),
        {
          info: assistantInfo("msg_0002", "tool-calls"),
          parts: [tool("msg_0002", 0, "task", { description: "Read the fixture", subagent_type: "explore" }, { sessionId: childID })],
        },
      ],
    },
  )
})

test("a step marker and a finish update do not compact the last prose before completion", async () => {
  await withSession(
    async (rig) => {
      const messageID = "msg_0002"
      const info = assistantInfo(messageID, "stop")
      const active = { ...info, role: "assistant" as const, finish: undefined, time: { created } }
      const text = { id: "prt_0001", sessionID, messageID, type: "text" as const, text: "Writing the final prose" }
      const seeText = async (value: string) => {
        rig.emit({
          id: `evt_${value}`,
          type: "message.part.updated",
          properties: { sessionID, time: created, part: { ...text, text: value } },
        })
        await wait(() => {
          void rig.render()
          return rig.frame().includes(value) || /▸ (Progress note|Final answer)/.test(rig.frame())
        })
        expect(rig.frame()).toContain(value)
      }
      rig.emit({ id: "evt_busy", type: "session.status", properties: { sessionID, status: { type: "busy" } } })
      rig.emit({ id: "evt_active", type: "message.updated", properties: { sessionID, info: active } })
      await seeText("Writing the final prose")
      rig.emit({
        id: "evt_marker",
        type: "message.part.updated",
        properties: {
          sessionID,
          time: created,
          part: { id: "prt_0002", sessionID, messageID, type: "step-finish", reason: "stop", cost: 0, tokens: info.tokens },
        },
      })
      await seeText("Prose survives the step marker")
      rig.emit({ id: "evt_finish", type: "message.updated", properties: { sessionID, info: { ...active, finish: "stop" } } })
      await seeText("Prose survives the finish event")
      rig.emit({ id: "evt_completed", type: "message.updated", properties: { sessionID, info: { ...info, role: "assistant" } } })
      await wait(() => {
        void rig.render()
        return rig.frame().includes("▸ Final answer")
      })
      expect(rig.frame()).not.toContain("Prose survives the finish event")
    },
    { width: 120, config: { transcript: { show: { notes: false, answers: false } } }, messages: transcript.slice(0, 1) },
  )
})

test("compact tool categories preserve a deferred call and let a settled failure disclose its details", async () => {
  await withSession(
    async (rig) => {
      expect(rig.frame()).toContain("waiting for /unpause")
      expect(rig.frame()).toContain("▸ Tool failed: plugin_check")
      expect(rig.frame()).not.toContain("Fixture failure detail")
      await rig.click("▸ Tool failed: plugin_check")
      await rig.click("fixture argument")
      expect(rig.frame()).toContain("Fixture failure detail")
    },
    {
      width: 120,
      height: 60,
      config: { transcript: { show: { tools: false, errors: false } } },
      messages: [
        ...transcript.slice(0, 1),
        {
          info: assistantInfo("msg_0002", "tool-calls"),
          parts: [
            part("msg_0002", 0, {
              type: "tool",
              tool: "plugin_check",
              callID: "call_deferred",
              state: {
                status: "pending",
                input: { name: "deferred" },
                raw: "",
                metadata: { deferred: true },
              },
            }),
            part("msg_0002", 1, {
              type: "tool",
              tool: "plugin_check",
              callID: "call_failed",
              state: {
                status: "error",
                input: { name: "fixture argument" },
                error: "Fixture failure detail",
                time: { start: created, end: created + 1 },
              },
            }),
          ],
        },
      ],
    },
  )
})

const visibilityAsks = [
  {
    kind: "permission",
    marker: "Permission required",
    asked: {
      id: "evt_permission",
      type: "permission.asked",
      properties: { id: "per_filter", sessionID, permission: "probe", patterns: ["*"], metadata: {}, always: ["*"] },
    },
    answered: {
      id: "evt_permission_reply",
      type: "permission.replied",
      properties: { sessionID, requestID: "per_filter", reply: "once" },
    },
    reply: "/permission/per_filter/reply",
  },
  {
    kind: "question",
    marker: "Continue with the visibility probe?",
    asked: {
      id: "evt_question",
      type: "question.asked",
      properties: {
        id: "que_filter",
        sessionID,
        questions: [
          {
            header: "Probe",
            question: "Continue with the visibility probe?",
            options: [{ label: "Yes", description: "Continue" }],
          },
        ],
      },
    },
    answered: {
      id: "evt_question_reply",
      type: "question.replied",
      properties: { sessionID, requestID: "que_filter", answers: [["Typed answer"]] },
    },
    reply: "/question/que_filter/reply",
  },
] satisfies readonly {
  kind: string
  marker: string
  asked: GlobalEvent["payload"]
  answered: GlobalEvent["payload"]
  reply: string
}[]

async function seeVisibilityAsk(rig: Rig, marker: string) {
  await wait(() => {
    void rig.render()
    return rig.frame().includes(marker) && rig.api.prompt.snapshot().reason === "unmounted"
  })
}

test.each(visibilityAsks)("an actionable $kind takes input from an already-open visibility dialog", async (ask) => {
  const replies: unknown[] = []
  await withSession(
    async (rig) => {
      if (rig.api.prompt.read().input) await rig.press("\x03")
      await rig.press("draft")
      await rig.press("\x1b[D")
      await openFilter(rig)
      await rig.press(ENTER)
      await rig.press("X")
      expect(rig.api.prompt.snapshot().focused).toBe(true)
      expect(rig.api.prompt.read().input).toBe("drafXt")

      await rig.press("\x18f")
      expect(rig.frame()).toContain("Tools baseline")
      rig.emit(ask.asked)
      await seeVisibilityAsk(rig, ask.marker)

      expect(rig.frame()).not.toContain("Tools baseline")
      expect(replies).toHaveLength(0)
      if (ask.kind === "question") {
        await rig.press("2")
        await rig.press("Typed answer")
        expect(rig.frame()).toContain("Typed answer")
      }
      await rig.press(ENTER)
      await wait(() => replies.length === 1)
      expect(replies).toEqual(ask.kind === "question" ? [{ answers: [["Typed answer"]] }] : [{ reply: "once" }])
      rig.emit(ask.answered)
      await wait(() => rig.api.prompt.snapshot().focused)
      await rig.press("Y")
      expect(rig.api.prompt.read().input).toBe("drafXYt")
    },
    {
      width: 160,
      height: 60,
      fetch(url, request) {
        if (url.pathname !== ask.reply) return
        return request.json().then((reply: unknown) => {
          replies.push(reply)
          return json(true)
        })
      },
    },
  )
})

test.each(visibilityAsks)("the active $kind blocks Chat visibility shortcuts and the palette action", async (ask) => {
  await withSession(
    async (rig) => {
      if (rig.api.prompt.read().input) await rig.press("\x03")
      rig.emit(ask.asked)
      await seeVisibilityAsk(rig, ask.marker)

      await rig.press("\x18f")
      expect(rig.frame()).not.toContain("Tools baseline")
      rig.api.keymap.dispatchCommand("session.transcript_filter")
      await rig.render()
      expect(rig.frame()).not.toContain("Tools baseline")

      rig.api.keymap.dispatchCommand("command.palette.show")
      await wait(() => {
        void rig.render()
        return rig.frame().includes("Commands") && rig.frame().includes("Search")
      })
      await rig.press("Chat visibility")
      expect(rig.frame()).toContain("No results found")
      await rig.press("\x1b")
      expect(rig.frame()).toContain(ask.marker)

      rig.emit(ask.answered)
      await wait(() => rig.api.prompt.snapshot().focused)
      await rig.press("/filter")
      await rig.press(ENTER)
      await wait(() => {
        void rig.render()
        return rig.frame().includes("Tools baseline")
      })
      await rig.press(ENTER)
    },
    { width: 160, height: 60 },
  )
})
