import { describe, expect, it } from "bun:test";
import { markdownBackspace, markdownIndent, markdownIndentApplies, markdownNewline } from "../../src/util/markdown-continuation"

/** `|` marks the caret in both the input and the expected result. */
function enter(marked: string): string {
  const cursor = marked.indexOf("|");
  const next = markdownNewline(marked.slice(0, cursor) + marked.slice(cursor + 1), cursor);
  return next.text.slice(0, next.cursor) + "|" + next.text.slice(next.cursor);
}

describe("numbered lists", () => {
  it("continues with the next number", () => {
    expect(enter("1. first|")).toBe("1. first\n2. |");
    expect(enter("intro\n9) ninth|")).toBe("intro\n9) ninth\n10) |");
  });

  it("keeps the indent and the spacing after the marker", () => {
    expect(enter("  3.  nested|")).toBe("  3.  nested\n  4.  |");
  });

  it("moves the text after the caret into the new item", () => {
    expect(enter("1. ab|cd")).toBe("1. ab\n2. |cd");
  });

  it("ends the list on an empty item instead of adding another", () => {
    expect(enter("1. one\n2. |")).toBe("1. one\n|");
  });

  it("inserts a plain newline when the caret is inside the marker", () => {
    expect(enter("1|. one")).toBe("1\n|. one");
  });
});

describe("bullets", () => {
  it("continues with the same bullet", () => {
    expect(enter("- one|")).toBe("- one\n- |");
    expect(enter("* one|")).toBe("* one\n* |");
    expect(enter("  + one|")).toBe("  + one\n  + |");
  });

  it("continues a task list with an unchecked box", () => {
    expect(enter("- [x] done|")).toBe("- [x] done\n- [ ] |");
  });

  it("ends the list on an empty bullet", () => {
    expect(enter("- one\n  - |")).toBe("- one\n|");
  });

  it("leaves a horizontal rule and plain text alone", () => {
    expect(enter("---|")).toBe("---\n|");
    expect(enter("plain|")).toBe("plain\n|");
    expect(enter("-not a bullet|")).toBe("-not a bullet\n|");
  });
});

describe("code fences", () => {
  it("adds the closing fence below a new empty line", () => {
    expect(enter("```|")).toBe("```\n|\n```");
    expect(enter("text\n```ts|")).toBe("text\n```ts\n|\n```");
  });

  it("keeps the fence's indent", () => {
    expect(enter("  ```|")).toBe("  ```\n  |\n  ```");
  });

  it("adds no closer when an odd number of fences follows: one of them closes it", () => {
    expect(enter("```|\ncode\n```")).toBe("```\n|\ncode\n```");
    expect(enter("```|\n```\n```\n```")).toBe("```\n|\n```\n```\n```");
  });

  it("adds a closer when an even number follows: those are a block of their own", () => {
    expect(enter("```|\n\n```\nother\n```")).toBe("```\n|\n```\n\n```\nother\n```");
  });

  it("adds nothing after a closing fence", () => {
    expect(enter("```\ncode\n```|")).toBe("```\ncode\n```\n|");
  });

  it("adds nothing when text follows the caret on the fence line", () => {
    expect(enter("``|`")).toBe("``\n|`");
  });

  it("continues no list inside a code block", () => {
    expect(enter("```\n1. step|\n```")).toBe("```\n1. step\n|\n```");
    expect(enter("```\n- item|")).toBe("```\n- item\n|");
  });
});

/** `|` marks a caret; `[` and `]` mark a selection's start and end. */
function marks(marked: string): { text: string; start: number; end: number } {
  const caret = marked.indexOf("|");
  if (caret !== -1) return { text: marked.slice(0, caret) + marked.slice(caret + 1), start: caret, end: caret };
  const start = marked.indexOf("[");
  const end = marked.indexOf("]") - 1;
  return { text: marked.replace("[", "").replace("]", ""), start, end };
}

