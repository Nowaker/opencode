/** @jsxImportSource @opentui/solid */
import { expect, setDefaultTimeout, test } from "bun:test"
import type {
  TuiSessionModelDefaultReply,
  TuiSessionOptions,
  TuiSubtaskModels,
  TuiSubtaskModelsWrite,
} from "@opencode-ai/plugin/tui"
import { createSubtaskModels, readySubtaskModels, subtaskKey } from "../../src/component/prompt/subtask-models"
import type { DialogContext } from "../../src/ui/dialog"
import { mountDialog } from "../fixture/dialog"

setDefaultTimeout(30_000)

const sessionID = "ses_subtasks"
const row = (kind: "category" | "agent", name: string, variant = "medium") => ({
  kind,
  name,
  setting: { model: "test/sol", variant },
  pick: null,
  pickUsable: true,
})
const listed: TuiSubtaskModels = {
  kind: "ready",
  ownerEpoch: "a",
  revision: "0",
  otherPicks: 0,
  rows: [row("category", "deep-high"), row("category", "quick", "low"), row("agent", "oracle")],
  models: [
    { id: "test/sol", label: "Sol", variants: ["low", "medium"] },
    { id: "other/opus", label: "Opus", variants: ["high"] },
    { id: "other/plain", label: "Plain", variants: [] },
  ],
}
const opus = { model: "other/opus", variant: "high" }

// A stand-in for the owner: picks under a revision, written only against the revision the menu saw.
async function mount(
  start: Partial<TuiSubtaskModels> = {},
  options: { width?: number; height?: number; hold?: () => Promise<void> } = {},
) {
  const { DialogSubtaskModels } = await import("../../src/component/dialog-subtask-models")
  let state: TuiSubtaskModels = { ...listed, ...start }
  const writes: Pick<TuiSubtaskModelsWrite, "targets" | "pick">[] = []
  const failures: string[] = []
  let backs = 0
  const catalog = (changed?: number): TuiSessionOptions => ({
    sessionID,
    rows: [],
    extensions: { subtaskModels: { version: 1, state, ...(changed === undefined ? {} : { changed }) } },
  })
  const source = {
    read: async () => undefined,
    readSubtaskModels: async () => catalog(),
    writeSubtaskModels: async ({
      targets,
      pick,
      ifRevision,
    }: TuiSubtaskModelsWrite): Promise<TuiSessionModelDefaultReply> => {
      await options.hold?.()
      if (ifRevision !== state.revision) return { kind: "conflict", error: "stale_revision", catalog: catalog() }
      writes.push({ targets, pick })
      const names = targets === "all" ? undefined : new Set(targets.map(subtaskKey))
      const hit = state.rows.filter(
        (item) => (!names || names.has(subtaskKey(item))) && !Bun.deepEquals(item.pick, pick),
      )
      const changed = hit.length + (names ? 0 : state.otherPicks)
      state = {
        ...state,
        revision: String(Number(state.revision) + 1),
        otherPicks: names ? state.otherPicks : 0,
        rows: state.rows.map((item) => (hit.includes(item) ? { ...item, pick, pickUsable: true } : item)),
      }
      return { kind: "ready", catalog: catalog(changed) }
    },
  }
  const target = { source }
  let refresh = () => {}
  const back = (dialog: DialogContext) => {
    backs++
    dialog.clear()
  }
  const mounted = await mountDialog(
    (dialog) => {
      const store = createSubtaskModels({
        target: () => target,
        onSaved: () => {},
        onFailure: (message) => failures.push(message),
      })
      refresh = () => store.refresh(target, sessionID)
      refresh()
      return () => (
        <DialogSubtaskModels
          models={() => {
            const value = store.value()
            return readySubtaskModels(value && { sessionID, rows: [], extensions: { subtaskModels: value } })
          }}
          write={(choice) => store.write(target, sessionID, choice)}
          onBack={() => back(dialog)}
        />
      )
    },
    { width: options.width ?? 100, height: options.height ?? 70 },
    back,
  )
  const rig = {
    ...mounted.rig,
    writes,
    failures,
    backs: () => backs,
    /** What another client of the same session does. */
    elsewhere(change: Partial<TuiSubtaskModels>) {
      state = { ...state, ...change }
    },
    /** Asks the owner again under whatever screen is open. */
    async reread() {
      refresh()
      // A macrotask turn runs every reaction the answer queued.
      await new Promise((resolve) => setImmediate(resolve))
    },
    list: (what: string) => mounted.rig.until(what, () => mounted.rig.frame().includes("Categories")),
    /** Moves to a row by filtering for it, and opens it. */
    open: (name: string, gone: string) => mounted.rig.pick("Subtask models", name, gone, `: ${name.toLowerCase()}`),
  }
  await rig.until("the list", () => rig.frame().includes("All rows"))
  return { ...mounted, rig }
}

