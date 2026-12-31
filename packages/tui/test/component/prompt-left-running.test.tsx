import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { ALONE_MS, createLoneEscape, escapesIn, leftRunningText, notEnded } from "../../src/component/prompt/left-running"
import { directory, json } from "../fixture/tui-sdk"
import { wait, withPrompt, type PromptRig } from "../fixture/prompt-app"

setDefaultTimeout(30_000)

describe("an Escape while the line stands", () => {
  function clocked() {
    let now = 0
    let timer: { at: number; run: () => void } | undefined
    const seen = { stops: 0, pending: false }
    const escape = createLoneEscape({
      run: () => void seen.stops++,
      pending: (pending) => void (seen.pending = pending),
      timers: {
        now: () => now,
        after: (ms, run) => {
          const mine = { at: now + ms, run }
          timer = mine
          return () => {
            if (timer === mine) timer = undefined
          }
        },
      },
    })
    const pass = (ms: number) => {
      now += ms
      if (!timer || timer.at > now) return
      const { run } = timer
      timer = undefined
      run()
    }
    // `taken`: a dialog or a list takes the key, so the prompt never gets it.
    const press = (taken = false) => {
      escape.heard(false)
      if (!taken) escape.press()
    }
    return { escape, seen, pass, press }
  }

  test("stops the calls when it comes alone", () => {
    const { escape, seen, pass, press } = clocked()
    escape.shown(true)
    pass(ALONE_MS)
    press()
    expect(seen).toEqual({ stops: 0, pending: true })
    pass(ALONE_MS)
    expect(seen).toEqual({ stops: 1, pending: false })
  })

  test("a burst that stops the turn stops nothing else", () => {
    const { escape, seen, pass, press } = clocked()
    for (const count of [1, 2, 3, 4]) {
      // The second one ended the turn, and the line came up.
      if (count === 3) escape.shown(true)
      press()
      pass(200)
    }
    pass(10 * ALONE_MS)
    expect(seen).toEqual({ stops: 0, pending: false })
  })

  test("a late pair, as Vibeterm presses it, stops nothing", () => {
    const { escape, seen, pass, press } = clocked()
    escape.shown(true)
    pass(5_000)
    press()
    pass(300)
    press()
    pass(10 * ALONE_MS)
    expect(seen).toEqual({ stops: 0, pending: false })
  })

  test("one right after another that a dialog took stops nothing", () => {
    const { escape, seen, pass, press } = clocked()
    escape.shown(true)
    pass(5_000)
    press(true)
    pass(300)
    press()
    pass(10 * ALONE_MS)
    expect(seen).toEqual({ stops: 0, pending: false })
  })

  test("one that an open list takes, or that comes as the line goes away, stops nothing", () => {
    const { escape, seen, pass, press } = clocked()
    escape.shown(true)
    pass(5_000)
    press(true)
    pass(5_000)
    press()
    escape.shown(false)
    pass(5_000)
    expect(seen).toEqual({ stops: 0, pending: false })
  })
})

test("several Escapes in one read are told from one", () => {
  expect(escapesIn({ name: "escape", raw: "\x1b" })).toBe("one")
  expect(escapesIn({ name: "escape", raw: "\x1b\x1b", meta: true })).toBe("several")
  expect(escapesIn({ name: "", raw: "\x1b\x1b\x1b" })).toBe("several")
  expect(escapesIn({ name: "a", raw: "a" })).toBeUndefined()
})

test("the line counts commands and other calls, and names them", () => {
  expect(leftRunningText([{ tool: "bash", command: "bun test" }])).toBe("1 command still runs in the background: bun test")
  expect(
    leftRunningText([
      { tool: "bash", command: "bun test" },
      { tool: "webfetch", command: "https://example.com" },
    ]),
  ).toBe("2 calls still run in the background: bun test, webfetch https://example.com")
})

test("a stop says which commands go on, and which calls it could only tell to stop", () => {
  expect(
    notEnded([
      { tool: "bash", command: "bun test", ended: true },
      { tool: "bash", command: "sleep forever", ended: false },
      { tool: "webfetch", command: "https://example.com", ended: false },
      { tool: "", command: "", ended: false, unknown: true },
    ]),
  ).toEqual({ commands: "sleep forever", told: "webfetch https://example.com" })
})

const sessionID = "ses_prompt_app"
const line = "1 command still runs in the background: bun test"

function afterStop(body: (rig: PromptRig, end: () => void) => Promise<void>) {
  let running = [
    { id: "bash_moved", tool: "bash", command: "bun test", leftByStop: true },
    { id: "bash_purpose", tool: "bash", command: "npm run dev", leftByStop: false },
  ]
  return withPrompt((rig) => body(rig, () => void (running = running.filter((call) => !call.leftByStop))), {
    width: 160,
    fetch: async (url, request) => {
      if (url.pathname === "/session/status") return json({ [sessionID]: { type: "idle" } })
      if (url.pathname === `/experimental/session/${sessionID}/background/running`) return json(running)
      if (url.pathname !== `/experimental/session/${sessionID}/background/stop`) return
      // It names the calls the line showed, so that one that comes late cannot end those of the next turn.
      expect(await request.json()).toEqual({ calls: ["bash_moved"] })
      const stopped = running.filter((call) => call.leftByStop)
      running = running.filter((call) => !call.leftByStop)
      return json(stopped.map((call) => ({ ...call, ended: true })))
    },
  })
}
const stops = (rig: PromptRig) => rig.paths.filter((path) => path.endsWith("/background/stop")).length
const shows = async (rig: PromptRig, text: string, expected = true) => {
  await wait(() => {
    void rig.settle()
    return rig.frame().includes(text) === expected
  })
}

test("a click on the hint stops what the turn left running, and one on the text does not", async () => {
  await afterStop(async (rig) => {
    await shows(rig, line)
    expect(rig.frame()).not.toContain("npm run dev")
    const click = (text: string) => {
      const rows = rig.frame().split("\n")
      const row = rows.findIndex((item) => item.includes(line))
      return rig.click(rows[row].indexOf(text) + 1, row)
    }
    await click("still runs")
    expect(stops(rig)).toBe(0)
    await click("once more stops it")
    await shows(rig, line, false)
    expect(stops(rig)).toBe(1)
  })
})

test("the line goes away when the call ends by itself", async () => {
  await afterStop(async (rig, end) => {
    await shows(rig, line)
    end()
    rig.emit({
      directory,
      payload: {
        id: "evt_exited",
        type: "shell.background.exited",
        properties: {
          sessionID,
          id: "bash_moved",
          command: "bun test",
          status: "completed",
          durationMs: 1,
          outputPath: "",
          output: "",
        },
      },
    })
    await shows(rig, line, false)
    expect(stops(rig)).toBe(0)
  })
})

test("Escapes read in one go stop nothing, and one alone stops the call", async () => {
  await afterStop(async (rig) => {
    await shows(rig, line)
    // What counts is how long the line has been up and how long no Escape came.
    const moment = () => Bun.sleep(ALONE_MS + 200)
    await moment()
    for (const burst of ["\x1b\x1b", "\x1b\x1b\x1b"]) {
      await rig.press(burst)
      await moment()
      expect(stops(rig)).toBe(0)
      expect(await rig.settle()).toContain(line)
    }
    await rig.press("\x1b")
    await shows(rig, line, false)
    expect(stops(rig)).toBe(1)
  })
})
