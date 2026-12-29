import { expect, test } from "bun:test"
import { matchStyle } from "../../src/component/model-line"
import { DEFAULT_THEMES, resolveTheme, selectedForeground } from "../../src/theme"
import { contrast } from "../../src/util/contrast"

test("matched letters read in every theme, on the highlighted row and off it, and differ from the text around them", () => {
  for (const json of Object.values(DEFAULT_THEMES))
    for (const mode of ["dark", "light"] as const) {
      const theme = resolveTheme(json, mode)
      for (const [state, text, background] of [
        ["plain", theme.text, theme.backgroundPanel],
        ["dimmed", theme.text, theme.backgroundElement],
        ["highlighted", selectedForeground(theme), theme.primary],
      ] as const) {
        const style = matchStyle(theme, state)
        if (!style.fg) throw new Error("no color")
        const behind = style.bg ?? background
        // A see-through background is the terminal's own, which the theme does not know.
        if (behind.a) expect(contrast(style.fg, behind)).toBeGreaterThanOrEqual(4.5)
        expect(style.fg.equals(text) && behind.equals(background)).toBe(false)
      }
    }
})
