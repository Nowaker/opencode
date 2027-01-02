import { expect, setDefaultTimeout, spyOn, test } from "bun:test"
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import path from "node:path"
import type { TuiPluginApi } from "@opencode-ai/plugin/tui"
import { InstantPrompt } from "../../src/instant"
import { transfer, type StartupDraft } from "../../src/instant/startup-draft"
import { TuiLayout } from "../../src/layout"
import { tmpdir } from "../fixture/fixture"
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
  const into: string[] = []
  const creating = { asked: false, wait: Promise.resolve() }
  const fetch = async (url: URL, request: Request) => {
    if (url.pathname === "/agent") {
      await loaded.promise
      return json(agents)
    }
    const created = { id: sessionID, title: "New", slug: sessionID, projectID: "proj_test", directory: "/", version: "0", time: { created: 1, updated: 1 } }
    if (request.method === "GET" && url.pathname === `/session/${sessionID}`) return json(created)
    if (request.method === "GET" && url.pathname.startsWith(`/session/${sessionID}/`)) return json([])
    if (request.method !== "POST") return
    if (url.pathname === "/session") {
      creating.asked = true
      await creating.wait
    }
    if (url.pathname === "/session") return json(created)
    if (!url.pathname.endsWith("/message")) return
    const body: { parts: { type: string; text?: string }[] } = await request.json()
    into.push(url.pathname.split("/")[2])
    sends.push(body.parts.flatMap((part) => part.text ?? []).join(""))
    return json({})
  }
  return { sends, into, fetch, creating, load: () => loaded.resolve() }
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

const inSession = (api: TuiPluginApi, id: string) => {
  const route = api.route.current
  return route.name === "session" && route.params?.sessionID === id && api.prompt.snapshot().ready
}
const home = async (api: TuiPluginApi) => {
  api.route.navigate("home")
  await wait(() => api.route.current.name === "home" && api.prompt.snapshot().ready)
}

test.each([
  ["--session", { sessionID: opened }],
  ["--continue", { continue: true }],
])("--prompt with %s goes out once, in that session, and not again when it or the home screen is opened", async (_, args) => {
  const run = launch()
  await withPrompt(async (rig) => {
    await wait(() => run.sends.length > 0 && inSession(rig.api, opened))
    await home(rig.api)
    await rig.settle()
    expect(rig.text()).toBe("")
    rig.api.route.navigate("session", { sessionID: opened })
    await wait(() => inSession(rig.api, opened))
    await rig.settle()
    expect([rig.text(), run.sends, run.into, run.creating.asked]).toEqual(["", ["say hello"], [opened], false])
  }, { prompt: "say hello", args, fetch: run.fetch, starting: async () => run.load() })
})

test("--prompt with --session joins what was typed while OpenCode loaded, and waits for an Enter", async () => {
  const run = launch()
  await withPrompt(async (rig) => {
    await wait(() => rig.text().includes("say hello"))
    await wait(() => rig.frame().includes("was not sent"))
    expect([rig.text(), run.sends]).toEqual(["say hello\n\n--\n\nmine", []])
    await rig.press("\r")
    await wait(() => run.sends.length > 0)
    expect([run.sends, run.into]).toEqual([["say hello\n\n--\n\nmine"], [opened]])
  }, {
    prompt: "say hello", args: { sessionID: opened }, fetch: run.fetch,
    async starting({ api, press }) {
      await wait(() => api.route.current.name === "session" && api.prompt.snapshot().visible)
      press("mine")
      await holds(api, "mine")
      run.load()
    },
  })
})

test("--prompt with --session is not sent once the session was left before it had loaded", async () => {
  const run = launch()
  await withPrompt(async (rig) => {
    expect(await rig.settle()).toContain("was not sent")
    expect(rig.text()).toBe("say hello")
    rig.api.route.navigate("session", { sessionID: opened })
    await wait(() => inSession(rig.api, opened))
    await rig.settle()
    // The box is the person's now: the text goes along, and waits for an Enter.
    expect([rig.text(), run.creating.asked, run.sends]).toEqual(["say hello", false, []])
  }, {
    prompt: "say hello", args: { sessionID: opened }, fetch: run.fetch,
    async starting({ api }) {
      await wait(() => api.route.current.name === "session" && api.prompt.snapshot().visible)
      api.route.navigate("home")
      await wait(() => api.route.current.name === "home")
      run.load()
    },
  })
})

