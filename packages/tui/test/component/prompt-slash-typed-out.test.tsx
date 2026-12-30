import { expect, setDefaultTimeout, test } from "bun:test"
import type { TuiPluginApi } from "@opencode-ai/plugin/tui"
import { DefaultPromptPriority } from "../../src/component/prompt/prompt-options"
import { StartupNotice } from "../../src/layout"
import { wait, withPrompt, type PromptRig } from "../fixture/prompt-app"
import { json } from "../fixture/tui-sdk"

setDefaultTimeout(30_000)

/** Records what the prompt sends, and answers with the project's own commands, once `list` lets it. */
function server(...commands: string[]) {
  const sent: unknown[] = []
  const list = { requests: 0, answer: async (_request: number): Promise<Response | void> => {} }
  return {
    sent,
    list,
    fetch: async (url: URL, request: Request) => {
      if (url.pathname === "/command")
        return (await list.answer(++list.requests)) ?? json(commands.map((name) => ({ name, description: `Project ${name}`, template: "x", source: "command", hints: [] })))
      if (request.method !== "POST" || !url.pathname.startsWith("/session")) return
      sent.push(await request.json())
      return json({})
    },
  }
}

/** Registers `/stop-it`, alias `/halt`; a run counts only once the command has finished. */
function stopCommand(api: TuiPluginApi, act: () => void = () => {}) {
  const finished: string[] = []
  api.command?.register(() => [
    {
      title: "Stop it",
      value: "test.stop",
      slash: { name: "stop-it", aliases: ["halt"] },
      onSelect: async () => {
        act()
        await Bun.sleep(0)
        finished.push("stop")
      },
    },
  ])
  return finished
}

async function type(rig: PromptRig, text: string) {
  for (const char of text) await rig.press(char)
}

/** Until the popup lists a command of the project, the prompt doesn't know its names. */
async function commandsLoaded(rig: PromptRig, name: string) {
  await type(rig, `/${name}`)
  const deadline = Date.now() + 10_000
  while (!(await rig.settle()).includes(`Project ${name}`))
    if (Date.now() > deadline) throw new Error(`the popup never listed ${name}:\n${rig.frame()}`)
  for (let i = 0; i <= name.length; i++) await rig.press("\x7f")
  expect(rig.text()).toBe("")
}

for (const [how, bytes] of [
  ["typed", [..."/stop-it"]],
  ["typed with a space after it", [..."/stop-it "]],
  ["pasted with a space after it", ["\x1b[200~/stop-it \x1b[201~"]],
] as const)
  test(`a command ${how} runs on Enter and sends nothing`, async () => {
    const { sent, fetch } = server()
    await withPrompt(async (rig) => {
      const finished = stopCommand(rig.api)
      for (const part of bytes) await rig.press(part)
      await rig.press("\r")
      await wait(() => finished.length > 0 || sent.length > 0)
      await rig.settle()
      expect(finished).toEqual(["stop"])
      expect(sent).toEqual([])
      expect(rig.text()).toBe("")
    }, { fetch })
  })

test("a command followed by words is still a prompt", async () => {
  const { sent, fetch } = server()
  await withPrompt(async (rig) => {
    const finished = stopCommand(rig.api)
    await type(rig, "/stop-it is what I typed")
    await rig.press("\r")
    await wait(() => sent.length > 0)
    expect(sent).toMatchObject([{ parts: [{ type: "text", text: "/stop-it is what I typed" }] }])
    expect(finished).toEqual([])
  }, { fetch })
})

for (const [who, submit] of [
  ["a plugin", (api: TuiPluginApi) => api.prompt.submit({ ...api.prompt.snapshot(), correlationId: "plugin-send" }).status === "submitted"],
  ["an HTTP event", (api: TuiPluginApi) => api.keymap.dispatchCommand("prompt.submit").ok],
] as const)
  test(`the same text submitted by ${who} is sent and runs nothing`, async () => {
    const { sent, fetch } = server()
    await withPrompt(async (rig) => {
      const finished = stopCommand(rig.api)
      await type(rig, "/stop-it ")
      expect(submit(rig.api)).toBe(true)
      await wait(() => sent.length > 0 || finished.length > 0)
      expect(sent).toMatchObject([{ parts: [{ type: "text", text: "/stop-it " }] }])
      expect(finished).toEqual([])
    }, { fetch })
  })

