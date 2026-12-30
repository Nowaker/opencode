import { expect, setDefaultTimeout, test } from "bun:test"
import type { TuiPluginApi } from "@opencode-ai/plugin/tui"
import { wait, withPrompt } from "../fixture/prompt-app"
import { json } from "../fixture/tui-sdk"

setDefaultTimeout(30_000)

const sessionID = "ses_startup_prompt"
// The session `withPrompt` serves.
const opened = "ses_prompt_app"
const agents = [{ name: "build", mode: "primary", permission: [], options: {}, hidden: false }]

/** A TUI started with `--prompt`, whose agents arrive when the test lets them. */
function launch() {
  const loaded = Promise.withResolvers<void>()
  const sends: string[] = []
  const creating = { asked: false, wait: Promise.resolve() }
  const fetch = async (url: URL, request: Request) => {
    if (url.pathname === "/agent") {
      await loaded.promise
      return json(agents)
    }
    if (request.method !== "POST") return
    if (url.pathname === "/session") {
      creating.asked = true
      await creating.wait
    }
    if (url.pathname === "/session") return json({
      id: sessionID, title: "New", slug: sessionID, projectID: "proj_test", directory: "/", version: "0", time: { created: 1, updated: 1 },
    })
    if (!url.pathname.endsWith("/message")) return
    const body: { parts: { type: string; text?: string }[] } = await request.json()
    sends.push(body.parts.flatMap((part) => part.text ?? []).join(""))
    return json({})
  }
  return { sends, fetch, creating, load: () => loaded.resolve() }
}

const holds = (api: TuiPluginApi, text: string) => wait(() => api.prompt.read().input === text)
const turns = async (render: () => Promise<void>) => { for (let turn = 0; turn < 20; turn++) await render() }

test("--prompt goes out once, as soon as a prompt that was locked while OpenCode loaded is free again", async () => {
  const run = launch()
  await withPrompt(async (rig) => {
    await wait(() => run.sends.length > 0)
    rig.api.route.navigate("home")
    await wait(() => rig.api.route.current.name === "home" && rig.api.prompt.snapshot().ready)
    for (const char of "say hello") await rig.press(char)
    expect(rig.text()).toBe("say hello")
    expect(run.sends).toEqual(["say hello"])
  }, {
    prompt: "say hello", fetch: run.fetch,
    async starting({ api, render }) {
      await holds(api, "say hello")
      const locked = api.prompt.seal!()
      if (locked.status !== "sealed") throw new Error(`the prompt could not be locked: ${locked.reason}`)
      run.load()
      await wait(() => api.state.provider.length > 0)
      await turns(render)
      expect([run.sends, api.prompt.read().input]).toEqual([[], "say hello"])
      locked.seal.release()
    },
  })
})

test.each(["/nothing", "look at @src"])("--prompt %j goes out as text, although it opens the autocomplete", async (prompt) => {
  const run = launch()
  await withPrompt(async () => {
    await wait(() => run.sends.length > 0)
    expect(run.sends).toEqual([prompt])
  }, {
    prompt, fetch: run.fetch,
    async starting({ api, render }) {
      await holds(api, prompt)
      await turns(render)
      run.load()
    },
  })
})

test("--prompt that was edited while OpenCode loaded is not sent, not even once it reads the same again", async () => {
  const run = launch()
  await withPrompt(async (rig) => {
    expect(rig.text()).toBe("say hello")
    await rig.settle()
    expect(run.sends).toEqual([])
    await rig.press("\r")
    await wait(() => run.sends.length > 0)
    expect(run.sends).toEqual(["say hello"])
  }, {
    prompt: "say hello", fetch: run.fetch,
    async starting({ api, press, render }) {
      await holds(api, "say hello")
      press("x")
      await holds(api, "say hellox")
      press("\x7f")
      await holds(api, "say hello")
      run.load()
      await turns(render)
    },
  })
})

test.each([true, false])("what is typed while --prompt goes out is sent with it on Enter, and stays without (Enter: %p)", async (enter) => {
  const run = launch()
  const created = Promise.withResolvers<void>()
  run.creating.wait = created.promise
  await withPrompt(async (rig) => {
    await wait(() => run.creating.asked)
    for (const char of " too") await rig.press(char)
    if (enter) await rig.press("\r")
    created.resolve()
    if (enter) await wait(() => run.sends.length > 0)
    await rig.settle()
    expect([run.sends, rig.text()]).toEqual(enter ? [["say hello too"], ""] : [[], "say hello too"])
  }, { prompt: "say hello", fetch: run.fetch, starting: async () => run.load() })
})

test.each([
  ["--session", { sessionID: opened }],
  ["--continue", { continue: true }],
])("--prompt with %s never goes out on the home screen, into a new session", async (_, args) => {
  const run = launch()
  await withPrompt(async (rig) => {
    await wait(() => {
      const route = rig.api.route.current
      return route.name === "session" && route.params?.sessionID === opened && rig.api.prompt.snapshot().ready
    })
    rig.api.route.navigate("home")
    await wait(() => rig.api.route.current.name === "home" && rig.api.prompt.snapshot().ready)
    await rig.settle()
    expect([rig.text(), run.creating.asked, run.sends]).toEqual(["", false, []])
  }, { prompt: "say hello", args, fetch: run.fetch, starting: async () => run.load() })
})

test("--prompt with --session and --fork does not start a new session while the fork is being made", async () => {
  const run = launch()
  const forked = Promise.withResolvers<void>()
  await withPrompt(async (rig) => {
    await wait(() => rig.paths.includes(`/session/${opened}/fork`))
    await rig.settle()
    expect([rig.text(), run.creating.asked, run.sends]).toEqual(["", false, []])
    forked.resolve()
  }, {
    prompt: "say hello", args: { sessionID: opened, fork: true }, starting: async () => run.load(),
    async fetch(url, request) {
      if (!url.pathname.endsWith("/fork")) return run.fetch(url, request)
      await forked.promise
      return json({ name: "UnknownError", data: { message: "not forked" } }, { status: 500 })
    },
  })
})
