import { expect, setDefaultTimeout, spyOn, test } from "bun:test"
import { InstantPrompt } from "../../src/instant"
import { TuiLayout } from "../../src/layout"
import { typed, whileRunning } from "../fixture/prompt-submission"

// The first test in the file also pays for starting the whole app.
setDefaultTimeout(60_000)

type Rig = Parameters<Parameters<typeof whileRunning>[1]>[0]

async function reaches(rig: Rig, done: () => boolean | Promise<boolean>) {
  const deadline = performance.now() + 20_000
  while (!(await done())) {
    if (performance.now() > deadline) throw new Error(`never happened:\n${await rig.show()}`)
    await rig.advance(0)
  }
}
const shows = (rig: Rig, text: string) => reaches(rig, async () => (await rig.show()).includes(text))

/** Runs the TUI and leaves its prompt empty: closed with text in it, it hands that text to the next test's. */
function running(...[options, body]: Parameters<typeof whileRunning>) {
  return whileRunning(options, async (rig) => {
    try {
      await body(rig)
    } finally {
      rig.input.pressKey("u", { ctrl: true })
      rig.input.pressKey("k", { ctrl: true })
      await rig.advance(0)
    }
  })
}

/** Vibeterm's handover: writes the text whole, which opens the popup unless `popup` is false, then asks for it to be sent. */
async function handOver(rig: Rig, text: string, popup = true) {
  const empty = rig.api.prompt.snapshot()
  expect(rig.api.prompt.replace({ ...empty, correlationId: "write", text }).status).toBe("accepted")
  await reaches(rig, () => rig.api.prompt.snapshot().reason === (popup ? "syncing" : "ready"))
  expect(rig.api.prompt.submit({ ...rig.api.prompt.snapshot(), correlationId: "submit", typed: true }).status).toBe("submitted")
}

test("text ending in an @ word is sent as it is, with nothing picked from the popup", async () => {
  await running({}, async (rig) => {
    await handOver(rig, "see @foo")
    expect(typed((await rig.post()).sent)?.text).toBe("see @foo")
    expect(rig.prompts).toHaveLength(1)
    await reaches(rig, () => rig.api.prompt.read().input === "")
  })
})

test("a command of the TUI runs instead of going to the model", async () => {
  await running({}, async (rig) => {
    await handOver(rig, "/models")
    await shows(rig, "Select model")
    expect(rig.api.prompt.read().input).toBe("")
    expect(rig.prompts).toHaveLength(0)
  })
})

test("a command of the server runs instead of going to the model", async () => {
  const ran: string[] = []
  const commands = () => Response.json([{ name: "init", template: "", hints: [] }])
  await running({ commands, onCommand: (body) => ran.push(body) }, async (rig) => {
    await handOver(rig, "/init")
    await reaches(rig, () => ran.length > 0)
    expect(ran.map((body) => JSON.parse(body).command)).toEqual(["init"])
    expect(rig.prompts).toHaveLength(0)
  })
})

test("a command is asked about again when the server failed to list its commands", async () => {
  const ran: string[] = []
  const answers = [Response.json({ message: "no commands" }, { status: 500 })]
  const commands = () => answers.shift() ?? Response.json([{ name: "init", template: "", hints: [] }])
  await running({ commands, onCommand: (body) => ran.push(body) }, async (rig) => {
    await handOver(rig, "/init")
    await reaches(rig, () => ran.length > 0)
    expect(ran.map((body) => JSON.parse(body).command)).toEqual(["init"])
    expect(rig.prompts).toHaveLength(0)
  })
})

test.each([true, false])("slash text waits for a slow command list and reads as busy meanwhile, the list arriving in time: %p", async (arrives) => {
  const list = Promise.withResolvers<Response>()
  await running({ commands: () => list.promise }, async (rig) => {
    await handOver(rig, "/tmp/foo is full", false)
    await shows(rig, TuiLayout.StartupNotice.queued)
    await rig.advance(14_000)
    // Vibeterm waits for as long as this says busy, and takes the end of it with the text still there as not sent.
    expect(rig.api.prompt.snapshot()).toMatchObject({ reason: "ready", busy: true })
    expect(rig.prompts).toHaveLength(0)
    if (arrives) {
      list.resolve(Response.json([]))
      expect(typed((await rig.post()).sent)?.text).toBe("/tmp/foo is full")
      return
    }
    await rig.advance(1_000)
    await shows(rig, TuiLayout.StartupNotice.commands)
    expect(rig.api.prompt.snapshot()).toMatchObject({ reason: "ready", busy: false })
    expect(rig.api.prompt.read().input).toBe("/tmp/foo is full")
    list.resolve(Response.json([]))
    await rig.advance(0)
    expect(rig.prompts).toHaveLength(0)
  })
})

