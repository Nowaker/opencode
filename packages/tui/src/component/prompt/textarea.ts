import { TextareaRenderable, type MouseEvent, type OptimizedBuffer, type Selection } from "@opentui/core"
import { extend } from "@opentui/solid"
import { markdownBackspace, markdownIndent, markdownIndentApplies, markdownNewline } from "../../util/markdown-continuation"

// OpenTUI's default `scrollMargin`: the share of the view its native caret keeps from the edges.
const SCROLL_MARGIN = 0.2

export class PromptTextareaRenderable extends TextareaRenderable {
  private selectionAnchor = 0
  private selecting = false
  private selectionRevision = 0
  private contentRevision = 0
  // Markdown list help (tui.json prompt.lists, prompt.indent_width), set by the prompt.
  listEditing = true
  indentWidth = 2
  // Where the caret stood right after the prompt put a list marker in. Backspace there takes the
  // whole marker; a marker typed by hand keeps the ordinary one-character backspace.
  private freshMarker: number | undefined
  // The caret while the wheel shows another part of the text (`handleScroll`): its offset, its wrapped row, and where
  // the native caret stands in for it.
  private parked: { offset: number; row: number; standIn: number } | undefined

  constructor(...args: ConstructorParameters<typeof TextareaRenderable>) {
    super(...args)
    this.editBuffer.on("content-changed", () => {
      this.contentRevision++
    })
    this.editBuffer.on("cursor-changed", () => {
      if (this.parked && super.cursorOffset !== this.parked.standIn) this.release()
    })
  }

  // The wheel moves the view and leaves the caret where it is. OpenTUI 0.4.5 puts the view back on the native caret
  // before every frame, and its own wheel handler takes the caret along by whole lines, so it cannot scroll inside one
  // long paragraph. Here the native caret moves by wrapped rows to stay inside the new view, hidden, as a stand-in,
  // while the real one is parked: readers of the caret get the parked one, and the next key, paste, edit or resize puts
  // it back, and the view with it, before anything acts on it. A press that places a caret (`updatePromptSelection`)
  // drops the parked one; any other press leaves it. With a selection the view does not follow the caret, so it just
  // moves.
  protected override handleScroll(event: MouseEvent) {
    const direction = event.scroll?.direction
    if (direction !== "up" && direction !== "down") return super.handleScroll(event)
    const view = this.editorView.getViewport()
    const bottom = Math.max(0, this.editorView.getTotalVirtualLineCount() - view.height)
    const top = Math.max(0, Math.min(bottom, view.offsetY + (direction === "up" ? -1 : 1) * event.scroll!.delta))
    if (top === view.offsetY) return
    const show = () => {
      this.editorView.setViewport(view.offsetX, top, view.width, view.height, false)
      this.requestRender()
    }
    if (this.hasSelection()) return show()

    // The native caret keeps its margin from the view's edges, except at the ends of the text; a view of one or two rows has none.
    const margin = Math.min(Math.max(1, Math.floor(view.height * SCROLL_MARGIN)), Math.floor((view.height - 1) / 2))
    const first = top === 0 ? 0 : top + margin
    const last = top + view.height - 1 - (top === bottom ? 0 : margin)
    const row = view.offsetY + this.editorView.getVisualCursor().visualRow
    const caret = this.parked ?? { offset: super.cursorOffset, row }
    if (caret.row >= first && caret.row <= last) {
      this.release()
      super.cursorOffset = caret.offset
      return show()
    }
    this.release()
    const standInRow = Math.max(first, Math.min(last, row))
    for (let at = row; at > standInRow; at--) this.editorView.moveUpVisual()
    for (let at = row; at < standInRow; at++) this.editorView.moveDownVisual()
    this.parked = { offset: caret.offset, row: caret.row, standIn: super.cursorOffset }
    this._ctx.keyInput.prependListener("keypress", this.unpark)
    this._ctx.keyInput.prependListener("paste", this.unpark)
    show()
  }

  private readonly unpark = () => {
    if (!this.parked) return
    const offset = this.parked.offset
    this.release()
    super.cursorOffset = offset
  }

