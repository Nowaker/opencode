import { describe, expect, test } from "bun:test"
import { expandPastedTextPlaceholders, expandTrackedPastedText, freePlaceholder, placeParts, stripPromptPartIDs } from "../../src/prompt/part"

describe("prompt part", () => {
  test("strips persisted IDs from reused parts", () => {
    expect(
      stripPromptPartIDs({
        id: "prt_old",
        sessionID: "ses_old",
        messageID: "msg_old",
        type: "file" as const,
        mime: "image/png",
        filename: "tiny.png",
        url: "data:image/png;base64,abc",
      }),
    ).toEqual({
      type: "file",
      mime: "image/png",
      filename: "tiny.png",
      url: "data:image/png;base64,abc",
    })
  })

  test("numbers a new attachment past the placeholders the text already has", () => {
    expect(freePlaceholder("", "image/png")).toBe("[Image 1]")
    expect(freePlaceholder("look at [Image 2] ", "image/png")).toBe("[Image 1]")
    expect(freePlaceholder("[Image 1] and [Image 2] ", "image/png")).toBe("[Image 3]")
    expect(freePlaceholder("[Image 1] ", "application/pdf")).toBe("[PDF 1]")
  })

  test("preserves wide characters around pasted text", () => {
    const marker = "[Pasted ~3 lines]"
    const prefix = "你好你好\n"

    expect(
      expandTrackedPastedText(prefix + marker + "\n阿斯顿法国红酒看来", [
        {
          start: Bun.stringWidth("你好你好") + 1,
          end: Bun.stringWidth("你好你好") + 1 + Bun.stringWidth(marker),
          text: "public:\n\tvoid ExecuteTask();\nprivate:",
        },
      ]),
    ).toBe("你好你好\npublic:\n\tvoid ExecuteTask();\nprivate:\n阿斯顿法国红酒看来")
  })

  test("only expands the tracked placeholder occurrence", () => {
    const marker = "[Pasted ~3 lines]"
    const prefix = `keep ${marker} then `

    expect(
      expandTrackedPastedText(prefix + marker + " tail", [
        {
          start: Bun.stringWidth(prefix),
          end: Bun.stringWidth(prefix + marker),
          text: "alpha\nbeta\ngamma",
        },
      ]),
    ).toBe(`keep ${marker} then alpha\nbeta\ngamma tail`)
  })
})

describe("a prompt edited in another editor", () => {
  const file = (value: string, start: number) => ({
    type: "file" as const, mime: "text/plain", url: `file:///${value}`,
    source: { type: "file" as const, path: value, text: { value, start, end: start + value.length } },
  })
  const agent = (name: string, start: number) => ({
    type: "agent" as const, name, source: { value: `@${name}`, start, end: start + name.length + 1 },
  })
  const spans = (parts: ReturnType<typeof placeParts>) =>
    parts.map((part) => (part.type === "agent" ? part.source : part.type === "file" ? part.source?.text : undefined))

  test("keeps files and agents on their labels, counted in display cells", () => {
    expect(spans(placeParts([file("@a.ts", 0), agent("explore", 6)], "看看 @explore\n@a.ts"))).toEqual([
      { value: "@a.ts", start: 14, end: 19 },
      { value: "@explore", start: 5, end: 13 },
    ])
  })

  test("drops a part whose label is gone, and takes no other label for it", () => {
    expect(spans(placeParts([file("@a.ts", 0), file("@a.tsx", 6)], "only @a.tsx"))).toEqual([{ value: "@a.tsx", start: 5, end: 11 }])
    expect(placeParts([file("[Image 1]", 0), file("[Image 1]", 10)], "[Image 1]")).toHaveLength(1)
  })

  test("a pasted text is put in as it is", () => {
    const paste = { type: "text", text: "costs $& and $1", source: { text: { value: "[Pasted ~3 lines]", start: 0, end: 17 } } }
    expect(expandPastedTextPlaceholders("[Pasted ~3 lines]!", [paste])).toBe("costs $& and $1!")
  })
})
