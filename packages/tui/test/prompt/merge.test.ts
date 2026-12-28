import { describe, expect, test } from "bun:test"
import { mergeFailedPrompt } from "../../src/prompt/merge"
import { promptOffsetWidth } from "../../src/prompt/display"
import type { PromptInfo } from "../../src/prompt/history"

function pasted(input: string, value: string): PromptInfo["parts"][number] {
  const start = promptOffsetWidth(input.slice(0, input.indexOf(value)))
  return {
    type: "text",
    text: "pasted body",
    source: { text: { start, end: start + promptOffsetWidth(value), value } },
  }
}

function image(input: string, value: string): PromptInfo["parts"][number] {
  const start = promptOffsetWidth(input.slice(0, input.indexOf(value)))
  return {
    type: "file",
    mime: "image/png",
    url: "data:image/png;base64,AA==",
    source: { type: "file", path: "a.png", text: { start, end: start + value.length, value } },
  }
}

function agent(input: string, value: string): PromptInfo["parts"][number] {
  const start = promptOffsetWidth(input.slice(0, input.indexOf(value)))
  return { type: "agent", name: "explore", source: { start, end: start + promptOffsetWidth(value), value } }
}

// Every part's offsets must still point at its own placeholder in the merged text.
function placeholders(prompt: PromptInfo) {
  return prompt.parts.map((part) => {
    const span = part.type === "agent" ? part.source : part.source?.text
    if (!span) return undefined
    const chars = [...prompt.input]
    let cell = 0
    let at = 0
    while (at < chars.length && cell < span.start) cell += promptOffsetWidth(chars[at++])
    let end = at
    while (end < chars.length && cell < span.end) cell += promptOffsetWidth(chars[end++])
    return chars.slice(at, end).join("")
  })
}