  private release() {
    if (!this.parked) return
    this.parked = undefined
    this._ctx.keyInput.off("keypress", this.unpark)
    this._ctx.keyInput.off("paste", this.unpark)
    this.requestRender()
  }

  protected override renderCursor(buffer: OptimizedBuffer) {
    if (!this.parked && !this.leftBehind()) return super.renderCursor(buffer)
    if (this.focused) this._ctx.setCursorPosition(0, 0, false)
  }

  // With a selection the view does not follow the caret, and OpenTUI would draw it below the box, or on the first row
  // for a caret above it: the native row stops at 0 there.
  private leftBehind() {
    if (!this.hasSelection()) return false
    const { visualRow, offset } = this.editorView.getVisualCursor()
    if (visualRow > 0) return visualRow >= this.height
    return offset < this.editorView.getLineInfo().lineStartCols[0]
  }

  protected override onResize(width: number, height: number) {
    this.unpark()
    super.onResize(width, height)
  }

  override get cursorOffset() {
    return this.parked?.offset ?? super.cursorOffset
  }

  override set cursorOffset(offset: number) {
    this.release()
    super.cursorOffset = offset
  }

  override get logicalCursor() {
    this.unpark()
    return super.logicalCursor
  }

  override insertText(text: string) {
    this.unpark()
    super.insertText(text)
  }

  override deleteRange(startLine: number, startCol: number, endLine: number, endCol: number) {
    this.unpark()
    super.deleteRange(startLine, startCol, endLine, endCol)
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

  override setText(text: string) {
    this.release()
    this.contentRevision++
    super.setText(text)
  }

  holdSelection(current: () => PromptTextareaRenderable | undefined, revision: () => number) {
    if (this.isDestroyed) return
    const selection = this.getSelection()
    if (!selection || selection.start === selection.end) return
    const caret = this.cursorOffset
    const text = this.plainText
    const stored = revision()
    this.clearSelection()
    const idleCaret = this.cursorOffset
    const liveContent = this.contentRevision
    const liveSelection = this.selectionRevision
    return () => {
      if (current() !== this || this.isDestroyed || !this.focused || revision() !== stored) return
      if (
        this.contentRevision !== liveContent ||
        this.selectionRevision !== liveSelection ||
        this.plainText !== text ||
        this.cursorOffset !== idleCaret ||
        this.getSelection()
      ) return
      this.setSelection(selection.start, selection.end)
      // OpenTUI sets the caret to the start of a programmatically restored range.
      this.cursorOffset = caret
    }
  }

  override setSelection(start: number, end: number) {
    super.setSelection(start, end)
    this.selectionRevision++
  }

  override clearSelection() {
    const cleared = super.clearSelection()
    if (cleared) this.selectionRevision++
    return cleared
  }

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
    const previous = this.getSelection()
    const selected = this.updatePromptSelection(selection)
    const current = this.getSelection()
    if (previous?.start !== current?.start || previous?.end !== current?.end) this.selectionRevision++
    return selected
  }

