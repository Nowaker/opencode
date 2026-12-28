import { expect, setDefaultTimeout, test } from "bun:test"
import { json } from "../../fixture/tui-sdk"
import { wait, withPrompt, type PromptRig } from "../../fixture/prompt-app"
import { directory } from "../../fixture/tui-sdk"
import type { BuiltinTuiPlugin } from "../../../src/feature-plugins/builtins"
import SidebarMcp from "../../../src/feature-plugins/sidebar/mcp"

// The first test in the file also pays for starting the whole app.
setDefaultTimeout(60_000)

const parentID = "ses_prompt_app"
const base = { projectID: "proj_test", directory, version: "0.0.0-test" }
const older = {
  ...base,
  id: "ses_child_older",
  slug: "ses_child_older",
  parentID,
  title: "Older task (@explore subagent)",
  time: { created: 1_700_000_001_000, updated: 1_700_000_003_000 },
}
const newer = {
  ...base,
  id: "ses_child_newer",
  slug: "ses_child_newer",
  parentID,
  title: "Newer task (@explore subagent)",
  permission: [{ permission: "*", pattern: "*", action: "deny" }],
  time: { created: 1_700_000_002_000, updated: 1_700_000_005_000 },
}
const parent = {
  ...base,
  id: parentID,
  slug: parentID,
  title: "Prompt app",
  time: { created: 1_700_000_000_000, updated: 1_700_000_000_000 },
}
const children = [older, newer]

// A finished turn: a prompt and the step that answered it.
const turn = (sessionID: string) => [
  {
    info: { id: `msg_${sessionID}_1`, sessionID, role: "user", agent: "explore", model: { providerID: "test", modelID: "model" }, time: { created: 1_700_000_001_000 } },
    parts: [
      { id: `prt_${sessionID}_1`, sessionID, messageID: `msg_${sessionID}_1`, type: "text", text: "look around" },
    ],
  },
  {
    info: {
      id: `msg_${sessionID}_2`,
      sessionID,
      role: "assistant",
      parentID: `msg_${sessionID}_1`,
      agent: "explore",
      mode: "explore",
      modelID: "model",
      providerID: "test",
      path: { cwd: directory, root: directory },
      cost: 0,
      tokens: { input: 1000, output: 200, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: 1_700_000_001_100, completed: 1_700_000_089_100 },
    },
    parts: [
      { id: `prt_${sessionID}_2`, sessionID, messageID: `msg_${sessionID}_2`, type: "text", text: "done looking" },
    ],
  },
]

function subagents(options: { runtime?: number; sent?: { sessionID: string; body: { agent?: string } }[] } = {}) {
  return async (url: URL, request: Request) => {
    if (url.pathname === "/session/status") return json({})
    if (url.pathname === "/agent")
      return json([
        { name: "build", mode: "primary", permission: [], options: {}, hidden: false },
        { name: "explore", mode: "subagent", permission: [], options: {}, hidden: false },
      ])
    if (url.pathname === "/mcp") return json({ github: { status: "connected" } })
    if (url.pathname === "/config/providers")
      return json({
        providers: [
          {
            id: "test",
            name: "Test",
            source: "config",
            env: [],
            options: {},
            models: {
              model: { id: "model", name: "Model", providerID: "test", limit: { context: 100_000, output: 1_000 } },
            },
          },
        ],
        default: { test: "model" },
      })
    if (url.pathname.endsWith("/runtime")) return json({ ms: options.runtime ?? 88_000 })
    for (const child of children) {
      if (url.pathname === `/session/${child.id}`) return json(child)
      if (url.pathname === `/session/${child.id}/message` && request.method === "POST") {
        options.sent?.push({ sessionID: child.id, body: await request.clone().json() })
        return json({})
      }
      if (url.pathname === `/session/${child.id}/message`) return json(turn(child.id))
      if (url.pathname === `/session/${child.id}/todo` || url.pathname === `/session/${child.id}/diff`) return json([])
    }
    if (url.pathname === `/session/${parentID}/children`) return json(children)
    if (url.pathname === "/session")
      return json([
        parent,
        ...children,
      ])
  }
}

