import { expect, mock, setDefaultTimeout, test } from "bun:test"
import type { TuiPluginApi } from "@opencode-ai/plugin/tui"
import { createTestRenderer } from "@opentui/core/testing"
import { Effect } from "effect"
import { Global } from "@opencode-ai/core/global"
import type { Info } from "../../../src/config"
import { tmpdir } from "../../fixture/fixture"
import { createTuiResolvedConfig } from "../../fixture/tui-runtime"
import { createEventSource, createFetch, directory, json } from "../../fixture/tui-sdk"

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
    request?: (url: URL, request: Request) => Response | undefined
  },
) {
  await using tmp = await tmpdir()
  await Bun.write(`${tmp.path}/kv.json`, JSON.stringify(options.kv ?? {}))
  const setup = await createTestRenderer({ width: options.width, height: options.height ?? 40, useThread: false })
  const core = await import("@opentui/core")
  mock.module("@opentui/core", () => ({ ...core, createCliRenderer: async () => setup.renderer }))
  const calls = createFetch((url, request) => {
    const answered = options.request?.(url, request)
    if (answered) return answered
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
        events: createEventSource().source,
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

const SPACE = " "
const DOWN = "\x1b[B"
const ENTER = "\r"
const kindsInOrder = [
  "Prompts",
  "Final answers",
  "Questions",
  "Errors",
  "Notices",
  "Todos",
  "Subagents",
  "Progress notes",
  "File actions",
  "Tool calls",
  "Thinking",
  "Compaction markers",
  "Turn footers",
]

async function openFilter(rig: Rig) {
  rig.api.keymap.dispatchCommand("session.transcript_filter")
  await wait(() => {
    void rig.render()
    return rig.frame().includes("Transcript filter")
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
        expect(frame.split("\n").every((line) => line.length <= width)).toBe(true)
        expect(frame).toContain("space show/hide")
      },
      { width, height: 60 },
    )
  })
}

test("unticking thinking, keeping only bash and hiding file actions update the transcript live", async () => {
  await withSession(
    async (rig) => {
      await openFilter(rig)
      for (let step = 0; step < 10; step++) await rig.press(DOWN)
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
      await wait(() => !rig.frame().includes("Transcript filter"))
      const frame = rig.frame()
      expect(frame).toContain("bun test")
      expect(frame).not.toContain("example.com/fetched")
      expect(frame).not.toContain("alpha.ts")
      expect(frame).not.toContain("Thought: Planning")
      expect(frame).toContain("first todo")
      expect(frame).toContain("All done final answer")
    },
    { width: 160 },
  )
})

test("a long tool name is cut in the middle, so tools sharing a prefix stay apart", async () => {
  await withSession(
    async (rig) => {
      rig.api.keymap.dispatchCommand("session.toggle.actions")
      await openFilter(rig)
      const row = rig
        .frame()
        .split("\n")
        .find((line) => line.includes("take_screenshot"))
      expect(row).toContain("io_github_")
      expect(row).toContain("…")
    },
    { width: 80 },
  )
})

test("transcript.show in tui.json hides a kind from the start", async () => {
  await withSession(
    async (rig) => {
      expect(rig.frame()).not.toContain("Thought: Planning")
      expect(rig.frame()).not.toContain("Looking around first")
      expect(rig.frame()).toContain("All done final answer")
    },
    { width: 80, config: { transcript: { show: { thinking: false, notes: false } } } },
  )
})

test("a session the filter hides entirely says so in one line", async () => {
  await withSession(
    async (rig) => {
      expect(rig.frame()).toContain("Everything here is hidden by the transcript filter")
      expect(rig.frame()).not.toContain("inspect the repo")
    },
    {
      width: 160,
      until: "Everything here is hidden",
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

const jobID = "bash_233e9af210010T1KzcmD8YP9Tn"
const backgrounded = (status: "running" | "completed") => [
  transcript[0],
  {
    info: assistantInfo("msg_0002", "tool-calls"),
    parts: [
      part("msg_0002", 0, {
        type: "tool",
        callID: "call_nmap",
        tool: "bash",
        state: {
          status,
          input: { command: "ssh m4max nmap 10.5.111.253" },
          output: `== 10.5.111.253\n\n<shell_metadata>\nThe user moved the command to the background as ${jobID}.\n</shell_metadata>`,
          title: "nmap",
          metadata: { output: "== 10.5.111.253\n", exit: null, background: true, jobId: jobID, outputPath: "/tmp/tool_nmap" },
          time: { start: created, end: created + 1 },
        },
      }),
    ],
  },
]
const exitNotice = (id: string, job: string) => ({
  info: { id, sessionID, role: "user", agent: "build", model, time: { created: created + 400_000 } },
  parts: [
    part(id, 0, {
      type: "text",
      text: [
        "[vibeterm_metadata]",
        "call: vibeterm_bash_exit",
        "[/vibeterm_metadata]",
        "",
        "<task-notification>",
        `<task-id>${job}</task-id>`,
        "<status>completed</status>",
        "<exit-code>0</exit-code>",
        "<summary>Background command completed with exit code 0 after 6m 47s</summary>",
        "</task-notification>",
      ].join("\n"),
    }),
  ],
})

test("a Bash call sent to the background says so, with its job ID and how to stop it", async () => {
  await withSession(
    async ({ frame }) => {
      const shown = frame()
      expect(shown).toContain("IN BACKGROUND")
      expect(shown).toContain(jobID)
      expect(shown).toContain("background_cancel")
      expect(shown).toContain("/tmp/tool_nmap")
    },
    { width: 160, height: 50, messages: backgrounded("completed") as typeof transcript },
  )
})

test("a backgrounded Bash call links the exit notice of its own job, not another's", async () => {
  await withSession(
    async ({ frame }) => {
      const shown = frame()
      expect(shown).toContain("BACKGROUND DONE")
      expect(shown).toContain("exit 0 after 6m 47s")
      expect(shown).toContain("result msg_0004")
      expect(shown).not.toContain("IN BACKGROUND")
    },
    {
      width: 160,
      height: 60,
      messages: [
        ...backgrounded("completed"),
        exitNotice("msg_0003", "bash_someotherjob0000000000"),
        exitNotice("msg_0004", jobID),
      ] as typeof transcript,
    },
  )
})

test("stop on a backgrounded Bash call cancels exactly its job for this session", async () => {
  const cancels: URL[] = []
  await withSession(
    async ({ frame, click }) => {
      await click("stop")
      await wait(() => cancels.length > 0)
      expect(cancels[0].pathname).toBe(`/experimental/background/${jobID}/cancel`)
      expect(cancels[0].searchParams.get("toolResultForSessionID")).toBe(sessionID)
      await wait(() => frame().includes("stop requested"))
    },
    {
      width: 160,
      height: 50,
      messages: backgrounded("completed") as typeof transcript,
      request: (url, request) => {
        if (!url.pathname.startsWith("/experimental/background/") || request.method !== "POST") return
        cancels.push(url)
        return json(true)
      },
    },
  )
})

const midTurn = [
  transcript[0],
  { info: { ...assistantInfo("msg_0002", "tool-calls"), time: { created: created + 2, completed: created + 5_000 } }, parts: [] },
  {
    info: { id: "msg_0003", sessionID, role: "user", agent: "build", model, time: { created: created + 10_000 } },
    parts: [part("msg_0003", 0, { type: "text", text: "also check the docs" })],
  },
  {
    info: { ...assistantInfo("msg_0004", "stop"), parentID: "msg_0003", time: { created: created + 200_000, completed: created + 201_000 } },
    parts: [part("msg_0004", 0, { type: "text", text: "Checked the docs too", time: { start: created, end: created } })],
  },
]

test("a prompt read mid-turn says when the turn read it and how long it waited", async () => {
  await withSession(
    async ({ frame }) => {
      const shown = frame().replace(/\s+/g, " ")
      expect(shown).toMatch(/read mid-turn \d{1,2}:\d\d/)
      expect(shown).toContain("after 3m 10s")
    },
    { width: 160, height: 50, messages: midTurn as typeof transcript },
  )
})

test("entry_details turns the mid-turn read time and wait off", async () => {
  await withSession(
    async ({ frame }) => {
      const shown = frame().replace(/\s+/g, " ")
      expect(shown).toContain("read mid-turn")
      expect(shown).not.toMatch(/read mid-turn \d/)
      expect(shown).not.toContain("after 3m 10s")
    },
    {
      width: 160,
      height: 50,
      messages: midTurn as typeof transcript,
      config: { entry_details: { read_time: false, read_wait: false, submitted_time: false } },
    },
  )
})
