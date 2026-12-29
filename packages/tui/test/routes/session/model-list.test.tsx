import { expect, setDefaultTimeout, test } from "bun:test"
import { TextAttributes } from "@opentui/core"
import { json } from "../../fixture/tui-sdk"
import { ENTER, rgb, sessionID, withApp, type Rig } from "../../fixture/apply-revert"
import type { NextTurnProfile, NextTurnSource, NextTurnState } from "../../../src/component/prompt/next-turn"
import { contrast } from "../../../src/util/contrast"

// The first test in the file also pays for starting the whole app.
setDefaultTimeout(60_000)

const CTRL_O = "\x0f"
// The rig counts one keypress per byte, so not the arrow key.
const DOWN = "\x0e"

// "cybersec" is only in a provider's ID, "prior" only in a provider's name, and "20261101" only in a model's ID,
// so a search has to look in that field. "Omni Plus" holds the letters of "opus" scattered, and is the newest model.
const providers = [
  {
    id: "anthropic-cybersec",
    name: "Claude Security",
    models: [
      { id: "claude-opus-5-6", name: "Claude Opus 5.6", release_date: "2026-11-01" },
      { id: "claude-5-6-sonnet", name: "Claude Sonnet 5.6", release_date: "2026-11-01" },
    ],
  },
  {
    id: "acct-blue",
    name: "Anthropic Priority",
    models: [{ id: "claude-opus-20261101", name: "Claude Opus 5.6", release_date: "2026-11-01" }],
  },
  {
    id: "openai",
    name: "OpenAI",
    models: [
      { id: "omni-plus", name: "Omni Plus", release_date: "2026-12-01" },
      { id: "gpt-5-6", name: "GPT-5.6", release_date: "2026-10-01" },
    ],
  },
]
const favorite = { providerID: "acct-blue", modelID: "claude-opus-20261101" }

function owner() {
  const writes: (NextTurnProfile | null)[] = []
  const listeners = new Set<(sessionID: string) => void>()
  let state: NextTurnState = { sessionID, ownerEpoch: "epoch-1", revision: "1" }
  const source: NextTurnSource = {
    read: async () => state,
    write: async (input) => {
      writes.push(input.profile)
      return input.profile ? { ...state, revision: "2", pending: input.profile } : state
    },
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    applied: () => undefined,
  }
  return {
    source,
    writes,
    /** Another client sets the override. */
    change(pending: NextTurnProfile) {
      state = { ...state, revision: `${state.revision}+`, pending }
      listeners.forEach((listener) => listener(sessionID))
    },
  }
}

const MAIN = "Select model"
const NEXT = "Next turn: model"
type Picker = typeof MAIN | typeof NEXT

async function open(rig: Rig, picker: Picker) {
  await rig.ready("second answer")
  if (picker === MAIN) rig.api.keymap.dispatchCommand("model.list")
  if (picker === NEXT) {
    await rig.press(CTRL_O)
    await rig.until("the Next turn row", () => rig.frame().includes("Session's choice"))
    await rig.click("Next turn")
    await rig.until("the override's own screen", () => rig.frame().includes("Session's model"))
    await rig.click("Session's model")
  }
  await rig.until(picker, () => rig.frame().includes(picker) && rig.filterFocused())
}

/** The dialog's own lines from its title down, without what shows beside it. */
function dialog(rig: Rig, picker: Picker) {
  const lines = rig.frame().split("\n")
  const top = lines.findIndex((line) => line.includes(picker))
  const left = lines[top].indexOf(picker) - 3
  // The footer reaches two columns further than the title.
  const right = lines[top].lastIndexOf("esc") + 5
  return lines.slice(top).map((line) => line.slice(left, right).replace("●", " ").trim())
}

/** The list as drawn, headings included: it follows the filter and ends at an empty line before the footer or the end. */
function list(rig: Rig, picker: Picker) {
  const rows = dialog(rig, picker).slice(4)
  const end = rows.findIndex((line, index) => line === "" && (rows[index + 1] === "" || rows[index + 1].startsWith("Connect provider")))
  return rows.slice(0, end).filter((line) => line !== "")
}

