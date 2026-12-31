import type { BackgroundCall, BackgroundCallStopped } from "@opencode-ai/sdk/v2"
import { createEffect, createMemo, createSignal, on, onCleanup } from "solid-js"

/*
 * What a stopped turn left running in the background, and the one more Escape that stops it.
 *
 * That Escape must be meant for the line. People press Escape several times to stop a turn, and Vibeterm stops one by
 * pressing it in pairs 300 ms apart, again every 5 s until the turn has ended, so a pair can arrive just after the line
 * came up. A busy TUI reads several of them as one key. An Escape therefore counts only once the line has been up for a
 * moment, and only alone: with none shortly before it and none shortly after, whoever took those.
 */
export const ALONE_MS = 1_000

export interface Timers {
  readonly now: () => number
  /** Runs `run` after `ms`, and returns how to call it off. */
  readonly after: (ms: number, run: () => void) => () => void
}

export const timers: Timers = {
  now: () => performance.now(),
  after: (ms, run) => {
    const timer = setTimeout(run, ms)
    return () => clearTimeout(timer)
  },
}

export function createLoneEscape(input: {
  readonly run: () => void
  readonly pending: (pending: boolean) => void
  readonly timers?: Timers
}) {
  const { now, after } = input.timers ?? timers
  let last = -Infinity
  let alone = false
  let fresh = false
  let shownAt: number | undefined
  let callOff: (() => void) | undefined
  const drop = () => {
    if (!callOff) return
    callOff()
    callOff = undefined
    input.pending(false)
  }
  const quiet = () => now() - last >= ALONE_MS
  const heard = (several: boolean) => {
    alone = !several && quiet()
    fresh = true
    last = now()
    drop()
  }
  return {
    /** Every Escape as it is read, before anything takes it. `several` when one read brought more than one. */
    heard,
    /** Whether the last Escape is a moment ago. */
    quiet,
    /** The Escape just heard is one nothing else takes. */
    press() {
      // The command can have another key than Escape.
      if (!fresh) heard(false)
      fresh = false
      if (!alone || shownAt === undefined || now() - shownAt < ALONE_MS) return
      callOff = after(ALONE_MS, () => {
        callOff = undefined
        input.pending(false)
        input.run()
      })
      input.pending(true)
    },
    shown(visible: boolean) {
      if (!visible) {
        shownAt = undefined
        drop()
        return
      }
      shownAt ??= now()
    },
  }
}

/** Several Escapes in one read parse as alt+escape or as an unnamed key. */
export function escapesIn(key: { readonly name: string; readonly raw?: string; readonly meta?: boolean }) {
  const raw = key.raw ?? ""
  if (/^\x1b{2,}$/.test(raw)) return "several"
  if (key.name === "escape") return key.meta ? "several" : "one"
}

const nameOf = (call: Pick<BackgroundCall, "tool" | "command">) =>
  call.tool === "bash" ? call.command : `${call.tool} ${call.command}`

export function leftRunningText(calls: readonly Pick<BackgroundCall, "tool" | "command">[]) {
  const commands = calls.every((call) => call.tool === "bash")
  const kind = commands ? "command" : "call"
  const names = calls.map(nameOf)
  return `${calls.length === 1 ? `1 ${kind} still runs` : `${calls.length} ${kind}s still run`} in the background: ${names.join(", ")}`
}

/**
 * What a stop could not end for certain. A command that goes on is a failure; another tool may still be finishing. One
 * nobody knows any more ended before the stop.
 */
export function notEnded(calls: readonly Pick<BackgroundCallStopped, "tool" | "command" | "ended" | "unknown">[]) {
  const left = calls.filter((call) => !call.ended && !call.unknown)
  const names = (bash: boolean) => left.filter((call) => (call.tool === "bash") === bash).map(nameOf).join(", ")
  return { commands: names(true), told: names(false) }
}

export function createLeftRunning(input: {
  readonly sessionID: () => string | undefined
  readonly idle: () => boolean
  readonly read: (sessionID: string) => Promise<readonly BackgroundCall[]>
  readonly stop: (sessionID: string, calls: string[]) => Promise<unknown>
  readonly failed: (error: unknown) => void
}) {
  const [calls, setCalls] = createSignal<readonly BackgroundCall[]>([])
  const [stopping, setStopping] = createSignal(false)
  const [pending, setPending] = createSignal(false)
  let reads = 0
  const visible = createMemo(() => calls().length > 0)

  const refresh = () => {
    const sessionID = input.sessionID()
    const read = ++reads
    if (!sessionID || !input.idle()) return setCalls([])
    void input
      .read(sessionID)
      // A server that does not know the route has nothing to stop either.
      .catch(() => [])
      .then((running) => {
        if (read === reads) setCalls(running.filter((call) => call.leftByStop))
      })
  }

  const stop = () => {
    const sessionID = input.sessionID()
    if (!sessionID || !visible() || stopping()) return
    setStopping(true)
    void input
      .stop(
        sessionID,
        calls().map((call) => call.id),
      )
      .catch(input.failed)
      .finally(() => {
        setStopping(false)
        refresh()
      })
  }

  const escape = createLoneEscape({ run: stop, pending: setPending })
  // Not the text: the line stays the same line while one of its calls ends.
  createEffect(
    on([visible, input.sessionID], ([now, sessionID], before) => {
      if (before && before[1] !== sessionID) escape.shown(false)
      escape.shown(now)
    }),
  )
  createEffect(on([input.sessionID, input.idle], refresh))
  onCleanup(() => {
    reads++
    escape.shown(false)
  })

  return { calls, visible, stopping: createMemo(() => stopping() || pending()), refresh, stop, press: escape.press, heard: escape.heard, quiet: escape.quiet }
}
