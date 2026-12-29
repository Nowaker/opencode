import { expect, test } from "bun:test"
import type { Message, Part } from "@opencode-ai/sdk/v2"
import { AutomaticInput } from "../../../src/routes/session/automatic-input"
import { TranscriptFilter } from "../../../src/routes/session/transcript-filter"
import { messagePrompt } from "../../../src/routes/session/revert"

let next = 0
const text = (value: string, extra: Record<string, unknown> = {}) =>
  ({ id: `prt_${++next}`, sessionID: "ses", messageID: "msg", type: "text", text: value, ...extra }) as Part
const auto = (value: string, extra: Record<string, unknown> = {}) => text(value, { synthetic: true, ...extra })
const receipt = { vibetermApprovedAction: { version: 1, sessionID: "ses", actionID: "act", messageID: "msg" } }

test("automatic input is synthetic text the model reads: not ignored, not blank, not a receipt", () => {
  expect(AutomaticInput.isAutomatic(auto("Summarize the task tool output above"))).toBe(true)
  expect(AutomaticInput.isAutomatic(text("typed"))).toBe(false)
  expect(AutomaticInput.isAutomatic(auto("never sent", { ignored: true }))).toBe(false)
  expect(AutomaticInput.isAutomatic(auto("  \n"))).toBe(false)
  expect(AutomaticInput.isAutomatic(auto("receipt", { metadata: receipt }))).toBe(false)
})

test("segments keep stored order, join neighbours by author and name the sources their markers give", () => {
  const parts = [
    text("Check this file"),
    auto("Called the Read tool"),
    auto("<file>"),
    auto("hidden", { ignored: true }),
    { id: "prt_file", sessionID: "ses", messageID: "msg", type: "file", mime: "text/plain", url: "file:///a" } as Part,
    auto("result", { metadata: { backgroundTaskResult: { sessionID: "ses_c", messageID: "msg_c" } } }),
    text("and then this"),
  ]
  expect(AutomaticInput.segments(parts).map((segment) => [segment.automatic, segment.text, segment.sources])).toEqual([
    [false, "Check this file", []],
    [true, "Called the Read tool\n\n<file>\n\nresult", ["background task result"]],
    [false, "and then this", []],
  ])
  expect(AutomaticInput.segments([text("[vibeterm_metadata]…body"), auto("x")], "body")[0].text).toBe("body")
})

test("short automatic text shows whole; long text starts with its own lines and says what expanding adds", () => {
  expect(AutomaticInput.preview("one\ntwo")).toBeUndefined()
  const long = Array.from({ length: 10 }, (_, line) => `line ${line + 1}`).join("\n")
  expect(AutomaticInput.preview(long)).toEqual({ text: "line 1\nline 2\nline 3", rest: "7 more lines" })
  const wide = "x".repeat(900)
  expect(AutomaticInput.preview(wide)).toEqual({ text: `${"x".repeat(300)}…`, rest: "900 characters in full" })
})

test("expansion: one text at a time, the session-wide toggle resets them", () => {
  AutomaticInput.setExpanded(["a"], true)
  expect(AutomaticInput.expanded("a")).toBe(true)
  expect(AutomaticInput.expanded("b")).toBe(false)
  AutomaticInput.toggleAll()
  expect(AutomaticInput.expanded("b")).toBe(true)
  AutomaticInput.setExpanded(["b"], false)
  expect(AutomaticInput.expanded("b")).toBe(false)
  AutomaticInput.toggleAll()
  expect(AutomaticInput.expanded("a")).toBe(false)
})

test("only typed text and files go back to the composer; a copy takes the automatic text of a message nobody sent", () => {
  const file = { id: "prt_f", sessionID: "ses", messageID: "msg", type: "file", mime: "text/plain", url: "file:///a" } as Part
  const report = "<task_result>\nBackground task completed\n</task_result>"
  const cases = [
    { parts: [text("Check this"), auto("<file>"), file], only: false, draft: "Check this [File 1] ", copy: "Check this" },
    { parts: [auto("<file>"), file], only: false, draft: "[File 1] ", copy: "" },
    { parts: [auto(report), auto("tail")], only: true, draft: "", copy: `${report}\n\ntail` },
    { parts: [auto("never sent", { ignored: true })], only: false, draft: "", copy: "" },
  ]
  for (const { parts, only, draft, copy } of cases) {
    expect(AutomaticInput.automaticOnly(parts)).toBe(only)
    expect(messagePrompt(parts).input).toBe(draft)
    expect(AutomaticInput.copyText(parts)).toBe(copy)
  }
})

