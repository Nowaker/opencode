import { expect, setDefaultTimeout, test } from "bun:test"
import { ScrollBoxRenderable, type Renderable } from "@opentui/core"
import type { BackgroundItem, Message, Part } from "@opencode-ai/sdk/v2"
import { secondTicker } from "../../../src/util/ticker"
import { wait, withPrompt, type PromptRig } from "../../fixture/prompt-app"
import { directory, json } from "../../fixture/tui-sdk"

setDefaultTimeout(30_000)

const sessionID = "ses_prompt_app"
const model = { providerID: "test", modelID: "model" }
const listPath = `/experimental/session/${sessionID}/background`

const item = (input: Partial<BackgroundItem> & { id: string }): BackgroundItem => ({
  tool: "bash",
  title: `command ${input.id}`,
  startedAt: Date.now() - 60_000,
  status: "running",
  wake: "turn",
  ...input,
})

const changed: Parameters<PromptRig["emit"]>[0] = {
  directory,
  payload: { id: "evt_changed", type: "session.background.changed", properties: { sessionID } },
}

// An owner that holds the items, as the server's plugins do.
function owner(items: BackgroundItem[]) {
  const state = { items, switched: [] as unknown[], answer: undefined as (() => Response) | undefined }
  return {
    state,
    fetch: async (url: URL, request: Request) => {
      if (url.pathname === "/session/status") return json({})
      if (url.pathname === listPath) return json(state.items)
      const id = url.pathname.match(new RegExp(`^${listPath}/([^/]+)/wake$`))?.[1]
      if (!id) return
      const body = (await request.json()) as { wake: "turn" | "queue" }
      state.switched.push({ id, ...body })
      if (state.answer) return state.answer()
      state.items = state.items.map((entry) => (entry.id === id ? { ...entry, wake: body.wake } : entry))
      return json({ wake: body.wake, late: false })
    },
  }
}

const shows = (rig: PromptRig, text: string) =>
  wait(() => {
    void rig.settle()
    return rig.frame().includes(text)
  })
const gone = (rig: PromptRig, text: string) =>
  wait(() => {
    void rig.settle()
    return !rig.frame().includes(text)
  })
const clickOn = (rig: PromptRig, text: string) => {
  const lines = rig.frame().split("\n")
  const row = lines.findIndex((line) => line.includes(text))
  if (row < 0) throw new Error(`"${text}" is not on screen:\n${rig.frame()}`)
  return rig.click(lines[row].indexOf(text) + 1, row)
}

test("with nothing in the background the screen is the one without the section, and nothing ticks", async () => {
  const frames: string[] = []
  for (const show of [true, false]) {
    const { fetch } = owner([])
    await withPrompt(
      async (rig) => {
        frames.push(await rig.settle())
        expect(rig.paths.includes(listPath)).toBe(show)
        await wait(() => !secondTicker.running())
      },
      { fetch, config: { background_activity: { show } } },
    )
  }
  expect(frames[0]).toBe(frames[1])
})

test("an item shows on one line once it starts and leaves no line behind", async () => {
  const { state, fetch } = owner([])
  await withPrompt(
    async (rig) => {
      const empty = await rig.settle()
      state.items = [item({ id: "a", title: "first line\nsecond line" })]
      rig.emit(changed)
      await shows(rig, "first line second line")
      expect(rig.frame()).toMatch(/bash first line second line +1m \d+s +since .+● starts turn/)

      state.items = []
      rig.emit(changed)
      await gone(rig, "first line")
      expect(await rig.settle()).toBe(empty)
      await wait(() => !secondTicker.running())
    },
    { fetch },
  )
})

test("a click on the toggle switches that item only, and shows what its owner answered", async () => {
  const { state, fetch } = owner([item({ id: "a" }), item({ id: "b", startedAt: Date.now() })])
  await withPrompt(
    async (rig) => {
      await shows(rig, "command b")
      await clickOn(rig, "● starts turn")
      await shows(rig, "○ queued")
      expect(state.switched).toEqual([{ id: "a", wake: "queue" }])
      expect(rig.frame()).toMatch(/command a .*○ queued/)
      expect(rig.frame()).toMatch(/command b .*● starts turn/)

      await clickOn(rig, "○ queued")
      await gone(rig, "○ queued")
      expect(state.switched).toEqual([
        { id: "a", wake: "queue" },
        { id: "a", wake: "turn" },
      ])
    },
    { fetch },
  )
})

