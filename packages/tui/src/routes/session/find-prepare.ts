import { CodeRenderable, MarkdownRenderable, type RenderContext, type SyntaxStyle } from "@opentui/core"
import { createRoot } from "solid-js"
import { localizeShown, locate } from "../../ui/in-text-time"
import { localizeMarkdown } from "../../ui/in-text-time-markdown"
import type { DateTimeFormat } from "../../util/locale"
import { prepareNativeFindLeaves } from "./find-markdown"
import type { FindBodySource } from "./find-projection"

export type FindPrepareOptions = {
  readonly renderer: RenderContext
  readonly syntax: SyntaxStyle
  readonly subtleSyntax: SyntaxStyle
  readonly conceal: boolean
  readonly linkColor?: MarkdownRenderable["linkColor"]
  readonly format?: DateTimeFormat
  readonly signal?: AbortSignal
  /** Maximum UTF-16 units of either input or retained display text per body. */
  readonly budget: number
}

type PreparedLeaf = { readonly key: string; readonly text: string }
export type PreparedFindBody = Pick<FindBodySource, "key" | "ordinal"> &
  (
    | { readonly coverage: "complete" | "bounded"; readonly leaves: readonly PreparedLeaf[] }
    | { readonly coverage: "unavailable"; readonly reason: "cancelled" | "native" | "table"; readonly leaves: readonly PreparedLeaf[] }
  )

export async function prepareFindBody(source: FindBodySource, options: FindPrepareOptions): Promise<PreparedFindBody> {
  const identity = { key: source.key, ordinal: source.ordinal }
  const cancelled = { ...identity, coverage: "unavailable", reason: "cancelled", leaves: [] } as const
  if (options.signal?.aborted) return cancelled
  const written = "written" in source ? source.written : undefined
  if (Math.max(source.text.length, written?.length ?? 0) > options.budget) {
    return { ...identity, coverage: "bounded", leaves: [] }
  }

  if (source.mode === "literal") {
    const createdAt = "createdAt" in source ? source.createdAt : undefined
    const text = createdAt !== undefined || written !== undefined
      ? localizeShown(source.text, locate(written ?? source.text, source.text, createdAt), options.format).text
      : source.text
    if (text.length > options.budget) return { ...identity, coverage: "bounded", leaves: [] }
    return { ...identity, coverage: "complete", leaves: [{ key: "root", text }] }
  }

  const unavailable = { ...identity, coverage: "unavailable", reason: "native", leaves: [] } as const
  const common = { content: source.text, conceal: options.conceal, streaming: true }
  let root: MarkdownRenderable | CodeRenderable | undefined
  try {
    root = source.mode === "markdown"
      ? new MarkdownRenderable(options.renderer, {
          ...common,
          syntaxStyle: options.syntax,
          internalBlockMode: "top-level",
          linkColor: options.linkColor,
          tableOptions: { style: "grid" },
        })
      : new CodeRenderable(options.renderer, {
          ...common,
          syntaxStyle: options.subtleSyntax,
          filetype: "markdown",
          drawUnstyledText: false,
        })
    const target = root
    // OpenTUI uses a fallback Code block when lexing produced no tokens. Do not index its source.
    if (target instanceof MarkdownRenderable && target.getChildren().some((child) => child.id === `${target.id}-fallback`)) {
      return unavailable
    }
    createRoot((dispose) => {
      try {
        localizeMarkdown({ createdAt: () => source.createdAt, format: () => options.format, written: () => written }).ref(target)
      } finally {
        dispose()
      }
    }, null)

    const projected = await prepareNativeFindLeaves(target, options.signal)
    if (options.signal?.aborted) return cancelled
    if (!projected) return unavailable
    let remaining = options.budget
    const leaves = projected.leaves.filter((leaf) => (remaining -= leaf.text.length) >= 0)
    if (projected.unsupportedTable) return { ...identity, coverage: "unavailable", reason: "table", leaves }
    return { ...identity, coverage: projected.truncated || remaining < 0 ? "bounded" : "complete", leaves }
  } catch (error) {
    if (!(error instanceof Error)) throw error
    return options.signal?.aborted ? cancelled : unavailable
  } finally {
    root?.destroyRecursively()
  }
}
