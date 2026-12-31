import { expect, spyOn, test } from "bun:test"
import { EventEmitter } from "node:events"
import fs, { mkdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs"
import path from "node:path"
import { InstantSession } from "../../src/instant/session"
import { awaitsCommit, clock, transfer, watchStartupDraft, type StartupDraft } from "../../src/instant/startup-draft"
import { TuiLayout } from "../../src/layout"
import { tmpdir } from "../fixture/fixture"

const offer: StartupDraft = {
  version: 1, handoffID: "handoff", phase: "offer", revision: 0, sessionID: "ses_target",
  text: "Fix 🎯 this", caret: 6, draftID: "draft-id", submit: false,
  profile: { agent: "build", model: { providerID: "provider", modelID: "model" }, variant: null },
  promptOptions: { priority: "P2", autoSwitch: "off" },
}
const commit: StartupDraft = { ...offer, phase: "commit", revision: 1, text: "Fix this instead", caret: 4, submit: true }
const init: InstantSession.Init = {
  screen: true,
  config: { instantPrompt: true, earlyInput: true, keybinds: {}, mouse: true },
  cwd: "/work", home: "/home/user", version: "1.0.0", placeholder: 0,
}
const bytes = (input: string) => Buffer.from(input)

function fixture(directory: string, before?: InstantSession.State, state = transfer(directory, offer.sessionID), start = init) {
  const editor = InstantSession.create(start, before, { awaitsCommit: () => awaitsCommit(state) })
  return {
    editor,
    state,
    request(draft: StartupDraft) {
      const temp = path.join(directory, ".request.tmp")
      writeFileSync(temp, JSON.stringify(draft), { mode: 0o600 })
      renameSync(temp, path.join(directory, "startup-draft.request.json"))
    },
    start() { return watchStartupDraft(state, editor.adopt, editor.acknowledge) },
    receipt() {
      return JSON.parse(readFileSync(path.join(directory, "startup-draft.receipt.json"), "utf8"))
    },
    receive() {
      this.start()?.()
      return this.receipt()
    },
  }
}

test("a commit in the ownership gap reaches the successor and arms exactly once after its receipt", async () => {
  await using tmp = await tmpdir()
  const worker = fixture(tmp.path)
  worker.request(offer)
  expect(worker.receive()).toMatchObject({ phase: "offer", status: "accepted" })
  expect(worker.editor.queued).toBeUndefined()
  expect(worker.editor.editor.caret).toBe(6)

  const gap = fixture(tmp.path, worker.editor.state(), structuredClone(worker.state))
  gap.request(commit)
  const receipt = gap.receive()
  expect(receipt).toEqual({ version: 1, handoffID: "handoff", phase: "commit", revision: 1, status: "accepted" })
  expect(gap.editor.state().draft?.draft).toMatchObject({ draftID: "draft-id", sessionID: "ses_target", profile: offer.profile, promptOptions: offer.promptOptions })
  expect(gap.editor.editor.text).toBe("Fix this instead")
  expect(gap.editor.queued).toBeDefined()
  gap.editor.input(bytes("!"))
  gap.request(commit)
  expect(gap.receive()).toEqual(receipt)
  expect(gap.editor.editor.text).toBe("Fix !this instead")
  expect(gap.editor.queued).toBeUndefined()
})

test("a title for the new session comes with the draft and shows above the prompt, and a malformed one refuses the draft", async () => {
  await using tmp = await tmpdir()
  const titled = { title: "Fix the cache", titleModel: { providerID: "provider", modelID: "small" } }
  const home = fixture(tmp.path, undefined, transfer(tmp.path, null), { ...init, config: { ...init.config, homeSessionTitle: true } })
  home.request({ ...offer, ...titled, sessionID: null, titleModel: { providerID: "a/b", modelID: "small" } })
  home.start()?.()
  expect(fs.existsSync(path.join(tmp.path, "startup-draft.receipt.json"))).toBe(false)
  home.request({ ...offer, ...titled, sessionID: null })
  expect(home.receive()).toMatchObject({ phase: "offer", status: "accepted" })
  expect(home.editor.state().draft?.draft).toMatchObject(titled)
  const rows = home.editor.compute(80, 24).grid.map((row) => row.map((cell) => cell.ch).join(""))
  expect(rows.find((row) => row.includes("│"))).toContain("Fix the cache")
})

test("a click on the title field, its model or its button is run once the TUI has loaded", () => {
  const editor = InstantSession.create({
    ...init, config: { ...init.config, homeSessionTitle: true }, entry: { titleModel: "Small One", at: 0 },
  })
  const rows = editor.compute(80, 24).grid.map((row) => row.map((cell) => cell.ch).join(""))
  const y = rows.findIndex((row) => row.includes("│"))
  for (const [text, action] of [
    ["Title (optional)", "session.rename"], ["Small One", "session.title.model"], ["Generate now", "session.title.generate"],
  ]) {
    const at = { type: "mouse" as const, button: 0, x: rows[y].indexOf(text), y }
    editor.pointer({ ...at, action: "press" })
    editor.pointer({ ...at, action: "release" })
    expect(editor.action).toBe(action)
  }
})

const painted = (editor: InstantSession.Session) =>
  editor.compute(120, 40).grid.map((row) => row.map((cell) => cell.ch).join("")).join("\n")

test("Enter on a first text sends nothing and says so, across the ownership gap, until the final text is there", async () => {
  await using tmp = await tmpdir()
  const worker = fixture(tmp.path)
  worker.request(offer)
  worker.receive()
  worker.editor.input(bytes("\r"))
  expect(worker.editor.queued).toBeUndefined()
  expect(painted(worker.editor)).toContain(TuiLayout.StartupNotice.unconfirmed)

  const gap = fixture(tmp.path, worker.editor.state(), structuredClone(worker.state))
  expect(painted(gap.editor)).toContain(TuiLayout.StartupNotice.unconfirmed)
  gap.editor.input(bytes("\r"))
  expect(gap.editor.queued).toBeUndefined()

  gap.request({ ...commit, submit: false })
  expect(gap.receive()).toMatchObject({ phase: "commit", status: "accepted" })
  expect(gap.editor.editor.text).toBe(commit.text)
  expect(gap.editor.queued).toBeUndefined()
  expect(painted(gap.editor)).toContain(TuiLayout.StartupNotice.interrupted)

  gap.editor.input(bytes("\r"))
  expect(gap.editor.queued).toBeDefined()
  expect(painted(gap.editor)).toContain(TuiLayout.StartupNotice.queued)
})

test.each([120, 40, 20])("a final text without its Enter says that it was not sent, at %i columns", async (columns) => {
  await using tmp = await tmpdir()
  const worker = fixture(tmp.path)
  worker.request(offer)
  worker.receive()
  const frame = () => worker.editor.compute(columns, 40).grid.map((row) => row.map((cell) => cell.ch).join("")).join("\n")
  expect(frame()).not.toContain("Not submitted")
  worker.request({ ...commit, submit: false })
  worker.receive()
  expect(frame()).toContain("Not submitted")
  expect(frame().includes(TuiLayout.StartupNotice.interrupted)).toBe(columns === 120)
})

test("a final text that comes with its Enter is sent, also after an early Enter that was not taken", async () => {
  await using tmp = await tmpdir()
  const worker = fixture(tmp.path)
  worker.request(offer)
  worker.receive()
  worker.editor.input(bytes("\r"))

  worker.request(commit)
  expect(worker.receive()).toMatchObject({ phase: "commit", status: "accepted" })
  expect(worker.editor.editor.text).toBe(commit.text)
  expect(worker.editor.queued).toBeDefined()
  expect(worker.editor.notice).toBeUndefined()
})

test("an edit of the first text keeps the final one out, and Enter sends the edit only after that", async () => {
  await using tmp = await tmpdir()
  const worker = fixture(tmp.path)
  worker.request(offer)
  worker.receive()
  worker.editor.input(bytes("!\r"))
  expect(worker.editor.queued).toBeUndefined()

  worker.request(commit)
  expect(worker.receive()).toMatchObject({ phase: "commit", status: "conflict" })
  expect(worker.editor.editor.text).toBe("Fix 🎯! this")
  expect(worker.editor.queued).toBeUndefined()
  expect(painted(worker.editor)).toContain(TuiLayout.StartupNotice.unconfirmed)

  worker.editor.input(bytes("\r"))
  expect(worker.editor.queued).toBeDefined()
})

test("an unconfirmed text is held for two minutes, whatever the system's clock says, and never again after that", async () => {
  await using tmp = await tmpdir()
  const { state, ...worker } = fixture(tmp.path)
  worker.request(offer)
  const before = clock()
  worker.receive()
  const deadline = state?.deadline ?? 0
  expect(deadline - before).toBeGreaterThanOrEqual(120_000)
  expect(deadline - clock()).toBeLessThanOrEqual(120_000)

  const system = spyOn(Date, "now").mockImplementation(() => before + 3_600_000)
  try {
    expect(awaitsCommit(state)).toBe(true)
  } finally {
    system.mockRestore()
  }
  expect(awaitsCommit(state, deadline - 1)).toBe(true)
  expect(awaitsCommit(state, deadline)).toBe(false)
  expect(awaitsCommit(state, deadline - 1)).toBe(false)
})

test("Enter is taken again once Vibeterm has given the handover up", async () => {
  await using tmp = await tmpdir()
  const directory = path.join(tmp.path, "channel")
  mkdirSync(directory, { mode: 0o700 })
  const worker = fixture(directory)
  worker.request(offer)
  worker.receive()
  worker.editor.input(bytes("\r"))
  expect(worker.editor.queued).toBeUndefined()

  rmSync(directory, { recursive: true })
  worker.editor.input(bytes("\r"))
  expect(worker.editor.queued).toBeDefined()
})

test("a commit whose receipt cannot be written keeps the new draft without arming Enter", async () => {
  await using tmp = await tmpdir()
  const worker = fixture(tmp.path)
  worker.request(offer)
  worker.receive()
  const receipt = path.join(tmp.path, "startup-draft.receipt.json")
  unlinkSync(receipt)
  mkdirSync(receipt)

  worker.request(commit)
  let unsent = 0
  watchStartupDraft(worker.state, worker.editor.adopt, worker.editor.acknowledge, () => unsent++)?.()
  expect(worker.editor.editor.text).toBe(commit.text)
  expect(worker.editor.queued).toBeUndefined()
  expect(unsent).toBe(1)
})

test.each([true, false])("a refused commit is handed on, so that the prompt can say what was not sent, with an Enter: %p", async (submit) => {
  await using tmp = await tmpdir()
  const { state, request, receipt } = fixture(tmp.path)
  const refused: (StartupDraft | undefined)[] = []
  const receive = (status: "accepted" | "conflict") => watchStartupDraft(state, () => status, () => {}, (last) => refused.push(last))?.()
  request(offer)
  receive("accepted")
  request({ ...commit, submit })
  receive("conflict")
  expect(receipt()).toMatchObject({ phase: "commit", status: "conflict" })
  expect(refused).toEqual([{ ...commit, submit }])
})

test.each([true, false])("without an offer the recheck slows down and ends, with a file watcher at work: %p", async (watching) => {
  await using tmp = await tmpdir()
  const { state, request, receipt } = fixture(tmp.path)
  const clock = { now: 1_000_000 }
  const silent = Object.assign(new EventEmitter(), { close: () => void (closed = true) })
  let closed = false
  let report = () => {}
  let look: { run: () => void; ms?: number } | undefined
  const stand = {} as ReturnType<typeof setInterval>
  const handle = Object.assign(stand, { unref: () => stand })
  const spies = [
    spyOn(Date, "now").mockImplementation(() => clock.now),
    spyOn(fs, "watch").mockImplementation(((_dir: string, _options: object, listener: (event: string, name: string) => void) => {
      if (!watching) throw new Error("EMFILE: too many open files, watch")
      report = () => listener("rename", "startup-draft.request.json")
      return silent
    }) as unknown as typeof fs.watch),
    spyOn(globalThis, "setInterval").mockImplementation(((run: () => void, ms?: number) => {
      look = { run, ms }
      return handle
    }) as unknown as typeof setInterval),
    spyOn(globalThis, "clearInterval").mockImplementation(() => void (look = undefined)),
  ]
  const after = (ms: number) => {
    clock.now += ms
    look?.run()
    return look?.ms
  }
  let close = watchStartupDraft(state, () => "accepted", () => {})
  try {
    expect(after(59_000)).toBe(200)
    expect(after(1_000)).toBe(2_000)
    // The prompt that takes over from the loading screen goes on with the same wait.
    close?.()
    closed = false
    close = watchStartupDraft(structuredClone(state), () => "accepted", () => {})
    expect(after(28 * 60_000)).toBe(2_000)
    expect(after(60_000)).toBeUndefined()
    expect(closed).toBe(false)
    if (!watching) return
    request(offer)
    report()
    expect(receipt()).toMatchObject({ phase: "offer", status: "accepted" })
    // Its commit follows soon, and its file event can be missed too.
    expect(after(0)).toBe(200)
  } finally {
    close?.()
    spies.forEach((spy) => spy.mockRestore())
  }
})

test.each(["another session", "a modified repeated offer", "a locally edited empty prompt"])(
  "refuses an offer for %s without populating the editor",
  async (scenario) => {
    await using tmp = await tmpdir()
    const worker = fixture(tmp.path)
    const request = scenario === "another session" ? { ...offer, sessionID: "ses_other" } : offer
    if (scenario === "a modified repeated offer") {
      worker.request(offer)
      worker.receive()
    }
    if (scenario === "a locally edited empty prompt") worker.editor.input(bytes("x\x7f"))
    worker.request(scenario === "a modified repeated offer" ? { ...request, text: "Do not accept this" } : request)

    expect(worker.receive()).toMatchObject({ phase: "offer", status: "conflict" })
    expect(worker.editor.editor.text).toBe(scenario === "a modified repeated offer" ? offer.text : "")
  },
)

test.each([
  { events: "never come", late: 0 },
  { events: "come after the draft was already taken", late: 1 },
  { events: "come twice, after the draft was already taken", late: 2 },
])("an offer and a commit are each taken once when their file events $events", async ({ late }) => {
  await using tmp = await tmpdir()
  const silent = Object.assign(new EventEmitter(), { close() {}, ref() { return silent }, unref() { return silent } })
  const listeners: ((event: string, name: string) => void)[] = []
  const watch = spyOn(fs, "watch").mockImplementation(((_dir: string, _options: object, listener: (typeof listeners)[number]) => {
    listeners.push(listener)
    return silent
  }) as unknown as typeof fs.watch)
  const report = () => {
    for (let count = 0; count < late; count++) listeners[0]("rename", "startup-draft.request.json")
  }
  const { editor, state, request, receipt } = fixture(tmp.path)
  const taken = { offer: Promise.withResolvers<void>(), commit: Promise.withResolvers<void>() }
  const adopted: string[] = []
  const acknowledged: string[] = []
  const close = watchStartupDraft(
    state,
    (draft) => {
      adopted.push(draft.phase)
      return editor.adopt(draft)
    },
    (draft) => {
      acknowledged.push(draft.phase)
      editor.acknowledge(draft)
      taken[draft.phase].resolve()
    },
  )
  try {
    request(offer)
    await taken.offer.promise
    report()
    expect(receipt()).toMatchObject({ phase: "offer", status: "accepted" })
    request(commit)
    await taken.commit.promise
    report()
    expect(receipt()).toMatchObject({ phase: "commit", status: "accepted" })
    expect(listeners).toHaveLength(1)
    expect(adopted).toEqual(["offer", "commit"])
    expect(acknowledged).toEqual(["offer", "commit"])
    expect(editor.editor.text).toBe(commit.text)
    expect(editor.queued).toBeDefined()
  } finally {
    close?.()
    watch.mockRestore()
  }
}, 10_000)

// A handover whose file events never come, so that only the recheck finds a request.
async function unwatched(attach: (watcher: EventEmitter) => void, body: (rig: ReturnType<typeof fixture> & { taken: Promise<StartupDraft> }) => Promise<void>) {
  await using tmp = await tmpdir()
  const silent = Object.assign(new EventEmitter(), { close() {}, ref() { return silent }, unref() { return silent } })
  const watch = spyOn(fs, "watch").mockImplementation((() => {
    attach(silent)
    return silent
  }) as unknown as typeof fs.watch)
  const rig = fixture(tmp.path)
  const taken = Promise.withResolvers<StartupDraft>()
  const close = watchStartupDraft(rig.state, rig.editor.adopt, taken.resolve)
  try {
    await body({ ...rig, taken: taken.promise })
  } finally {
    close?.()
    watch.mockRestore()
  }
}

test("an offer is taken when the file watcher cannot start", async () => {
  await unwatched(
    () => { throw new Error("EMFILE: too many open files, watch") },
    async ({ request, taken }) => {
      request(offer)
      expect(await taken).toMatchObject({ phase: "offer" })
    },
  )
}, 10_000)

test("an offer is taken after the file watcher failed", async () => {
  const attached: EventEmitter[] = []
  await unwatched((watcher) => attached.push(watcher), async ({ request, taken }) => {
    attached[0].emit("error", new Error("watch failed"))
    request(offer)
    expect(await taken).toMatchObject({ phase: "offer" })
  })
}, 10_000)

test("an offer whose first read fails is read again", async () => {
  await unwatched(() => {}, async ({ request, taken }) => {
    const read = spyOn(fs, "openSync").mockImplementationOnce(() => { throw new Error("EIO: i/o error, open") })
    try {
      request(offer)
      expect(await taken).toMatchObject({ phase: "offer" })
      expect(read.mock.calls.length).toBeGreaterThan(1)
    } finally {
      read.mockRestore()
    }
  })
}, 10_000)

test.each(["Vibeterm removes the directory", "the handover's time is up"])("the recheck stops once %s", async (end) => {
  await using tmp = await tmpdir()
  const directory = path.join(tmp.path, "handover")
  mkdirSync(directory, { mode: 0o700 })
  const { editor, state, request } = fixture(directory)
  request(offer)
  const timers: { run: () => void; handle: unknown }[] = []
  const capture = (kind: "setInterval" | "setTimeout") => {
    const real = globalThis[kind]
    return spyOn(globalThis, kind).mockImplementation(((run: () => void, ms?: number) => {
      const handle = real(() => {}, ms)
      timers.push({ run, handle })
      return handle
    }) as unknown as typeof setTimeout & typeof setInterval)
  }
  const spies = [capture("setInterval"), capture("setTimeout")]
  const cleared = spyOn(globalThis, "clearInterval")
  const close = watchStartupDraft(state, editor.adopt, editor.acknowledge)
  try {
    // The recheck is armed first; taking the offer arms the deadline.
    const [recheck, deadline] = timers
    recheck.run()
    expect(cleared).not.toHaveBeenCalledWith(recheck.handle)
    if (end === "the handover's time is up") deadline.run()
    if (end === "Vibeterm removes the directory") {
      rmSync(directory, { recursive: true })
      recheck.run()
    }
    expect(cleared).toHaveBeenCalledWith(recheck.handle)
  } finally {
    close?.()
    spies.forEach((spy) => spy.mockRestore())
    cleared.mockRestore()
  }
})
