/**
 * What a newline typed into a prompt inserts, with a little Markdown help:
 *
 * - On a numbered item (`1. `, `9) `) it starts the next number; on a bullet
 *   (`- `, `* `, `+ `, `- [x] `) the same bullet, a task box unchecked. The
 *   indent and the spacing after the marker carry over, and text after the
 *   caret moves into the new item. On an item with nothing in it the marker
 *   is removed instead, which is how a list ends.
 * - On a line that opens a code fence (```` ``` ````, with an info string or
 *   not, caret at its end) it adds an empty line and the closing fence below
 *   it, unless an odd number of fence lines follows the caret: one of those
 *   already closes this block, while an even number are blocks of their own.
 * - Inside a code block, and everywhere else, it is a plain newline.
 *
 * A port of opencode-tools `_lib/markdown-continuation` (aff24cabb), which
 * Vibeterm's own prompt fields and Portal use; keep the two in step. The
 * prompt textarea applies it (`component/prompt/textarea.ts`).
 *
 * Backspace and Tab get the same help: `markdownBackspace` takes a whole list
 * marker away in one press, and `markdownIndent` indents and unindents lines,
 * nesting a list item with the number its new level needs.
 */

export interface TextWithCursor {
  readonly text: string;
  /** UTF-16 index into `text`. */
  readonly cursor: number;
}

export interface TextWithSelection {
  readonly text: string;
  /** UTF-16 indexes into `text`, `start <= end`. */
  readonly start: number;
  readonly end: number;
}

/** Spaces one Tab adds, where a surface has no setting of its own. */
export const DEFAULT_INDENT_WIDTH = 2;

const FENCE = /^(\s*)(```+)(.*)$/;
const NUMBERED = /^(\s*)(\d{1,9})([.)])(\s+)/;
const BULLET = /^(\s*)([-*+])(\s+)(\[[ xX]\]\s+)?/;

function isFence(line: string): boolean {
  return /^\s*```/.test(line);
}

function countFences(lines: readonly string[]): number {
  return lines.filter(isFence).length;
}

function insertAt(text: string, cursor: number, chunk: string, caretOffset = chunk.length): TextWithCursor {
  return { text: text.slice(0, cursor) + chunk + text.slice(cursor), cursor: cursor + caretOffset };
}

export function markdownNewline(text: string, cursor: number): TextWithCursor {
  const start = text.lastIndexOf("\n", cursor - 1) + 1;
  const endIndex = text.indexOf("\n", cursor);
  const end = endIndex === -1 ? text.length : endIndex;
  const before = text.slice(start, cursor);
  const after = text.slice(cursor, end);
  const plain = insertAt(text, cursor, "\n");

  const fencesBefore = countFences(text.slice(0, start).split("\n").slice(0, -1));
  const insideCode = fencesBefore % 2 === 1;

  const fence = FENCE.exec(before);
  if (fence && after.trim() === "") {
    if (insideCode) return plain;
    const fencesAfter = end < text.length ? countFences(text.slice(end + 1).split("\n")) : 0;
    if (fencesAfter % 2 === 1) return plain;
    const indent = fence[1] ?? "";
    return insertAt(text, cursor, `\n${indent}\n${indent}${fence[2]}`, 1 + indent.length);
  }
  if (insideCode) return plain;

  const numbered = NUMBERED.exec(before);
  const bullet = numbered ? null : BULLET.exec(before);
  const marker = numbered ?? bullet;
  if (!marker) return plain;

  if (text.slice(start + marker[0].length, end).trim() === "") {
    // An empty item ends the list: the marker goes, and no new line is added.
    return { text: text.slice(0, start) + text.slice(end), cursor: start };
  }
  const next = numbered
    ? `${numbered[1]}${Number(numbered[2]) + 1}${numbered[3]}${numbered[4]}`
    : `${bullet![1]}${bullet![2]}${bullet![3]}${bullet![4] ? "[ ] " : ""}`;
  return insertAt(text, cursor, `\n${next}`);
}

function lineStartAt(text: string, position: number): number {
  return text.lastIndexOf("\n", position - 1) + 1;
}

function lineEndAt(text: string, position: number): number {
  const end = text.indexOf("\n", position);
  return end === -1 ? text.length : end;
}

function insideCodeBlock(text: string, lineStart: number): boolean {
  return countFences(text.slice(0, lineStart).split("\n").slice(0, -1)) % 2 === 1;
}

function listMarker(line: string): RegExpExecArray | null {
  return NUMBERED.exec(line) ?? BULLET.exec(line);
}

/**
 * Backspace with the caret exactly at the end of a list marker (`3. `, `- `,
 * `- [ ] `) outside a code block: the whole marker goes, its indent stays.
 * Null otherwise, and the key does what it always does. A surface may limit
 * this to markers it inserted itself; the rule does not need to know.
 */
export function markdownBackspace(text: string, cursor: number): TextWithCursor | null {
  const start = lineStartAt(text, cursor);
  if (insideCodeBlock(text, start)) return null;
  const before = text.slice(start, cursor);
  const marker = listMarker(before);
  if (!marker || marker[0].length !== before.length) return null;
  const kept = start + marker[1]!.length;
  return { text: text.slice(0, kept) + text.slice(cursor), cursor: kept };
}

