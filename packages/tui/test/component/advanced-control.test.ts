import { expect, test } from "bun:test";
import { advancedControl, advancedGlyph, advancedIndicators } from "../../src/component/prompt/advanced-control";

test("the trigger keeps the same feature when a per-prompt choice supersedes a standing one", () => {
  const indicators = advancedIndicators({ defaultPriority: "P1", session: true,
    presentation: { customized: { "prompt.autoSwitch": "active", "prompt.autoReturn": "active", "session.priority": "muted" }, inheritReturn: false },
    prompt: { priority: "P0", autoSwitch: "off", autoReturn: "inherit" }, nextTurn: true,
  });
  expect(indicators).toEqual({ "prompt.priority": "active", "prompt.autoSwitch": "muted", "prompt.autoReturn": "muted",
    "session.priority": "muted", "session.nextTurn": "active" });
  expect(advancedGlyph("session.autoSwitch")).toBe(advancedGlyph("prompt.autoSwitch"));
  expect(advancedGlyph("session.autoReturn")).toBe(advancedGlyph("prompt.autoReturn"));
  expect(advancedGlyph("session.priority")).not.toBe(advancedGlyph("prompt.priority"));
});

test("only a known choice is shown when provenance is unavailable", () => {
  expect(advancedIndicators({ defaultPriority: "P1", prompt: { autoSwitch: "inherit" } })).toEqual({});
  expect(advancedIndicators({ defaultPriority: "P2" })).toEqual({ "prompt.priority": "active" });
  expect(advancedIndicators({ defaultPriority: "P1", prompt: { autoReturn: "off" } })).toEqual({ "prompt.autoReturn": "muted" });
});

test("glyphs keep their cell budget without taking away the Advanced entry point", () => {
  const width = (text: string) => Bun.stringWidth(text);
  const indicators = advancedIndicators({ defaultPriority: "P2", prompt: { autoReturn: "off" } });
  const roomy = advancedControl(indicators, 20, width);
  expect(roomy.icons.map(({ tone }) => tone)).toEqual(["active", "muted"]);
  const narrow = advancedControl(indicators, 8, width);
  expect(narrow.icons).toEqual([]);
  expect(width(narrow.label)).toBe(8);
  const minimal = advancedControl(indicators, 1, width);
  expect(width(minimal.label)).toBe(1);
});
