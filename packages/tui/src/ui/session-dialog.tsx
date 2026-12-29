import { createEffect, on, type JSX, type ParentProps } from "solid-js"
import { useRoute } from "../context/route"
import { useDialog } from "./dialog"

/** The dialogs of a menu about the screen it was opened on: once another session is shown, what is open of it closes. */
export function useSessionDialog() {
  const dialog = useDialog()
  return {
    replace: (element: () => JSX.Element, onClose?: () => void, back?: () => void) =>
      dialog.replace(() => <WhileShown>{element()}</WhileShown>, onClose, back),
    setSize: dialog.setSize,
    get stack() {
      return dialog.stack
    },
  }
}

function WhileShown(props: ParentProps) {
  const dialog = useDialog()
  const route = useRoute()
  createEffect(
    on(
      () => (route.data.type === "session" ? route.data.sessionID : route.data.type),
      () => dialog.clear(),
      { defer: true },
    ),
  )
  return props.children
}