test("a switch that came too late says so and leaves the toggle at what happened", async () => {
  const { state, fetch } = owner([item({ id: "a" })])
  state.answer = () => json({ wake: "turn", late: true })
  await withPrompt(
    async (rig) => {
      await shows(rig, "command a")
      await clickOn(rig, "● starts turn")
      await shows(rig, "Too late")
      expect(rig.frame()).toMatch(/command a .*● starts turn/)
    },
    { fetch },
  )
})

test("a switch for an item that is gone says its result has arrived", async () => {
  const { state, fetch } = owner([item({ id: "a" })])
  state.answer = () => json({ name: "NotFoundError", data: { message: "gone" } }, { status: 404 })
  await withPrompt(
    async (rig) => {
      await shows(rig, "command a")
      state.items = []
      await clickOn(rig, "● starts turn")
      await shows(rig, "Too late")
      await gone(rig, "command a")
    },
    { fetch },
  )
})

test("a finished, queued result says what it waits for, and goes once the model has read it", async () => {
  const { state, fetch } = owner([
    item({ id: "a", status: "completed", endedAt: Date.now(), wake: "queue", resultMessageID: "msg_200" }),
  ])
  await withPrompt(
    async (rig) => {
      await shows(rig, "queued, read with your next message")
      const lists = () => rig.paths.filter((path) => path === listPath).length
      const step = (id: string): Parameters<PromptRig["emit"]>[0] => ({
        directory,
        payload: {
          id: `evt_${id}`,
          type: "message.updated",
          properties: { sessionID, info: { ...transcript[1].info, id } as Message },
        },
      })
      const before = lists()
      rig.emit(step("msg_199"))
      await rig.settle()
      expect(lists()).toBe(before)

      state.items = []
      rig.emit(step("msg_201"))
      await gone(rig, "command a")
      expect(lists()).toBe(before + 1)
    },
    { fetch },
  )
})

test("changes that come while a list is read share the one after it", async () => {
  const { state, fetch } = owner([])
  const gate = Promise.withResolvers<void>()
  let lists = 0
  await withPrompt(
    async (rig) => {
      await wait(() => lists === 1)
      for (let burst = 0; burst < 5; burst++) rig.emit(changed)
      await rig.settle()
      expect(lists).toBe(1)
      state.items = [item({ id: "a" })]
      gate.resolve()
      await shows(rig, "command a")
      await rig.settle()
      expect(lists).toBe(2)
    },
    {
      fetch: async (url, request) => {
        if (url.pathname !== listPath) return fetch(url, request)
        const items = state.items
        if (++lists === 1) await gate.promise
        return json(items)
      },
    },
  )
})

test("a refusal to start the turn is shown in the server's words", async () => {
  const { state, fetch } = owner([
    item({ id: "a", status: "completed", endedAt: Date.now(), wake: "queue", resultMessageID: "msg_200" }),
  ])
  const message = "The session is paused; unpause it first"
  state.answer = () => json({ _tag: "SendNowRefusedError", sessionID, reason: "paused", message }, { status: 409 })
  await withPrompt(
    async (rig) => {
      await shows(rig, "command a")
      await clickOn(rig, "○ queued")
      await shows(rig, message)
      expect(rig.frame()).toContain("○ queued, read with your next message")
    },
    { fetch },
  )
})

test("rows past the limit are counted, and the list switches them from the keyboard", async () => {
  const { state, fetch } = owner(
    ["a", "b", "c", "d"].map((id, index) => item({ id, startedAt: Date.now() - 60_000 + index })),
  )
  await withPrompt(
    async (rig) => {
      await shows(rig, "+2 more")
      expect(rig.frame()).not.toContain("command c")
      await rig.press("\x18")
      await rig.press("j")
      await shows(rig, "command d")
      for (let step = 0; step < 3; step++) await rig.press("\x1b[B")
      await rig.press("\r")
      await wait(() => state.switched.length > 0)
      expect(state.switched).toEqual([{ id: "d", wake: "queue" }])
      await shows(rig, "queued")
      expect(rig.frame()).toContain("Background activity")
    },
    { fetch, config: { background_activity: { max_rows: 2 } } },
  )
})