test("a dialog the command opens stays open, also with a prompt_submit key", async () => {
  const { sent, fetch } = server()
  await withPrompt(async (rig) => {
    const { ui } = rig.api
    const finished = stopCommand(rig.api, () => ui.dialog.replace(() => ui.DialogAlert({ title: "Opened by it", message: "Still here" })))
    await type(rig, "/stop-it ")
    await rig.press("\x13")
    await wait(() => finished.length > 0 || sent.length > 0)
    expect(await rig.settle()).toContain("Opened by it")
    expect(sent).toEqual([])
  }, { fetch, config: { keybinds: { prompt_submit: "ctrl+s" } } })
})

test("a project's command of the same name, picked in the popup, is the one Enter runs", async () => {
  const { sent, fetch } = server("stop-it")
  await withPrompt(async (rig) => {
    const finished = stopCommand(rig.api)
    await commandsLoaded(rig, "stop-it")
    await type(rig, "/stop-it")
    const popup = (await rig.settle()).split("\n").filter((line) => line.includes("Project stop-it") || line.includes("Stop it"))
    expect(popup.map((line) => line.includes("Project"))).toEqual([true, false])
    await rig.press("\r")
    expect(rig.text()).toBe("/stop-it ")
    await rig.press("\r")
    await wait(() => sent.length > 0 || finished.length > 0)
    expect(sent).toMatchObject([{ command: "stop-it" }])
    expect(finished).toEqual([])
  }, { fetch })
})

test("an alias runs once the project's commands are known not to have it", async () => {
  const { sent, fetch } = server("other")
  await withPrompt(async (rig) => {
    const finished = stopCommand(rig.api)
    await commandsLoaded(rig, "other")
    await type(rig, "/halt ")
    await rig.press("\r")
    await wait(() => sent.length > 0 || finished.length > 0)
    expect(finished).toEqual(["stop"])
    expect(sent).toEqual([])
  }, { fetch })
})

test("a project's command comes before an alias of the same name", async () => {
  const { sent, fetch } = server("halt")
  await withPrompt(async (rig) => {
    const finished = stopCommand(rig.api)
    await commandsLoaded(rig, "halt")
    await type(rig, "/halt ")
    await rig.press("\r")
    await wait(() => sent.length > 0 || finished.length > 0)
    expect(sent).toMatchObject([{ command: "halt" }])
    expect(finished).toEqual([])
  }, { fetch })
})

test("Enter waits for the project's commands, and the project's own one of that name runs", async () => {
  const { sent, list, fetch } = server("stop-it")
  const loaded = Promise.withResolvers<void>()
  list.answer = () => loaded.promise
  await withPrompt(async (rig) => {
    const finished = stopCommand(rig.api)
    await type(rig, "/stop-it ")
    await rig.press("\r")
    expect(await rig.settle()).toContain(StartupNotice.reading)
    expect([sent, finished]).toEqual([[], []])
    loaded.resolve()
    await wait(() => sent.length > 0 || finished.length > 0)
    expect(sent).toMatchObject([{ command: "stop-it" }])
    expect(finished).toEqual([])
    expect(await rig.settle()).not.toContain(StartupNotice.reading)
  }, { fetch })
})

for (const [how, change, left] of [
  ["an edit", "x", "/stop-it x"],
  ["Escape", "\x1b", "/stop-it "],
] as const)
  test(`${how} takes back an Enter that waits for the project's commands`, async () => {
    const { sent, list, fetch } = server("other")
    const loaded = Promise.withResolvers<void>()
    list.answer = () => loaded.promise
    await withPrompt(async (rig) => {
      const finished = stopCommand(rig.api)
      await type(rig, "/stop-it ")
      await rig.press("\r")
      expect(await rig.settle()).toContain(StartupNotice.reading)
      await rig.press(change)
      await wait(() => !rig.frame().includes(StartupNotice.reading))
      loaded.resolve()
      await rig.settle()
      expect([sent, finished]).toEqual([[], []])
      expect(rig.text()).toBe(left)
      if (how === "an edit") await rig.press("\x7f")
      await rig.press("\r")
      await wait(() => sent.length > 0 || finished.length > 0)
      expect(finished).toEqual(["stop"])
      expect(sent).toEqual([])
    }, { fetch })
  })

