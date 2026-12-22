import { describe, expect, test } from "bun:test"
import { AgentDisplay } from "../../src/util/agent-display"

describe("agent display", () => {
  test("shortens to the text before the first ' - ' and leaves other names alone", () => {
    const catalog = ["Sisyphus - ultraworker", "Hephaestus - Deep Agent", "build", "plan"]
    expect(AgentDisplay.shortenAgentName("Sisyphus - ultraworker", catalog)).toBe("Sisyphus")
    expect(AgentDisplay.shortenAgentName("Hephaestus - Deep Agent", catalog)).toBe("Hephaestus")
    expect(AgentDisplay.shortenAgentName("build", catalog)).toBe("build")
  })

  test("names that would shorten alike keep their full names, ignoring case", () => {
    const catalog = ["Foo - A", "Foo - B"]
    expect(AgentDisplay.shortenAgentName("Foo - A", catalog)).toBe("Foo - A")
    expect(AgentDisplay.shortenAgentName("Foo - B", catalog)).toBe("Foo - B")
    expect(AgentDisplay.shortenAgentName("Foo - A", ["Foo - A", "foo"])).toBe("Foo - A")
    expect(AgentDisplay.shortenAgentName("Foo - A", ["Foo - A", "bar"])).toBe("Foo")
  })

  test("the drawn name matches itself in the catalog ignoring case, as a titlecased label does", () => {
    expect(AgentDisplay.shortenAgentName("Sisyphus - Ultraworker", ["Sisyphus - ultraworker", "build"])).toBe("Sisyphus")
  })

  test("a name drawn that is not in the catalog still shortens", () => {
    expect(AgentDisplay.shortenAgentName("Sisyphus - ultraworker", [])).toBe("Sisyphus")
  })

  test("name picks the full name, the short one or none", () => {
    const catalog = ["Sisyphus - ultraworker"]
    expect(AgentDisplay.name("Sisyphus - ultraworker", "full", catalog)).toBe("Sisyphus - ultraworker")
    expect(AgentDisplay.name("Sisyphus - ultraworker", "shortened", catalog)).toBe("Sisyphus")
    expect(AgentDisplay.name("Sisyphus - ultraworker", "none", catalog)).toBeUndefined()
  })

  test("an unset setting keeps the default look", () => {
    expect(AgentDisplay.resolve(undefined)).toEqual({
      prompt: { name: "full", square: false },
      footer: { name: "full", square: true },
      notices: { name: "full" },
    })
    expect(AgentDisplay.resolve({ prompt: { square: true }, footer: { name: "none" } })).toEqual({
      prompt: { name: "full", square: true },
      footer: { name: "none", square: true },
      notices: { name: "full" },
    })
  })
})