  private updatePromptSelection(selection: Selection | null) {
    if (!selection) this.editorView.resetSelection()
    if (selection?.isActive && !this.selecting && !this.holds(selection.anchor)) return this.selectFromOutside(selection)
    // Every pointer press that places the caret arrives here as a selection, and places it even where the stand-in was.
    if (selection?.isActive) this.release()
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

  private holds(point: { x: number; y: number }) {
    return point.x >= this.x && point.x < this.x + this.width && point.y >= this.y && point.y < this.y + this.height
  }

  // A drag that began elsewhere, such as in the chat, selects text here too. OpenTUI takes the caret along with it, as
  // it does for a drag that a press in here began.
  private selectFromOutside(selection: Selection) {
    const caret = super.cursorOffset
    const parked = this.parked
    this.parked = undefined
    const selected = super.onSelectionChanged(selection)
    super.cursorOffset = caret
    this.parked = parked
    return selected
  }

  // A newline continues a Markdown list or closes a code fence (`util/markdown-continuation`). The edit goes
  // through insertText and character deletes, never a whole-text replace, so prompt-part extmarks stay where they are.
  override newLine() {
    this.freshMarker = undefined
    if (this.hasSelection()) return super.newLine()
    const before = this.getTextRange(0, this.cursorOffset)
    const after = this.plainText.slice(before.length)
    // With list help off, only a code fence still closes.
    if (!this.listEditing && !/^\s*```/.test(before.slice(before.lastIndexOf("\n") + 1))) return super.newLine()
    const next = markdownNewline(before + after, before.length)
    if (next.text.startsWith(before) && next.text.endsWith(after)) {
      const inserted = next.text.slice(before.length, next.text.length - after.length)
      if (inserted === "\n") return super.newLine()
      this.insertText(inserted)
      for (let back = inserted.length - (next.cursor - before.length); back > 0; back--) this.moveCursorLeft()
      if (!inserted.trimStart().startsWith("```")) this.freshMarker = this.cursorOffset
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

  override deleteCharBackward() {
    const fresh = this.freshMarker
    this.freshMarker = undefined
    if (!this.listEditing || fresh !== this.cursorOffset || this.hasSelection()) return super.deleteCharBackward()
    const before = this.getTextRange(0, this.cursorOffset)
    const removed = markdownBackspace(this.plainText, before.length)
    if (!removed) return super.deleteCharBackward()
    // Deleted forward from the marker's start: OpenTUI 0.4.5 loses the caret when a backward delete
    // empties the last line.
    const length = before.length - removed.cursor
    for (let left = length; left > 0; left--) this.moveCursorLeft()
    for (let left = length; left > 0; left--) this.deleteChar()
    return true
  }

  /**
   * Tab (`outdent` false) or shift+tab in a list or indent context (`markdownIndentApplies`): nests
   * or unindents the caret's line, or indents or unindents the selected lines. False when the key
   * has no such work here, so it keeps its other meaning (agent cycling).
   */
  indentLines(outdent: boolean) {
    if (!this.listEditing) return false
    const text = this.plainText
    const offset = (cell: number) => this.getTextRange(0, cell).length
    const caret = offset(this.cursorOffset)
    const cells = this.getSelection()
    const selection = cells ? { start: offset(cells.start), end: offset(cells.end) } : { start: caret, end: caret }
    if (!markdownIndentApplies(text, selection.start, selection.end, outdent)) return false
    const result = markdownIndent(text, selection.start, selection.end, { outdent, width: this.indentWidth })
    if (!result) return cells !== null
    this.freshMarker = undefined
    // Line by line, only the part before the line's content changes: deleting and inserting there
    // keeps every prompt-part extmark on the rest of the text where it is.
    const lines = text.split("\n")
    result.text.split("\n").forEach((line, row) => {
      const old = lines[row]!
      if (old === line) return
      let same = 0
      while (same < Math.min(old.length, line.length) && old[old.length - 1 - same] === line[line.length - 1 - same]) same++
      this.clearSelection()
      this.setCursor(row, 0)
      for (let left = old.length - same; left > 0; left--) this.deleteChar()
      this.insertText(line.slice(0, line.length - same))
    })
    const cell = (offset: number) => this.cellAt(offset)
    if (!cells) {
      this.cursorOffset = cell(result.start)
      // A nested empty item's marker is the prompt's own, so one backspace takes it like a continued one.
      const lineEnd = result.text.indexOf("\n", result.start)
      const rest = result.text.slice(result.start, lineEnd === -1 ? undefined : lineEnd)
      if (rest.trim() === "" && markdownBackspace(result.text, result.start)) this.freshMarker = this.cursorOffset
      return true
    }
    this.cursorOffset = cell(caret === selection.start ? result.start : result.end)
    this.setSelection(cell(result.start), cell(result.end))
    return true
  }

  /** The caret cell whose preceding text is the given UTF-16 length, or the last one before it. */
  cellAt(offset: number) {
    const cursor = this.cursorOffset
    this.gotoBufferEnd()
    let low = 0
    let high = this.cursorOffset
    this.cursorOffset = cursor
    while (low < high) {
      const middle = Math.ceil((low + high) / 2)
      if (this.getTextRange(0, middle).length <= offset) low = middle
      else high = middle - 1
    }
    return low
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
