import type { TextRenderable } from "@opentui/core"
import { onClick } from "../../ui/click"

// A section header is also the handle that drags a section and the place another section
// is dropped on, so it toggles only when it is pressed and released on the same cell.
export const onHeaderClick = onClick

// A section's name and arrow are the drag handle, so a press on them never starts a text
// selection, but a selection dragged across them copies them like any other label.
export function headingText(node: TextRenderable) {
  node.shouldStartSelection = () => false
}
