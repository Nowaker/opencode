import { expect, test } from "bun:test"
import type { ToolPart } from "@opencode-ai/sdk/v2"
import { toolBodySources } from "../../../src/routes/session/find-tool-body"

function part(tool: string, state: ToolPart["state"]): ToolPart {
  return { type: "tool", id: "part", sessionID: "session", messageID: "message", callID: "call", tool, state }
}

const time = { start: 1, end: 2 }

test("shell uses the command then ANSI-stripped display output, not the raw result or title", () => {
  const call = part("bash", {
    status: "completed",
    input: { command: "  print value", workdir: "/hidden" },
    metadata: { output: " \u001b[31mvisible\u001b[0m\n", description: "private" },
    title: "title",
    output: "model-only result",
    time,
  })
  expect(toolBodySources(call, { kind: "shell", output: true })).toEqual([
    { key: "part:input", kind: "tool-input", ordinal: 0, text: "  print value" },
    { key: "part:output", kind: "tool-output", ordinal: 1, text: "visible" },
  ])
})

test("generic input and configured JSON output use displayed formatting", () => {
  const call = part("connector", {
    status: "completed",
    input: { query: "q", nested: { flag: true } },
    metadata: { private: "hidden" },
    title: "title",
    output: ' {"answer":["one","two"]} ',
    time,
  })
  expect(toolBodySources(call, { kind: "generic", input: "yaml", output: true, syntax: { "*": "json-as-yaml" } })
    .map((leaf) => leaf.text)).toEqual(["query: q\nnested:\n  flag: true", "answer:\n- one\n- two"])
  // The one-line form has no room for `nested`, so it is a text of its own.
  expect(toolBodySources(call, { kind: "generic", input: "inline", output: false }).map((leaf) => [leaf.key, leaf.text]))
    .toEqual([[`${call.id}:input`, "[query=q]"], [`${call.id}:input.nested`, "nested:\n  flag: true"]])
})

test("read output requires authorization and a non-compacted result", () => {
  const state = { status: "completed" as const, input: {}, title: "title", metadata: {}, time,
    output: "<path>hidden</path>\n<content>\n1: visible\n</content>" }
  expect(toolBodySources(part("read", state), { kind: "read", output: true }).map((leaf) => leaf.text))
    .toEqual(["1: visible"])
  expect(toolBodySources(part("read", state), { kind: "read", output: false })).toEqual([])
  expect(toolBodySources(part("read", { ...state, time: { ...time, compacted: 3 } }), { kind: "read", output: true }))
    .toEqual([])
  expect(toolBodySources(part("apply_patch", state), { kind: "other" })).toEqual([])
})

test("inline denial does not expose its suppressed error or metadata", () => {
  const call = part("bash", { status: "error", input: {}, metadata: { secret: "hidden" }, error: "user dismissed", time })
  expect(toolBodySources(call, { kind: "shell", output: false, error: "inline" })).toEqual([])
})