test("a dialog opened and closed again takes back an Enter that waits for the project's commands", async () => {
  const { sent, list, fetch } = server("other")
  const loaded = Promise.withResolvers<void>()
  list.answer = () => loaded.promise
  await withPrompt(async (rig) => {
    const { ui } = rig.api
    const finished = stopCommand(rig.api)
    await type(rig, "/stop-it ")
    await rig.press("\r")
    expect(await rig.settle()).toContain(StartupNotice.reading)
    ui.dialog.replace(() => ui.DialogAlert({ title: "Something else", message: "Looked at meanwhile" }))
    await wait(() => rig.frame().includes("Something else"))
    ui.dialog.clear()
    expect(await rig.settle()).toContain(StartupNotice.interrupted)
    loaded.resolve()
    await rig.settle()
    expect([sent, finished]).toEqual([[], []])
    expect(rig.text()).toBe("/stop-it ")
    await rig.press("\r")
    await wait(() => sent.length > 0 || finished.length > 0)
    expect([sent, finished]).toEqual([[], ["stop"]])
  }, { fetch })
})

for (const [how, first] of [
  ["never answers", () => new Promise<void>(() => {})],
  ["fails", async () => json({}, { status: 500 })],
] as const)
  test(`when the list of the project's commands ${how}, the text stays and the next Enter asks again`, async () => {
    const { sent, list, fetch } = server("other")
    list.answer = async (request) => (request === 1 ? first() : undefined)
    await withPrompt(async (rig) => {
      const finished = stopCommand(rig.api)
      await wait(() => list.requests === 1)
      list.answer = first
      await type(rig, "/stop-it ")
      await rig.press("\r")
      const pressed = Date.now()
      while (!(await rig.settle()).includes(StartupNotice.unread))
        if (Date.now() - pressed > 10_000) throw new Error(`the wait never ended:\n${rig.frame()}`)
      expect([sent, finished]).toEqual([[], []])
      expect(rig.text()).toBe("/stop-it ")
      list.answer = async () => {}
      await rig.press("\r")
      await wait(() => sent.length > 0 || finished.length > 0)
      expect(finished).toEqual(["stop"])
      expect(sent).toEqual([])
      expect(await rig.settle()).not.toContain(StartupNotice.unread)
    }, { fetch })
  })

test("Send anyway sends the text, also when a command of that name has come since", async () => {
  const { sent, fetch } = server("other")
  await withPrompt(async (rig) => {
    await commandsLoaded(rig, "other")
    const unregister = rig.api.prompt.registerAdmissionGuard?.({
      check: (request) => (request.allowDuplicate ? { status: "allow" } : { status: "duplicate" }),
      claim: () => ({ status: "allow" }),
      release() {},
    })
    await type(rig, "/stop-it ")
    await rig.press("\r")
    await wait(() => rig.frame().includes("Send this prompt again?"))
    const finished = stopCommand(rig.api)
    await rig.press("\x1b[C")
    await rig.press("\r")
    await wait(() => sent.length > 0 || finished.length > 0)
    expect(sent).toMatchObject([{ parts: [{ type: "text", text: "/stop-it " }] }])
    expect(finished).toEqual([])
    unregister?.()
  }, { fetch })
})

test("the priority chosen for a prompt that ran as a command does not pass to the next one", async () => {
  const { sent, fetch } = server("other")
  await withPrompt(async (rig) => {
    const finished = stopCommand(rig.api)
    await commandsLoaded(rig, "other")
    const chosen = { ...rig.api.prompt.snapshot(), correlationId: "chosen", text: "/stop-it ", promptOptions: { priority: "P0" as const } }
    expect(rig.api.prompt.replace(chosen).status).toBe("accepted")
    expect(await rig.settle()).toContain("P0")
    await rig.press("\r")
    await wait(() => finished.length > 0)
    await type(rig, "next")
    await rig.press("\r")
    await wait(() => sent.length > 0)
    expect(sent).toMatchObject([{ promptOptions: { priority: DefaultPromptPriority }, parts: [{ type: "text", text: "next" }] }])
  }, { fetch })
})

test("a second fast Enter does not send the draft the command brought back", async () => {
  const { sent, fetch } = server("other")
  await withPrompt(async (rig) => {
    await commandsLoaded(rig, "other")
    await type(rig, "not yet")
    rig.api.keymap.dispatchCommand("prompt.stash")
    expect(rig.text()).toBe("")
    const finished = stopCommand(rig.api, () => void rig.api.keymap.dispatchCommand("prompt.stash.pop"))
    await type(rig, "/stop-it ")
    await rig.press("\r\r")
    await wait(() => finished.length > 0)
    await rig.settle()
    expect(finished).toEqual(["stop"])
    expect(rig.text()).toBe("not yet")
    expect(sent).toEqual([])
  }, { fetch })
})
