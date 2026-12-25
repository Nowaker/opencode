import { expect, test } from "bun:test"
import { mergeModelState, parseModel, recentModels } from "../../src/context/local"

test("parses model IDs containing slashes", () => {
  expect(parseModel("provider/family/model")).toEqual({
    providerID: "provider",
    modelID: "family/model",
  })
})

test("moves a model to the front, deduplicates, and limits recents", () => {
  const recent = Array.from({ length: 12 }, (_, index) => ({
    providerID: "provider",
    modelID: `model-${index}`,
  }))

  expect(recentModels({ providerID: "provider", modelID: "model-5" }, recent)).toEqual([
    { providerID: "provider", modelID: "model-5" },
    ...recent.slice(0, 5),
    ...recent.slice(6, 10),
  ])
})

test("a pick made while model.json is still being read wins over what it says", () => {
  const model = (modelID: string) => ({ providerID: "p", modelID })
  const saved = { recent: [model("a"), model("b")], favorite: [model("a")], variant: { "p/a": "high", "p/b": "low" } }
  expect(mergeModelState(saved, { recent: [model("b")], favorite: [model("c")], variant: { "p/a": "max" } })).toEqual({
    recent: [model("b"), model("a")],
    favorite: [model("c"), model("a")],
    variant: { "p/a": "max", "p/b": "low" },
  })
  const none = { recent: [], favorite: [], variant: {} }
  expect(mergeModelState(saved, none)).toEqual(saved)
  for (const damaged of [undefined, null, 3, "x", { recent: 1, variant: null }]) expect(mergeModelState(damaged, none)).toEqual(none)
})
