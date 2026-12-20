import { expect, test } from "bun:test"
import type { Message, Part, ToolPart } from "@opencode-ai/sdk/v2"
import { withPrompt, type PromptRig } from "../../fixture/prompt-app"
import { directory, json } from "../../fixture/tui-sdk"

const sessionID = "ses_prompt_app"
const created = 1_700_000_000_000
const filePath = `${directory}/fixture-edit.txt`
const model = { providerID: "test", modelID: "model" }

function tool(
  name: string,
  input: ToolPart["state"]["input"],
  result: { readonly output?: string; readonly metadata?: Record<string, unknown> },
): ToolPart {
  return {
    id: `prt_${name}`,
    callID: `call_${name}`,
    messageID: "msg_0002",
    sessionID,
    type: "tool",
    tool: name,
    state: {
      status: "completed",
      input,
      output: result.output ?? "Raw success payload",
      metadata: result.metadata ?? {},
      title: name,
      time: { start: created, end: created + 1 },
    },
  }
}

function diagnostics(path: string, message: string) {
  return { [path]: [{ severity: 1, range: { start: { line: 0, character: 0 } }, message }] }
}

const parts = [
  tool(
    "plugin_probe",
    { key: "Generic argument" },
    { output: "Generic head\nGeneric middle\nGeneric third\nGeneric tail" },
  ),
  tool(
    "bash",
    { command: "printf 'Shell argument'" },
    { metadata: { output: "Bash head\nBash middle\nBash third\nBash tail" } },
  ),
  tool("execute", {}, {
    output: "Runtime error 1\nRuntime error 2\nRuntime error 3\nRuntime error 4\nRuntime error 5",
    metadata: { error: true, toolCalls: [{ tool: "child_probe", status: "error", input: { detail: "Nested call" } }] },
  }),
  tool("edit", { filePath }, {
    metadata: {
      diff: `--- ${filePath}\n+++ ${filePath}\n@@ -1 +1 @@\n-Old edit line\n+New edit line`,
      diagnostics: diagnostics(filePath, "Edit diagnostic"),
    },
  }),
  tool(
    "write",
    { filePath: `${directory}/fixture-write.txt`, content: "Written argument" },
    { metadata: { diagnostics: diagnostics(`${directory}/fixture-write.txt`, "Write diagnostic") } },
  ),
  tool("question", { questions: [{ question: "Fixture question?" }] }, {
    metadata: { answers: [["Fixture human answer"]] },
  }),
]

const readPath = `${directory}/fixture-read.txt`
const metadataParts = [
  tool("read", { filePath: readPath }, {
    metadata: { loaded: [`${directory}/fixture-instructions.md`] },
    output: [
      `<path>${readPath}</path>`,
      "<type>file</type>",
      "<content>",
      "1: Read preview line",
      "</content>",
      "<system-reminder>Raw instructions</system-reminder>",
    ].join("\n"),
  }),
  tool("glob", { pattern: "fixture-glob-*" }, { metadata: { count: 2 }, output: "Raw glob paths" }),
  tool("grep", { pattern: "fixture-grep" }, { metadata: { matches: 4 }, output: "Raw grep preview" }),
  tool("websearch", { query: "Fixture query" }, { metadata: { provider: "exa", numResults: 5 }, output: "Raw web hits" }),
] as const

function messages(parts: readonly ToolPart[]): { info: Message; parts: readonly Part[] }[] {
  return [
    {
      info: { id: "msg_0001", sessionID, role: "user", agent: "build", model, time: { created } },
      parts: [{ id: "prt_user", sessionID, messageID: "msg_0001", type: "text", text: "Tool transcript fixture" }],
    },
    {
      info: {
        id: "msg_0002",
        sessionID,
        role: "assistant",
        parentID: "msg_0001",
        mode: "build",
        agent: "build",
        ...model,
        path: { cwd: directory, root: directory },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { created, completed: created + 1 },
        finish: "tool-calls",
      },
      parts,
    },
  ]
}

const callMarkers = [
  "Generic argument",
  "Shell argument",
  "Nested call",
  "Edit fixture-edit.txt",
  "Written argument",
  "Fixture question?",
] as const
const outputMarkers = [
  "Generic head",
  "Generic tail",
  "Bash head",
  "Bash tail",
  "Runtime error 1",
  "New edit line",
  "Edit diagnostic",
  "Write diagnostic",
] as const
const omitted = ["Generic middle", "Bash middle", "Raw success payload", "Runtime error 5"] as const

