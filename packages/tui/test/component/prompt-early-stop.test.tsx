import { expect, setDefaultTimeout, test } from "bun:test"
import type { SessionPause, SessionStatus } from "@opencode-ai/sdk/v2"
import { createRoot } from "solid-js"
import { createEarlyStop, createPressWindow } from "../../src/component/prompt/early-stop"
import { directory, json } from "../fixture/tui-sdk"
import { wait, withPrompt, type PromptRig } from "../fixture/prompt-app"

setDefaultTimeout(30_000)

const sessionID = "ses_prompt_app"
const paused: SessionPause = { at: 1, mode: "soft", state: "paused", source: { kind: "tui" } }

/*
 * 2026-12-30: two Escapes 0.1 s after /unpause were lost, three times out of three, and the turn ran on. The prompt
 * still showed an idle session then, and an Escape did nothing in one.
 */
function idleSession(
  body: (rig: PromptRig, engine: Engine) => Promise<void>,
  options: { paused?: boolean; abort?: (url: URL) => Response } = {},
) {
  const answers = { unpause: Promise.withResolvers<Response>(), shell: Promise.withResolvers<Response>() }
  const held: { paused?: SessionPause } = options.paused === false ? {} : { paused }
  return withPrompt(
    (rig) =>
      body(rig, {
        answer: async (kind, response) => {
          answers[kind].resolve(response)
          await rig.settle()
        },
        status: async (type, stillPaused) => {
          const shown = stillPaused ? held : {}
          const status: SessionStatus = type === "busy" ? { type: "busy", ...shown } : { type: "idle", ...shown }
          rig.emit({ directory, payload: { id: `evt_${type}`, type: "session.status", properties: { sessionID, status } } })
          await wait(() => rig.api.state.session.status(sessionID)?.type === type)
          await rig.settle()
        },
        asked: (path) => wait(() => count(rig, path) > 0),
      }),
    {
      width: 160,
      fetch: async (url) => {
        if (url.pathname === "/session/status") return json({ [sessionID]: { type: "idle", ...held } })
        if (url.pathname === `/session/${sessionID}/unpause`) return answers.unpause.promise.then((response) => response.clone())
        if (url.pathname === `/session/${sessionID}/shell`) return answers.shell.promise
        if (url.pathname === `/session/${sessionID}/abort`) return options.abort?.(url) ?? json(true)
      },
    },
  )
}

type Engine = {
  answer(kind: "unpause" | "shell", response: Response): Promise<void>
  status(type: "busy" | "idle", stillPaused?: boolean): Promise<void>
  asked(path: "/unpause" | "/shell"): Promise<void>
}
const count = (rig: PromptRig, path: string) => rig.paths.filter((item) => item === `/session/${sessionID}${path}`).length
const aborts = (rig: PromptRig) => count(rig, "/abort")
const unpaused = (changed: boolean) => json({ sessionID, changed, deferred: 0, skipped: 0 })

async function stopTwice(rig: PromptRig) {
  await rig.press("\x1b")
  await rig.press("\x1b")
}
async function unpause(rig: PromptRig, engine: Engine) {
  rig.api.keymap.dispatchCommand("session.unpause")
  await engine.asked("/unpause")
}
async function shell(rig: PromptRig, engine: Engine) {
  for (const key of ["!", "l", "s", "\r"]) await rig.press(key)
  await engine.asked("/shell")
}
/** A turn that starts later runs to its end. */
async function nextTurnRuns(rig: PromptRig, engine: Engine, sent: number) {
  await engine.status("idle")
  await engine.status("busy")
  expect(aborts(rig)).toBe(sent)
}

test("two Escapes right after an unpause stop the turn it starts, once", async () => {
  await idleSession(async (rig, engine) => {
    await unpause(rig, engine)
    await stopTwice(rig)
    // Sent now, it could reach the engine before the unpause does.
    expect(aborts(rig)).toBe(0)
    await engine.status("busy")
    await wait(() => aborts(rig) > 0)
    await engine.answer("unpause", unpaused(true))
    await nextTurnRuns(rig, engine, 1)
  })
})

