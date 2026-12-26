import type { TuiQuestionStates, TuiQuestionsSource } from "@opencode-ai/plugin/tui"
import { createEffect, createMemo, createSignal, on, onCleanup, untrack } from "solid-js"
import { cleanQuestionMark, type OpenQuestionLine } from "../../util/open-questions"

const settled = new Set(["answered", "denied", "dismissed", "withdrawn"])

/** What became of the questions in the lists on screen, as a plugin's `api.questions` source reports it. */
export function createQuestionMarks(input: {
  readonly sessionID: () => string
  readonly source: () => TuiQuestionsSource | undefined
}) {
  const [lists, setLists] = createSignal<ReadonlyArray<() => readonly string[]>>([])
  const ids = createMemo(() => [...new Set(lists().flatMap((list) => list()))].sort(), [] as string[], {
    equals: (before, after) => before.join() === after.join(),
  })
  // One set per source, so the marks go with the source that sent them but outlive a change of the lists.
  const shown = createMemo(on(input.source, () => createSignal<TuiQuestionStates>({})))
  createEffect(() => {
    const source = input.source()
    const target = { sessionID: input.sessionID(), ids: ids() }
    if (!source || !target.ids.length) return
    const [, setStates] = shown()
    let ended = false
    const stop = untrack(() =>
      source.watch(target, (states) => {
        if (ended) return
        setStates((before) => ({
          ...before,
          ...Object.fromEntries(Object.entries(states).map(([id, numbers]) => [id, { ...before[id], ...numbers }])),
        }))
      }),
    )
    onCleanup(() => {
      ended = true
      stop()
    })
  })
  return {
    /** Watches the requests of one list for as long as the calling component is on screen. */
    track(list: () => readonly string[]) {
      setLists((all) => [...all, list])
      onCleanup(() => setLists((all) => all.filter((item) => item !== list)))
    },
    read(line: OpenQuestionLine) {
      const found = line.number === undefined ? undefined : shown()[0]()[line.request]?.[line.number]
      return {
        mark: cleanQuestionMark(found?.mark),
        word: found && settled.has(found.state) ? found.state : undefined,
      }
    },
  }
}
