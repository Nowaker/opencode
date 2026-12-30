import { expect, test } from "bun:test"
import { capturesOnly, parseModel, recentModels } from "../../src/context/local"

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

test("a capture model is never stored in recents, so the model used before it stays the default", () => {
  const opus = { providerID: "anthropic", modelID: "claude-opus-5-5" }
  const debug = { providerID: "anthropic-debug", modelID: "claude-opus-5-5" }
  const recent = [opus, { providerID: "openai", modelID: "gpt-6.2-sol" }]
  expect(capturesOnly({ "X-Meridian-Debug": " Capture " })).toBe(true)
  expect(capturesOnly({ "x-meridian-debug": "off" })).toBe(false)
  expect(capturesOnly(undefined)).toBe(false)
  expect(recentModels(debug, recent, capturesOnly({ "x-meridian-debug": "capture" }))).toEqual(recent)
  expect(recentModels(debug, recent, capturesOnly({}))[0]).toEqual(debug)
})
