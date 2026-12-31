import { expect, test } from "bun:test"
import { stringWidth } from "../../src/util/tool-input"
import { drawShortcut } from "../../src/util/shortcut-signs"

test.each([
  ["alt+p", "⌥p"],
  ["alt+escape", "⌥esc"],
  ["ctrl+shift+alt+k", "^⌥⇧K"],
  ["ctrl+x m", "^x m"],
  ["ctrl+x down, alt+left, f2", "^x down, ⌥←, f2"],
  ["ctrl+,, meta+enter", "^,, ⌥⏎"],
  ["alt++", "⌥+"],
  ["ctrl+-", "^-"],
  ["shift+tab", "⇧⇥"],
  ["super+ctrl+z", "super+^z"],
  ["super+z", "super+z"],
  ["shift+pgup", "⇧pgup"],
  ["tab", "tab"],
  ["", ""],
])("%j is drawn as %j, and stays so when drawn again", (text, drawn) => {
  expect(drawShortcut(text)).toBe(drawn)
  expect(drawShortcut(drawn)).toBe(drawn)
})

test("each sign is one cell wide", () => {
  expect([..."^⌥⇧⏎⇥←↑→↓"].map((sign) => stringWidth(sign))).toEqual(Array(9).fill(1))
})