// Time is what this checks: how many shapes the glyph takes in a second and a half.
test("the glyph moves with the chat's spinners while a turn runs, and once a second in an idle session", async () => {
  const shapes: Record<string, number> = {}
  for (const type of ["busy", "idle"] as const) {
    const { fetch } = owner([item({ id: "a" })])
    await withPrompt(
      async (rig) => {
        await shows(rig, "command a")
        const glyphs = new Set<string>()
        const until = Date.now() + 1_500
        while (Date.now() < until) {
          await rig.settle()
          const line = rig.frame().split("\n").find((line) => line.includes("command a"))
          glyphs.add(line?.trimStart()[0] ?? "")
        }
        shapes[type] = glyphs.size
      },
      {
        fetch: async (url, request) =>
          url.pathname === "/session/status" ? json({ [sessionID]: { type } }) : fetch(url, request),
      },
    )
  }
  expect(shapes.idle).toBeLessThanOrEqual(3)
  expect(shapes.busy).toBeGreaterThan(5)
})

const transcript = Array.from({ length: 30 }, (_, index) => {
  const user = `msg_${100 + index}_a`
  const assistant = `msg_${100 + index}_b`
  const time = 1_700_000_000_000 + 2 * index
  return [
    {
      info: { id: user, sessionID, role: "user", time: { created: time }, agent: "build", model },
      parts: [{ id: `prt_${user}`, sessionID, messageID: user, type: "text", text: `Prompt ${index}` }],
    },
    {
      info: {
        id: assistant,
        sessionID,
        parentID: user,
        role: "assistant",
        time: { created: time + 1, completed: time + 1 },
        finish: "stop",
        agent: "build",
        mode: "build",
        ...model,
        path: { cwd: directory, root: directory },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      },
      parts: [{ id: `prt_${assistant}`, sessionID, messageID: assistant, type: "text", text: `Answer ${index}` }],
    },
  ] satisfies { info: Message; parts: Part[] }[]
}).flat()

test("the chat stays where it is when the section opens and closes: scrolled up, and at the bottom", async () => {
  const { state, fetch } = owner([])
  await withPrompt(
    async (rig) => {
      await shows(rig, "Answer 29")
      const answer = rig.renderer.root.findDescendantById("prt_msg_115_b")
      let scroll: Renderable | null = answer?.parent ?? null
      while (scroll && !(scroll instanceof ScrollBoxRenderable)) scroll = scroll.parent
      if (!(scroll instanceof ScrollBoxRenderable)) throw new Error("no transcript scroller")
      const view = scroll
      const top = () =>
        rig
          .frame()
          .split("\n")
          .slice(view.viewport.y, view.viewport.y + 8)
      const toggle = async () => {
        state.items = state.items.length ? [] : ["a", "b", "c"].map((id) => item({ id }))
        rig.emit(changed)
        await (state.items.length ? shows(rig, "command c") : gone(rig, "command c"))
        await rig.settle()
      }

      // Opening a session scrolls to its end once more after the first frame, so scroll until the place holds.
      for (let held = 0; held < 5; held = view.scrollTop === 20 ? held + 1 : 0) {
        view.scrollTo(20)
        await rig.settle()
      }
      const before = top()
      await toggle()
      expect(top()).toEqual(before)
      await toggle()
      expect(top()).toEqual(before)

      view.scrollTo(view.scrollHeight)
      await rig.settle()
      await toggle()
      expect(rig.frame()).toContain("Answer 29")
      await toggle()
      expect(rig.frame()).toContain("Answer 29")
    },
    {
      height: 40,
      fetch: async (url, request) =>
        url.pathname === `/session/${sessionID}/message` && url.searchParams.has("limit")
          ? json(transcript)
          : fetch(url, request),
    },
  )
})
