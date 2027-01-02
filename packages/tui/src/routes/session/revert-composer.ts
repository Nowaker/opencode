import type { UserMessage } from "@opencode-ai/sdk/v2"
import type { PromptRef } from "../../component/prompt"
import type { useSync } from "../../context/sync"
import type { PromptInfo } from "../../prompt/history"
import { copyPromptParts, sameParts } from "../../prompt/undo"
import { messagePrompt } from "./revert"

type Sync = ReturnType<typeof useSync>
type Content = Pick<PromptInfo, "input" | "parts">

export type RevertComposer = ReturnType<typeof createRevertComposer>

// The prompt the last undo put in the composer, by session. It outlives the session's view, which is mounted anew each
// time the session is opened, as the text in the composer does.
const undonePrompts = new WeakMap<Sync, Map<string, { messageID: string; content: Content }>>()

/**
 * What undo and redo write to one session's composer: only once the server confirmed them, and only while the composer
 * holds the text and attachments it held when the key was pressed. `prompt` is the composer while this session shows one.
 */
export function createRevertComposer(input: { sync: Sync; sessionID: string; prompt: () => PromptRef | undefined }) {
  const undone = undonePrompts.get(input.sync) ?? new Map<string, { messageID: string; content: Content }>()
  undonePrompts.set(input.sync, undone)
  // The presses the server has not answered yet, oldest first.
  const presses: { held?: Content }[] = []

  const read = (): Content | undefined => {
    const current = input.prompt()?.current
    return current && { input: current.input, parts: copyPromptParts(current.parts) }
  }

  const remembered = () => {
    const last = undone.get(input.sessionID)
    // Once its message was deleted for good, the text in the composer is the only one left.
    if (input.sync.data.message[input.sessionID]?.some((item) => item.id === last?.messageID)) return last?.content
  }

  return {
    /** Call it when the key is pressed, before anything is awaited, and `release` once the request is over. */
    press() {
      const press = { held: read() }
      presses.push(press)
      const untouched = () => {
        const now = read()
        return now && press.held && same(now, press.held) ? now : undefined
      }
      const write = (prompt: Content, options?: Parameters<PromptRef["set"]>[1]) => {
        const before = untouched()
        if (!before) return
        input.prompt()?.set(prompt, options)
        const after = read()
        // A sealed composer takes nothing in.
        if (!after || (same(after, before) && !same(after, prompt))) return
        // To an undo or redo pressed since, this is no edit of the person's.
        for (const later of presses.slice(presses.indexOf(press) + 1))
          if (later.held && same(later.held, before)) later.held = after
        return after
      }
      return {
        undone(message: UserMessage) {
          // Undoing a resubmitted row takes no text from the person: the original prompt is still in the history.
          if (message.resubmittedFrom) return
          const content = write(messagePrompt(input.sync.data.part[message.id] ?? []), { holdEnter: "undo" })
          if (content) undone.set(input.sessionID, { messageID: message.id, content })
        },
        /**
         * `next` is the prompt the revert starts at now, if any is still reverted. Only what an undo in this TUI put in is
         * cleared: the same text can also be the person's own, so where the revert started says nothing.
         */
        redone(next: UserMessage | undefined) {
          // An undone prompt stays until the last redo, or until one that stops at a resubmitted row, which has no text.
          if (next && !next.resubmittedFrom) return
          const prompt = remembered()
          const now = untouched()
          const cleared = prompt && now && same(now, prompt) && write({ input: "", parts: [] })
          if (cleared || !next) undone.delete(input.sessionID)
        },
        release() {
          presses.splice(presses.indexOf(press), 1)
        },
      }
    },
    /**
     * Call it once the revert was made permanent, before a redo waiting behind that: the undone prompt is no longer in the
     * history then, so its text is the person's. The events that take the message out of the transcript can come later.
     */
    applied() {
      undone.delete(input.sessionID)
    },
    /**
     * Call it once the composer is back with its text, before a key can reach it. Only a press made while a permission or a
     * question stood in for the composer has nothing held yet. Nothing could be typed since, so this is what it held.
     */
    mounted() {
      for (const press of presses) press.held ??= read()
    },
  }
}

function same(a: Content, b: Content) {
  return lines(a.input) === lines(b.input) && sameParts(a.parts, b.parts)
}

// A message can hold line endings that the composer writes its own way.
function lines(text: string) {
  return text.replace(/\r\n?/g, "\n")
}
