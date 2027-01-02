import type { Message } from "@opencode-ai/sdk/v2"
import type { useSync } from "../../context/sync"
import type { useToast } from "../../ui/toast"
import { errorMessage } from "../../util/error"

export function requirePromptHistory(sync: ReturnType<typeof useSync>, toast: ReturnType<typeof useToast>, sessionID: string) {
  const previousError = sync.data.history_error[sessionID]
  if (previousError === undefined && sync.session.resident(sessionID)) return true
  toast.show({ variant: "warning", message: previousError === undefined
    ? "Wait for the session history to load."
    : "Use Retry loading the session history." })
  const failed = (error: string) => toast.show({
    variant: "error",
    message: `${error}\nUse Retry loading the session history.`,
    duration: 5000,
  })
  void sync.session.sync(sessionID).then(() => {
    const error = sync.data.history_error[sessionID]
    if (error !== undefined) failed(error)
  }, (error: unknown) => failed(errorMessage(error)))
  return false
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