test.each([true, false])("--prompt with --session and --fork goes into the fork, and nowhere without one (made: %p)", async (made) => {
  const run = launch()
  const forked = Promise.withResolvers<void>()
  const fork = "ses_forked"
  await withPrompt(async (rig) => {
    await wait(() => rig.paths.includes(`/session/${opened}/fork`))
    await rig.settle()
    expect([rig.text(), run.creating.asked, run.sends]).toEqual(["", false, []])
    forked.resolve()
    await wait(() => made ? run.sends.length > 0 : rig.frame().includes("Failed to fork"))
    await rig.settle()
    expect([run.sends, run.into, run.creating.asked]).toEqual(made ? [["say hello"], [fork], false] : [[], [], false])
  }, {
    prompt: "say hello", args: { sessionID: opened, fork: true }, starting: async () => run.load(),
    async fetch(url, request) {
      const info = { id: fork, title: "Fork", slug: fork, projectID: "proj_test", directory: "/", version: "0", time: { created: 1, updated: 1 } }
      if (url.pathname.endsWith("/fork")) {
        await forked.promise
        return made ? json(info) : json({ name: "UnknownError", data: { message: "not forked" } }, { status: 500 })
      }
      if (request.method === "GET" && url.pathname === `/session/${fork}`) return json(info)
      if (request.method === "GET" && url.pathname.startsWith(`/session/${fork}/`)) return json([])
      return run.fetch(url, request)
    },
  })
})

test.each([
  { then: "typed on", bytes: [" more"], left: "say hello too more" },
  { then: "emptied", bytes: ["\x15"], left: "" },
])("an Enter while --prompt goes out sends nothing once the text was $then after it", async ({ bytes, left }) => {
  const run = launch()
  const created = Promise.withResolvers<void>()
  run.creating.wait = created.promise
  await withPrompt(async (rig) => {
    await wait(() => run.creating.asked)
    for (const char of " too") await rig.press(char)
    await rig.press("\r")
    for (const char of bytes.flatMap((text) => [...text])) await rig.press(char)
    expect(rig.text()).toBe(left)
    created.resolve()
    await rig.settle()
    expect([run.sends, rig.text()]).toEqual([[], left])
  }, { prompt: "say hello", fetch: run.fetch, starting: async () => run.load() })
})

test.each([
  ["the home screen", undefined],
  ["a session", { sessionID: opened }],
])("--prompt on %s is not sent again by Restart after a crash", async (_, args) => {
  const run = launch()
  await withPrompt(async (rig) => {
    await wait(() => run.sends.length > 0)
    rig.api.ui.dialog.replace(() => {
      throw new Error("crashed on purpose")
    })
    expect(await rig.settle()).toContain("Restart")
    await rig.press("r")
    // The API of the rig is that of the start that crashed, so the screen tells.
    const started = async () => {
      const frame = await rig.settle()
      return !frame.includes("Restart") && frame.includes("Build")
    }
    while (!(await started())) await Bun.sleep(10)
    for (let turn = 0; turn < 5; turn++) await rig.settle()
    expect(run.sends).toEqual(["say hello"])
  }, { prompt: "say hello", args, fetch: run.fetch, starting: async () => run.load() })
})

test("--prompt whose home screen was left before OpenCode had loaded, and sent elsewhere with Enter, does not go out again by itself", async () => {
  const run = launch()
  await withPrompt(async (rig) => {
    await wait(() => inSession(rig.api, opened))
    expect([rig.text(), run.sends]).toEqual(["say hello", []])
    await rig.press("\r")
    await wait(() => run.sends.length > 0)
    await home(rig.api)
    await rig.settle()
    for (const char of "say hello") await rig.press(char)
    await rig.settle()
    expect([rig.text(), run.sends, run.into]).toEqual(["say hello", ["say hello"], [opened]])
  }, {
    prompt: "say hello", fetch: run.fetch,
    async starting({ api, render }) {
      await holds(api, "say hello")
      api.route.navigate("session", { sessionID: opened })
      await wait(() => api.route.current.name === "session")
      await turns(render)
      run.load()
    },
  })
})

