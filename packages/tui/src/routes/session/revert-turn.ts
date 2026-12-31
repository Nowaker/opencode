import type { useEvent } from "../../context/event"
import type { useSync } from "../../context/sync"

type Sync = ReturnType<typeof useSync>
type Turn = { readonly newest: number; ended: boolean; stopped: boolean }

const turns = new WeakMap<Sync, Map<string, Turn>>()

// One listener for as long as the app runs, as an undo can wait after its session's view is closed. It takes the events
// themselves: an idle and a busy status that arrive together would show in the store as one busy turn.
function track(sync: Sync, event: ReturnType<typeof useEvent>) {
  const current = turns.get(sync)
  if (current) return current
  const next = new Map<string, Turn>()
  turns.set(sync, next)
  event.on("session.status", ({ properties }) => {
    const turn = next.get(properties.sessionID)
    if (turn && properties.status.type === "idle") turn.ended = true
  })
  return next
}

/**
 * The turn that runs as an undo is pressed, which is the only one that undo may stop. Undos pressed in the same turn share
 * it, so it is stopped once, also when its idle status comes late.
 */
export function pressedTurn(input: { sync: Sync; event: ReturnType<typeof useEvent>; sessionID: string }) {
  const known = track(input.sync, input.event)
  // Without a report the session may be running.
  const running = () => input.sync.data.session_status[input.sessionID]?.type !== "idle"
  // A note that starts no turn says nothing about which one runs.
  const newest = () =>
    (input.sync.data.message[input.sessionID] ?? []).reduce(
      (time, item) => (item.role === "user" && !item.noReply ? Math.max(time, item.time.created) : time),
      0,
    )
  const last = known.get(input.sessionID)
  const turn = last && last.ended !== running() && newest() <= last.newest ? last : { newest: newest(), ended: !running(), stopped: false }
  known.set(input.sessionID, turn)

  return {
    /** What runs now: `pressed` is that turn, and `none` also stands for that turn once it was stopped. */
    state() {
      if (!running()) return "none"
      // A newer prompt tells of another turn when the status between the two was missed, as in a reconnect.
      if (turn.ended || newest() > turn.newest) return "another"
      return turn.stopped ? "none" : "pressed"
    },
    /** Call it only once the server confirmed the abort, so that the next undo tries again after a failed one. */
    stopped() {
      turn.stopped = true
    },
  }
}
