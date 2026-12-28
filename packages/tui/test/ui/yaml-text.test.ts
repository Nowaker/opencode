import { RGBA, type TextChunk } from "@opentui/core"
import { expect, test } from "bun:test"
import { DEFAULT_THEMES, resolveTheme } from "../../src/theme"
import { colorYaml } from "../../src/ui/yaml-text"

const theme = resolveTheme(DEFAULT_THEMES.opencode, "dark")
const chunk = (text: string, extra: Partial<TextChunk> = {}): TextChunk => ({ __isChunk: true, text, ...extra })
const joined = (chunks: TextChunk[]) => chunks.map((item) => item.text).join("")

test("only plain text is recolored, and the text stays whole wherever the chunks are cut", () => {
  const own = RGBA.fromInts(1, 2, 3)
  const bold = chunk("bold", { attributes: 1 })
  const colored = chunk("own", { fg: own })
  const chunks = [chunk("Intro\n\nfir"), chunk("st: "), bold, chunk(" then "), colored, chunk("\nsecond: 12\n\nAfter")]
  const result = colorYaml(chunks, joined(chunks), theme)
  expect(joined(result)).toBe(joined(chunks))
  expect(result).toContain(bold)
  expect(result).toContain(colored)
  const fg = (text: string) => result.find((item) => item.text === text)?.fg
  expect(fg("fir")).toEqual(fg("second"))
  expect(fg("fir")).toBeDefined()
  expect(fg("12")).not.toEqual(fg("second"))
  expect(result[0]).toEqual(chunk("Intro\n\n"))
  expect(result.at(-1)).toEqual(chunk("\n\nAfter"))
})

test("more than 200 lines of YAML stay plain", () => {
  const lines = (count: number) => Array.from({ length: count }, (_, index) => `key${index}: value`).join("\n")
  const most = [chunk(lines(200))]
  expect(colorYaml(most, most[0].text, theme).length).toBeGreaterThan(200)
  const more = [chunk(lines(201))]
  expect(colorYaml(more, more[0].text, theme)).toBe(more)
})