test("the Stop goes out when the unpause is answered before the session shows as running", async () => {
  await idleSession(async (rig, engine) => {
    await unpause(rig, engine)
    await stopTwice(rig)
    await engine.answer("unpause", unpaused(true))
    await wait(() => aborts(rig) > 0)
    await engine.status("busy")
    await nextTurnRuns(rig, engine, 1)
  })
})

test("two Escapes between the answer to an unpause and the first sign of its turn stop it, once", async () => {
  await idleSession(async (rig, engine) => {
    await unpause(rig, engine)
    await engine.answer("unpause", unpaused(true))
    await stopTwice(rig)
    // The engine has the unpause, so nothing can be overtaken.
    await wait(() => aborts(rig) > 0)
    await engine.status("busy")
    await nextTurnRuns(rig, engine, 1)
  })
})

test.each([
  ["changed nothing", () => unpaused(false)],
  ["was refused", () => json({ name: "BadRequest", data: { message: "no" } }, { status: 400 })],
])("a Stop for an unpause that %s stops no later turn", async (_, answer) => {
  await idleSession(async (rig, engine) => {
    await unpause(rig, engine)
    await stopTwice(rig)
    await engine.answer("unpause", answer())
    await nextTurnRuns(rig, engine, 0)
  })
})

// The command can be over when the Stop arrives, and the paused turn behind it is not what the person stopped.
test("a Stop of what runs in a paused session keeps the paused turn, and one of its unpaused turn does not", async () => {
  const kept: (string | null)[] = []
  await idleSession(async (rig, engine) => {
    await shell(rig, engine)
    await stopTwice(rig)
    expect(aborts(rig)).toBe(0)
    await engine.status("busy", true)
    await wait(() => aborts(rig) === 1)
    await engine.answer("shell", json({}))
    await engine.status("idle", true)

    await engine.status("busy")
    await stopTwice(rig)
    await wait(() => aborts(rig) === 2)
    expect(kept).toEqual(["true", null])
  }, {
    abort: (url) => {
      kept.push(url.searchParams.get("keepsPausedTurn"))
      return json(true)
    },
  })
})

test("a Stop for a ! command in a paused session that ended before it showed goes nowhere", async () => {
  await idleSession(async (rig, engine) => {
    await shell(rig, engine)
    await stopTwice(rig)
    await engine.answer("shell", json({}))
    await nextTurnRuns(rig, engine, 0)
  })
})

test("one Stop goes out for two requests that are on their way", async () => {
  await idleSession(async (rig, engine) => {
    await unpause(rig, engine)
    rig.api.keymap.dispatchCommand("session.unpause")
    await wait(() => count(rig, "/unpause") === 2)
    await stopTwice(rig)
    await engine.answer("unpause", unpaused(true))
    await wait(() => aborts(rig) > 0)
    await engine.status("busy")
    await nextTurnRuns(rig, engine, 1)
  })
})

test("a kept Stop shows at once, and until its turn has ended", async () => {
  await idleSession(async (rig, engine) => {
    await unpause(rig, engine)
    await stopTwice(rig)
    expect(await rig.settle()).toContain("aborting")
    await engine.answer("unpause", unpaused(true))
    await wait(() => aborts(rig) > 0)
    expect(await rig.settle()).toContain("aborting")
    await engine.status("busy")
    expect(rig.frame()).toContain("aborting")
    await engine.status("idle")
    expect(rig.frame()).not.toContain("aborting")
  })
})

test("a kept Stop that is dropped no longer shows", async () => {
  await idleSession(async (rig, engine) => {
    await unpause(rig, engine)
    await stopTwice(rig)
    expect(await rig.settle()).toContain("aborting")
    await engine.answer("unpause", unpaused(false))
    expect(await rig.settle()).not.toContain("aborting")
  })
})

test("a Stop that fails before its turn shows says so", async () => {
  await idleSession(async (rig, engine) => {
    await unpause(rig, engine)
    await stopTwice(rig)
    await engine.answer("unpause", unpaused(true))
    await wait(() => aborts(rig) > 0)
    const frame = await rig.settle()
    expect(frame).toContain("Failed to abort session")
    expect(frame).not.toContain("aborting")
  }, { abort: () => json({ name: "UnknownError", data: { message: "no" } }, { status: 500 }) })
})

