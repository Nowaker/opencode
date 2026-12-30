/** @jsxImportSource @opentui/solid */
import { expect, setDefaultTimeout, test } from "bun:test"
import type { TuiSessionModelDefaultProfile, TuiSessionModelDefaultRow } from "@opencode-ai/plugin/tui"
import { createSignal } from "solid-js"
import type { DialogContext } from "../../src/ui/dialog"
import { mountDialog } from "../fixture/dialog"

setDefaultTimeout(30_000)

const catalog = {
  key: "session.spawnModel",
  resolved: { profile: null, label: "test/model", source: { kind: "rule", label: "rule the-name-of-a-rule-for-one-session" } },
  agents: [
    { id: "build", label: "Build" },
    { id: "plan", label: "Plan" },
  ],
  models: [
    { id: "test/model", label: "Model", variants: ["low", "high"] },
    { id: "test/other", label: "Other", variants: ["max"] },
  ],
} satisfies Omit<TuiSessionModelDefaultRow, "stored">

// A stand-in for the owner: it keeps what was written and answers with `answer`, true unless a test says otherwise.
async function mount(stored: TuiSessionModelDefaultProfile | null, answer?: (profile: TuiSessionModelDefaultProfile | null) => Promise<boolean>) {
  const { DialogSessionModelDefault } = await import("../../src/component/dialog-session-model-default")
  const [row, setRow] = createSignal<TuiSessionModelDefaultRow | undefined>({ ...catalog, stored })
  const writes: (TuiSessionModelDefaultProfile | null)[] = []
  let backs = 0
  const back = (dialog: DialogContext) => {
    backs++
    dialog.clear()
  }
  const mounted = await mountDialog((dialog) => () => (
    <DialogSessionModelDefault
      row={row}
      write={async (profile) => {
        writes.push(profile)
        const applied = answer ? await answer(profile) : true
        const current = row()
        if (applied && current) setRow({ ...current, stored: profile })
        return applied
      }}
      onBack={() => back(dialog)}
    />
  ), undefined, back)
  return { ...mounted, rig: { ...mounted.rig, writes, backs: () => backs, setRow } }
}

test("shows the saved profile and what is in effect, and never offers a saved choice the owner no longer has", async () => {
  await using app = await mount({ agent: "gone", model: "test/retired", variant: "high" })
  const rig = app.rig
  await rig.until("the editor", () => rig.frame().includes("Spawn model"))
  // On one line, for which the editor needs the wide dialog.
  expect(rig.frame()).toContain("In effect: test/model · rule the-name-of-a-rule-for-one-session")
  expect(rig.line("Agent")).toContain("gone (unavailable)")
  expect(rig.line("Model")).toContain("test/retired (unavailable)")
  expect(rig.line("Variant")).toContain("high (unavailable)")
  // Nothing changed, and the saved choice could not be saved again anyway.
  expect(rig.frame()).not.toContain("Save")
  expect(rig.frame()).toContain("Inherit")

  await rig.press("down")
  await rig.press("enter")
  await rig.until("the model choices", () => rig.frame().includes("Spawn model: model"))
  expect(rig.frame()).toContain("Other")
  expect(rig.frame()).not.toContain("test/retired")
  await rig.press("escape")
  await rig.until("the editor again", () => rig.frame().includes("In effect:"))
  await rig.press("enter")
  await rig.until("the model choices again, from the row Escape came back to", () => rig.frame().includes("Spawn model: model"))
  expect(rig.writes).toEqual([])
})

