import { createEffect, createSignal, on } from "solid-js"
import { timers, type Timers } from "./left-running"

/** A request of this prompt that starts a turn, from when it is sent until its turn shows. */
type Start = { readonly sessionID: string; stop: boolean; answered: boolean }

/** How long a turn may take to show once its request was answered. It is there within a fraction of a second. */
export const SHOWS_MS = 3_000

/*
 * A Stop for a turn that is on its way: asked for, but the session still shows as idle.
 *
 * It is kept and goes out once, when that turn shows or its request is answered. Sent before, it could reach the engine
 * ahead of the request it is meant for, and end nothing. When the request ends without a turn, the Stop is dropped, so
 * that it ends no later one.
 */
export function createEarlyStop(input: {
  readonly sessionID: () => string | undefined
  readonly idle: () => boolean
  readonly stop: (sessionID: string) => void
  /** The Stop kept for this session goes nowhere: what it was meant for ended without a turn. */
  readonly dropped: (sessionID: string) => void
  readonly timers?: Timers
}) {
  const { after } = input.timers ?? timers
  const [starts, setStarts] = createSignal<readonly Start[]>([])
  const mine = () => starts().filter((start) => start.sessionID === input.sessionID())

  const over = (ended: readonly Start[]) => {
    const done = ended.filter((start) => starts().includes(start))
    if (!done.length) return
    const stopped = done.find((start) => start.stop)?.sessionID
    // One Stop ends whatever of the session is on its way, so no other request may send a second one.
    setStarts((all) => all.filter((start) => !done.includes(start) && start.sessionID !== stopped))
    if (stopped) input.stop(stopped)
  }
  // From here on the session shows as running, and a Stop goes out by itself.
  createEffect(on([input.idle, starts], ([idle]) => void (idle || over(mine()))))

  return {
    waiting: () => input.idle() && mine().length > 0,
    stop() {
      for (const start of mine()) start.stop = true
      over(mine().filter((start) => start.answered))
    },
    /** `began` tells from the answer whether a turn is under way that may not show yet. */
    sent<Answer>(sessionID: string, request: Promise<Answer>, began: (answer: Answer) => boolean = () => false) {
      const start: Start = { sessionID, stop: false, answered: false }
      setStarts((all) => [...all, start])
      const answered = (turn: boolean) => {
        if (!starts().includes(start)) return
        start.answered = true
        if (turn && !start.stop) return void after(SHOWS_MS, () => over([start]))
        const drops = !turn && start.stop
        if (drops) start.stop = false
        over([start])
        if (drops && !starts().some((other) => other.sessionID === sessionID && other.stop)) input.dropped(sessionID)
      }
      void request.then(
        (answer) => answered(began(answer)),
        () => answered(false),
      )
      return request
    },
  }
}

/** How long a first press waits for the second. An earlier press must not end the time of a later one. */
export function createPressWindow(input: { readonly ms: number; readonly reset: () => void; readonly timers?: Timers }) {
  const { after } = input.timers ?? timers
  let callOff: (() => void) | undefined
  const over = () => {
    callOff?.()
    callOff = undefined
  }
  return {
    press() {
      over()
      callOff = after(input.ms, input.reset)
    },
    over,
  }
}