test("the Escapes that stopped a turn do not take back the first one of the next turn", async () => {
  await idleSession(async (rig, engine) => {
    await engine.status("busy")
    await stopTwice(rig)
    await wait(() => aborts(rig) === 1)
    await engine.status("idle")
    await engine.status("busy")
    // The time is what is tested: the first pair's 5 seconds end between these two presses, this one's do not.
    await Bun.sleep(3_000)
    await rig.press("\x1b")
    await Bun.sleep(3_000)
    expect(await rig.settle()).toContain("again to interrupt")
    await rig.press("\x1b")
    await wait(() => aborts(rig) === 2)
  })
})

test("one Escape before the turn and one in it stop it", async () => {
  await idleSession(async (rig, engine) => {
    await unpause(rig, engine)
    await rig.press("\x1b")
    await engine.status("busy")
    expect(aborts(rig)).toBe(0)
    expect(rig.frame()).toContain("again to interrupt")
    await rig.press("\x1b")
    await wait(() => aborts(rig) > 0)
  })
})

test("two Escapes right after a ! command stop it, once", async () => {
  await idleSession(async (rig, engine) => {
    await shell(rig, engine)
    await stopTwice(rig)
    expect(aborts(rig)).toBe(0)
    await engine.status("busy")
    await wait(() => aborts(rig) > 0)
    await engine.answer("shell", json({}))
    await nextTurnRuns(rig, engine, 1)
  }, { paused: false })
})

test("a Stop for a ! command that ended before it showed stops no later turn", async () => {
  await idleSession(async (rig, engine) => {
    await shell(rig, engine)
    await stopTwice(rig)
    await engine.answer("shell", json({}))
    await nextTurnRuns(rig, engine, 0)
  }, { paused: false })
})

test("Escapes after the command ended, before its answer is here, stop no later turn", async () => {
  await idleSession(async (rig, engine) => {
    await shell(rig, engine)
    await engine.status("busy")
    await engine.status("idle")
    await stopTwice(rig)
    await nextTurnRuns(rig, engine, 0)
    await engine.answer("shell", json({}))
  }, { paused: false })
})

test("Escapes while nothing was asked to start stop no later turn", async () => {
  await idleSession(async (rig, engine) => {
    await stopTwice(rig)
    await nextTurnRuns(rig, engine, 0)
  })
})

test("an answered unpause whose turn never shows is given up after a while", async () => {
  let expire: (() => void) | undefined
  await createRoot(async (dispose) => {
    const stops: string[] = []
    const early = createEarlyStop({
      sessionID: () => sessionID,
      idle: () => true,
      stop: (id) => void stops.push(id),
      dropped: () => {},
      timers: { now: () => 0, after: (_, run) => ((expire = run), () => {}) },
    })
    await early.sent(sessionID, Promise.resolve(true), (turn) => turn)
    expect(early.waiting()).toBe(true)
    expire?.()
    expect(early.waiting()).toBe(false)
    early.stop()
    expect(stops).toEqual([])
    await early.sent(sessionID, Promise.resolve(true), (turn) => turn)
    early.stop()
    // Later than the Stop, so a turn that runs by then is another one.
    expire?.()
    expect(stops).toEqual([sessionID])
    dispose()
  })
})

test("the 5 seconds for a second Escape start anew with each one, and end with the Stop", () => {
  let now = 0
  let due: { at: number; run: () => void }[] = []
  const seen = { resets: 0 }
  const presses = createPressWindow({
    ms: 5_000,
    reset: () => void seen.resets++,
    timers: {
      now: () => now,
      after: (ms, run) => {
        const timer = { at: now + ms, run }
        due.push(timer)
        return () => void (due = due.filter((item) => item !== timer))
      },
    },
  })
  const pass = (ms: number) => {
    now += ms
    const ready = due.filter((timer) => timer.at <= now)
    due = due.filter((timer) => timer.at > now)
    for (const timer of ready) timer.run()
  }
  // A turn is stopped with two, and the next one gets its first 4.9 s later. Before, the count was back at 0 at 5 s.
  presses.press()
  presses.press()
  presses.over()
  pass(4_900)
  presses.press()
  pass(200)
  expect(seen.resets).toBe(0)
  pass(4_800)
  expect(seen.resets).toBe(1)
})