const picked = (name: string) => listed.rows.map((item) => (item.name === name ? { ...item, pick: opus } : item))

test("every row shows what it runs on, and one row is set through model and effort, at once", async () => {
  await using app = await mount()
  const rig = app.rig
  expect(rig.line("deep-high")).toContain("Sol medium")
  expect(rig.line("quick")).toContain("Sol low")
  expect(rig.line("oracle")).toContain("Sol medium")
  expect(rig.frame()).toContain("• your pick, in this session only. The rest is OMO's setting.")
  expect(rig.frame()).toContain("A subtask that asks for a provider ignores your picks.")
  expect(rig.frame()).not.toContain("Clear all")

  await rig.open("deep-high", "quick")
  // Nothing is picked, so there is nothing to go back to.
  expect(rig.frame()).not.toContain("Use OMO's setting")
  await rig.pick("Subtask models: deep-high", "Opus", "Plain")
  await rig.pick("deep-high: Opus", "high", "Model's default")
  await rig.list("the list again")
  expect(rig.writes).toEqual([{ targets: [{ kind: "category", name: "deep-high" }], pick: opus }])
  expect(rig.line("deep-high")).toMatch(/• +deep-high +Opus high/)
  expect(rig.line("quick")).toContain("Sol low")
  expect(rig.line("Clear all")).toContain("1 pick")

  // Back on the same row, whose own screen now offers the setting under the pick.
  await rig.press("enter")
  await rig.until("the row's models", () => rig.frame().includes("Subtask models: deep-high"))
  expect(rig.line("Use OMO's setting")).toContain("Sol medium")
  await rig.pick("Subtask models: deep-high", "Use OMO", "Plain")
  await rig.list("the list after the pick was dropped")
  expect(rig.writes.at(-1)).toEqual({ targets: [{ kind: "category", name: "deep-high" }], pick: null })
  expect(rig.line("deep-high")).toContain("Sol medium")
  expect(rig.frame()).not.toContain("Clear all")
})

test("a model without levels is saved without asking for one, for every row of one table", async () => {
  await using app = await mount({ rows: picked("quick") })
  const rig = app.rig
  await rig.open("All categories", "All named agents")
  await rig.pick("Subtask models: all categories", "Plain", "Opus")
  await rig.until("how many were set", () => rig.frame().includes("2 rows changed to Plain"))
  await rig.list("the list")
  expect(rig.writes).toEqual([
    {
      targets: [
        { kind: "category", name: "deep-high" },
        { kind: "category", name: "quick" },
      ],
      pick: { model: "other/plain", variant: null },
    },
  ])
  expect(rig.line("quick")).toContain("Plain")
  expect(rig.line("oracle")).toContain("Sol medium")
})

test("Clear all drops every pick, also one saved for a name the list no longer has", async () => {
  await using app = await mount({ rows: picked("oracle"), otherPicks: 1 })
  const rig = app.rig
  expect(rig.line("Clear all")).toContain("2 picks")
  await rig.press("down")
  await rig.press("enter")
  await rig.until("how many were dropped", () => rig.frame().includes("2 picks cleared"))
  await rig.until("nothing left to clear", () => !rig.frame().includes("Clear all"))
  expect(rig.writes).toEqual([{ targets: "all", pick: null }])
  expect(rig.line("oracle")).toContain("Sol medium")
})

test("a pick this machine cannot run shows what runs instead, and its own screen names it", async () => {
  const start = {
    rows: listed.rows.map((item) =>
      item.name === "oracle"
        ? {
            ...item,
            pick: { model: "gone/model", variant: "max" },
            pickUsable: false,
            pickReason: "model-not-available",
          }
        : item.name === "quick"
          ? { ...item, unavailable: "its model is not connected" }
          : item,
    ),
  }
  await using app = await mount(start)
  const rig = app.rig
  expect(rig.line("oracle")).toMatch(/• +oracle +Sol medium/)
  expect(rig.line("quick")).toContain("can't run now")
  await rig.open("oracle", "quick")
  expect(rig.frame()).toContain("your pick: gone/model max, not available here")
  await rig.press("escape")
  await rig.until("the list as it was left, search included", () =>
    !rig.frame().includes(": oracle") && rig.line("oracle") !== "" && !rig.frame().includes("Categories"))
  await using other = await mount(start)
  await other.rig.open("quick", "oracle")
  expect(other.rig.frame()).toContain("No subtask can start on OMO's setting now:")
})

