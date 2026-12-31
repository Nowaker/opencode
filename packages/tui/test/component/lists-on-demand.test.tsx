/** @jsxImportSource @opentui/solid */
import { expect, setDefaultTimeout, test } from "bun:test"
import type { Provider } from "@opencode-ai/sdk/v2"
import { wait, withPrompt, type PromptRig } from "../fixture/prompt-app"
import { directory, json, type FetchHandler } from "../fixture/tui-sdk"

setDefaultTimeout(30_000)

const location = { directory, project: { id: "proj_test", directory } }
const docs = { name: "docs", path: "/docs", source: { type: "local", path: "/docs" } }
const provider = (id: string, name: string): Provider => ({
  id,
  name,
  source: "api",
  env: [],
  options: {},
  models: Object.fromEntries([[`${id}-1`, { id: `${id}-1`, name: `${name} One`, providerID: id }]]) as Provider["models"],
})
const down = () => json({ message: "down" }, { status: 500 })
const asked = (rig: PromptRig, path: string) => rig.paths.filter((item) => item === path).length

// Answers one path when the test says so; `answers` holds what each request in turn gets.
function held(path: string, ...answers: (() => Response)[]) {
  const gates = answers.map(() => Promise.withResolvers<void>())
  let requests = 0
  const fetch: FetchHandler = async (url) => {
    if (url.pathname !== path) return
    const request = Math.min(requests++, answers.length - 1)
    await gates[request].promise
    return answers[request]()
  }
  return { fetch, release: (request: number) => gates[request].resolve() }
}

// Draws until the text is there; nothing is typed meanwhile.
async function drawn(rig: PromptRig, text: string) {
  const timer = setInterval(() => rig.renderer.requestRender(), 20)
  try {
    await wait(() => rig.frame().includes(text))
  } finally {
    clearInterval(timer)
  }
}

async function type(rig: PromptRig, text: string) {
  for (const char of text) await rig.press(char)
}

test("a start asks for none of the lists that only a menu or dialog shows", async () => {
  await withPrompt(async (rig) => {
    await type(rig, "hello")
    const lists = ["location", "agent", "command", "integration", "model", "provider", "reference", "skill"]
    expect(rig.paths.filter((path) => lists.includes(path.replace("/api/", "")))).toEqual([])
    expect(rig.paths).not.toContain("/provider")
    expect(rig.paths).not.toContain("/provider/auth")
  })
})

test("the first @ loads the references, says so, and shows them without another key", async () => {
  const references = held("/api/reference", () => json({ location, data: [docs] }))
  await withPrompt(
    async (rig) => {
      await rig.press("@")
      await drawn(rig, "Loading references")
      await type(rig, "do")
      expect(rig.text()).toBe("@do")
      references.release(0)
      await drawn(rig, "@docs")
      expect(rig.frame()).not.toContain("Loading references")
      await rig.press("\x1b")
      await rig.press("\x03")
      await rig.press("@")
      await drawn(rig, "@docs")
      expect(asked(rig, "/api/reference")).toBe(1)
    },
    { fetch: references.fetch },
  )
})

test("references that arrive late leave the cursor on the item it was moved to", async () => {
  const references = held("/api/reference", () => json({ location, data: [docs] }))
  await withPrompt(
    async (rig) => {
      await rig.press("@")
      await drawn(rig, "@second")
      await rig.press("\x1b[B")
      references.release(0)
      await drawn(rig, "@docs")
      await rig.press("\r")
      expect(rig.text().trim()).toBe("@second")
    },
    {
      fetch: async (url, request) => {
        if (url.pathname !== "/agent") return references.fetch(url, request)
        const agent = (name: string, mode: string) => ({ name, mode, permission: [], options: {}, hidden: false })
        return json([agent("build", "primary"), agent("first", "subagent"), agent("second", "subagent")])
      },
    },
  )
})

test("commands that arrive late leave the cursor of the / menu on its item", async () => {
  const command = (name: string) => ({ name, template: "", hints: [] })
  // Listed between the other two, and longer than every name the terminal has itself.
  const long = "zz-three-with-a-name-that-widens-the-whole-list"
  let commands = [command("zz-one"), command("zz-two")]
  await withPrompt(
    async (rig) => {
      await rig.press("/")
      await drawn(rig, "/")
      // Up from the first item goes to the last one.
      await rig.press("\x1b[A")
      await drawn(rig, "/zz-two")
      commands = [...commands, command(long)]
      rig.emit({
        directory,
        project: "proj_test",
        payload: { id: "evt_disposed", type: "server.instance.disposed", properties: { directory } },
      })
      await drawn(rig, long)
      await rig.press("\r")
      expect(rig.text()).toBe("/zz-two ")
    },
    { fetch: (url) => (url.pathname === "/command" ? json(commands) : undefined) },
  )
})

test("references that failed to load are asked for again by the next @", async () => {
  const references = held("/api/reference", down, () => json({ location, data: [docs] }))
  references.release(0)
  references.release(1)
  await withPrompt(
    async (rig) => {
      await rig.press("@")
      await drawn(rig, "Could not load references")
      await rig.press("\x1b")
      await rig.press("\x03")
      await rig.press("@")
      await drawn(rig, "@docs")
      expect(asked(rig, "/api/reference")).toBe(2)
    },
    { fetch: references.fetch },
  )
})

