import { createSimpleContext } from "./helper"
import type { PromptRef } from "../component/prompt"
import type { PromptHeld } from "../plugin/prompt-control"
import { createTypingObservers } from "../component/prompt/typing"
import type { TuiComposerAdmissionGuard, TuiComposerExecutionHomeRefusal, TuiComposerSnapshot } from "@opencode-ai/plugin/tui"

type RefusalCapture = NonNullable<TuiComposerExecutionHomeRefusal["capture"]>
type CaptureCandidate = {
  readonly ref: PromptRef
  readonly draft: TuiComposerExecutionHomeRefusal["draft"]
  readonly profile: RefusalCapture["profile"]
}

function freezeCapture<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const child of Object.values(value)) freezeCapture(child)
  }
  return value
}

export const { use: usePromptRef, provider: PromptRefProvider } = createSimpleContext({
  name: "PromptRef",
  init: () => {
    let current: PromptRef | undefined
    let held: (() => PromptHeld | undefined) | undefined
    let guard: TuiComposerAdmissionGuard | undefined
    const refusalObservers = new Set<{
      listener: (event: TuiComposerExecutionHomeRefusal) => void
      snapshot: () => TuiComposerSnapshot
    }>()

    return {
      typing: createTypingObservers(),
      executionHomeRefusals: {
        get observed() {
          return refusalObservers.size > 0
        },
        observe(listener: (event: TuiComposerExecutionHomeRefusal) => void, snapshot: () => TuiComposerSnapshot) {
          const observer = { listener, snapshot }
          refusalObservers.add(observer)
          return () => { refusalObservers.delete(observer) }
        },
        emit(refusal: Omit<TuiComposerExecutionHomeRefusal, "snapshot" | "capture">, candidate?: CaptureCandidate) {
          const observer = refusalObservers.values().next().value
          if (!observer) return
          const event: TuiComposerExecutionHomeRefusal = { ...refusal, snapshot: observer.snapshot() }
          const captured = candidate && capture(event, candidate)
          for (const entry of [...refusalObservers]) {
            try {
              entry.listener(captured ?? event)
            } catch (error) {
              // A plugin failure must not suppress restoration feedback or another observer.
              console.error("TUI execution-home refusal observer failed", error instanceof Error ? error.name : typeof error)
            }
          }
        },
      },
      admissionGuard: {
        get current() {
          return guard
        },
        register(next: TuiComposerAdmissionGuard) {
          guard = next
          return () => {
            if (guard === next) guard = undefined
          }
        },
      },
      get current() {
        return current
      },
      set(ref: PromptRef | undefined) {
        current = ref
      },
      /** Whether a permission or question prompt stands in for the shown session's composer; see `PromptHeld`. */
      get held() {
        return held?.()
      },
      /** Returns the release, which leaves a source registered after this one in place. */
      hold(source: () => PromptHeld | undefined) {
        held = source
        return () => {
          if (held === source) held = undefined
        }
      },
    }

    function capture(event: TuiComposerExecutionHomeRefusal, candidate: CaptureCandidate) {
      if (current !== candidate.ref || event.kind !== "prompt" || event.restored !== "restored") return
      if (event.refusal.code !== "execution-home-elsewhere" || !event.refusal.machineId.trim()) return
      if (event.snapshot.sessionID !== event.refusal.sessionId || event.snapshot.mode !== "normal") return
      const draft = candidate.draft
      const actual = current.current
      if (!draft.draftID || draft.draftID !== actual.draftID || draft.mode !== "normal" || actual.mode !== "normal") return
      if (draft.input !== actual.input || JSON.stringify(draft.parts) !== JSON.stringify(actual.parts)) return

      // Listeners share the event. None can rewrite the proof seen by another listener.
      return freezeCapture({ ...event, draft, capture: { state: "unarmed" as const, profile: candidate.profile } })
    }
  },
})
