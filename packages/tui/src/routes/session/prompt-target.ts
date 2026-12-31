import type { Message } from "@opencode-ai/sdk/v2"

export function promptHistoryWarning(resident: boolean, error: string | undefined) {
  if (error !== undefined) return "Use Retry loading the session history."
  if (!resident) return "Wait for the session history to load."
}

export function promptTarget<T extends Message>(
  history: readonly Message[],
  boundary: { readonly cut?: string; readonly gap?: { readonly head: number; readonly count: number } },
  eligible: (message: Message) => message is T,
) {
  const at = boundary.cut === undefined ? history.length : history.findIndex((item) => item.id === boundary.cut)
  const gap = boundary.gap
  if (at < 0) return gap && gap.count > 0 ? "hidden" : "missing"
  const target = history.slice(0, at).findLast(eligible)
  if (gap && gap.count > 0 && at >= gap.head && (!target || history.indexOf(target) < gap.head))
    return "hidden"
  return target
}