test("a continuation-only message files under compaction; other automatic messages are machine prompts", () => {
  const continuation = auto("Continue if you have next steps", { metadata: { compaction_continue: true } })
  expect(TranscriptFilter.userKind([continuation])).toBe("compaction")
  expect(TranscriptFilter.userKind([auto("The following tool was executed by the user")])).toBe("prompts")
  expect(TranscriptFilter.userKind([text("typed"), continuation])).toBe("prompts")
  expect(TranscriptFilter.promptKind([continuation])).toBe("compaction")
  expect(TranscriptFilter.promptKind([text("typed"), auto("<file>")])).toBe("prompts")
  const user = { id: "m1", sessionID: "ses", role: "user", time: { created: 1 } } as Message
  const counts = TranscriptFilter.count([user], () => [auto("The following tool was executed by the user")])
  expect(counts.kinds).toMatchObject({ prompts: 0, machine_prompts: 1 })
})

const marker = "<!-- OMO_INTERNAL_INITIATOR -->"
const legacy = (value: string) => auto(`${value}\n${marker}`, { metadata: { compaction_continue: true } })
const tagged = (kind: unknown) => auto("Keep going", { metadata: { compaction_continue: true, omoDirective: { kind } } })
const file = { id: "prt_file", sessionID: "ses", messageID: "msg", type: "file", mime: "text/plain", url: "data:text/plain,a" } as Part
const directive = (type: string) => `[SYSTEM DIRECTIVE: OH-MY-OPENCODE - ${type}]\n\nKeep going`

test.each([
  ["to-do reminder", "todo-continuation", directive("TODO CONTINUATION")],
  ["work plan reminder", "boulder-continuation", directive("BOULDER CONTINUATION")],
  ["work plan completion notice", "boulder-completion", '<system-reminder>\nBOULDER COMPLETE: plan "x" is fully checked.\n</system-reminder>'],
  ["agent recovery after compaction", "compaction-recovery", "[restore checkpointed session agent configuration after compaction]"],
  ["loop reminder", "ralph-loop", directive("RALPH LOOP 2/10")],
  ["loop reminder", "ralph-loop", directive("ULTRAWORK LOOP VERIFICATION FAILED 2/10")],
  ["model fallback retry", "runtime-fallback", "Do the work\n<!-- OMO_RUNTIME_FALLBACK_RETRY -->"],
  ["model fallback retry", "runtime-fallback", "continue"],
  ["goal reminder", "goal-continuation", "Continue working toward the active thread goal.\n\nThe objective"],
])("OMO's %s names who and what, tagged or known only by its text", (what, kind, stored) => {
  for (const part of [tagged(kind), legacy(stored)]) {
    expect(AutomaticInput.segments([part])[0].sources).toEqual([`${what} from Oh My OpenAgent`])
    expect(AutomaticInput.continuesCompaction([part])).toBe(false)
    expect(AutomaticInput.followsUp([part])).toBe(true)
    expect(AutomaticInput.followsUp([text("typed"), part])).toBe(false)
    expect(AutomaticInput.followsUp([part, file])).toBe(false)
    expect(TranscriptFilter.promptKind([part])).toBe("machine_prompts")
  }
  // An attached text file is stored as its bare content, so a copied directive in one reads the same but has no mark.
  const attached = auto(`${stored}\n${marker}`)
  expect(AutomaticInput.segments([auto("Called the Read tool"), attached, file])[0].sources).toEqual([])
  expect(AutomaticInput.followsUp([attached])).toBe(false)
})

test("an OMO directive this version does not know still names OMO", () => {
  for (const part of [tagged("continuation"), tagged("later-kind"), tagged(undefined), legacy("Something new"),
    auto("Keep going", { metadata: { omoDirective: { kind: "continuation" } } })])
    expect(AutomaticInput.segments([part])[0].sources).toEqual(["reminder from Oh My OpenAgent"])
  const continuation = auto("Continue if you have next steps", { metadata: { compaction_continue: true } })
  expect(AutomaticInput.segments([continuation])[0].sources).toEqual(["after compaction"])
  expect(AutomaticInput.continuesCompaction([continuation, legacy("Something new")])).toBe(false)
  // Its background notices have the marker too, but are no directives.
  expect(AutomaticInput.segments([auto(`<system-reminder>\nTask done\n</system-reminder>\n${marker}`)])[0].sources).toEqual([])
})