const headings = ["Favorites", "Test", ...providers.map((provider) => provider.name)]
const models = (rig: Rig, picker: Picker) => list(rig, picker).filter((line) => !headings.includes(line))

async function search(rig: Rig, picker: Picker, words: string) {
  await rig.press(words)
  await rig.until(`"${words}" in the filter`, () => dialog(rig, picker)[2] === words)
}

// Which model a line stands for, however the line is drawn: how it is drawn has its own tests.
const known = {
  "red opus": /^Claude Opus 5\.6 .*(Claude Security|anthropic-cybersec)/,
  "red sonnet": /^Claude Sonnet 5\.6 .*(Claude Security|anthropic-cybersec)/,
  "blue opus": /^Claude Opus 5\.6 .*(Anthropic Priority|acct-blue)/,
  "omni plus": /^Omni Plus/,
}
const found = (rig: Rig, picker: Picker) =>
  models(rig, picker).map((line) => Object.entries(known).find(([, pattern]) => pattern.test(line))?.[0] ?? line)

const pickers = [MAIN, NEXT] as const
const searches = [
  ["opus prior", ["blue opus"]],
  ["prior opus", ["blue opus"]],
  ["cybersec 5.6", ["red opus", "red sonnet"]],
  ["5.6 cybersec", ["red opus", "red sonnet"]],
  ["20261101 prior", ["blue opus"]],
] as const

test.each(pickers.flatMap((picker) => searches.map(([words, expected]) => [picker, words, expected] as const)))(
  "%s: every word of \"%s\" matches in some field, in any order",
  async (picker, words, expected) => {
    await withApp({ width: 120, height: 60, providers, nextTurn: owner().source }, async (rig) => {
      await open(rig, picker)
      await search(rig, picker, words)
      expect(found(rig, picker).toSorted()).toEqual([...expected])
    })
  },
)

test.each(pickers)("%s: a word start comes before a newer model with the same letters scattered", async (picker) => {
  await withApp({ width: 120, height: 60, providers, nextTurn: owner().source }, async (rig) => {
    await open(rig, picker)
    await search(rig, picker, "opus")
    const shown = found(rig, picker)
    expect(shown.slice(0, 2).toSorted()).toEqual(["blue opus", "red opus"])
    expect(shown.slice(2)).toEqual(["omni plus"])
  })
})

test.each(pickers)("%s: a filtered line has the provider right after the model, once", async (picker) => {
  await withApp({ width: 120, height: 60, providers, nextTurn: owner().source }, async (rig) => {
    await open(rig, picker)
    await search(rig, picker, "claude")
    // Whatever stays at the right edge, such as the full ID, has to leave the provider's name whole.
    const lines = models(rig, picker)
    expect(lines.map((line) => line.split(/ {2,}/)[0]).toSorted()).toEqual([
      "Claude Opus 5.6 Anthropic Priority",
      "Claude Opus 5.6 Claude Security",
      "Claude Sonnet 5.6 Claude Security",
    ])
    expect(lines.map((line) => line.match(/Anthropic Priority|Claude Security/g)?.length)).toEqual([1, 1, 1])
  })
})

test("Select model: a filtered favorite names its provider like any other line", async () => {
  await withApp({ width: 120, height: 60, providers, favorites: [favorite] }, async (rig) => {
    await open(rig, MAIN)
    await search(rig, MAIN, "priority")
    expect(models(rig, MAIN)).toHaveLength(1)
    expect(models(rig, MAIN)[0]).toBe("Claude Opus 5.6 Anthropic Priority (Favorite)")
  })
})

const byID = { model_label: "id" } as const

test("Select model: model_label id lists provider/model alone, sorted and grouped as by name", async () => {
  await withApp({ width: 120, height: 60, providers, favorites: [favorite], config: byID }, async (rig) => {
    await open(rig, MAIN)
    expect(list(rig, MAIN)).toEqual([
      "Favorites",
      "acct-blue/claude-opus-20261101",
      "Claude Security",
      // By name, Opus before Sonnet; by ID it would be the other way around.
      "anthropic-cybersec/claude-opus-5-6",
      "anthropic-cybersec/claude-5-6-sonnet",
      "OpenAI",
      "openai/omni-plus",
      "openai/gpt-5-6",
      "Test",
      "test/model",
    ])
  })
})

