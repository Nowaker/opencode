import { expect, test } from "bun:test"
import { matchedPositions, searchedModel, searchModels, searchWords } from "../../src/util/model-search"

const option = (providerID: string, modelID: string, provider: string, name: string) => ({
  id: `${providerID}/${modelID}`,
  model: searchedModel({ providerID, modelID, provider, name }),
})
const options = [
  option("openai", "gpt-5-6", "OpenAI", "GPT-5.6"),
  option("openai", "gpt-5", "OpenAI", "GPT-5"),
  option("openrouter", "openai/gpt-5", "OpenRouter", "OpenAI: GPT-5"),
  option("test", "gigapixel-turbo-5", "Test", "Gigapixel Turbo 5"),
]
const find = (query: string) => searchModels(options, searchWords(query)).map((item) => item.id)

test("the exact model comes first, whole words next, scattered letters last", () => {
  expect(find("gpt-5")).toEqual(["openai/gpt-5", "openai/gpt-5-6", "openrouter/openai/gpt-5", "test/gigapixel-turbo-5"])
  expect(find("gpt 5.6")).toEqual(["openai/gpt-5-6"])
})

test("a word with a slash is looked for in provider/model, as model_label id shows it", () => {
  expect(find("openai/gpt-5.6")).toEqual(["openai/gpt-5-6"])
  expect(find("openrouter/openai")).toEqual(["openrouter/openai/gpt-5"])
})

test("a word no field has finds nothing, whatever the others find", () => {
  expect(find("gpt zzz")).toEqual([])
})

test.each([
  ["alpha", "İ Alpha", "Alpha"],
  ["alp", "İ Alpha", "Alp"],
  ["pokemon", "Le Poke\u0301mon", "Poke\u0301mon"],
  ["aa", "İ A-🚀-A x", "AA"],
  ["𝒜", "x 𝒜 𝒞", "𝒜"],
  ["ok", "🚀🚀 ok 𝒞", "ok"],
  // The first letter has one half of the UTF-16 encoding of the one searched for, the second the other half.
  ["𝒜", "𝒞 𐒜", ""],
])("%s in %s highlights its own letters, whole", (query, name, letters) => {
  const { model } = option("test", "zzz", "Test", name)
  const marked = matchedPositions(model, searchWords(query), [{ field: model.name, at: 0 }])
  expect(Array.from({ length: name.length }, (_, index) => (marked.has(index) ? name[index] : "")).join("")).toBe(
    letters,
  )
})
