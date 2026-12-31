import { timers, type Timers } from "./left-running"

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