function show(text: string, start: number, end: number): string {
  return start === end
    ? text.slice(0, start) + "|" + text.slice(start)
    : text.slice(0, start) + "[" + text.slice(start, end) + "]" + text.slice(end);
}

function backspace(marked: string): string | null {
  const { text, start } = marks(marked);
  const next = markdownBackspace(text, start);
  return next && show(next.text, next.cursor, next.cursor);
}

function tab(marked: string, outdent = false, width = 2): string | null {
  const { text, start, end } = marks(marked);
  const next = markdownIndent(text, start, end, { outdent, width });
  return next && show(next.text, next.start, next.end);
}

function applies(marked: string, outdent = false): boolean {
  const { text, start, end } = marks(marked);
  return markdownIndentApplies(text, start, end, outdent);
}

describe("markdownBackspace", () => {
  it("takes a whole marker away in one press", () => {
    expect(backspace("1. one\n2. two\n3. |")).toBe("1. one\n2. two\n|");
    expect(backspace("- one\n- |")).toBe("- one\n|");
    expect(backspace("- [ ] |")).toBe("|");
    expect(backspace("9) |")).toBe("|");
  });

  it("keeps the indent of a nested item", () => {
    expect(backspace("  - |")).toBe("  |");
  });

  it("takes the marker away with text after the caret too", () => {
    expect(backspace("1. |text")).toBe("|text");
  });

  it("leaves every other backspace to the field", () => {
    expect(backspace("1. a|")).toBeNull();
    expect(backspace("1.| ")).toBeNull();
    expect(backspace("plain |")).toBeNull();
    expect(backspace("- [|")).toBeNull();
    expect(backspace("```\n- |\n```")).toBeNull();
  });
});

describe("markdownIndent with a caret", () => {
  it("nests an empty item and numbers it for its new level", () => {
    expect(tab("1. one\n2. |")).toBe("1. one\n  1. |");
    expect(tab("- one\n- |")).toBe("- one\n  - |");
  });

  it("unindents back to the number the outer list needs", () => {
    expect(tab("1. one\n  1. |", true)).toBe("1. one\n2. |");
    expect(tab("1. one\n  1. two|", true)).toBe("1. one\n2. two|");
  });

  it("continues a nested list's numbering", () => {
    expect(tab("1. one\n  1. a\n2. |")).toBe("1. one\n  1. a\n  2. |");
  });

  it("indents an item with content, and a plain line", () => {
    expect(tab("1. one\n2. tw|o")).toBe("1. one\n  1. tw|o");
    expect(tab("pla|in")).toBe("  pla|in");
  });

  it("uses the width it is given", () => {
    expect(tab("- one\n- |", false, 4)).toBe("- one\n    - |");
    expect(tab("    - |", true, 4)).toBe("- |");
  });

  it("takes a leading tab off as one step", () => {
    expect(tab("\t- x|", true)).toBe("- x|");
  });

  it("does nothing on Shift+Tab at the left edge", () => {
    expect(tab("1. foo|", true)).toBeNull();
  });

  it("changes nothing below the caret's line", () => {
    expect(tab("1. a\n2. |\n3. c")).toBe("1. a\n  1. |\n3. c");
  });

  it("indents a line in a code block without renumbering it", () => {
    expect(tab("```\n1. x|\n```")).toBe("```\n  1. x|\n```");
  });
});

describe("markdownIndent with a selection", () => {
  it("indents every touched line and keeps the selection on them", () => {
    expect(tab("[a\nb]\nc")).toBe("[  a\n  b]\nc");
    expect(tab("x[a\nb]")).toBe("  x[a\n  b]");
  });

  it("leaves out a last line touched only at its start, and blank lines", () => {
    expect(tab("[a\n\nb\n]c")).toBe("[  a\n\n  b\n]c");
  });

  it("unindents, never past a line's start", () => {
    expect(tab("  [a\n b\nc]", true)).toBe("[a\nb\nc]");
  });

  it("returns null when no line changes", () => {
    expect(tab("[a\nb]", true)).toBeNull();
  });
});