test("Next turn: model: model_label id lists provider/model alone, grouped as by name", async () => {
  await withApp({ width: 120, height: 60, providers, nextTurn: owner().source, config: byID }, async (rig) => {
    await open(rig, NEXT)
    // The first line is the session's own choice, not a model of the list.
    expect(list(rig, NEXT).slice(1)).toEqual([
      "Test",
      "test/model",
      "Claude Security",
      "anthropic-cybersec/claude-opus-5-6",
      "anthropic-cybersec/claude-5-6-sonnet",
      "Anthropic Priority",
      "acct-blue/claude-opus-20261101",
      "OpenAI",
      "openai/omni-plus",
      "openai/gpt-5-6",
    ])
  })
})

test.each(pickers)("%s: model_label id says the provider once on a filtered line", async (picker) => {
  await withApp({ width: 120, height: 60, providers, nextTurn: owner().source, config: byID }, async (rig) => {
    await open(rig, picker)
    await search(rig, picker, "sonnet")
    expect(models(rig, picker)).toEqual(["anthropic-cybersec/claude-5-6-sonnet"])
  })
})

test("Next turn: model: Enter after a search across fields saves the model found", async () => {
  const fake = owner()
  await withApp({ width: 120, height: 60, providers, nextTurn: fake.source }, async (rig) => {
    await open(rig, NEXT)
    await search(rig, NEXT, "prior opus")
    await rig.press(ENTER)
    await rig.until("the way back to the override's screen", () => !rig.frame().includes(NEXT))
    expect(fake.writes).toEqual([{ model: favorite }])
  })
})

test("Next turn: model: Enter in the same burst as the search takes the first match, not the row the cursor was on", async () => {
  const fake = owner()
  await withApp({ width: 120, height: 60, providers, nextTurn: fake.source }, async (rig) => {
    await open(rig, NEXT)
    // The search finds three, so a cursor left on the second row would save the wrong model.
    await rig.press(`${DOWN}opus${ENTER}`)
    await rig.until("the way back to the override's screen", () => !rig.frame().includes(NEXT))
    expect(fake.writes).toEqual([{ model: { providerID: "anthropic-cybersec", modelID: "claude-opus-5-6" } }])
  })
})

// The server lists its providers again; the cursor is on the second row, whose place in the list then changes.
const refreshes = pickers.flatMap((picker) =>
  ["opus", ""].map((words) => {
    const chosen = words && picker === NEXT ? "acct-blue/claude-opus-20261101" : "anthropic-cybersec/claude-opus-5-6"
    return [picker, words, chosen] as const
  }),
)

// A highlighted match is drawn apart from the rest of its line, so this looks at the text before it.
const cursorOn = (rig: Rig, id: string) => rig.hasBackground(id.split("opus")[0], id, rig.theme().primary)

const marked = (rig: Rig, id: string) => rig.frame().split("\n").some((line) => line.includes("●") && line.includes(id))

function relist(rig: Rig, catalog: typeof providers, next: typeof providers) {
  catalog.splice(0, catalog.length, ...next)
  rig.emit({ id: "evt_refresh", type: "server.instance.disposed", properties: { directory: "/" } })
}

async function refreshing(
  [picker, words, chosen]: (typeof refreshes)[number],
  body: (rig: Rig, refresh: (next: typeof providers, done: () => boolean) => Promise<void>, saved: () => string | undefined) => Promise<void>,
) {
  const fake = owner()
  const catalog = [...providers]
  await withApp({ width: 120, height: 60, providers: catalog, nextTurn: fake.source, config: byID }, async (rig) => {
    await open(rig, picker)
    if (words) await search(rig, picker, words)
    // Without a search the cursor starts on the last model or, for the next turn, on the session's own choice.
    await rig.press(words ? DOWN : `${DOWN}${DOWN}`)
    await rig.until(`the cursor on ${chosen}`, () => cursorOn(rig, chosen))
    await body(
      rig,
      async (next, done) => {
        relist(rig, catalog, next)
        await rig.until("the refreshed list", done)
      },
      () => {
        if (picker === MAIN) return rig.frame().match(/Build · (\S+)/g)?.at(-1)?.slice("Build · ".length)
        const model = fake.writes[0]?.model
        return model && `${model.providerID}/${model.modelID}`
      },
    )
  })
}

