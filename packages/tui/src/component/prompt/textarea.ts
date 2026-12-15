import { TextareaRenderable, type MouseEvent, type OptimizedBuffer, type Selection } from "@opentui/core"
import { extend } from "@opentui/solid"
import { markdownNewline } from "../../util/markdown-continuation"

export class PromptTextareaRenderable extends TextareaRenderable {
  private selectionAnchor = 0
  private selecting = false

  protected override updateSelectionForMovement(select: boolean, before: boolean) {
    if (!this.selectable || !select) return super.updateSelectionForMovement(select, before)

    const offset = this.cursorOffset
    if (before) {
      const selection = this.getSelection()
      this.selectionAnchor = selection ? (offset === selection.start ? selection.end : selection.start) : offset
    }

    this.selecting = true
    super.updateSelectionForMovement(select, before)
    this.selecting = false
  }

  override onSelectionChanged(selection: Selection | null) {
    if (!selection) this.editorView.resetSelection()
    if (!this.selecting || !selection) return super.onSelectionChanged(selection)

    // Keep renderer ownership for copy/dismiss, but use caret boundaries instead of mouse cells.
    this.lastLocalSelection = null
    this.editorView.resetLocalSelection()
    const offset = this.cursorOffset
    if (this.selectionAnchor === offset) {
      this.editorView.resetSelection()
      this.requestRender()
      return false
    }

    this.editorView.setSelection(
      Math.min(this.selectionAnchor, offset),
      Math.max(this.selectionAnchor, offset),
      this.selectionBg,
      this.selectionFg,
    )
    this.requestRender()
    return this.hasSelection()
  }

  // A newline continues a Markdown list or closes a code fence (`util/markdown-continuation`). The edit goes
  // through insertText and character deletes, never a whole-text replace, so prompt-part extmarks stay where they are.
  override newLine() {
    if (this.hasSelection()) return super.newLine()
    const before = this.getTextRange(0, this.cursorOffset)
    const after = this.plainText.slice(before.length)
    const next = markdownNewline(before + after, before.length)
    if (next.text.startsWith(before) && next.text.endsWith(after)) {
      const inserted = next.text.slice(before.length, next.text.length - after.length)
      if (inserted === "\n") return super.newLine()
      this.insertText(inserted)
      for (let back = inserted.length - (next.cursor - before.length); back > 0; back--) this.moveCursorLeft()
      return true
    }
    // An empty list item: the marker goes and no line is added, which ends the list.
    const line = before.slice(before.lastIndexOf("\n") + 1) + after.split("\n", 1)[0]
    // OpenTUI 0.4.5 loses the caret when a backward delete empties the last line, so the line is first joined to
    // the one above, its marker deleted forward, and the newline put back.
    const row = this.logicalCursor.row
    this.setCursor(row, 0)
    if (row > 0) this.deleteCharBackward()
    for (let left = line.length; left > 0; left--) this.deleteChar()
    if (row > 0) super.newLine()
    return true
  }

  // The wheel moves the view and leaves the caret where it is. OpenTUI 0.4.5 scrolls by dragging the
  // caret into the new view, and its native editor puts the view back on the caret before every
  // frame, so a scroll that left the caret alone would snap straight back. While the wheel holds the
  // view, the caret it scrolled away from is parked: the native caret rides along inside the view
  // with its cursor hidden, every reader of `cursorOffset` gets the parked caret, and the next key or
  // paste puts the caret back, and the view with it, before anything acts on it. So do reading
  // `logicalCursor` and `deleteRange`, which act on the native caret: a completion picked with the
  // mouse reads and edits at the caret, not where the wheel left the view. A click in the text places
  // the caret anew, and so does any other move of the native caret off where the wheel left it. A
  // wheel that cannot move the view parks nothing. With a selection the native editor does not
  // follow the caret, so the view just moves.
  private parked: number | undefined
  private ridden = 0

  constructor(...args: ConstructorParameters<typeof TextareaRenderable>) {
    super(...args)
    this.editBuffer.on("cursor-changed", () => {
      if (this.parked !== undefined && super.cursorOffset !== this.ridden) this.release()
    })
  }

  private readonly unpark = () => {
    const offset = this.parked
    if (offset === undefined) return
    this.release()
    super.cursorOffset = offset
  }

  override get logicalCursor() {
    this.unpark()
    return super.logicalCursor
  }

  override deleteRange(startLine: number, startCol: number, endLine: number, endCol: number) {
    this.unpark()
    super.deleteRange(startLine, startCol, endLine, endCol)
  }

  private release() {
    if (this.parked === undefined) return
    this.parked = undefined
    this._ctx.keyInput.off("keypress", this.unpark)
    this._ctx.keyInput.off("paste", this.unpark)
    this.requestRender()
  }

  protected override handleScroll(event: MouseEvent) {
    const direction = event.scroll?.direction
    if (direction !== "up" && direction !== "down") return super.handleScroll(event)
    const viewport = this.editorView.getViewport()
    const bottom = Math.max(0, this.editorView.getTotalVirtualLineCount() - viewport.height)
    const step = direction === "up" ? -event.scroll!.delta : event.scroll!.delta
    const offsetY = Math.max(0, Math.min(viewport.offsetY + step, bottom))
    if (offsetY === viewport.offsetY) return
    if (this.hasSelection()) {
      this.editorView.setViewport(viewport.offsetX, offsetY, viewport.width, viewport.height, false)
      return this.requestRender()
    }
    if (this.parked === undefined) {
      this.parked = this.cursorOffset
      this._ctx.keyInput.prependListener("keypress", this.unpark)
      this._ctx.keyInput.prependListener("paste", this.unpark)
    }
    super.handleScroll(event)
    this.ridden = super.cursorOffset
  }

  protected override onMouseEvent(event: MouseEvent) {
    if (event.type === "down") this.release()
    super.onMouseEvent(event)
  }

  protected override renderCursor(buffer: OptimizedBuffer) {
    if (this.parked === undefined) return super.renderCursor(buffer)
    if (this.focused) this._ctx.setCursorPosition(0, 0, false)
  }

  override get cursorOffset() {
    return this.parked ?? super.cursorOffset
  }

  override set cursorOffset(offset: number) {
    this.release()
    super.cursorOffset = offset
  }

  override insertText(text: string) {
    this.unpark()
    super.insertText(text)
  }

  override setText(text: string) {
    this.release()
    super.setText(text)
  }

  override replaceText(text: string) {
    this.release()
    super.replaceText(text)
  }

  override clear() {
    this.release()
    super.clear()
  }

  override destroy() {
    this.release()
    super.destroy()
  }

  override moveCursorRight(options?: { select?: boolean }) {
    const selection = this.getSelection()
    if (options?.select || this.lastLocalSelection || !selection) return super.moveCursorRight(options)

    // OpenTUI 0.4.5 subtracts a mouse cell when collapsing a backward selection.
    this.cursorOffset = selection.end
    this.clearSelection()
    return true
  }
}

declare module "@opentui/solid" {
  interface OpenTUIComponents {
    prompt_textarea: typeof PromptTextareaRenderable
  }
}

extend({ prompt_textarea: PromptTextareaRenderable })
