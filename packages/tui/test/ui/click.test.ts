import { describe, expect, test } from "bun:test"
import { onClick } from "../../src/ui/click"

// The renderer's verdict on the gesture a release ends.
const after = (moved: boolean) => ({ ctx: { pointerClick: !moved } })
const at = (x: number, button = 0, moved = false) => ({ x, y: 2, button, target: after(moved) })

describe("ui.click", () => {
  test("a left press and a release the pointer did not drag away runs the action", () => {
    let runs = 0
    const click = onClick(() => runs++)
    click.onMouseDown(at(4))
    click.onMouseUp(at(4))
    // A one-column slip is still a click; the renderer decides how far is a drag.
    click.onMouseDown(at(4))
    click.onMouseUp(at(5))
    expect(runs).toBe(2)
  })

  test("a dragged release, a right press or a release alone does not", () => {
    let runs = 0
    const click = onClick(() => runs++)
    click.onMouseDown(at(4))
    click.onMouseUp(at(9, 0, true))
    click.onMouseDown(at(4, 2))
    click.onMouseUp(at(4, 2))
    click.onMouseUp(at(4))
    expect(runs).toBe(0)
  })

  test("the release goes to the action and its result comes back", () => {
    const click = onClick((event: ReturnType<typeof at>) => event.x * 10)
    click.onMouseDown(at(4))
    expect(click.onMouseUp(at(4))).toBe(40)
    expect(click.onMouseUp(at(4))).toBeUndefined()
  })

  test("a release the renderer saw no press for, or with no renderer behind it, is no click", () => {
    let runs = 0
    const click = onClick(() => runs++)
    click.onMouseDown(at(4))
    click.onMouseUp({ x: 4, y: 2, button: 0, target: null })
    expect(runs).toBe(0)
  })
})