test("a session whose picks do not count says so instead of the usual notes", async () => {
  await using app = await mount({ rows: picked("quick"), notApplied: "a security session keeps its own models" })
  expect(app.rig.frame()).toContain("Your picks don't count in this session: a security session keeps its own models")
  expect(app.rig.frame()).not.toContain("your pick, in this session only")
  expect(app.rig.line("quick")).toContain("Sol low")
})

test("a change made elsewhere is not overwritten: nothing is saved and the list shows it", async () => {
  await using app = await mount()
  const rig = app.rig
  rig.elsewhere({ revision: "7", rows: picked("quick") })
  await rig.open("deep-high", "quick")
  await rig.pick("Subtask models: deep-high", "Plain", "Opus")
  await rig.list("the list")
  expect(rig.writes).toEqual([])
  expect(rig.failures).toEqual([
    "The subtask models were changed elsewhere, so nothing was saved. The list shows what holds now.",
  ])
  expect(rig.line("quick")).toContain("Opus high")
  expect(rig.line("deep-high")).toContain("Sol medium")
})

test("a list that is read again while a choice is open does not make that choice current", async () => {
  await using app = await mount()
  const rig = app.rig
  await rig.open("All named agents", "deep-high")
  rig.elsewhere({ revision: "7", rows: [...picked("oracle"), row("agent", "librarian")] })
  await rig.reread()
  await rig.pick("Subtask models: all named agents", "Plain", "Opus")
  await rig.list("the list that holds now")
  expect(rig.writes).toEqual([])
  expect(rig.failures).toHaveLength(1)
  expect(rig.line("oracle")).toContain("Opus high")
  expect(rig.line("librarian")).toContain("Sol medium")
})

test("a terminal of 12 lines still shows the selected row, the notes and a long title in one line each", async () => {
  const name = "a-category-with-a-name-far-too-long-for-one-line-of-this-dialog"
  await using app = await mount({ rows: [row("category", name)] }, { width: 50, height: 12 })
  const rig = app.rig
  await rig.until("the first row", () => rig.frame().includes("All rows"))
  expect(rig.frame()).toContain("• your pick")
  expect(rig.frame()).not.toContain("A subtask that asks for a provider")
  await rig.press("down")
  await rig.press("down")
  await rig.until("the category's row", () => rig.frame().includes("a-category-with"))
  await rig.press("enter")
  await rig.until("the first model", () => rig.frame().includes("Subtask models: a-category") && rig.line("Sol") !== "")
  expect(rig.line("Subtask models")).toContain("esc")
  await rig.press("escape")
  await rig.until(
    "the same row again",
    () => !rig.frame().includes("Subtask models: ") && rig.frame().includes("a-category-with"),
  )
})

test("Escape goes back one screen at a time and saves nothing", async () => {
  await using app = await mount({ rows: picked("deep-high") })
  const rig = app.rig
  await rig.open("deep-high", "quick")
  await rig.pick("Subtask models: deep-high", "Opus", "Plain")
  await rig.until("the levels", () => rig.frame().includes("deep-high: Opus"))
  await rig.press("escape")
  await rig.until("the models", () => rig.frame().includes("Subtask models: deep-high"))
  await rig.press("escape")
  await rig.list("the list")
  await rig.press("escape")
  await rig.until("the advanced options", () => rig.backs() === 1)
  expect(rig.writes).toEqual([])
})

test("an answer that comes once another dialog is open leaves that one alone", async () => {
  const answer = Promise.withResolvers<void>()
  await using app = await mount({ rows: picked("quick") }, { hold: () => answer.promise })
  const rig = app.rig
  await rig.press("down")
  await rig.press("enter")
  // A second Enter while the first is on its way sends nothing more.
  await rig.press("enter")
  rig.openOther("an unrelated dialog")
  await rig.until("the other dialog", () => rig.frame().includes("an unrelated dialog"))
  answer.resolve()
  await rig.until("the answer", () => rig.frame().includes("1 pick cleared"))
  expect(rig.frame()).toContain("an unrelated dialog")
  expect(rig.writes).toEqual([{ targets: "all", pick: null }])
})

test("in a narrow terminal the model gives way, never the effort", async () => {
  await using app = await mount(
    {
      models: [{ id: "test/sol", label: "A model with quite a long name", variants: ["medium"] }],
    },
    { width: 50 },
  )
  expect(app.rig.line("deep-high")).toMatch(/deep-high +A model with.*… medium/)
})
