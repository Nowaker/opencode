import { createSignal } from "solid-js"
import { createSimpleContext } from "./helper"

/** What became of `--prompt`, kept outside the screens: they come and go, and Restart after a crash builds all of them anew. */
export function createStartupPrompt() {
  const [returned, setReturned] = createSignal(false)
  return {
    /** It is in the home screen's prompt, and nothing goes in again. */
    offered: false,
    /** It was sent, or is no longer the text to send. */
    done: false,
    /** The session this start opens, which it is meant for. */
    sessionID: undefined as string | undefined,
    /** It could not go out where it was meant to, and waits for the home screen's prompt to show it, unsent. */
    returned,
    giveBack() {
      this.done = true
      setReturned(true)
    },
    takeBack() {
      setReturned(false)
    },
  }
}

export const { use: useStartupPrompt, provider: StartupPromptProvider } = createSimpleContext({
  name: "StartupPrompt",
  init: (props: { value: ReturnType<typeof createStartupPrompt> }) => props.value,
})