const added = { id: "aaa", name: "Aaa", models: [{ id: "claude-opus-6", name: "Claude Opus 6", release_date: "2027-01-01" }] }

test.each(refreshes)("%s: a refresh that adds a match above the cursor (%p) keeps it on its model", async (picker, words, chosen) => {
  await refreshing([picker, words, chosen], async (rig, refresh, saved) => {
    await refresh([added, ...providers], () => rig.frame().includes("aaa/claude-opus-6"))
    await rig.until("the cursor still on it", () => cursorOn(rig, chosen))
    await rig.press(ENTER)
    await rig.until(`${chosen} saved`, () => !rig.frame().includes(picker) && saved() === chosen)
  })
})

test.each(refreshes)("%s: a refresh that drops the model under the cursor (%p) takes a second Enter", async (picker, words, chosen) => {
  await refreshing([picker, words, chosen], async (rig, refresh, saved) => {
    const left = providers.map((provider) => ({ ...provider, models: provider.models.filter((model) => `${provider.id}/${model.id}` !== chosen) }))
    const before = saved()
    await refresh(left, () => !rig.frame().includes(chosen))
    const first = list(rig, picker).find((line) => line.includes("/"))?.match(/\S+\/\S+/)?.[0]
    if (!first) throw new Error(rig.frame())
    await rig.until("the cursor on the first row", () => cursorOn(rig, first))
    await rig.press(ENTER)
    expect(rig.api.ui.dialog.open).toBe(true)
    expect(rig.frame()).toContain(picker)
    expect(saved()).toBe(before)
    await rig.press(ENTER)
    // Without a search, the first row of the next turn's list is the session's own choice, which saves no model.
    await rig.until("the first row taken", () => !rig.frame().includes(picker) && (!words && picker === NEXT ? saved() === undefined : saved() === first))
  })
})

test.each(refreshes)("%s: a model under the cursor (%p) that goes and comes back is taken by the first Enter", async (picker, words, chosen) => {
  await refreshing([picker, words, chosen], async (rig, refresh, saved) => {
    // With a search nothing is left to list; without one the rows of the rig's own provider are.
    await refresh([], () => !rig.frame().includes(chosen) && (!words || rig.frame().includes("No results found")))
    await refresh(providers, () => rig.frame().includes(chosen))
    await rig.until("the cursor back on it", () => cursorOn(rig, chosen))
    await rig.press(ENTER)
    await rig.until(`${chosen} saved`, () => !rig.frame().includes(picker) && saved() === chosen)
  })
})

test("Next turn: model: a cursor nobody moved follows what another client sets, and a refresh alone does not move it", async () => {
  const fake = owner()
  const catalog = [...providers]
  await withApp({ width: 120, height: 60, providers: catalog, nextTurn: fake.source, config: byID }, async (rig) => {
    await open(rig, NEXT)
    const red = "anthropic-cybersec/claude-opus-5-6"
    const blue = "acct-blue/claude-opus-20261101"
    fake.change({ model: { providerID: "anthropic-cybersec", modelID: "claude-opus-5-6" } })
    await rig.until("the cursor on the first choice", () => marked(rig, red) && cursorOn(rig, red))
    fake.change({ model: favorite })
    await rig.until("the cursor on the second choice", () => marked(rig, blue) && cursorOn(rig, blue))
    relist(rig, catalog, [{ ...added, id: "bbb" }, ...providers])
    await rig.until("the cursor still on it", () => rig.frame().includes("bbb/claude-opus-6") && cursorOn(rig, blue))
    // The other client can choose a model before this one has it in its list.
    fake.change({ model: { providerID: "aaa", modelID: "claude-opus-6" } })
    await rig.until("a choice that is not listed", () => !marked(rig, blue))
    expect(cursorOn(rig, blue)).toBe(true)
    relist(rig, catalog, [added, ...providers])
    await rig.until("the cursor on the choice now listed", () => cursorOn(rig, "aaa/claude-opus-6"))
    await rig.press(ENTER)
    await rig.until("the way back to the override's screen", () => !rig.frame().includes(NEXT))
    expect(fake.writes).toEqual([{ model: { providerID: "aaa", modelID: "claude-opus-6" } }])
  })
})

