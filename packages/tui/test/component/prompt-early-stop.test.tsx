import { expect, setDefaultTimeout, test } from "bun:test"
import type { SessionPause, SessionStatus } from "@opencode-ai/sdk/v2"
import { createRoot } from "solid-js"
import { createPressWindow } from "../../src/component/prompt/early-stop"
import { createOpenRequests } from "../../src/component/prompt/open-requests"
import { directory, json } from "../fixture/tui-sdk"
import { wait, withPrompt, type PromptRig } from "../fixture/prompt-app"

setDefaultTimeout(30_000)

const sessionID = "ses_prompt_app"
const paused: SessionPause = { at: 1, mode: "soft", state: "paused", source: { kind: "tui" } }
type Kind = "unpause" | "shell" | "summarize"
type Abort = { requests: string[]; onlyRequests: string | null; keepsPausedTurn: string | null }

/*
 * 2026-12-30: two Escapes 0.1 s after /unpause were lost, three times out of three, and the turn ran on. The prompt
 * still showed an idle session then, and an Escape did nothing in one.
 */
function idleSession(
  body: (rig: PromptRig, engine: Engine) => Promise<void>,
  options: { paused?: boolean; abort?: () => Response } = {},
) {
  const answers = {
    unpause: Promise.withResolvers<Response>(),
    shell: Promise.withResolvers<Response>(),
    summarize: Promise.withResolvers<Response>(),
  }
  const held: { paused?: SessionPause } = options.paused === false ? {} : { paused }
  const names: Record<Kind, string[]> = { unpause: [], shell: [], summarize: [] }
  const aborts: Abort[] = []
  return withPrompt(
    (rig) =>
      body(rig, {
        names,
        aborts,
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
      }),
    {
      width: 160,
      fetch: async (url, request) => {
        if (url.pathname === "/session/status") return json({ [sessionID]: { type: "idle", ...held } })
        for (const kind of ["unpause", "shell", "summarize"] as const)
          if (url.pathname === `/session/${sessionID}/${kind}`) {
            names[kind].push(request.headers.get("x-opencode-request-id") ?? "unnamed")
            return answers[kind].promise.then((response) => response.clone())
          }
        if (url.pathname !== `/session/${sessionID}/abort`) return
        aborts.push({
          requests: url.searchParams.get("requests")?.split(",") ?? [],
          onlyRequests: url.searchParams.get("onlyRequests"),
          keepsPausedTurn: url.searchParams.get("keepsPausedTurn"),
        })
        return options.abort?.() ?? json(true)
      },
    },
  )
}

type Engine = {
  /** What the terminal called the requests it has sent. */
  readonly names: Readonly<Record<Kind, string[]>>
  readonly aborts: readonly Abort[]
  answer(kind: Kind, response: Response): Promise<void>
  status(type: "busy" | "idle", stillPaused?: boolean): Promise<void>
}
const unpaused = (changed: boolean) => json({ sessionID, changed, deferred: 0, skipped: 0 })
const only = (...requests: string[]): Abort => ({ requests, onlyRequests: "true", keepsPausedTurn: "true" })

async function stopTwice(rig: PromptRig) {
  await rig.press("\x1b")
  await rig.press("\x1b")
}
async function unpause(rig: PromptRig, engine: Engine) {
  const sent = engine.names.unpause.length
  rig.api.keymap.dispatchCommand("session.unpause")
  await wait(() => engine.names.unpause.length > sent)
}
async function shell(rig: PromptRig, engine: Engine) {
  for (const key of ["!", "l", "s", "\r"]) await rig.press(key)
  await wait(() => engine.names.shell.length > 0)
}

test("two Escapes right after an unpause stop what it starts, once, and no later turn", async () => {
  await idleSession(async (rig, engine) => {
    await unpause(rig, engine)
    await stopTwice(rig)
    await wait(() => engine.aborts.length > 0)
    await engine.status("busy")
    await engine.answer("unpause", unpaused(true))
    await engine.status("idle")
    await engine.status("busy")
    expect(engine.aborts).toEqual([only(...engine.names.unpause)])
    expect(engine.names.unpause).not.toContain("unnamed")
  })
})

test("two Escapes between the answer to an unpause and the first sign of its turn stop it", async () => {
  await idleSession(async (rig, engine) => {
    await unpause(rig, engine)
    await engine.answer("unpause", unpaused(true))
    await stopTwice(rig)
    await wait(() => engine.aborts.length > 0)
    expect(engine.aborts).toEqual([only(...engine.names.unpause)])
  })
})

test.each([
  ["changed nothing", () => unpaused(false)],
  ["was refused", () => json({ name: "BadRequest", data: { message: "no" } }, { status: 400 })],
])("after an unpause that %s, Escapes stop nothing", async (_, answer) => {
  await idleSession(async (rig, engine) => {
    await unpause(rig, engine)
    await engine.answer("unpause", answer())
    await stopTwice(rig)
    expect(engine.aborts).toEqual([])
  })
})

test("one Stop names every request that is on its way", async () => {
  await idleSession(async (rig, engine) => {
    await unpause(rig, engine)
    await unpause(rig, engine)
    await stopTwice(rig)
    await wait(() => engine.aborts.length > 0)
    expect(new Set(engine.names.unpause).size).toBe(2)
    expect(engine.aborts).toEqual([only(...engine.names.unpause)])
  })
})