test("the connect dialog loads its providers, says so, and keeps what was typed meanwhile", async () => {
  const all = [provider("acme", "Acme"), provider("zeta", "Zeta")]
  const providers = held("/provider", () => json({ all, default: {}, connected: [] }))
  await withPrompt(
    async (rig) => {
      rig.api.keymap.dispatchCommand("provider.connect")
      await drawn(rig, "Loading providers")
      expect(rig.frame()).not.toContain("Custom provider")
      await type(rig, "zet")
      providers.release(0)
      await drawn(rig, "Zeta")
      expect(rig.frame()).not.toContain("Acme")
      await rig.press("\x1b")
      await wait(() => !rig.api.ui.dialog.open)
      rig.api.keymap.dispatchCommand("provider.connect")
      await drawn(rig, "Acme")
      expect([asked(rig, "/provider"), asked(rig, "/provider/auth")]).toEqual([1, 1])
    },
    { fetch: providers.fetch },
  )
})

test("providers that failed to load are asked for again when the connect dialog opens again", async () => {
  const providers = held("/provider", down, () => json({ all: [provider("acme", "Acme")], default: {}, connected: [] }))
  providers.release(0)
  providers.release(1)
  await withPrompt(
    async (rig) => {
      rig.api.keymap.dispatchCommand("provider.connect")
      await drawn(rig, "Could not load the providers")
      // An ID can still be typed by hand.
      expect(rig.frame()).toContain("Custom provider")
      await rig.press("\x1b")
      await wait(() => !rig.api.ui.dialog.open)
      rig.api.keymap.dispatchCommand("provider.connect")
      await drawn(rig, "Acme")
      expect(rig.frame()).not.toContain("Could not load")
      expect(asked(rig, "/provider")).toBe(2)
    },
    { fetch: providers.fetch },
  )
})

test("providers are listed when only their sign-in methods failed to load", async () => {
  const methods = held("/provider/auth", down, () => json({}))
  methods.release(0)
  methods.release(1)
  await withPrompt(
    async (rig) => {
      rig.api.keymap.dispatchCommand("provider.connect")
      await drawn(rig, "ways to sign in are missing")
      expect(rig.frame()).toContain("Acme")
      await rig.press("\x1b")
      await wait(() => !rig.api.ui.dialog.open)
      rig.api.keymap.dispatchCommand("provider.connect")
      await wait(() => asked(rig, "/provider/auth") === 2)
      await drawn(rig, "Acme")
      expect(rig.frame()).not.toContain("are missing")
    },
    {
      fetch: (url, request) =>
        url.pathname === "/provider"
          ? json({ all: [provider("acme", "Acme")], default: {}, connected: [] })
          : methods.fetch(url, request),
    },
  )
})

test("the model picker says when the providers to connect did not load", async () => {
  const providers = held("/provider", down, () => json({ all: [provider("acme", "Acme")], default: {}, connected: [] }))
  providers.release(0)
  providers.release(1)
  // Only the free models of OpenCode's own provider, so nothing is connected.
  const free = provider("opencode", "OpenCode")
  free.models = { free: { ...free.models["opencode-1"], id: "free", name: "Free", cost: { input: 0, output: 0, cache: { read: 0, write: 0 } } } }
  await withPrompt(
    async (rig) => {
      rig.api.keymap.dispatchCommand("model.list")
      await drawn(rig, "not loaded, reopen to retry")
      await rig.press("\x1b")
      await wait(() => !rig.api.ui.dialog.open)
      rig.api.keymap.dispatchCommand("model.list")
      await drawn(rig, "Acme")
      expect(rig.frame()).not.toContain("not loaded")
    },
    {
      fetch: (url, request) =>
        url.pathname === "/config/providers"
          ? json({ providers: [free], default: { opencode: "free" } })
          : providers.fetch(url, request),
    },
  )
})

test("a provider connected in the dialog shows its models in the picker right away", async () => {
  let connected = false
  await withPrompt(
    async (rig) => {
      rig.api.keymap.dispatchCommand("provider.connect")
      await drawn(rig, "Acme")
      await type(rig, "acme")
      await rig.press("\r")
      await drawn(rig, "API key")
      await type(rig, "key-for-a-test")
      await rig.press("\r")
      await drawn(rig, "Acme One")
      expect(connected).toBe(true)
      // The dialog's own list is read again too, for its mark on connected providers.
      await wait(() => asked(rig, "/provider") === 2)
    },
    {
      fetch: (url, request) => {
        if (url.pathname === "/auth/acme" && request.method === "PUT") {
          connected = true
          return json(true)
        }
        if (url.pathname === "/instance/dispose") return json(true)
        if (url.pathname === "/provider")
          return json({ all: [provider("acme", "Acme")], default: {}, connected: connected ? ["acme"] : [] })
        if (url.pathname === "/config/providers" && connected)
          return json({ providers: [provider("test", "Test"), provider("acme", "Acme")], default: { test: "test-1" } })
      },
    },
  )
})