test("the up arrow after ctrl+n brings --prompt back without sending it", async () => {
  const run = launch()
  await withPrompt(async (rig) => {
    await wait(() => run.sends.length > 0 && rig.api.route.current.name === "session")
    await rig.press("\x0e")
    await wait(() => rig.api.route.current.name === "home" && rig.api.prompt.snapshot().ready)
    await rig.settle()
    await rig.press("\x1b[A")
    await wait(() => rig.text() === "say hello")
    await rig.settle()
    // One that went out by itself would be a message of its own before this one.
    await rig.press("\x1b[F")
    await rig.press("!")
    await rig.press("\r")
    await wait(() => run.sends.length > 1)
    expect(run.sends).toEqual(["say hello", "say hello!"])
  }, { prompt: "say hello", config: { keybinds: { session_new: "ctrl+n" } }, fetch: run.fetch, starting: async () => run.load() })
})

test("--prompt for a subagent's session, whose screen has no prompt, waits on the home screen for an Enter", async () => {
  const run = launch()
  await withPrompt(async (rig) => {
    expect(await rig.settle()).toContain("was not sent. The home")
    await home(rig.api)
    await wait(() => rig.text() === "say hello")
    await rig.press("\r")
    await wait(() => rig.frame().includes("Not sent: this is the text given with --prompt"))
    expect([run.creating.asked, run.sends]).toEqual([false, []])
    await rig.press("\x1b[F")
    await rig.press("\r")
    await wait(() => run.sends.length > 0)
    expect(run.sends).toEqual(["say hello"])
  }, {
    prompt: "say hello", args: { sessionID: opened }, session: { parentID: "ses_parent" }, fetch: run.fetch, noPrompt: true,
    starting: async ({ api }) => {
      run.load()
      await wait(() => api.route.current.name === "session")
    },
  })
})

test("--prompt with --session is in the box after another prompt was sent while the session loaded", async () => {
  const run = launch()
  const history = Promise.withResolvers<void>()
  await withPrompt(async (rig) => {
    for (const char of "mine") await rig.press(char)
    await rig.press("\r")
    await wait(() => run.sends.length > 0)
    expect(await rig.settle()).toContain("was not sent. It is in")
    expect(rig.text()).toBe("say hello")
    history.resolve()
    await rig.settle()
    expect([rig.text(), run.sends, run.into]).toEqual(["say hello", ["mine"], [opened]])
  }, {
    prompt: "say hello", args: { sessionID: opened }, starting: async () => run.load(),
    async fetch(url, request) {
      if (request.method === "GET" && url.pathname === `/session/${opened}/message`) await history.promise
      return run.fetch(url, request)
    },
  })
})

const line = (input: string) => JSON.stringify({ input, parts: [] }) + "\n"

test.each([
  { read: "what the file holds", answer: (file: string) => file, recalled: ["say hello", "second", "first"] },
  { read: "nothing, although the file has a history", answer: () => "", recalled: ["say hello"] },
  {
    read: "the very same prompt further up",
    answer: (file: string, path: string) => readFileSync(path, "utf8").slice(file.length) + file,
    recalled: ["say hello", "second", "first", "first"],
  },
])("a prompt sent before the history was read stays, and so does the file, when the read gives $read", async ({ answer, recalled }) => {
  const persistence = await import("../../src/util/persistence")
  const before = line("first") + line("second")
  const release = Promise.withResolvers<void>()
  let path = ""
  const read = spyOn(persistence, "readText").mockImplementation(async (file) => {
    if (!file.endsWith("prompt-history.jsonl")) return Bun.file(file).text()
    if (path) return Bun.file(file).text()
    path = file
    await Bun.write(file, before)
    await release.promise
    return answer(before, path)
  })
  const run = launch()
  try {
    await withPrompt(async (rig) => {
      await wait(() => run.sends.length > 0)
      const saved = () => Bun.file(path).text()
      while (!(await saved()).includes("say hello")) await Bun.sleep(5)
      await wait(() => inSession(rig.api, sessionID))
      release.resolve()
      await rig.settle()
      await home(rig.api)
      for (const text of recalled) {
        await rig.press("\x1b[A")
        expect(rig.text()).toBe(text)
      }
      expect((await saved()).split("\n").filter(Boolean).map((entry) => JSON.parse(entry).input)).toEqual(["first", "second", "say hello"])
    }, { prompt: "say hello", fetch: run.fetch, starting: async () => run.load() })
  } finally {
    read.mockRestore()
  }
})