test("Next turn: model: a model already set but not listed yet when the picker opens gets the cursor once it is", async () => {
  const fake = owner()
  const catalog = [...providers]
  const model = { providerID: "aaa", modelID: "claude-opus-6" }
  fake.change({ model })
  await withApp({ width: 120, height: 60, providers: catalog, nextTurn: fake.source, config: byID }, async (rig) => {
    await rig.ready("second answer")
    await rig.press(CTRL_O)
    await rig.until("the Next turn row", () => rig.frame().includes("until used"))
    await rig.click("Next turn", "until used")
    await rig.until("the override's own screen", () => rig.frame().includes("Use the session's choice"))
    await rig.click("Model ", "aaa/claude-opus-6")
    await rig.until(NEXT, () => rig.frame().includes(NEXT) && rig.filterFocused() && cursorOn(rig, "Session's model"))
    relist(rig, catalog, [added, ...providers])
    await rig.until("the cursor on the model now listed", () => marked(rig, "aaa/claude-opus-6") && cursorOn(rig, "aaa/claude-opus-6"))
    await rig.press(ENTER)
    await rig.until("the way back to the override's screen", () => !rig.frame().includes(NEXT))
    expect(fake.writes).toEqual([{ model }])
  })
})

test.each([
  ["moved", DOWN, "test/model"],
  ["moved and moved back", `${DOWN}\x10`, "Session's model"],
  ["put there by a search", "opus", "anthropic-cybersec/claude-opus-5-6"],
] as const)("Next turn: model: a cursor someone %s stays when another client sets the model", async (_, keys, row) => {
  const fake = owner()
  await withApp({ width: 120, height: 60, providers, nextTurn: fake.source, config: byID }, async (rig) => {
    await open(rig, NEXT)
    await rig.press(keys)
    await rig.until(`the cursor on ${row}`, () => cursorOn(rig, row))
    fake.change({ model: favorite })
    await rig.until("the other client's choice", () => marked(rig, "acct-blue/claude-opus-20261101"))
    expect(cursorOn(rig, row)).toBe(true)
  })
})

test.each(pickers.flatMap((picker) => (["dark", "light"] as const).map((mode) => [picker, mode] as const)))(
  "%s: the matched letters are highlighted, readable on every line (%s)",
  async (picker, mode) => {
    await withApp({ width: 120, height: 60, mode, providers, nextTurn: owner().source, config: byID }, async (rig) => {
      await open(rig, picker)
      await search(rig, picker, "5.6 cybersec")
      const theme = rig.theme()
      // The first line is under the cursor, the second is not. "5.6" is written "5-6" in an ID.
      for (const [line, background] of [
        ["anthropic-cybersec/claude-opus-5-6", theme.primary],
        ["anthropic-cybersec/claude-5-6-sonnet", theme.backgroundPanel],
      ] as const) {
        const plain = rig.span("anthropic-", line)
        if (!plain) throw new Error(rig.frame())
        expect(rgb(plain.bg)).toEqual(rgb(background))
        for (const word of ["cybersec", "5-6"]) {
          const span = rig.span(word, line)
          if (!span) throw new Error(rig.frame())
          expect(span.text).toBe(word)
          expect(rgb(span.fg)).not.toEqual(rgb(plain.fg))
          expect(contrast(span.fg, span.bg)).toBeGreaterThanOrEqual(4.5)
        }
      }
      expect((rig.span("cybersec", "sonnet")?.attributes ?? 0) & TextAttributes.UNDERLINE).not.toBe(0)
    })
  },
)

