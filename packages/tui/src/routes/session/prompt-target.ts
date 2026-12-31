import type { Message } from "@opencode-ai/sdk/v2"

export function promptTarget<T extends Message>(
  history: readonly Message[],
  boundary: { readonly cut?: string; readonly gap?: { readonly head: number; readonly count: number } },
  eligible: (message: Message) => message is T,
) {
  const at = boundary.cut === undefined ? history.length : history.findIndex((item) => item.id === boundary.cut)
  const end = at < 0 ? history.length : at
  const target = history.slice(0, end).findLast(eligible)
  const gap = boundary.gap
  if (gap && gap.count > 0 && (at < 0 || (end >= gap.head && (!target || history.indexOf(target) < gap.head))))
    return "hidden"
  return target
}