async function withTools(body: (rig: PromptRig) => Promise<void>, mode: "calls" | "outputs" | "legacy" | "metadata") {
  await withPrompt(body, {
    width: 100,
    height: 72,
    fetch: (url) => {
      if (url.pathname === `/session/${sessionID}/message`) return json(messages(mode === "metadata" ? metadataParts : parts))
    },
    config: {
      syntax: { bash: false, files: false, tool_input: mode === "legacy", file_output: mode === "metadata" },
      tool_output: mode === "legacy" ? undefined : {
        collapse: { generic: 3, bash: 3 },
        tail: { generic: true, bash: true },
        head: { generic: 1, bash: 1 },
      },
      transcript: mode === "calls" ? { show: { tools: false, file_actions: false, questions: false } } : undefined,
    },
    kv: mode === "outputs" ? { transcript_filter: { tool_outputs: { shown: false } } } : undefined,
  })
}

function present(frame: string, markers: readonly string[]): readonly string[] {
  return markers.filter((marker) => frame.includes(marker))
}

async function click(rig: PromptRig, prefix: string) {
  const lines = rig.frame().split("\n")
  const y = lines.findIndex((line) => line.includes(prefix))
  if (y < 0) throw new Error(`Could not find ${prefix} in:\n${rig.frame()}`)
  await rig.click(lines[y].indexOf(prefix) + 1, y)
}

test("compacting calls leaves only their formatted output previews and native answers visible", async () => {
  await withTools(async (rig) => {
    const frame = await rig.settle()
    expect(present(frame, callMarkers)).toEqual([])
    expect(present(frame, outputMarkers)).toEqual(outputMarkers)
    expect(present(frame, omitted)).toEqual([])
    expect(frame).toContain("Fixture human answer")

    await click(rig, "▸ Tool call: plugin_probe")
    const revealed = await rig.settle()
    expect(revealed).toContain("Generic argument")
    expect(revealed.match(/Generic head/g)).toHaveLength(1)
  }, "calls")
}, 30_000)

test("compacting outputs leaves calls and native answers visible; revealing output keeps its preview limit", async () => {
  await withTools(async (rig) => {
    const frame = await rig.settle()
    expect(present(frame, callMarkers)).toEqual(callMarkers)
    expect(present(frame, outputMarkers)).toEqual([])
    expect(frame).toContain("Fixture human answer")

    await click(rig, "▸ Tool output")
    const revealed = await rig.settle()
    expect(present(revealed, outputMarkers)).toEqual(["Generic head", "Generic tail"])
    expect(present(revealed, omitted)).toEqual([])
    expect(present(revealed, callMarkers)).toEqual(callMarkers)

    await click(rig, "▸ Tool output")
    const bashRevealed = await rig.settle()
    expect(present(bashRevealed, outputMarkers)).toEqual(["Generic head", "Generic tail", "Bash head", "Bash tail"])
    expect(present(bashRevealed, omitted)).toEqual([])
  }, "outputs")
}, 30_000)

test("clicking the legacy generic call still opens output held by the generic output setting", async () => {
  await withTools(async (rig) => {
    expect(await rig.settle()).not.toContain("Generic head")

    await click(rig, "plugin_probe")

    const frame = await rig.settle()
    expect(frame).toContain("Generic middle")
    expect(frame.match(/Generic head/g)).toHaveLength(1)
  }, "legacy")
}, 30_000)

const metadataCalls = ["Read fixture-read.txt", "fixture-glob-*", "fixture-grep", "Exa Web Search"] as const
const metadataResults = ["↳ Loaded fixture-instructions.md", "(2 matches)", "(4 matches)", "(5 results)"] as const
const otherPayloads = ["Raw instructions", "Raw glob paths", "Raw grep preview", "Raw web hits"] as const

test.each(["calls", "outputs"] as const)(
  "compacting %s affects only that scope for tool metadata results",
  async (scope) => {
    await withTools(async (rig) => {
      const initial = await rig.settle()
      expect(present(initial, metadataCalls)).toEqual(metadataCalls)
      expect(present(initial, metadataResults)).toEqual(metadataResults)

      rig.api.keymap.dispatchCommand("session.transcript_filter")
      await rig.settle()
      if (scope === "calls") {
        await click(rig, "[x] File actions")
        await click(rig, "[x] Tool calls")
      }
      if (scope === "outputs") await click(rig, "[x] Tool outputs")
      await rig.press("\r")

      const compacted = await rig.settle()
      expect(present(compacted, metadataCalls)).toEqual(scope === "calls" ? [] : metadataCalls)
      expect(present(compacted, metadataResults)).toEqual(scope === "calls" ? metadataResults : [])
      expect(compacted).not.toContain("Read preview line")

      await click(rig, scope === "calls" ? "▸ File preview" : "▸ Tool output")
      const revealed = await rig.settle()
      expect(revealed).toContain("Read preview line")
      expect(revealed.match(/Loaded fixture-instructions\.md/g)).toHaveLength(1)
      expect(present(revealed, metadataResults)).toEqual(scope === "calls" ? metadataResults : [metadataResults[0]])
      expect(present(revealed, otherPayloads)).toEqual([])
    }, "metadata")
  },
  30_000,
)