// Opens a session and renders until `what` shows, failing with the last frame when it never does.
async function open(rig: PromptRig, sessionID: string, what: (frame: string) => boolean) {
  rig.api.route.navigate("session", { sessionID })
  const frames = { last: "" }
  await wait(() => {
    void rig.settle().then((frame) => (frames.last = frame))
    return what(frames.last)
  }).catch((error) => {
    throw new Error(`${error.message}; last frame:\n${frames.last}`)
  })
  return rig.settle()
}

const line = (frame: string, text: string) => frame.split("\n").find((row) => row.includes(text)) ?? ""

test("by default a subagent keeps opencode's header row, without a prompt or sidebar", async () => {
  await withPrompt(
    async (rig) => {
      const frame = await open(rig, newer.id, (frame) => frame.includes("done looking"))
      expect(frame).toMatch(/Explore \(2 of 2\)/)
      expect(frame).toContain("Parent")
      expect(frame).not.toContain("Subagent 2 of 2")
      expect(frame).not.toContain("Newer task (@explore subagent)")
    },
    { width: 160, fetch: subagents() },
  )
})

test("subagent.prompt gives the subagent the session prompt in place of its header row", async () => {
  await withPrompt(
    async (rig) => {
      const frame = await open(rig, older.id, (frame) => frame.includes("Subagent 1 of 2"))
      expect(line(frame, "Subagent 1 of 2")).toMatch(/Subagent 1 of 2 · Explore · Model/)
      expect(frame).not.toContain("Parent ")
      const status = line(frame, "commands")
      expect(status).toMatch(/1\.2K \(\S+\)? *.*parent .*prev .*next .*commands/)
      expect(rig.api.prompt.snapshot().ready).toBe(true)
    },
    { width: 160, fetch: subagents(), config: { subagent: { prompt: true } } },
  )
})

test("a prompt sent from a subagent's screen goes to the subagent, under its own agent", async () => {
  const sent: { sessionID: string; body: { agent?: string } }[] = []
  await withPrompt(
    async (rig) => {
      await open(rig, older.id, (frame) => frame.includes("Subagent 1 of 2 · Explore"))
      await rig.press("keep going")
      await rig.press("\r")
      await wait(() => sent.length > 0)
      expect(sent[0]).toMatchObject({ sessionID: older.id, body: { agent: "explore" } })
    },
    { width: 160, fetch: subagents({ sent }), config: { subagent: { prompt: true } } },
  )
})

test("arrows edit a subagent's prompt that has text, and walk the subagents from an empty one", async () => {
  await withPrompt(
    async (rig) => {
      await open(rig, older.id, (frame) => frame.includes("Subagent 1 of 2"))
      await rig.press("ab")
      await rig.press("\x1b[D")
      await rig.press("X")
      expect(rig.text()).toBe("aXb")
      await rig.press("\x1b[A")
      await rig.press("\x1b[A")
      await rig.press("\x1b[C")
      expect(rig.text()).toBe("aXb")
      expect(await rig.settle()).toContain("Subagent 1 of 2")

      await rig.press("\x03")
      expect(rig.text()).toBe("")
      await rig.press("\x1b[C")
      expect(await rig.settle()).toContain("Subagent 2 of 2")
      await rig.press("\x1b[A")
      expect(await rig.settle()).not.toContain("Subagent ")
      expect(rig.api.route.current).toMatchObject({ name: "session", params: { sessionID: parentID } })
    },
    { width: 160, fetch: subagents(), config: { subagent: { prompt: true } } },
  )
})

test("a narrow subagent screen keeps its state and usage whole and leaves out the keys that do not fit", async () => {
  await withPrompt(
    async (rig) => {
      const frame = await open(rig, older.id, (frame) => frame.includes(" FINISHED ") && frame.includes("total"))
      expect(line(frame, "FINISHED").trim()).toMatch(/^FINISHED +1m 28s total · 1\.2K \(1%\) +up parent$/)
    },
    {
      width: 60,
      fetch: subagents(),
      config: { subagent: { prompt: true }, prompt: { runtime: true, state_badge: true } },
    },
  )
})