describe("markdownIndentApplies", () => {
  it("applies to a selection, an empty item for Tab, an indented line for Shift+Tab", () => {
    expect(applies("[a]")).toBe(true);
    expect(applies("1. one\n2. |")).toBe(true);
    expect(applies("  1. foo|", true)).toBe(true);
    expect(applies("  plain|", true)).toBe(true);
  });

  it("leaves other Tabs to the surface", () => {
    expect(applies("|")).toBe(false);
    expect(applies("1. foo|")).toBe(false);
    expect(applies("plain|")).toBe(false);
    expect(applies("1. foo|", true)).toBe(false);
    expect(applies("```\n- |\n```")).toBe(false);
    expect(applies("```\n  x|\n```", true)).toBe(false);
  });
});

describe("line edges and whitespace", () => {
  it("finds the caret's line at the very start of the text", () => {
    expect(tab("|\nabc")).toBe("  |\nabc");
    expect(enter("|\n- x")).toBe("\n|\n- x");
  });

  it("keeps a carriage return out of the marker", () => {
    expect(tab("1. one\r\n10. |\r\n")).toBe("1. one\r\n  1. |\r\n");
  });

  it("keeps the caret in the number when the number changes", () => {
    expect(tab("1. one\n10|. x")).toBe("1. one\n  1|. x");
    expect(tab("1. one\n1|0. x")).toBe("1. one\n  1|. x");
  });

  it("counts only spaces and tabs as indent", () => {
    expect(tab("  \u00a01. x|", true)).toBe("\u00a01. x|");
    expect(enter("\u00a01. x|")).toBe("\u00a01. x\n|");
  });

  it("measures a tab as one indent step when it numbers", () => {
    expect(tab("1. one\n\t1. a|", true)).toBe("1. one\n2. a|");
    expect(tab("\t1. a\n1. |")).toBe("\t1. a\n  2. |");
  });

  it("round-trips a selection with a whitespace-only line", () => {
    const { text, start, end } = marks("[a\n  \nb]");
    const indented = markdownIndent(text, start, end, { outdent: false, width: 2 })!;
    const back = markdownIndent(indented.text, indented.start, indented.end, { outdent: true, width: 2 })!;
    expect([indented.text, back.text]).toEqual(["  a\n  \n  b", "a\n  \nb"]);
  });
});

describe("code blocks", () => {
  it("knows a ~~~ block and a longer backtick fence", () => {
    expect(applies("~~~\n- |\n~~~")).toBe(false);
    expect(applies("````\n```\n- |\n````")).toBe(false);
    expect(backspace("~~~\n- |")).toBeNull();
    expect(enter("~~~\n1. step|")).toBe("~~~\n1. step\n|");
  });

  it("reopens list help once a block closes", () => {
    expect(applies("```\ncode\n```\n- |")).toBe(true);
    expect(applies("~~~\ncode\n~~~\n- |")).toBe(true);
  });

  it("never takes a sibling's number from inside code", () => {
    expect(tab("1. one\n  ```\n  9. literal\n  ```\n  1. two|", true)).toBe("1. one\n  ```\n  9. literal\n  ```\n2. two|");
  });
});

describe("review round 2", () => {
  it("knows CRLF fences", () => {
    expect(applies("```\r\n  9. x|\r\n```")).toBe(false);
    expect(tab("```\r\n  9. x|\r\n```", true)).toBe("```\r\n9. x|\r\n```");
    expect(enter("```\r\n1. step|")).toBe("```\r\n1. step\n|");
    expect(applies("```\r\ncode\r\n```\r\n- |")).toBe(true);
  });

  it("does not number across a code block at the item's level", () => {
    expect(tab("1. first\n\n```\ntext\n```\n\n  1. second|", true)).toBe("1. first\n\n```\ntext\n```\n\n1. second|");
  });

  it("still numbers past a block nested in an item", () => {
    expect(tab("1. a\n   ```\n   9. code\n   ```\n  1. b|", true)).toBe("1. a\n   ```\n   9. code\n   ```\n2. b|");
  });
});
