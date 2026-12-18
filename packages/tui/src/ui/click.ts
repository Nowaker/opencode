import { MouseButton } from "@opentui/core"

type Pointer = {
  x: number
  y: number
  button: number
  target: { ctx: { pointerClick: boolean } } | null
}

// Whether a release is a click: of the left button, ending a gesture the renderer saw pressed and judged a
// click (it did not move off its cell, extend a selection with ctrl, or lose terminal focus). A release with
// no press behind it is no click. A release handler that runs an action asks this, so drag-to-copy and
// drag-to-reorder keep working on the same element and other buttons run nothing.
export function isClick(event: Pointer) {
  return event.button === MouseButton.LEFT && !!event.target?.ctx.pointerClick
}

// Mouse handlers that run an action on a plain left click, pressed and released on the same element. The
// release goes to the action, and what the action returns comes back from onMouseUp, so a handler sharing
// an element can tell whether it ran.
export function onClick<E extends Pointer, R>(run: (event: E) => R) {
  let pressed = false
  return {
    onMouseDown: (event: E) => {
      pressed = event.button === MouseButton.LEFT
    },
    onMouseUp: (event: E) => {
      const click = pressed && isClick(event)
      pressed = false
      if (!click) return
      return run(event)
    },
  }
}

// Copies text the TUI drew and says so, the way a drag-copy does.
export function copyText(
  clipboard: { write?(text: string): Promise<void> },
  toast: (input: { message: string; variant: "info" | "error" }) => void,
  text: string,
  label = text,
) {
  clipboard
    .write?.(text)
    .then(() => toast({ message: `Copied ${label}`, variant: "info" }))
    .catch(() => toast({ message: "Failed to copy to clipboard", variant: "error" }))
}