test("subagent.order activity counts finished subagents by their last activity", async () => {
  await withPrompt(
    async (rig) => {
      const frame = await open(rig, newer.id, (frame) => frame.includes("Subagent "))
      expect(frame).toContain("Subagent 1 of 2")
    },
    { width: 160, fetch: subagents(), config: { subagent: { prompt: true, order: "activity" } } },
  )
})

test("prompt.runtime shows the session's total runtime before its context", async () => {
  await withPrompt(
    async (rig) => {
      const frame = await open(rig, older.id, (frame) => frame.includes("total"))
      expect(line(frame, "total")).toMatch(/1m 28s total · 1\.2K/)
    },
    { width: 160, fetch: subagents(), config: { subagent: { prompt: true }, prompt: { runtime: true } } },
  )
})

test("prompt.state_badge shows FINISHED in place of the project path once the last turn completed", async () => {
  await withPrompt(
    async (rig) => {
      const frame = await open(rig, older.id, (frame) => frame.includes(" FINISHED "))
      expect(line(frame, "FINISHED")).not.toContain(directory)
    },
    { width: 160, fetch: subagents(), config: { subagent: { prompt: true }, prompt: { state_badge: true } } },
  )
})

test("subagent.sidebar shows the same sidebar, and sidebar.mcp_access greys a server the subagent may not use", async () => {
  await withPrompt(
    async (rig) => {
      const denied = await open(rig, newer.id, (frame) => frame.includes("No access"))
      expect(denied).toContain("Newer task (@explore subagent)")
      expect(line(denied, "github")).toContain("No access")
      const allowed = await open(rig, older.id, (frame) => frame.includes("Older task (@explore subagent)"))
      expect(line(allowed, "github")).toContain("Connected")
    },
    {
      width: 160,
      height: 30,
      fetch: subagents(),
      plugins: [SidebarMcp],
      config: { subagent: { prompt: true, sidebar: true }, sidebar: { mcp_access: true } },
    },
  )
})

// Replaces the session's prompt with opencode's own, as Oh My OpenAgent does to follow it.
const ReplacedPrompt: BuiltinTuiPlugin = {
  id: "test:replaced-prompt",
  tui: async (api) => {
    api.slots.register({
      slots: {
        session_prompt: (_ctx, value) =>
          api.ui.Prompt({
            sessionID: value.session_id,
            visible: value.visible,
            disabled: value.disabled,
            onSubmit: value.on_submit,
            ref: value.ref,
          }),
      },
    })
  },
}

test("a plugin that replaces the prompt keeps the subagent's place and keys", async () => {
  await withPrompt(
    async (rig) => {
      const frame = await open(rig, older.id, (frame) => frame.includes("done looking") && frame.includes("commands"))
      expect(frame).toContain("Subagent 1 of 2")
      expect(line(frame, "commands")).toContain("parent")
    },
    { width: 160, fetch: subagents(), plugins: [ReplacedPrompt], config: { subagent: { prompt: true } } },
  )
})

const paused = (root?: string, at = 1) => ({ at, mode: "soft", state: "paused", source: { kind: "tui" }, root })

