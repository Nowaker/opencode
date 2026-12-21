import { createSimpleContext } from "./helper"
import type { PromptRef } from "../component/prompt"
import type { PromptHeld } from "../plugin/prompt-control"
import { createTypingObservers } from "../component/prompt/typing"
import type { TuiActivityApi, TuiActivityEvent, TuiComposerAdmissionGuard, TuiComposerExecutionHomeRefusal, TuiComposerSnapshot } from "@opencode-ai/plugin/tui"

export const { use: usePromptRef, provider: PromptRefProvider } = createSimpleContext({
  name: "PromptRef",
  init: () => {
    let current: PromptRef | undefined
    let held: (() => PromptHeld | undefined) | undefined
    let guard: TuiComposerAdmissionGuard | undefined
    const activityObservers = new Set<Parameters<TuiActivityApi["observe"]>[0]>()
    const refusalObservers = new Set<{
      listener: (event: TuiComposerExecutionHomeRefusal) => void
      snapshot: () => TuiComposerSnapshot
    }>()

    return {
      typing: createTypingObservers(),
      activity: {
        get observed() {
          return activityObservers.size > 0
        },
        observe(listener: (event: TuiActivityEvent) => void) {
          const notify = (event: TuiActivityEvent) => listener(event)
          activityObservers.add(notify)
          return () => { activityObservers.delete(notify) }
        },
        emit(kind: TuiActivityEvent["kind"], sessionID: string | null) {
          if (!activityObservers.size) return
          const atMs = Date.now()
          for (const notify of [...activityObservers]) {
            try {
              notify({ kind, sessionID, atMs })
            } catch {
              console.error("TUI activity observer failed")
            }
          }
        },
      },
      executionHomeRefusals: {
        get observed() {
          return refusalObservers.size > 0
        },
        observe(listener: (event: TuiComposerExecutionHomeRefusal) => void, snapshot: () => TuiComposerSnapshot) {
          const observer = { listener, snapshot }
          refusalObservers.add(observer)
          return () => { refusalObservers.delete(observer) }
        },
        emit(refusal: Omit<TuiComposerExecutionHomeRefusal, "snapshot">) {
          const observer = refusalObservers.values().next().value
          if (!observer) return
          const event = { ...refusal, snapshot: observer.snapshot() }
          for (const entry of [...refusalObservers]) {
            try {
              entry.listener(event)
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
  },
})
