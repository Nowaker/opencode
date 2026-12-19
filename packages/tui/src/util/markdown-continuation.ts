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
 * - Inside a code block (```` ``` ```` or `~~~`), and everywhere else, it is a
 *   plain newline.
 *
 * A port of opencode-tools `_lib/markdown-continuation` (master 4ebf47b), which
 * Vibeterm's own prompt fields and Portal use; keep the two in step. The
 * prompt textarea applies it (`component/prompt/textarea.ts`).
 *
 * Backspace and Tab get the same help: `markdownBackspace` takes a whole list
 * marker away in one press, and `markdownIndent` indents and unindents lines,
 * nesting a list item with the number its new level needs. Indent is spaces
 * and tabs only, never other whitespace, so every changed line differs from
 * the original only in its leading spaces and tabs and its marker.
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

const FENCE = /^([ \t]*)(```+)(.*)$/;
const NUMBERED = /^([ \t]*)(\d{1,9})([.)])([ \t]+)/;
const BULLET = /^([ \t]*)([-*+])([ \t]+)(\[[ xX]\][ \t]+)?/;
const CODE_FENCE = /^[ \t]*(`{3,}|~{3,})(.*)$/;

function isFence(line: string): boolean {
  return /^[ \t]*```/.test(line);
}

function countFences(lines: readonly string[]): number {
  return lines.filter(isFence).length;
}

function lineStartAt(text: string, position: number): number {
  return position === 0 ? 0 : text.lastIndexOf("\n", position - 1) + 1;
}

function lineEndAt(text: string, position: number): number {
  const end = text.indexOf("\n", position);
  return end === -1 ? text.length : end;
}

type LineKind = "text" | "opener" | "code";

/**
 * Each line's kind: plain text, the opening fence of a code block, or code
 * (the block's body and its closing fence). A block closes on a fence of its
 * own character at least as long, with nothing after it; a backtick opener's
 * info string holds no backtick. A line's trailing `\r` (CRLF text) is not
 * part of it. `open` says whether a line after them all is inside a block.
 */
function codeLines(lines: readonly string[]): { readonly kinds: LineKind[]; readonly open: boolean } {
  let open: { readonly char: string; readonly length: number } | null = null;
  const kinds = lines.map((raw): LineKind => {
    const fence = CODE_FENCE.exec(raw.endsWith("\r") ? raw.slice(0, -1) : raw);
    if (open) {
      if (fence && fence[1]![0] === open.char && fence[1]!.length >= open.length && fence[2]!.trim() === "") open = null;
      return "code";
    }
    if (fence && !(fence[1]![0] === "`" && fence[2]!.includes("`"))) {
      open = { char: fence[1]![0]!, length: fence[1]!.length };
      return "opener";
    }
    return "text";
  });
  return { kinds, open: open !== null };
}

function insideCodeBlock(text: string, lineStart: number): boolean {
  return lineStart > 0 && codeLines(text.slice(0, lineStart - 1).split("\n")).open;
}

function insertAt(text: string, cursor: number, chunk: string, caretOffset = chunk.length): TextWithCursor {
  return { text: text.slice(0, cursor) + chunk + text.slice(cursor), cursor: cursor + caretOffset };
}

export function markdownNewline(text: string, cursor: number): TextWithCursor {
  const start = lineStartAt(text, cursor);
  const end = lineEndAt(text, cursor);
  const before = text.slice(start, cursor);
  const after = text.slice(cursor, end);
  const plain = insertAt(text, cursor, "\n");
  const insideCode = insideCodeBlock(text, start);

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

// An indent's width in columns, a tab counting as one indent step.
function columns(indent: string, width: number): number {
  let total = 0;
  for (const char of indent) total += char === "\t" ? width : 1;
  return total;
}

// What one unindent step takes off the front of a line: a leading tab, or up
// to `width` spaces.
function unindentLength(line: string, width: number): number {
  if (line.startsWith("\t")) return 1;
  let spaces = 0;
  while (spaces < width && line[spaces] === " ") spaces++;
  return spaces;
}

// The number a numbered item takes at `level` columns: one past the nearest
// numbered sibling above it with the same delimiter, or 1 when its parent, a
// line at a lesser level, or anything else at that level comes first. A code
// block nested deeper is skipped; one opened at that level or above ends the
// list like any other line there.
function numberAtLevel(text: string, lineStart: number, level: number, delimiter: string, width: number): number {
  if (lineStart === 0) return 1;
  const above = text.slice(0, lineStart - 1).split("\n");
  const { kinds } = codeLines(above);
  for (let index = above.length - 1; index >= 0; index--) {
    const line = above[index]!;
    if (kinds[index] === "code" || line.trim() === "") continue;
    const lineLevel = columns(leadingWhitespace(line), width);
    if (kinds[index] === "opener") {
      if (lineLevel <= level) return 1;
      continue;
    }
    if (lineLevel > level) continue;
    if (lineLevel < level) return 1;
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
 *   start is left out, and so are blank lines, both ways. The selection keeps
 *   covering the same text.
 * - A caret indents or unindents its own line. A numbered item outside code
 *   takes the number its new level needs (see `numberAtLevel`); no other line
 *   changes.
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
    if (line.trim() === "") return line;
    if (options.outdent) {
      const removed = unindentLength(line, width);
      if (removed > 0) edits.push([lineStart, -removed]);
      return line.slice(removed);
    }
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
  const digits = numbered
    ? String(numberAtLevel(text, lineStart, columns(newIndent, width), numbered[3]!, width))
    : "";
  const oldPrefix = numbered ? numbered[0] : indent;
  const newPrefix = numbered ? `${newIndent}${digits}${numbered[3]}${numbered[4]}` : newIndent;
  const column = cursor - lineStart;
  const shift = newIndent.length - indent.length;
  const newColumn = column >= oldPrefix.length
    ? column + newPrefix.length - oldPrefix.length
    : column <= indent.length
      ? Math.max(0, Math.min(column + shift, newIndent.length))
      : column <= indent.length + numbered![2]!.length
        // In the number: the same place in the new one, or its end.
        ? newIndent.length + Math.min(column - indent.length, digits.length)
        : column + shift + digits.length - numbered![2]!.length;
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