test("Escape steps back one screen keeping the draft, and Save writes the whole profile", async () => {
  await using app = await mount(null)
  const rig = app.rig
  await rig.until("the editor", () => rig.frame().includes("Spawn model"))
  expect(rig.line("Model")).toContain("Choose a model")
  expect(rig.frame()).not.toContain("Inherit")

  await rig.press("enter")
  await rig.pick("Spawn model: agent", "plan", "Build")
  await rig.until("the agent in the draft", () => rig.line("Agent").includes("Plan"))
  // A profile without a model cannot be saved.
  expect(rig.frame()).not.toContain("Save")

  await rig.press("down")
  await rig.press("enter")
  await rig.until("the model choices", () => rig.frame().includes("Spawn model: model"))
  await rig.press("escape")
  await rig.until("the editor, the agent still chosen", () => rig.frame().includes("In effect:") && rig.line("Agent").includes("Plan"))
  await rig.press("enter")
  await rig.pick("Spawn model: model", "Other", "Model ")
  await rig.until("the model in the draft", () => rig.line("Model").includes("Other") && rig.frame().includes("Unsaved changes"))
  expect(rig.line("Variant")).toContain("Model's default")

  await rig.press("down")
  await rig.press("enter")
  await rig.pick("Spawn model: variant", "max", "Model's default")
  await rig.until("the variant in the draft", () => rig.line("Variant").includes("max"))
  expect(rig.writes).toEqual([])

  await rig.press("down")
  await rig.press("enter")
  // A saved profile goes back to the advanced options, whose row shows what the owner now holds.
  await rig.until("back to the advanced options", () => rig.backs() === 1)
  expect(rig.writes).toEqual([{ agent: "plan", model: "test/other", variant: "max" }])
})

test("a saved choice the owner cannot run can only be dropped", async () => {
  await using app = await mount({ agent: null, model: "test/model", variant: "high" })
  const rig = app.rig
  rig.setRow({ ...catalog, agents: [], models: [], stored: { agent: null, model: "test/model", variant: "high" } })
  await rig.until("the unavailable choice", () => rig.line("Model").includes("test/model (unavailable)"))
  await rig.press("down")
  await rig.press("enter")
  expect(rig.frame()).not.toContain("Spawn model: model")
  await rig.press("down")
  await rig.press("down")
  await rig.press("enter")
  await rig.until("back", () => rig.backs() === 1)
  expect(rig.writes).toEqual([null])
})

test("a new model drops a variant it does not have", async () => {
  await using app = await mount({ agent: null, model: "test/model", variant: "high" })
  const rig = app.rig
  await rig.until("the editor", () => rig.line("Variant").includes("high"))
  await rig.press("down")
  await rig.press("enter")
  await rig.pick("Spawn model: model", "Other", "Model ")
  await rig.until("the variant dropped", () => rig.line("Variant").includes("Model's default"))
  // Down to Variant, then Save.
  await rig.press("down")
  await rig.press("down")
  await rig.press("enter")
  await rig.until("the save", () => rig.writes.length === 1)
  expect(rig.writes).toEqual([{ agent: null, model: "test/other", variant: null }])
})

test("only a ChatGPT model's default is said to keep auto-switch off", async () => {
  for (const [model, off] of [["openai/gpt", true], ["anthropic/claude", false]] as const) {
    await using app = await mount({ agent: null, model, variant: "high" })
    const rig = app.rig
    rig.setRow({
      ...catalog,
      models: [{ id: model, label: "Model", variants: ["high"] }],
      stored: { agent: null, model, variant: "high" },
    })
    await rig.until("the editor", () => rig.line("Variant").includes("high"))
    await rig.press("down")
    await rig.press("down")
    await rig.press("enter")
    await rig.until("the variant choices", () => rig.frame().includes("Spawn model: variant"))
    expect(rig.line("Model's default").includes("auto-switch stays off")).toBe(off)
  }
})

test("Inherit drops the saved profile and goes back", async () => {
  await using app = await mount({ agent: "plan", model: "test/model", variant: null })
  const rig = app.rig
  await rig.until("the editor", () => rig.frame().includes("Inherit"))
  // Up from the first row wraps to the last, Inherit.
  await rig.press("up")
  await rig.press("enter")
  await rig.until("back to the advanced options", () => rig.backs() === 1)
  expect(rig.writes).toEqual([null])
})

