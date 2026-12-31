import { createSimpleContext } from "./helper"
import type { PromptRef } from "../component/prompt"
import type {
  ComposerAdmissionGuard,
  ComposerObservation,
  ComposerRequest,
  ComposerSealResult,
} from "@opencode/plugin/tui/composer"
import { createSignal, onCleanup, untrack, useContext, type Accessor } from "solid-js"
import { mountedComposer, unsentElsewhere } from "../component/prompt/draft-stash"
import { hasFormDrafts } from "../routes/session/form-drafts"
import { useDialog } from "../ui/dialog"
import { useComposerSeal } from "./composer-seal"
import { useRoute } from "./route"

export const {
  context: PromptRefContext,
  use: usePromptRef,
  provider: PromptRefProvider,
} = createSimpleContext({
  name: "PromptRef",
  init: () => {
    const route = useRoute()
    const [active, setActive] = createSignal(true)
    onCleanup(() => setActive(false))
    let current: PromptRef | undefined
    // Wrapped so a disposer removes only its own registration, even when the same guard is registered again.
    let admission: { readonly guard: ComposerAdmissionGuard } | undefined
    const dialog = useDialog()
    const hold = useComposerSeal()
    // The request shown in the composer's place.
    const [request, setRequest] = createSignal<Accessor<ComposerRequest>>()

    function observe(): ComposerObservation {
      if (!active()) return { status: "unavailable", reason: "disposed" }
      const selected = route.data
      switch (selected.type) {
        case "plugin":
          return { status: "unavailable", reason: "not-selected" }
        case "home":
        case "session": {
          const sessionID = selected.type === "home" ? undefined : selected.sessionID
          const shown = request()?.()
          if (shown) return { status: "unavailable", reason: "request", sessionID: sessionID ?? null, request: shown }
          const draft = mountedComposer(sessionID)?.observe()
          return draft
            ? { status: "ready", kind: "final", sessionID: sessionID ?? null, draft }
            : { status: "unavailable", reason: "not-mounted" }
        }
        default: {
          const exhaustive: never = selected
          return exhaustive
        }
      }
    }

    return {
      /** Called by the request's own component; it ends with that component. */
      showRequest(read: Accessor<ComposerRequest>) {
        setRequest(() => read)
        onCleanup(() => setRequest((current) => (current === read ? undefined : current)))
      },
      seal(onInput?: () => void): ComposerSealResult {
        if (hold.sealed()) return { status: "refused", reason: "sealed" }
        const observation = untrack(observe)
        if (observation.status === "unavailable" && observation.reason === "disposed")
          return { status: "refused", reason: "disposed" }
        if (observation.status === "unavailable" && observation.reason !== "request")
          return { status: "refused", reason: "not-mounted" }
        if (dialog.stack.length > 0) return { status: "refused", reason: "dialog" }
        if (hold.busy()) return { status: "refused", reason: "busy" }
        return {
          status: "sealed",
          observation,
          otherDrafts:
            hasFormDrafts() ||
            unsentElsewhere(observation.status === "ready" ? (observation.sessionID ?? undefined) : null),
          release: hold.acquire(onInput),
        }
      },
      observe,
      admission: {
        get current() {
          return admission?.guard
        },
        register(guard: ComposerAdmissionGuard) {
          const entry = { guard }
          admission = entry
          return () => {
            if (admission === entry) admission = undefined
          }
        },
      },
      get current() {
        return current
      },
      set(ref: PromptRef | undefined) {
        current = ref
      },
    }
  },
})

/** For a request's component, which stories and tests also show without the app around it. */
export function useOptionalPromptRef() {
  return useContext(PromptRefContext)
}