test.each(pickers)("%s: on a narrow terminal the provider of an ID is cut and the model stays whole", async (picker) => {
  await withApp({ width: 44, height: 60, providers, nextTurn: owner().source, config: byID }, async (rig) => {
    await open(rig, picker)
    await search(rig, picker, "sonnet")
    expect(models(rig, picker)[0]).toBe("anthropi…ybersec/claude-5-6-sonnet")
  })
})

// They share their model, and with each other their start, their end or the word searched for.
const long = { id: "claude-opus-5-6-20261221-long-context-preview", name: "Claude Opus 5.6 Long Context Preview (2026-12-21)", release_date: "2026-12-21" }
const siblings = [
  { id: "azure-cognitive-services-eastus2-prioritized", name: "Azure Cognitive Services East US 2 Prioritized", models: [long] },
  { id: "azure-cognitive-services-westus3-prioritized", name: "Azure Cognitive Services West US 3 Prioritized", models: [long] },
  { id: "google-vertex-anthropic-europe-west4-prioritized", name: "Google Vertex Anthropic Europe West 4 Prioritized", models: [long] },
]

test.each(
  pickers.flatMap((picker) =>
    [60, 44].flatMap((width) => ["prior long", "opus"].map((words) => [picker, width, words] as const)),
  ),
)("%s: one long model of three long providers says which is which at %i columns (%s)", async (picker, width, words) => {
  await withApp({ width, height: 60, providers: siblings, nextTurn: owner().source, config: byID }, async (rig) => {
    await open(rig, picker)
    await search(rig, picker, words)
    const lines = models(rig, picker).slice(0, 3)
    for (const provider of ["azu\\S*eastus2", "azu\\S*westus3", "goo"])
      expect(lines).toContainEqual(expect.stringMatching(new RegExp(`^${provider}\\S*/claude-opus-5${words === "opus" ? "-6" : ""}\\S*$`)))
  })
  await withApp({ width, height: 60, providers: siblings, nextTurn: owner().source }, async (rig) => {
    await open(rig, picker)
    await search(rig, picker, words)
    const lines = models(rig, picker).slice(0, 3)
    for (const provider of ["Azu.*…East US 2", "Azu.*…West US 3", "Goo"])
      expect(lines).toContainEqual(expect.stringMatching(new RegExp(`^Claude Opus 5${words === "opus" ? "\\.6" : ""}.* ${provider}`)))
  })
})

test.each(pickers)("%s: a filtered line shows its ID whole or not at all", async (picker) => {
  await withApp({ width: 120, height: 60, providers, nextTurn: owner().source }, async (rig) => {
    await open(rig, picker)
    await search(rig, picker, "opus")
    const lines = models(rig, picker)
    for (const line of lines) expect(line).not.toContain("…")
    const opus = lines.filter((line) => line.startsWith("Claude Opus 5.6 "))
    expect(opus).toHaveLength(2)
    expect(opus[0]).not.toBe(opus[1])
  })
})

// Each two share their name, and their IDs differ only at the end or only in the middle.
const twins = [
  {
    id: "openrouter",
    name: "OpenRouter",
    models: [
      { id: "anthropic/claude-opus-5.6", name: "Claude Opus 5.6", release_date: "2026-11-01" },
      { id: "anthropic/claude-opus-5.6:free", name: "Claude Opus 5.6", release_date: "2026-11-01" },
      { id: "anthropic/claude-opus-5.6-20261101-extended-v1:0", name: "Claude Opus 5.6 Dated", release_date: "2026-11-01" },
      { id: "anthropic/claude-opus-5.6-20261221-extended-v1:0", name: "Claude Opus 5.6 Dated", release_date: "2026-11-01" },
    ],
  },
]

