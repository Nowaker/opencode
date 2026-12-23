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

// A prompt closed with text in it hands that text to the next one mounted, which is the next test's.
async function empty(rig: Rig) {
  rig.input.pressKey("u", { ctrl: true })
  rig.input.pressKey("k", { ctrl: true })
  await rig.advance(0)
}

/** Vibeterm's handover: writes the text whole, which opens the popup, then asks for it to be sent. */
async function handOver(rig: Rig, text: string) {
  const empty = rig.api.prompt.snapshot()
  expect(rig.api.prompt.replace({ ...empty, correlationId: "write", text }).status).toBe("accepted")
  await reaches(rig, () => rig.api.prompt.snapshot().reason === "syncing")
  expect(rig.api.prompt.submit({ ...rig.api.prompt.snapshot(), correlationId: "submit" }).status).toBe("submitted")
}

test("text ending in an @ word is sent as it is, with nothing picked from the popup", async () => {
  await whileRunning({}, async (rig) => {
    await handOver(rig, "see @foo")
    expect(typed((await rig.post()).sent)?.text).toBe("see @foo")
    expect(rig.prompts).toHaveLength(1)
    await reaches(rig, () => rig.api.prompt.read().input === "")
  })
})

test("a command of the TUI runs instead of going to the model", async () => {
  await whileRunning({}, async (rig) => {
    await handOver(rig, "/models")
    await shows(rig, "Select model")
    expect(rig.api.prompt.read().input).toBe("")
    expect(rig.prompts).toHaveLength(0)
  })
})

test("a command of the server runs instead of going to the model", async () => {
  const ran: string[] = []
  const commands = () => Response.json([{ name: "init", template: "", hints: [] }])
  await whileRunning({ commands, onCommand: (body) => ran.push(body) }, async (rig) => {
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
  await whileRunning({ commands, onCommand: (body) => ran.push(body) }, async (rig) => {
    await handOver(rig, "/init")
    await reaches(rig, () => ran.length > 0)
    expect(ran.map((body) => JSON.parse(body).command)).toEqual(["init"])
    expect(rig.prompts).toHaveLength(0)
  })
})

test.each([true, false])("slash text waits for a slow command list and reads as busy meanwhile, the list arriving in time: %p", async (arrives) => {
  const list = Promise.withResolvers<Response>()
  await whileRunning({ commands: () => list.promise }, async (rig) => {
    await handOver(rig, "/tmp/foo is full")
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
    await empty(rig)
  })
})

test("a command nothing has stays in the prompt with a message", async () => {
  await whileRunning({}, async (rig) => {
    await handOver(rig, "/unknown")
    await shows(rig, TuiLayout.StartupNotice.unknown)
    expect(rig.api.prompt.read().input).toBe("/unknown")
    expect(rig.prompts).toHaveLength(0)
    await empty(rig)
  })
})

test("an Enter pressed before any agent or model was shown asks to check them, and the next one sends", async () => {
  const claims = [{ screen: true, text: "first start", caret: 11, placeholder: 0, queued: {}, revision: 1, homeBottomRows: 3 }]
  const claim = spyOn(InstantPrompt, "claim").mockImplementation((target) => (target ? claims.shift() : undefined))
  try {
    await whileRunning({ home: true }, async (rig) => {
      await shows(rig, TuiLayout.StartupNotice.unseen)
      expect(rig.prompts).toHaveLength(0)
      rig.input.pressEnter()
      expect(typed((await rig.post()).sent)?.text).toBe("first start")
    })
  } finally {
    claim.mockRestore()
  }
})
