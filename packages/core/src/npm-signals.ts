export * as NpmSignals from "./npm-signals"

const SIGNALS = ["SIGTERM", "SIGHUP", "SIGINT"] as const
type Signal = (typeof SIGNALS)[number]

let installs = 0
let received: Signal | undefined
let listeners: { signal: Signal; listener: () => void }[] = []

/** What proper-lockfile's `signal-exit` listens with. It ends the process only when nobody else listens. */
const exitHooks = () => {
  const hooks: unknown = Reflect.get(process, "__signal_exit_emitter__")
  return hooks instanceof Object && "count" in hooks && typeof hooks.count === "number" ? hooks.count : 0
}

const end = (signal: Signal) => {
  for (const item of listeners) process.removeListener(item.signal, item.listener)
  listeners = []
  // Whoever began to listen during the install has had the signal already.
  if (process.listenerCount(signal) > exitHooks()) return
  process.kill(process.pid, signal)
}

const listen = () => {
  received = undefined
  listeners = SIGNALS.flatMap((signal) => {
    const before = process.listenerCount(signal)
    // Whoever handles the signal, as the TUI and `opencode run` do, decides what comes of it.
    if (before > exitHooks()) return []
    const listener = () => {
      received ??= signal
      // While the installer only reads, it does not catch the signal, so there is nothing to wait for.
      if (process.listenerCount(signal) <= before + 1) end(signal)
    }
    process.on(signal, listener)
    return [{ signal, listener }]
  })
}

/**
 * Runs an install so that a signal which would end the process still does. The installer catches it to roll back first,
 * and sends it again only once nothing else keeps the process running. A server always has something, so it would live
 * on. Several installs can run at once: the last one to end lets the process go.
 */
export async function passOn<A>(install: () => Promise<A>): Promise<A> {
  if (installs++ === 0) listen()
  try {
    return await install()
  } finally {
    if (--installs === 0) {
      if (received) end(received)
      for (const item of listeners) process.removeListener(item.signal, item.listener)
      listeners = []
    }
  }
}