test("why a session could not be opened stays readable above what became of --prompt", async () => {
  const run = launch()
  await withPrompt(async (rig) => {
    await wait(() => rig.text() === "say hello")
    const shown = await rig.settle()
    expect(shown).toContain("Session not found")
    expect(shown).toContain("was not sent")
  }, {
    prompt: "say hello", args: { sessionID: "ses_gone" },
    fetch: (url, request) => url.pathname === "/session/ses_gone" ? new Response("null", { headers: { "content-type": "application/json" } }) : run.fetch(url, request),
    starting: async () => run.load(),
  })
})

test("a prompt that did not go out after its session was made leaves no second, empty one behind", async () => {
  const run = launch()
  const made = Promise.withResolvers<void>()
  run.creating.wait = made.promise
  await withPrompt(async (rig) => {
    await rig.press("one")
    await rig.press("\r")
    await wait(() => run.creating.asked)
    await rig.press("\x15")
    made.resolve()
    await rig.settle()
    expect([rig.text(), run.sends]).toEqual(["", []])
    run.creating.asked = false
    await rig.press("two")
    await rig.press("\r")
    await wait(() => run.sends.length > 0)
    expect([run.sends, run.into, run.creating.asked]).toEqual([["two"], [sessionID], false])
  }, { home: true, fetch: run.fetch, starting: async () => run.load() })
})

test.each([
  ["the home screen", undefined, sessionID],
  ["a session", { sessionID: opened }, opened],
])("--prompt with Windows line endings goes out on %s", async (_, args, target) => {
  const run = launch()
  await withPrompt(async (rig) => {
    await wait(() => run.sends.length > 0)
    await rig.settle()
    expect([run.sends, run.into]).toEqual([["first line\nsecond line"], [target]])
  }, { prompt: "first line\r\nsecond line", args, fetch: run.fetch, starting: async () => run.load() })
})

test("--prompt with --continue and no session to continue goes into a new one, also when the sessions load late", async () => {
  const run = launch()
  await withPrompt(async (rig) => {
    await wait(() => run.sends.length > 0)
    await rig.settle()
    expect([run.sends, run.into]).toEqual([["say hello"], [sessionID]])
  }, {
    prompt: "say hello", args: { continue: true }, starting: async () => run.load(),
    fetch: (url, request) => request.method === "GET" && url.pathname === "/session" ? json([]) : run.fetch(url, request),
  })
})

// OpenCode takes no draft from Vibeterm at a start with `--prompt`: this is what holds if the two ever meet.
async function withDraft(
  target: string | null,
  body: (give: (last: Partial<StartupDraft>) => Promise<string>) => Promise<void>,
) {
  await using tmp = await tmpdir()
  const offer: StartupDraft = {
    version: 1, handoffID: "handoff", phase: "offer", revision: 0, sessionID: target, draftID: "draft", text: "a draft", caret: 7, submit: false,
  }
  const state = transfer(tmp.path, target)
  const transfers = [state]
  const claimDraft = spyOn(InstantPrompt, "claimDraft").mockImplementation((id) => (id === target ? transfers.shift() : undefined))
  try {
    await body(async (last) => {
      const draft = { ...offer, ...last }
      writeFileSync(path.join(tmp.path, ".request"), JSON.stringify(draft), { mode: 0o600 })
      renameSync(path.join(tmp.path, ".request"), path.join(tmp.path, "startup-draft.request.json"))
      const receipt = path.join(tmp.path, "startup-draft.receipt.json")
      const read = () => existsSync(receipt) ? JSON.parse(readFileSync(receipt, "utf8")) : undefined
      await wait(() => read()?.phase === draft.phase)
      return read().status
    })
  } finally {
    claimDraft.mockRestore()
  }
}

