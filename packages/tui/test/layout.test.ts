import { describe, expect, test } from "bun:test"
import { TuiLayout } from "../src/layout"

describe("prompt sizes", () => {
  test("a percentage is of the space, at least 1, and a count stays a count", () => {
    expect(TuiLayout.size("80%", 20)).toBe(16)
    expect(TuiLayout.size("100%", 20)).toBe(20)
    expect(TuiLayout.size("1%", 20)).toBe(1)
    expect(TuiLayout.size(12, 20)).toBe(12)
    expect(TuiLayout.size(undefined, 20)).toBeUndefined()
  })

  test("the home prompt's max width takes columns, 'auto' or a percentage of the home column", () => {
    expect(TuiLayout.homePromptMaxWidth(undefined, 200)).toBe(75)
    expect(TuiLayout.homePromptMaxWidth(90, 200)).toBe(90)
    expect(TuiLayout.homePromptMaxWidth("auto", 200)).toBe(140)
    expect(TuiLayout.homePromptMaxWidth("50%", 204)).toBe(100)
  })

  test("the text area starts at min_height and grows to max_height, never past the space", () => {
    expect(TuiLayout.promptRows({ terminalHeight: 30 })).toEqual({ min: 1, max: 10 })
    expect(TuiLayout.promptRows({ terminalHeight: 12 })).toEqual({ min: 1, max: 6 })
    expect(TuiLayout.promptRows({ terminalHeight: 30, space: 4 })).toEqual({ min: 1, max: 4 })
    // Before the space is measured the text area still keeps to the terminal less the prompt's rows.
    expect(TuiLayout.promptRows({ max: 999, terminalHeight: 30 })).toEqual({ min: 1, max: 25 })
    expect(TuiLayout.promptRows({ max: 999, terminalHeight: 30, space: 21 })).toEqual({ min: 1, max: 21 })
    expect(TuiLayout.promptRows({ min: 5, max: "50%", terminalHeight: 30, space: 20 })).toEqual({ min: 5, max: 10 })
    expect(TuiLayout.promptRows({ min: "25%", max: "80%", terminalHeight: 30, space: 20 })).toEqual({ min: 5, max: 16 })
    expect(TuiLayout.promptRows({ min: 30, terminalHeight: 30, space: 20 })).toEqual({ min: 10, max: 10 })
    // Too little room still leaves one row to type in.
    expect(TuiLayout.promptRows({ terminalHeight: 8, space: -3 })).toEqual({ min: 1, max: 1 })
  })

  test("the prompt's space leaves the logo, the row above it, the notice and the padding", () => {
    expect(TuiLayout.homePromptSpace({ height: 27, logo: 4, notice: 0 })).toBe(21)
    expect(TuiLayout.homePromptSpace({ height: 27, logo: 0, notice: 1 })).toBe(25)
    expect(TuiLayout.sessionPromptSpace(30)).toBe(28)
  })

  test("the session prompt grows to half the column, or its chrome and six rows, and leaves the transcript four", () => {
    expect(TuiLayout.sessionPromptLimit(30)).toBe(15)
    expect(TuiLayout.sessionPromptLimit(60)).toBe(30)
    // 16 rows less the padding, the gap and four rows of transcript leave 10, under chrome + 6.
    expect(TuiLayout.sessionPromptLimit(16)).toBe(10)
    // 14 rows: full chrome (5) and 3 rows of text, with the gap and four rows of transcript above.
    expect(TuiLayout.sessionPromptGap(14)).toBe(1)
    expect(TuiLayout.sessionPromptLimit(14)).toBe(8)
    // 9 rows: the column gives up the gap; four rows of transcript leave the prompt 4.
    expect(TuiLayout.sessionPromptGap(9)).toBe(0)
    expect(TuiLayout.sessionPromptSpace(9)).toBe(8)
    expect(TuiLayout.sessionPromptLimit(9)).toBe(4)
    expect(TuiLayout.promptRows({ max: 999, terminalHeight: 9, space: 8 - 3, limit: 4 - 3 })).toEqual({ min: 1, max: 1 })
    // However short the column, the prompt keeps one row of text.
    expect(TuiLayout.sessionPromptLimit(5)).toBe(1)
    expect(TuiLayout.sessionPromptLimit(3)).toBe(1)
    // A limit caps the text area without changing what a percentage is of.
    expect(TuiLayout.promptRows({ max: 999, terminalHeight: 60, space: 53, limit: 25 })).toEqual({ min: 1, max: 25 })
    expect(TuiLayout.promptRows({ max: "40%", terminalHeight: 60, space: 53, limit: 25 })).toEqual({ min: 1, max: 21 })
    expect(TuiLayout.promptRows({ min: 30, max: 999, terminalHeight: 60, space: 53, limit: 25 })).toEqual({ min: 25, max: 25 })
  })

  test("a prompt short of room goes compact, then gives up its edge, its agent row and its status row", () => {
    const rows = { meta: 1, active: 0, status: 1 }
    const full = TuiLayout.fullPromptChrome
    expect(TuiLayout.promptChrome(undefined, rows)).toEqual(full)
    expect(TuiLayout.promptChrome(6, rows)).toEqual(full)
    expect(TuiLayout.promptChromeHeight(full, rows)).toBe(5)
    // Wrapped chrome needs more room before the prompt keeps all of it.
    expect(TuiLayout.promptChrome(6, { meta: 2, active: 0, status: 1 }).compact).toBe(true)
    expect(TuiLayout.promptChrome(9, { meta: 1, active: 2, status: 2 })).toEqual(full)
    expect(TuiLayout.promptChrome(8, { meta: 1, active: 2, status: 2 })).toEqual({ ...full, compact: true })
    expect(TuiLayout.promptChrome(4, rows)).toEqual({ compact: true, edge: true, meta: true, status: true })
    expect(TuiLayout.promptChrome(3, rows)).toEqual({ compact: true, edge: false, meta: true, status: true })
    expect(TuiLayout.promptChrome(2, rows)).toEqual({ compact: true, edge: false, meta: false, status: true })
    expect(TuiLayout.promptChrome(1, rows)).toEqual({ compact: true, edge: false, meta: false, status: false })
    // A compact prompt holds its rows to one each, however they wrap.
    const wrapped = { meta: 2, active: 2, status: 3 }
    expect(TuiLayout.promptChromeHeight(TuiLayout.promptChrome(4, wrapped), wrapped)).toBe(3)
    // The session limits at 9, 8, 7 and 6 rows leave one row of text under that chrome.
    for (const [height, kept] of [[9, 3], [8, 2], [7, 1], [6, 0]]) {
      const limit = TuiLayout.sessionPromptLimit(height)
      expect(TuiLayout.promptChromeHeight(TuiLayout.promptChrome(limit, rows), rows)).toBe(kept)
      expect(limit - kept).toBe(1)
    }
  })
})

