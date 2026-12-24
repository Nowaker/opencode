import { expect, setDefaultTimeout, test } from "bun:test"
import { directory, json } from "../fixture/tui-sdk"
import { wait, withPrompt, type PromptRig } from "../fixture/prompt-app"

setDefaultTimeout(30_000)

const sessionID = "ses_prompt_app"

// The status row is the last one with the text: a toast above can say the same.
const rowOf = (frame: string, text: string) => frame.split("\n").findLastIndex((line) => line.includes(text))
const clickOn = (rig: PromptRig, text: string) => {
  const row = rowOf(rig.frame(), text)
  if (row < 0) throw new Error(`"${text}" is not on screen:\n${rig.frame()}`)
  return rig.click(rig.frame().split("\n")[row].indexOf(text) + 1, row)
}
const flat = (frame: string) => frame.replace(/[\s┃]+/g, " ")

// 100 characters: the line used to cut a retry error at 80 and open only the ones above 120.
const retryError = "The provider answered 529 overloaded_error while it was streaming; the request is going to be resent".padEnd(100, ".")

const retryEnds: Parameters<PromptRig["emit"]>[0] = {
  directory,
  payload: { id: "evt_busy", type: "session.status", properties: { sessionID, status: { type: "busy" } } },
}

function whileRetrying(body: (rig: PromptRig) => Promise<void>, width: number, message = retryError, copied: string[] = []) {
  return withPrompt(body, {
    width,
    kv: { animations_enabled: false },
    clipboard: { write: async (text) => void copied.push(text) },
    fetch: async (url) =>
      url.pathname === "/session/status"
        ? json({ [sessionID]: { type: "retry", attempt: 3, message, next: Date.now() + 3_600_000 } })
        : undefined,
  })
}

test("a retry error of 100 characters is cut to the width there is, and opens and copies whole", async () => {
  expect(retryError).toHaveLength(100)
  const copied: string[] = []
  await whileRetrying(
    async (rig) => {
      const line = (await rig.settle()).split("\n")[rowOf(rig.frame(), "attempt #3")]
      expect(line).toMatch(/The provider answered .*… \[retrying .*attempt #3\] +esc interrupt/)
      await clickOn(rig, "The provider")
      const open = await rig.settle()
      expect(open).toContain("Retry error")
      expect(flat(open)).toContain(retryError)
      await rig.press("\r")
      expect(copied).toEqual([retryError])
    },
    120,
    retryError,
    copied,
  )
})

test("an open retry error stays whole when the retry succeeds", async () => {
  const copied: string[] = []
  await whileRetrying(
    async (rig) => {
      await rig.settle()
      await clickOn(rig, "The provider")
      expect(flat(await rig.settle())).toContain(retryError)
      rig.emit(retryEnds)
      await wait(() => {
        void rig.settle()
        return !rig.frame().includes("attempt #3")
      })
      expect(flat(await rig.settle())).toContain(retryError)
      await rig.press("\r")
      expect(copied).toEqual([retryError])
    },
    120,
    retryError,
    copied,
  )
})

test("a retry error gives way to the countdown and the interrupt hint at every width", async () => {
  await whileRetrying(async (rig) => {
    await wait(() => {
      void rig.settle()
      return rig.frame().includes("[retrying in ")
    })
    for (const width of [160, 120, 100, 80, 70, 120]) {
      rig.renderer.resize(width, 24)
      const frame = await rig.settle()
      expect(`${width}: ${frame.split("\n")[rowOf(frame, "retrying")]}`).toMatch(
        /^\d+: .*… \[retrying in \w+ \w+ attempt #3\] +esc interrupt/,
      )
    }
  }, 120)
})

test("a retry error that fits is shown whole and opens nothing", async () => {
  await whileRetrying(async (rig) => {
    expect(await rig.settle()).toContain(`${retryError} [retrying`)
    await clickOn(rig, "The provider")
    expect(await rig.settle()).not.toContain("Retry error")
    // The click must leave nothing behind that still reads the error once it is gone.
    rig.emit(retryEnds)
    await wait(() => {
      void rig.settle()
      return !rig.frame().includes("attempt #3")
    })
  }, 200)
})

test("the short stand-in for a Gemini quota error opens the provider's own words", async () => {
  const quota = "You exceeded your current quota for gemini-pro"
  await whileRetrying(
    async (rig) => {
      expect(await rig.settle()).toContain("gemini is way too hot right now… [retrying")
      await clickOn(rig, "gemini is way")
      expect(await rig.settle()).toContain(quota)
    },
    200,
    quota,
  )
})

// Sends a prompt that the server answers with `answer`, and never finds stored.
function afterSending(
  answer: () => Response,
  options: { width: number; sent: () => void },
  body: (rig: PromptRig) => Promise<void>,
) {
  return withPrompt(
    async (rig) => {
      await rig.press("hello")
      await rig.press("\r")
      await body(rig)
    },
    {
      width: options.width,
      fetch: async (url, request) => {
        if (url.pathname === "/session/status") return json({})
        if (url.pathname !== `/session/${sessionID}/message` || request.method !== "POST") return
        options.sent()
        return answer()
      },
    },
  )
}

test("an unconfirmed prompt is sent again by its Resend button, not by a click on the message", async () => {
  const sent = { count: 0 }
  await afterSending(
    () => new Response("bad gateway", { status: 502 }),
    { width: 100, sent: () => sent.count++ },
    async (rig) => {
      await wait(() => {
        void rig.settle()
        return rig.frame().includes(" Resend ")
      })
      const before = sent.count
      await clickOn(rig, "Prompt may not have been received")
      await rig.press("\x1b")
      await wait(() => rowOf(rig.frame(), " Resend ") > -1)
      await clickOn(rig, " Resend ")
      await wait(() => sent.count > before)
      expect(sent.count).toBe(before + 1)
    },
  )
})

test("a cut-off reason why a prompt was not sent opens whole", async () => {
  const message = `the database is locked by another process ${"and stays locked ".repeat(8).trim()}`
  await afterSending(
    () => json({ name: "UnknownError", data: { message } }, { status: 500 }),
    { width: 100, sent: () => {} },
    async (rig) => {
      await wait(() => {
        void rig.settle()
        return rig.frame().includes("Not sent (")
      })
      const frame = await rig.settle()
      expect(frame.split("\n")[rowOf(frame, "Not sent (")]).toMatch(/Not sent \(the database is locked.*… {2,}\S/)
      await clickOn(rig, "Not sent (")
      expect(flat(await rig.settle())).toContain(`Not sent (${message}) - `)
    },
  )
})