test("--prompt on the home screen wins over a draft Vibeterm hands over, which stays with Vibeterm", async () => {
  const run = launch()
  await withDraft(null, (give) => withPrompt(async (rig) => {
    await wait(() => run.sends.length > 0)
    await rig.settle()
    expect([run.sends, run.into]).toEqual([["say hello"], [sessionID]])
  }, {
    prompt: "say hello", fetch: run.fetch,
    async starting({ api }) {
      await holds(api, "say hello")
      expect(await give({})).toBe("conflict")
      expect(api.prompt.read().input).toBe("say hello")
      run.load()
    },
  }))
})

test("--prompt with --session joins a draft Vibeterm hands over, and neither is sent without an Enter", async () => {
  const run = launch()
  const both = "say hello\n\n--\n\na draft"
  await withDraft(opened, (give) => withPrompt(async (rig) => {
    await wait(() => rig.text() === both)
    await wait(() => rig.frame().includes("was not sent"))
    // Vibeterm hears that its last text was not taken and keeps it.
    expect(await give({ phase: "commit", revision: 1, text: "a draft, finished", caret: 17, submit: true })).toBe("conflict")
    await rig.settle()
    expect([rig.text(), run.sends]).toEqual([both, []])
    await rig.press("\r")
    await wait(() => run.sends.length > 0)
    expect([run.sends, run.into]).toEqual([[both], [opened]])
  }, {
    prompt: "say hello", args: { sessionID: opened }, fetch: run.fetch,
    async starting({ api }) {
      await wait(() => api.route.current.name === "session" && api.prompt.snapshot().visible)
      expect(await give({})).toBe("accepted")
      run.load()
    },
  }))
})

test.each([
  { then: "Enter", enter: true, left: "" },
  { then: "no Enter", enter: false, left: "a draft, longer" },
])("a handed-over draft that is edited while it goes out is sent as edited, once, and only with an Enter: $then", async ({ enter, left }) => {
  const run = launch()
  const created = Promise.withResolvers<void>()
  run.creating.wait = created.promise
  await withDraft(null, (give) => withPrompt(async (rig) => {
    await wait(() => run.creating.asked)
    for (const char of ", longer") await rig.press(char)
    if (enter) await rig.press("\r")
    expect([rig.text(), run.sends]).toEqual(["a draft, longer", []])
    created.resolve()
    if (enter) await wait(() => run.sends.length > 0)
    await rig.settle()
    expect([run.sends, rig.text()]).toEqual([enter ? ["a draft, longer"] : [], left])
  }, {
    home: true, fetch: run.fetch,
    async starting() {
      expect(await give({})).toBe("accepted")
      expect(await give({ phase: "commit", revision: 1, submit: true })).toBe("accepted")
      run.load()
    },
  }))
})

test("on the home screen Enter on a first text starts no session, and the final text that comes with its Enter goes out once", async () => {
  const run = launch()
  await withDraft(null, (give) => withPrompt(async (rig) => {
    await rig.press("\r")
    await wait(() => rig.frame().includes(TuiLayout.StartupNotice.unconfirmed))
    await rig.settle()
    expect([rig.text(), run.creating.asked, run.sends]).toEqual(["a draft", false, []])
    expect(await give({ phase: "commit", revision: 1, text: "a draft, finished", caret: 17, submit: true })).toBe("accepted")
    await wait(() => run.sends.length > 0)
    await rig.settle()
    expect([run.sends, rig.text()]).toEqual([["a draft, finished"], ""])
  }, {
    home: true, fetch: run.fetch,
    async starting() {
      expect(await give({})).toBe("accepted")
      run.load()
    },
  }))
})