describe("home stack", () => {
  const stack = (input: Partial<Parameters<typeof TuiLayout.homeStack>[0]>) =>
    TuiLayout.homeStack({ height: 27, logo: 4, prompt: 7, bottom: 4, position: "middle", ...input })

  test("with room to spare the middle prompt is centered and top/bottom keep one row above the logo", () => {
    expect(stack({})).toMatchObject({ spacer: 3.5, gapAbove: 4, gapBelow: 1, bottom: 4, logoTop: 7.5, promptTop: 12.5 })
    expect(stack({ position: "top" })).toMatchObject({ spacer: 0, gapAbove: 1, gapBelow: 1, bottom: 4, logoTop: 1 })
    // At the bottom the tips go above the logo, so the prompt ends on the column's last row.
    expect(stack({ position: "bottom" })).toMatchObject({
      spacer: 10,
      gapAbove: 1,
      gapBelow: 1,
      bottom: 4,
      tipsAbove: true,
      logoTop: 15,
      promptTop: 20,
    })
  })

  test("a tall prompt shrinks the gaps and tips, the gap above the logo to one row", () => {
    expect(stack({ prompt: 22 })).toMatchObject({ spacer: 0, gapAbove: 1, gapBelow: 0, bottom: 0 })
    expect(stack({ prompt: 16 })).toMatchObject({ spacer: 0.5, gapAbove: 3, gapBelow: 0, bottom: 3 })
    for (const position of ["middle", "top", "bottom"] as const)
      for (let prompt = 7; prompt <= 22; prompt++) {
        const result = stack({ prompt, position })
        expect(result.gapAbove).toBeGreaterThanOrEqual(1)
        expect(result.gapAbove + 4 + result.gapBelow + prompt + result.bottom).toBeLessThanOrEqual(27)
      }
  })

  test("without the logo there are no gaps", () => {
    expect(stack({ logo: 0, prompt: 20 })).toMatchObject({ spacer: 1.5, gapAbove: 0, gapBelow: 0, bottom: 4 })
    expect(stack({ logo: 0, prompt: 27 })).toMatchObject({ spacer: 0, gapAbove: 0, gapBelow: 0, bottom: 0 })
  })

  test("home.tips wins over the remembered tips toggle, which applies only when it is unset", () => {
    expect(TuiLayout.homeTipsShown({})).toBe(true)
    expect(TuiLayout.homeTipsShown({ configured: false })).toBe(false)
    expect(TuiLayout.homeTipsShown({ kv: false, configured: false })).toBe(false)
    expect(TuiLayout.homeTipsShown({ kv: true, configured: true })).toBe(true)
    expect(TuiLayout.homeTipsShown({ kv: true })).toBe(false)
  })
})