test("a command nothing has stays in the prompt with a message", async () => {
  await running({}, async (rig) => {
    await handOver(rig, "/unknown")
    await shows(rig, TuiLayout.StartupNotice.unknown)
    expect(rig.api.prompt.read().input).toBe("/unknown")
    expect(rig.prompts).toHaveLength(0)
  })
})

const mode = () => Response.json([{ name: "mode", template: "", hints: [] }])

// The server's commands arrive after Enter was pressed in the popup, whose best match is then a command of the TUI.
test.each([
  { why: "still the best match", text: "/mod", arrive: ["init"], dialog: true, input: "" },
  { why: "only a loose match, with the name typed in full there now", text: "/mode", arrive: ["mode"], dialog: false, input: "/mode " },
  { why: "no longer the best match", text: "/mod", arrive: ["modx"], dialog: false, input: "/mod", notice: TuiLayout.StartupNotice.unknown },
])("Enter in the popup waits for the server's commands; /models is $why", async ({ text, arrive, dialog, input, notice }) => {
  const ran: string[] = []
  const list = Promise.withResolvers<Response>()
  await running({ commands: () => list.promise, onCommand: (body) => ran.push(body) }, async (rig) => {
    await rig.input.typeText(text)
    await shows(rig, "/models")
    rig.input.pressEnter()
    await shows(rig, TuiLayout.StartupNotice.queued)
    // An impatient second Enter changes nothing.
    rig.input.pressEnter()
    await rig.advance(1_000)
    expect(await rig.show()).not.toContain("Select model")
    expect(rig.api.prompt.read().input).toBe(text)
    list.resolve(Response.json(arrive.map((name) => ({ name, template: "", hints: [] }))))
    if (dialog) await shows(rig, "Select model")
    if (notice) await shows(rig, notice)
    await reaches(rig, () => rig.api.prompt.read().input === input)
    if (!dialog) expect(await rig.show()).not.toContain("Select model")
    expect(ran).toHaveLength(0)
    expect(rig.prompts).toHaveLength(0)
  })
})

test("a name typed in the popup is not sent to the model when the server's commands never come", async () => {
  await running({ commands: () => new Promise<Response>(() => {}) }, async (rig) => {
    await rig.input.typeText("/mode")
    await shows(rig, "/models")
    rig.input.pressEnter()
    await shows(rig, TuiLayout.StartupNotice.queued)
    await rig.advance(15_000)
    await shows(rig, TuiLayout.StartupNotice.commands)
    rig.input.pressEnter()
    await shows(rig, TuiLayout.StartupNotice.queued)
    expect(rig.api.prompt.read().input).toBe("/mode")
    expect(rig.prompts).toHaveLength(0)
  })
})

test("a command of the TUI typed in full runs without waiting for the server's", async () => {
  await running({ commands: () => new Promise<Response>(() => {}) }, async (rig) => {
    await rig.input.typeText("/models")
    await reaches(rig, () => rig.api.prompt.read().input === "/models")
    rig.input.pressEnter()
    await shows(rig, "Select model")
    expect(rig.api.prompt.read().input).toBe("")
  })
})

test("Enter right behind a name typed in full takes that command, not what the popup still shows", async () => {
  // `/aaa` is the first in the popup, which shows only ten: once it is there, so is `/mode`.
  const commands = () => Response.json(["aaa", "mode"].map((name) => ({ name, template: "", hints: [] })))
  await running({ commands }, async (rig) => {
    await rig.input.typeText("/")
    await shows(rig, "/aaa")
    await rig.input.typeText("mode")
    rig.input.pressEnter()
    await reaches(rig, () => rig.api.prompt.read().input === "/mode ")
    expect(await rig.show()).not.toContain("Select model")
  })
})

test("an entry moved to by hand is taken, also when the typed name is a command", async () => {
  await running({ commands: mode }, async (rig) => {
    await rig.input.typeText("/mode")
    await shows(rig, "/models")
    await reaches(rig, async () => /\/mode\s/.test(await rig.show()))
    rig.input.pressArrow("down")
    rig.input.pressEnter()
    await shows(rig, "Select model")
  })
})

test("an Enter pressed before any agent or model was shown asks to check them, and the next one sends", async () => {
  const claims = [{ screen: true, text: "first start", caret: 11, placeholder: 0, queued: {}, revision: 1, homeBottomRows: 3 }]
  const claim = spyOn(InstantPrompt, "claim").mockImplementation((target) => (target ? claims.shift() : undefined))
  try {
    await running({ home: true }, async (rig) => {
      await shows(rig, TuiLayout.StartupNotice.unseen)
      expect(rig.prompts).toHaveLength(0)
      rig.input.pressEnter()
      expect(typed((await rig.post()).sent)?.text).toBe("first start")
    })
  } finally {
    claim.mockRestore()
  }
})