function leadingWhitespace(line: string): string {
  return /^[ \t]*/.exec(line)![0];
}

// What one unindent step takes off the front of a line: a leading tab, or up
// to `width` spaces.
function unindentLength(line: string, width: number): number {
  if (line.startsWith("\t")) return 1;
  let spaces = 0;
  while (spaces < width && line[spaces] === " ") spaces++;
  return spaces;
}

// The number a numbered item takes at indent `indent`: one past the nearest
// numbered sibling above it with the same delimiter, or 1 when its parent, a
// line at a lesser indent, or anything else at that indent comes first.
function numberAtLevel(text: string, lineStart: number, indent: number, delimiter: string): number {
  if (lineStart === 0) return 1;
  for (const line of text.slice(0, lineStart - 1).split("\n").reverse()) {
    if (line.trim() === "") continue;
    const width = leadingWhitespace(line).length;
    if (width > indent) continue;
    if (width < indent) return 1;
    const numbered = NUMBERED.exec(line);
    return numbered && numbered[3] === delimiter ? Number(numbered[2]) + 1 : 1;
  }
  return 1;
}

/**
 * Tab (`outdent: false`) or Shift+Tab (`outdent: true`) over `[start, end)`.
 *
 * - A selection indents or unindents every line it touches by `width` spaces
 *   (a tab or up to `width` spaces come off); a last line touched only at its
 *   start is left out, and blank lines are not indented. The selection keeps
 *   covering the same text.
 * - A caret indents or unindents its own line. A numbered item takes the
 *   number its new level needs (see `numberAtLevel`); no other line changes.
 *
 * Every changed line differs only before its first content character, so a
 * caller can apply the result as prefix edits. Null when nothing changes.
 */
export function markdownIndent(
  text: string,
  start: number,
  end: number,
  options: { readonly outdent: boolean; readonly width: number },
): TextWithSelection | null {
  const width = Math.max(1, Math.trunc(options.width));
  if (start === end) return indentCaretLine(text, start, options.outdent, width);
  const from = lineStartAt(text, start);
  const last = text[end - 1] === "\n" ? end - 1 : end;
  const to = lineEndAt(text, last);
  // [line start in `text`, characters added (+) or removed (-)] per changed line.
  const edits: Array<readonly [number, number]> = [];
  let offset = from;
  const lines = text.slice(from, to).split("\n").map((line) => {
    const lineStart = offset;
    offset += line.length + 1;
    if (options.outdent) {
      const removed = unindentLength(line, width);
      if (removed > 0) edits.push([lineStart, -removed]);
      return line.slice(removed);
    }
    if (line.trim() === "") return line;
    edits.push([lineStart, width]);
    return " ".repeat(width) + line;
  });
  if (edits.length === 0) return null;
  const map = (position: number) => edits.reduce((moved, [at, delta]) => {
    if (position <= at) return moved;
    return delta > 0 ? moved + delta : moved - Math.min(-delta, position - at);
  }, position);
  return { text: text.slice(0, from) + lines.join("\n") + text.slice(to), start: map(start), end: map(end) };
}

function indentCaretLine(text: string, cursor: number, outdent: boolean, width: number): TextWithSelection | null {
  const lineStart = lineStartAt(text, cursor);
  const line = text.slice(lineStart, lineEndAt(text, cursor));
  const indent = leadingWhitespace(line);
  const removed = outdent ? unindentLength(line, width) : 0;
  if (outdent && removed === 0) return null;
  const newIndent = outdent ? indent.slice(removed) : " ".repeat(width) + indent;
  const numbered = insideCodeBlock(text, lineStart) ? null : NUMBERED.exec(line);
  const oldPrefix = numbered ? numbered[0] : indent;
  const newPrefix = numbered
    ? `${newIndent}${numberAtLevel(text, lineStart, newIndent.length, numbered[3]!)}${numbered[3]}${numbered[4]}`
    : newIndent;
  const column = cursor - lineStart;
  const newColumn = column >= oldPrefix.length
    ? column + newPrefix.length - oldPrefix.length
    : column <= indent.length
      ? Math.max(0, Math.min(column + newIndent.length - indent.length, newIndent.length))
      : Math.min(newIndent.length + column - indent.length, newPrefix.length);
  const caret = lineStart + newColumn;
  return { text: text.slice(0, lineStart) + newPrefix + line.slice(oldPrefix.length) + text.slice(lineStart + line.length), start: caret, end: caret };
}

/**
 * Whether Tab or Shift+Tab has list or indent work to do here, for a surface
 * where the key otherwise means something else (opencode's agent cycling):
 * a selection; Tab on a list item with nothing after its marker; Shift+Tab on
 * an indented line. A caret inside a code block never qualifies.
 */
export function markdownIndentApplies(text: string, start: number, end: number, outdent: boolean): boolean {
  if (start !== end) return true;
  const lineStart = lineStartAt(text, start);
  if (insideCodeBlock(text, lineStart)) return false;
  const line = text.slice(lineStart, lineEndAt(text, start));
  if (outdent) return /^[ \t]/.test(line);
  const marker = listMarker(line);
  return marker !== null && line.slice(marker[0].length).trim() === "";
}