test.each(pickers.flatMap((picker) => [60, 44].map((width) => [picker, width] as const)))(
  "%s: models of one provider with the same name say which is which at %i columns",
  async (picker, width) => {
    const tellsApart = (lines: string[], provider: string) => {
      for (const id of ["5\\.6", "5\\.6:free", "20261101\\S*", "20261221\\S*"])
        expect(lines.filter((line) => new RegExp(`^${provider}.*[^:]\\b${id}$`).test(line))).toHaveLength(1)
      expect(new Set(lines).size).toBe(4)
    }
    await withApp({ width, height: 60, providers: twins, nextTurn: owner().source }, async (rig) => {
      await open(rig, picker)
      tellsApart(models(rig, picker).filter((line) => line.startsWith("Claude")), "Claude")
      await search(rig, picker, "opus")
      tellsApart(models(rig, picker), "Clau.* Open")
    })
    await withApp({ width, height: 60, providers: twins, nextTurn: owner().source, config: byID }, async (rig) => {
      await open(rig, picker)
      await search(rig, picker, "opus")
      tellsApart(models(rig, picker), "openrouter/")
    })
  },
)

// One long word each. The second three have a sibling that is short, so all of the rest differs from it.
const packed = [
  ["Claude Opus 5.6", ["claudeopus0123456789a0123456789preview", "claudeopus0123456789b0123456789preview"]],
  ["Claude Opus 5.6 Dated", ["claudeopus", "claudeopus9876543210x9876543210preview", "claudeopus9876543210y9876543210preview"]],
] as const
const packedProviders = [
  {
    id: "openrouter",
    name: "OpenRouter",
    models: packed.flatMap(([name, ids]) => ids.map((id) => ({ id, name, release_date: "2026-11-01" }))),
  },
]

test.each(pickers.flatMap((picker) => [60, 44].map((width) => [picker, width] as const)))(
  "%s: IDs of one word that differ in one character in the middle keep it at %i columns",
  async (picker, width) => {
    for (const config of [{}, byID])
      await withApp({ width, height: 60, providers: packedProviders, nextTurn: owner().source, config }, async (rig) => {
        const tellsApart = () => {
          const lines = models(rig, picker).filter((line) => /^(Cla|openrouter)/.test(line))
          expect(lines).toHaveLength(5)
          expect([...new Set(lines)]).toEqual(lines)
        }
        await open(rig, picker)
        tellsApart()
        await search(rig, picker, "opus")
        tellsApart()
      })
  },
)

// A dialog that puts its cursor somewhere in a timer set it when the filter changed. One set now runs after it.
const settled = () => new Promise((resolve) => setTimeout(resolve, 1))

test("Next turn: model: an arrow typed right behind the search stays where it went", async () => {
  const fake = owner()
  await withApp({ width: 120, height: 60, providers, nextTurn: fake.source }, async (rig) => {
    await open(rig, NEXT)
    await rig.press(`opus${DOWN}`)
    await settled()
    await rig.press(ENTER)
    await rig.until("the way back to the override's screen", () => !rig.frame().includes(NEXT))
    expect(fake.writes).toEqual([{ model: favorite }])
  })
})

test("Select model: Tab typed right behind the search keeps the footer's action focused", async () => {
  await withApp({ width: 120, height: 60, providers }, async (rig) => {
    await open(rig, MAIN)
    await rig.press("opus\t")
    await settled()
    await rig.press(ENTER)
    await rig.until("the providers to connect", () => rig.frame().includes("Connect a provider"))
  })
})

test("Select model: the actions below the list keep whole words and a space before their key at any width", async () => {
  const cybersecPreservation = () => json({ preference: "inherit", revision: 0 })
  const footer = (rig: Rig) => {
    const lines = dialog(rig, MAIN)
    return lines.slice(lines.findIndex((line) => line.startsWith("Connect"))).slice(0, 3)
  }
  for (const [width, expected] of [
    [60, ["Connect provider ctrl+a", "Favorite ctrl+f", "Cybersec: inherit ctrl+o"]],
    [120, [expect.stringMatching(/^Connect provider ctrl\+a  Favorite ctrl\+f {3,}Cybersec: inherit ctrl\+o$/), "", ""]],
  ] as const)
    await withApp({ width, height: 60, providers, cybersecPreservation }, async (rig) => {
      await open(rig, MAIN)
      await rig.until("the session's preference", () => rig.frame().includes("inherit"))
      expect(footer(rig)).toEqual([...expected])
    })
})
