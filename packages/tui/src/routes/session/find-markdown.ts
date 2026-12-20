import { type CodeRenderable, type MarkdownRenderable, type Renderable, TextBufferRenderable, TextRenderable, TextTableRenderable } from "@opentui/core"
import { prepareTextDecoration, tableDecoration, textDecoration } from "../../ui/text-decoration"

type NativeFindRoot = MarkdownRenderable | CodeRenderable
type NativeFindLeaf =
  | { readonly kind: "text"; readonly key: string; readonly target: TextBufferRenderable }
  | {
      readonly kind: "table-cell"
      readonly key: string
      readonly target: TextTableRenderable
      readonly row: number
      readonly column: number
      readonly text: string
    }
type NativeFindText = { readonly key: string; readonly text: string }
type NativeFindProjection<Leaf> = {
  readonly leaves: readonly Leaf[]
  readonly unsupportedTable: boolean
  readonly truncated: boolean
}

const nodeBudget = 512

/** Targets are structural positions in this root, independent of root ID and wrapping. */
export function nativeFindLeaves(root: NativeFindRoot): NativeFindProjection<NativeFindLeaf> | undefined {
  if (root.isDestroyed) return
  const leaves: NativeFindLeaf[] = []
  let unsupportedTable = false
  let truncated = false
  let remaining = nodeBudget

  function visit(node: Renderable, path: string) {
    if (remaining === 0) {
      truncated = true
      return
    }
    remaining--
    if (node.isDestroyed || !node.visible) return
    if (node instanceof TextTableRenderable) {
      const cells = tableDecoration(node)
      if (cells.length === 0) unsupportedTable = true
      for (const cell of cells) {
        if (remaining === 0) {
          truncated = true
          break
        }
        remaining--
        leaves.push({
          kind: "table-cell",
          key: `${path}:cell:${cell.row}:${cell.column}`,
          target: node,
          row: cell.row,
          column: cell.column,
          text: cell.text,
        })
      }
      return
    }
    if (node instanceof TextBufferRenderable) {
      // Markdown list markers are separate TextRenderable siblings; a rule is only a border.
      if (!(node instanceof TextRenderable && node.id.endsWith("-marker"))) {
        leaves.push({ kind: "text", key: path || "root", target: node })
      }
      return
    }
    let index = 0
    for (const child of node.getChildren()) {
      visit(child, path ? `${path}.${index}` : String(index))
      if (truncated) break
      index++
    }
  }

  visit(root, "")
  return { leaves, unsupportedTable, truncated }
}

/** Install any caller-owned chunk transforms first. Undefined means this snapshot is not usable. */
export async function prepareNativeFindLeaves(
  root: NativeFindRoot,
  signal?: AbortSignal,
): Promise<NativeFindProjection<NativeFindText> | undefined> {
  if (signal?.aborted) return
  const content = root.content
  const snapshot = nativeFindLeaves(root)
  if (!snapshot) return

  const leaves: NativeFindText[] = []
  for (const leaf of snapshot.leaves) {
    const text = leaf.kind === "table-cell" ? leaf.text : (await prepareTextDecoration(leaf.target))?.plainText
    // Native highlighting already in flight owns its work; cancellation stops at its next boundary.
    if (signal?.aborted || root.isDestroyed || root.content !== content || text === undefined) return
    leaves.push({ key: leaf.key, text })
  }

  const current = nativeFindLeaves(root)
  if (
    !current ||
    current.unsupportedTable !== snapshot.unsupportedTable ||
    current.truncated !== snapshot.truncated ||
    current.leaves.length !== leaves.length ||
    current.leaves.some(
      (leaf, index) =>
        leaf.key !== leaves[index]?.key ||
        leaf.target !== snapshot.leaves[index]?.target ||
        (leaf.kind === "table-cell" ? leaf.text : textDecoration(leaf.target)?.plainText) !== leaves[index]?.text,
    )
  ) return
  return { leaves, unsupportedTable: snapshot.unsupportedTable, truncated: snapshot.truncated }
}