test("Escape from the editor drops the draft and writes nothing", async () => {
  await using app = await mount(null)
  const rig = app.rig
  await rig.until("the editor", () => rig.frame().includes("Spawn model"))
  await rig.press("enter")
  await rig.pick("Spawn model: agent", "build", "Plan")
  await rig.until("the agent in the draft", () => rig.line("Agent").includes("Build"))
  await rig.press("escape")
  await rig.until("back to the advanced options", () => rig.backs() === 1)
  expect(rig.writes).toEqual([])
})

test("a refused write goes back to the advanced options", async () => {
  await using refused = await mount({ agent: null, model: "test/model", variant: null }, async () => false)
  await refused.rig.until("the editor", () => refused.rig.frame().includes("Spawn model"))
  await refused.rig.press("down")
  await refused.rig.press("enter")
  await refused.rig.pick("Spawn model: model", "Other", "Model ")
  await refused.rig.until("Save", () => refused.rig.frame().includes("Unsaved changes"))
  // Down past Variant to Save.
  await refused.rig.press("down")
  await refused.rig.press("down")
  await refused.rig.press("enter")
  await refused.rig.until("back to the advanced options", () => refused.rig.backs() === 1)
  expect(refused.rig.writes).toHaveLength(1)
})

test("a write answered after the user left pulls nobody back", async () => {
  const answer = Promise.withResolvers<boolean>()
  await using late = await mount({ agent: null, model: "test/model", variant: null }, () => answer.promise)
  await late.rig.until("the editor", () => late.rig.frame().includes("Spawn model"))
  await late.rig.press("down")
  await late.rig.press("enter")
  await late.rig.pick("Spawn model: model", "Other", "Model ")
  await late.rig.until("Save", () => late.rig.frame().includes("Unsaved changes"))
  await late.rig.press("down")
  await late.rig.press("down")
  await late.rig.press("enter")
  await late.rig.until("the write sent", () => late.rig.writes.length === 1)
  await late.rig.press("escape")
  await late.rig.until("back to the advanced options", () => late.rig.backs() === 1 && !late.rig.frame().includes("In effect:"))
  answer.resolve(true)
  await answer.promise
  // A macrotask turn runs every reaction the answer queued.
  await new Promise((resolve) => setImmediate(resolve))
  await late.rig.until("still away from the editor", () => !late.rig.frame().includes("In effect:"))
  expect(late.rig.backs()).toBe(1)
})

test.each([true, false])("a write answered after another dialog opened leaves that one alone, applied: %p", async (applied) => {
  const answer = Promise.withResolvers<boolean>()
  await using late = await mount({ agent: null, model: "test/model", variant: null }, () => answer.promise)
  await late.rig.until("the editor", () => late.rig.frame().includes("Inherit"))
  // Up from the first row wraps to the last, Inherit.
  await late.rig.press("up")
  await late.rig.press("enter")
  await late.rig.until("the write sent", () => late.rig.writes.length === 1)
  late.rig.openOther("an unrelated dialog")
  await late.rig.until("the other dialog", () => late.rig.frame().includes("an unrelated dialog"))
  answer.resolve(applied)
  await answer.promise
  // A macrotask turn runs every reaction the answer queued.
  await new Promise((resolve) => setImmediate(resolve))
  await late.rig.until("the other dialog still open", () => late.rig.frame().includes("an unrelated dialog"))
  expect(late.rig.backs()).toBe(0)
})

test("an owner that goes away leaves nothing to edit", async () => {
  await using app = await mount({ agent: null, model: "test/model", variant: null })
  const rig = app.rig
  await rig.until("the editor", () => rig.frame().includes("In effect:"))
  rig.setRow(undefined)
  await rig.until("the empty editor", () => rig.frame().includes("owner is not available") && !rig.frame().includes("In effect:"))
  await rig.press("escape")
  await rig.until("back", () => rig.backs() === 1)
})
