import { CodeRenderable, type Renderable, type TextChunk } from "@opentui/core"
import { createEffect, on } from "solid-js"
import { localDay } from "../util/day"
import type { DateTimeFormat } from "../util/locale"
import { viewerTimeZone } from "../util/viewer-time-zone"
import { isWholeJsonPayload } from "../util/in-text-time/index.ts"
import { localizeChunks, record } from "./in-text-time"

// Times written in assistant and reasoning markdown, drawn on the viewer's clock as OpenTUI draws
// each block (see `./in-text-time` for how a time maps to the screen and copies back).

type Chunks = NonNullable<CodeRenderable["onChunks"]>
type Input = {
  createdAt: () => number | undefined
  format: () => DateTimeFormat | undefined
  // The text as written, untrimmed, when the view draws it trimmed; OpenTUI splits it into blocks.
  written?: () => string | undefined
  // Recolors a block of prose, given its markdown, before its times are converted.
  recolor?: (chunks: TextChunk[], source: string, block: CodeRenderable) => TextChunk[]
}

// Converts the times in a markdown `<code>` (reasoning) or every prose block of a `<markdown>`. A
// `<markdown>` creates and replaces its blocks as it streams, so new ones are found before each frame.
// Only blocks drawn as markdown prose are converted: they are the ones OpenTUI gives a chunk hook
// (its link detection), which fenced code never has. Each block is read against what was `written`:
// the first block with the whitespace the trim took off in front of it, so four spaces make it code,
// and none when the whole text is one JSON document a blank line split into blocks.
export function localizeMarkdown(input: Input) {
  const hooked = new WeakMap<CodeRenderable, number>()
  const bases = new WeakMap<CodeRenderable, Chunks | undefined>()
  let generation = 0
  let root: Renderable | undefined
  // Chunks are converted outside any computation, so the viewer zone, day and format are watched here.
  createEffect(on([viewerTimeZone, () => localDay.read(), input.format, input.createdAt], () => refresh(), { defer: true }))

  const hook = (code: CodeRenderable) => {
    if (hooked.get(code) === generation) return
    const base = hooked.has(code) ? bases.get(code) : code.onChunks
    bases.set(code, base)
    hooked.set(code, generation)
    code.onChunks = async function (this: CodeRenderable, chunks, context) {
      const drawn = (base ? await base.call(this, chunks, context) : undefined) ?? chunks
      const linked = input.recolor?.(drawn, context.content, this) ?? drawn
      const written = input.written?.() ?? ""
      const lead = opensText(this) ? written.slice(0, written.length - written.trimStart().length) : ""
      const result = isWholeJsonPayload(written)
        ? { chunks: linked, text: linked.map((chunk) => chunk.text).join(""), spans: [] }
        : localizeChunks(linked, lead + context.content, input.createdAt(), input.format())
      record(this, result.text, result.spans)
      return result.chunks
    }
  }
  // Redraws every time on the viewer's clock, after the viewer zone, the day or the format changed.
  function refresh() {
    generation++
    if (!root || root.isDestroyed) return
    if (root instanceof CodeRenderable) hook(root)
    else walk(root)
    root.requestRender()
  }
  // Whether `code` is or lies in the first block, the one the trimmed whitespace stood in front of.
  const opensText = (code: Renderable) => {
    let node = code
    while (node !== root && node.parent && node.parent !== root) node = node.parent
    return node === root || node === root?.getChildren()[0]
  }
  const walk = (renderable: Renderable) => {
    for (const child of renderable.getChildren()) {
      if (child instanceof CodeRenderable) {
        if (child.filetype === "markdown" && (hooked.has(child) || child.onChunks)) hook(child)
        continue
      }
      walk(child)
    }
  }
  return {
    // Ref for a `<markdown>` or a markdown `<code>`.
    ref(renderable: Renderable) {
      root = renderable
      if (renderable instanceof CodeRenderable) return hook(renderable)
      renderable.renderBefore = function () {
        walk(this)
      }
      walk(renderable)
    },
    refresh,
  }
}