describe("mergeFailedPrompt", () => {
  test("puts the failed prompt above the new text, trimmed, with a separator", () => {
    const merged = mergeFailedPrompt({ input: "fix the bug  \n\n", parts: [] }, { input: "new idea", parts: [] })
    expect(merged?.prompt.input).toBe("fix the bug\n\n--\n\nnew idea")
    expect(merged?.caret(3)).toBe("fix the bug\n\n--\n\n".length + 3)
  })

  test("changes nothing when the new text already contains the failed prompt", () => {
    expect(
      mergeFailedPrompt({ input: "fix the bug\n", parts: [] }, { input: "please fix the bug now", parts: [] }),
    ).toBeUndefined()
  })

  test("puts back an attachment whose placeholder the new text has for another file", () => {
    const failed = { input: "[Image 1] ", parts: [image("[Image 1] ", "[Image 1]")] }
    const other = { ...image("[Image 1] ", "[Image 1]"), url: "data:image/png;base64,BB==" } as PromptInfo["parts"][number]
    expect(mergeFailedPrompt(failed, { input: "[Image 1] ", parts: [other] })?.prompt.parts).toHaveLength(2)
    expect(mergeFailedPrompt(failed, structuredClone(failed))).toBeUndefined()
  })

  test("keeps every pasted, attached and agent part of both prompts on its placeholder", () => {
    const failedText = "see [Pasted ~3 lines] and [Image 1] "
    const failed = {
      input: failedText,
      parts: [pasted(failedText, "[Pasted ~3 lines]"), image(failedText, "[Image 1]")],
    }
    const currentText = "中文 @explore check [Image 1] then [Pasted ~5 lines]"
    const current = {
      input: currentText,
      parts: [
        agent(currentText, "@explore"),
        image(currentText, "[Image 1]"),
        pasted(currentText, "[Pasted ~5 lines]"),
      ],
      mode: "normal" as const,
    }

    const merged = mergeFailedPrompt(failed, current)

    expect(merged?.prompt.input).toBe(`${failedText.trimEnd()}\n\n--\n\n${currentText.replace("[Image 1]", "[Image 2]")}`)
    expect(merged?.prompt.mode).toBe("normal")
    expect(placeholders(merged!.prompt)).toEqual([
      "[Pasted ~3 lines]",
      "[Image 1]",
      "@explore",
      "[Image 2]",
      "[Pasted ~5 lines]",
    ])
    expect(current.parts[0]).toEqual(agent(currentText, "@explore"))
  })

  test("renumbers a file whose placeholder both prompts use, and moves what follows it", () => {
    const text = "中 [Image 1] and [Image 2] @explore"
    const current = { input: text, parts: [image(text, "[Image 1]"), image(text, "[Image 2]"), agent(text, "@explore")] }
    const failedText = Array.from({ length: 9 }, (_, index) => `[Image ${index + 1}]`).join(" ")
    const merged = mergeFailedPrompt({ input: failedText, parts: [] }, current)
    expect(merged?.prompt.input).toBe(`${failedText}\n\n--\n\n中 [Image 10] and [Image 11] @explore`)
    expect(placeholders(merged!.prompt)).toEqual(["[Image 10]", "[Image 11]", "@explore"])
    expect(merged!.prompt.parts.map((part) => part.type === "file" && part.source?.text?.value)).toEqual(["[Image 10]", "[Image 11]", false])
    expect(current.input).toBe(text)
  })

  test("keeps the caret on its character when a label before it gets longer", () => {
    const text = "中 [Image 1] and [Image 2] tail"
    const current = { input: text, parts: [image(text, "[Image 2]"), image(text, "[Image 1]")] }
    const failedText = Array.from({ length: 9 }, (_, index) => `[Image ${index + 1}]`).join(" ")
    const merged = mergeFailedPrompt({ input: failedText, parts: [] }, current)!
    for (const at of ["中", " and", " tail"])
      expect(merged.prompt.input.slice(merged.caret(text.indexOf(at)))).toStartWith(at)
    expect(merged.caret(text.length)).toBe(merged.prompt.input.length)
  })

  test("leaves a file mention as it was typed, also below a prompt that names the same file", () => {
    const text = "now fix @src/a.ts please"
    for (const above of ["read @src/a.ts", "read @src/a.tsx"]) {
      const merged = mergeFailedPrompt({ input: above, parts: [] }, { input: text, parts: [image(text, "@src/a.ts")] })
      expect(merged?.prompt.input).toBe(`${above}\n\n--\n\n${text}`)
      expect(placeholders(merged!.prompt)).toEqual(["@src/a.ts"])
    }
  })

  test("keeps the text around a file whose stored position is off", () => {
    const text = "const beta = 2 [Image 1] tail"
    for (const off of [-10, -1, 1]) {
      const part = image(text, "[Image 1]")
      if (part.type !== "file" || !part.source?.text) throw new Error("expected a file with a placeholder")
      part.source.text.start += off
      part.source.text.end += off
      expect(mergeFailedPrompt({ input: "see [Image 1]", parts: [] }, { input: text, parts: [part] })?.prompt.input)
        .toBe(`see [Image 1]\n\n--\n\n${text}`)
    }
  })

  test("moves parts by display cells and the caret by characters", () => {
    const failedText = "修复这个错误"
    const currentText = "x [Pasted ~4 lines]"
    const merged = mergeFailedPrompt(
      { input: failedText, parts: [] },
      { input: currentText, parts: [pasted(currentText, "[Pasted ~4 lines]")] },
    )
    expect(placeholders(merged!.prompt)).toEqual(["[Pasted ~4 lines]"])
    expect(merged?.caret(0)).toBe(failedText.length + 6)
  })

  test("below, the failed draft moves with its parts, a shell line gets its mark back, and the caret stays", () => {
    const text = "see [Image 1]"
    const failedText = "cat [Image 1] [Pasted ~3 lines]"
    const other = { ...image(failedText, "[Image 1]"), url: "data:image/png;base64,BB==" } as PromptInfo["parts"][number]
    const failed = { input: failedText, mode: "shell" as const, parts: [other, pasted(failedText, "[Pasted ~3 lines]")] }
    const merged = mergeFailedPrompt(failed, { input: text, mode: "normal", parts: [image(text, "[Image 1]")] }, "below")!
    expect(merged.prompt.input).toBe(`${text}\n\n--\n\n!cat [Image 2] [Pasted ~3 lines]`)
    expect(placeholders(merged.prompt)).toEqual(["[Image 1]", "[Image 2]", "[Pasted ~3 lines]"])
    expect(merged.caret(4)).toBe(4)
  })

  test("a top text that would run gets a line above it, and its parts and the caret move with it", () => {
    const text = "/work @explore"
    const current = { input: text, parts: [agent(text, "@explore")] }
    const merged = mergeFailedPrompt({ input: "/work b", parts: [] }, current, "below", (top) => top.startsWith("/work"))!
    expect(merged.prompt.input).toBe(`--\n\n${text}\n\n--\n\n/work b`)
    expect(placeholders(merged.prompt)).toEqual(["@explore"])
    expect(merged.caret(text.length)).toBe("--\n\n".length + text.length)
  })
})