// The command can be over when the Stop arrives, and the paused turn behind it is not what the person stopped.
test("a Stop of a running session is for all that runs, and names what is still on its way", async () => {
  await idleSession(async (rig, engine) => {
    await shell(rig, engine)
    await engine.status("busy", true)
    await stopTwice(rig)
    await wait(() => engine.aborts.length === 1)
    await engine.answer("shell", json({}))
    await engine.status("idle", true)

    await engine.status("busy")
    await stopTwice(rig)
    await wait(() => engine.aborts.length === 2)
    expect(engine.aborts).toEqual([
      { requests: engine.names.shell, onlyRequests: null, keepsPausedTurn: "true" },
      { requests: [], onlyRequests: null, keepsPausedTurn: "true" },
    ])
  })
})

test("a Stop shows at once, and until its turn has ended", async () => {
  await idleSession(async (rig, engine) => {
    await unpause(rig, engine)
    await stopTwice(rig)
    expect(await rig.settle()).toContain("aborting")
    await engine.answer("unpause", unpaused(true))
    expect(await rig.settle()).toContain("aborting")
    await engine.status("busy")
    expect(rig.frame()).toContain("aborting")
    await engine.status("idle")
    expect(rig.frame()).not.toContain("aborting")
  })
})

test("a Stop for a request that ends without a turn no longer shows", async () => {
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
    await wait(() => engine.aborts.length > 0)
    const frame = await rig.settle()
    expect(frame).toContain("Failed to abort session")
    expect(frame).not.toContain("aborting")
  }, { abort: () => json({ name: "UnknownError", data: { message: "no" } }, { status: 500 }) })
})

test("the Escapes that stopped a turn do not take back the first one of the next turn", async () => {
  await idleSession(async (rig, engine) => {
    await engine.status("busy")
    await stopTwice(rig)
    await wait(() => engine.aborts.length === 1)
    await engine.status("idle")
    await engine.status("busy")
    // The time is what is tested: the first pair's 5 seconds end between these two presses, this one's do not.
    await Bun.sleep(3_000)
    await rig.press("\x1b")
    await Bun.sleep(3_000)
    expect(await rig.settle()).toContain("again to interrupt")
    await rig.press("\x1b")
    await wait(() => engine.aborts.length === 2)
  })
})

test("one Escape before the turn and one in it stop it", async () => {
  await idleSession(async (rig, engine) => {
    await unpause(rig, engine)
    await rig.press("\x1b")
    await engine.status("busy")
    expect(engine.aborts).toEqual([])
    expect(rig.frame()).toContain("again to interrupt")
    await rig.press("\x1b")
    await wait(() => engine.aborts.length > 0)
  })
})

for (const held of [true, false])
  test(`two Escapes right after a ! command in ${held ? "a paused" : "an idle"} session stop that command`, async () => {
    await idleSession(async (rig, engine) => {
      await shell(rig, engine)
      await stopTwice(rig)
      await wait(() => engine.aborts.length > 0)
      expect(engine.aborts).toEqual([only(...engine.names.shell)])
      await engine.answer("shell", json({}))
      expect(rig.frame()).not.toContain("aborting")
    }, { paused: held })
  })

test.each([true, false])("two Escapes right after /compact stop that compaction (paused=%p)", async (held) => {
  await idleSession(async (rig, engine) => {
    rig.api.keymap.dispatchCommand("session.compact")
    await wait(() => engine.names.summarize.length > 0)
    await stopTwice(rig)
    await wait(() => engine.aborts.length > 0)
    expect(engine.aborts).toEqual([only(...engine.names.summarize)])
    expect(engine.names.summarize).not.toContain("unnamed")
    await engine.answer("summarize", json(true))
    expect(rig.frame()).not.toContain("aborting")
  }, { paused: held })
})

test("Escapes after the command ended, before its answer is here, are for that command alone", async () => {
  await idleSession(async (rig, engine) => {
    await shell(rig, engine)
    await engine.status("busy")
    await engine.status("idle")
    await stopTwice(rig)
    await wait(() => engine.aborts.length > 0)
    expect(engine.aborts).toEqual([only(...engine.names.shell)])
  }, { paused: false })
})

test("Escapes while nothing was asked to start stop nothing", async () => {
  await idleSession(async (rig, engine) => {
    await stopTwice(rig)
    expect(engine.aborts).toEqual([])
  })
})

test("an answered unpause is open until its turn shows, or for a while", async () => {
  let expire: (() => void) | undefined
  await createRoot(async (dispose) => {
    const requests = createOpenRequests({ after: (_, run) => ((expire = run), () => {}) })
    await requests.send(sessionID, () => Promise.resolve(true), (turn) => turn)
    expect(requests.of(sessionID)).toHaveLength(1)
    expect(requests.of("ses_other")).toEqual([])
    requests.shown(sessionID)
    expect(requests.of(sessionID)).toEqual([])

    await requests.send(sessionID, () => Promise.resolve(true), (turn) => turn)
    expect(requests.of(sessionID)).toHaveLength(1)
    expire?.()
    expect(requests.of(sessionID)).toEqual([])

    const answer = Promise.withResolvers<boolean>()
    void requests.send(sessionID, () => answer.promise, (turn) => turn)
    requests.shown(sessionID)
    expect(requests.of(sessionID)).toHaveLength(1)
    answer.resolve(false)
    await answer.promise
    expect(requests.of(sessionID)).toEqual([])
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
