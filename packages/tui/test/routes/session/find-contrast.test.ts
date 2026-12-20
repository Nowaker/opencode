import { expect, test } from "bun:test"
import { RGBA } from "@opentui/core"
import { findContrast } from "../../../src/routes/session/find-contrast"

test("uses readable ink on the Find rail and highlight fills without replacing good theme colors", () => {
  const white = RGBA.fromHex("#ffffff")
  const black = RGBA.fromHex("#000000")
  const lightBlue = RGBA.fromHex("#397df5")
  const muted = RGBA.fromHex("#8a8a8a")
  expect(findContrast(white, lightBlue).equals(black)).toBe(true)
  expect(findContrast(muted, RGBA.fromHex("#333333")).equals(white)).toBe(true)
  const readable = RGBA.fromHex("#233455")
  expect(findContrast(readable, white)).toBe(readable)
})