test("while a subagent is paused with its parent, Enter keeps the text, and sends it once after /unpause", async () => {
  const sent: { sessionID: string; body: { agent?: string } }[] = []
  const answer = subagents({ sent })
  const fetch = async (url: URL, request: Request) =>
    url.pathname === "/session/status"
      ? json({ [parentID]: { type: "idle", paused: paused() }, [older.id]: { type: "idle", paused: paused(parentID) } })
      : url.pathname === "/command"
        ? json([{ name: "init", template: "Look around", hints: [] }])
        : answer(url, request)
  await withPrompt(
    async (rig) => {
      const frame = await open(rig, older.id, (frame) => frame.includes("/unpause to send."))
      expect(line(frame, "/unpause to send.")).toContain("Paused with its parent. /unpause to send.")
      expect(line(frame, "/unpause to send.")).toContain("parent")
      for (const text of ["/init now", "!ls", "look again"]) {
        for (const key of text) await rig.press(key)
        await rig.press("\r")
        await rig.settle()
        // The ! only turns the prompt into a shell line.
        expect(rig.text()).toBe(text.replace("!", ""))
        if (text !== "look again") for (const _ of text) await rig.press("\x7f")
      }
      rig.emit({
        directory,
        payload: { id: "evt_idle", type: "session.status", properties: { sessionID: older.id, status: { type: "idle" } } },
      })
      await wait(() => {
        void rig.settle()
        return !rig.frame().includes("/unpause")
      })
      expect(sent).toEqual([])
      expect(rig.paths.filter((path) => /^\/session\/.*\/(command|shell)$/.test(path))).toEqual([])
      await rig.press("\r")
      await wait(() => sent.length > 0)
      await rig.settle()
      expect(sent.map((item) => item.sessionID)).toEqual([older.id])
    },
    { width: 110, fetch, config: { subagent: { prompt: true }, prompt: { runtime: true } } },
  )
})

// The status list can also leave a pause out for good, when the session is filed under another project than its folder.
test("a subagent opened before the status is known is paused with its parent, by the pauses the two sessions store", async () => {
  const sent: { sessionID: string; body: { agent?: string } }[] = []
  const answer = subagents({ sent })
  const status = Promise.withResolvers<Response>()
  const pauses: Record<string, unknown> = { [parentID]: paused(), [older.id]: paused(parentID) }
  const stored = (item: { id: string }) => (pauses[item.id] ? { ...item, metadata: { pause: pauses[item.id] } } : item)
  await withPrompt(
    async (rig) => {
      const frame = await open(rig, older.id, (frame) => frame.includes("/unpause"))
      expect(line(frame, "/unpause")).toContain("Paused with its parent. /unpause to send.")
      await rig.press("look again")
      await rig.press("\r")
      await rig.settle()
      expect(rig.text()).toBe("look again")
      expect(sent).toEqual([])
      status.resolve(json({}))
      await rig.settle()
      expect(rig.frame()).toContain("Paused with its parent. /unpause to send.")
      // The parent goes on alone: what is left is a pause of the subagent's own, which its next prompt ends.
      rig.emit({
        directory,
        payload: { id: "evt_parent", type: "session.status", properties: { sessionID: parentID, status: { type: "idle" } } },
      })
      await wait(() => {
        void rig.settle()
        return !rig.frame().includes("Paused with its parent")
      })
      await rig.press("\r")
      await wait(() => sent.length > 0)
      expect(sent.map((item) => item.sessionID)).toEqual([older.id])
    },
    {
      width: 110,
      fetch: async (url, request) => {
        if (url.pathname === "/session/status") return status.promise
        if (url.pathname === `/session/${older.id}`) return json(stored(older))
        if (url.pathname === `/session/${parentID}`) return json(stored(parent))
        const response = await answer(url, request)
        if (url.pathname !== "/session" || !response) return response
        const list: { id: string }[] = await response.json()
        return json(list.map(stored))
      },
      config: { subagent: { prompt: true } },
    },
  )
})

test("a subagent paused by itself, or left behind by its parent's pause, sends as any session does", async () => {
  for (const above of [undefined, paused(undefined, 2)]) {
    const sent: { sessionID: string; body: { agent?: string } }[] = []
    const answer = subagents({ sent })
    const status = { [older.id]: { type: "idle", paused: paused(above && parentID) }, ...(above && { [parentID]: { type: "idle", paused: above } }) }
    await withPrompt(
      async (rig) => {
        const frame = await open(rig, older.id, (frame) => frame.includes("/unpause"))
        expect(frame).not.toContain("Paused with its parent")
        await rig.press("look again")
        await rig.press("\r")
        await wait(() => sent.length > 0)
        expect(sent).toHaveLength(1)
      },
      {
        width: 110,
        fetch: async (url, request) => (url.pathname === "/session/status" ? json(status) : answer(url, request)),
        config: { subagent: { prompt: true } },
      },
    )
  }
})
