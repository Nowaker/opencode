import { expect, test } from "bun:test"
import { RGBA } from "@opentui/core"
import { DEFAULT_THEMES, resolveTheme } from "../../src/theme"
import { answerColor } from "../../src/theme/answer-color"
import { contrast } from "../../src/util/contrast"

const names = ["red", "green", "yellow", "blue", "purple"]
const themes = Object.entries(DEFAULT_THEMES).flatMap(([name, theme]) =>
  (["dark", "light"] as const).map((mode) => [`${name} ${mode}`, resolveTheme(theme, mode)] as const),
)
const opencode = resolveTheme(DEFAULT_THEMES.opencode, "dark")

test("every named color can be read, and told from the others, in every theme", () => {
  const poor = themes.flatMap(([title, theme]) => {
    const colors = names.map((name) => answerColor(`color:${name}`, theme, true)!)
    return [
      ...colors.flatMap((color, index) =>
        theme.background.a > 0 && contrast(color, theme.background) < 3 ? [`${title}: ${names[index]}`] : [],
      ),
      ...(new Set(colors.map(String)).size < names.length ? [`${title}: two names look the same`] : []),
    ]
  })
  expect(poor).toEqual([])
})

test("names take the theme's shades, and hex colors their own unless they could not be read", () => {
  expect(answerColor("color:red", opencode, true)).toEqual(opencode.error)
  expect(answerColor("color:GREEN", opencode, true)).toEqual(opencode.success)
  expect(answerColor("color:gray", opencode, true)).toEqual(opencode.textMuted)
  // Solarized's secondary is violet; its primary is the blue one.
  const solarized = resolveTheme(DEFAULT_THEMES.solarized, "dark")
  expect(answerColor("color:blue", solarized, true)).toEqual(solarized.primary)
  expect(answerColor("color:#ff8800", opencode, true)).toEqual(RGBA.fromHex("#ff8800"))
  expect(answerColor("color:#f80", opencode, true)).toEqual(RGBA.fromHex("#ff8800"))
  expect(answerColor("color:#111111", opencode, true)).toBeNull()
})

test("an address that is not a color stays a link, with colors on or off", () => {
  const links = ["color:", "color:nice", "color:#12", "color:red;x", "color:red/page", "color:toString"]
  for (const address of [...links, "https://example.com/color:red"])
    for (const enabled of [true, false]) expect(answerColor(address, opencode, enabled)).toBeUndefined()
})

test("with colors off a color hides its address and draws nothing", () => {
  for (const address of ["color:red", "color:Grey", "color:#ff8800", "color:#111111"])
    expect(answerColor(address, opencode, false)).toBeNull()
})
