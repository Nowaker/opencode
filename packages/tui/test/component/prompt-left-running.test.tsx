import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { ALONE_MS, createLoneEscape, leftRunningText } from "../../src/component/prompt/left-running"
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
    return { escape, seen, pass }
  }

  test("stops the calls when it comes alone", () => {
    const { escape, seen, pass } = clocked()
    escape.shown(true)
    pass(ALONE_MS)
    escape.press(true)
    expect(seen).toEqual({ stops: 0, pending: true })
    pass(ALONE_MS)
    expect(seen).toEqual({ stops: 1, pending: false })
  })

  test("a burst that stops the turn stops nothing else", () => {
    const { escape, seen, pass } = clocked()
    for (const press of [1, 2, 3, 4]) {
      // The second one ended the turn, and the line came up.
      if (press === 3) escape.shown(true)
      escape.press(true)
      pass(200)
    }
    pass(10 * ALONE_MS)
    expect(seen).toEqual({ stops: 0, pending: false })
  })

  test("a late pair, as Vibeterm presses it, stops nothing", () => {
    const { escape, seen, pass } = clocked()
    escape.shown(true)
    pass(5_000)
    escape.press(true)
    pass(300)
    escape.press(true)
    pass(10 * ALONE_MS)
    expect(seen).toEqual({ stops: 0, pending: false })
  })

  test("one that an open list takes, or that comes as the line goes away, stops nothing", () => {
    const { escape, seen, pass } = clocked()
    escape.shown(true)
    pass(5_000)
    escape.press(false)
    pass(5_000)
    escape.press(true)
    escape.shown(false)
    pass(5_000)
    expect(seen).toEqual({ stops: 0, pending: false })
  })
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

const sessionID = "ses_prompt_app"
const line = "1 command still runs in the background: bun test"

function afterStop(body: (rig: PromptRig, end: () => void) => Promise<void>) {
  let running = [
    { id: "bash_moved", tool: "bash", command: "bun test", leftByStop: true },
    { id: "bash_purpose", tool: "bash", command: "npm run dev", leftByStop: false },
  ]
  return withPrompt((rig) => body(rig, () => void (running = running.filter((call) => !call.leftByStop))), {
    width: 160,
    fetch: async (url) => {
      if (url.pathname === "/session/status") return json({ [sessionID]: { type: "idle" } })
      if (url.pathname === `/experimental/session/${sessionID}/background`) return json(running)
      if (url.pathname !== `/experimental/session/${sessionID}/background/stop`) return
      const stopped = running.filter((call) => call.leftByStop)
      running = running.filter((call) => !call.leftByStop)
      return json(stopped)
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
