import { expect, setDefaultTimeout, test } from "bun:test"
import type { FetchHandler } from "../fixture/tui-sdk"
import { directory, json } from "../fixture/tui-sdk"
import { wait, withPrompt, type PromptRig } from "../fixture/prompt-app"

setDefaultTimeout(60_000)

const pinned = { model: { providerID: "test", modelID: "model" }, variant: "high" }

function server(agent: object, sent: unknown[] = [], variants: object = { high: {}, max: {} }): FetchHandler {
  return async (url, request) => {
    if (url.pathname === "/agent")
      return json([{ name: "build", mode: "primary", permission: [], options: {}, hidden: false, ...agent }])
    if (url.pathname === "/config/providers") {
      const model = (id: string, name: string) => ({ id, name, providerID: "test", variants })
      const models = { model: model("model", "Model"), other: model("other", "Other") }
      return json({
        providers: [{ id: "test", name: "Test", source: "config", env: [], options: {}, models }],
        default: { test: "model" },
      })
    }
    if (request.method === "POST" && /\/session\/[^/]+\/(message|prompt_async)$/.test(url.pathname)) {
      sent.push(await request.json())
      return json({})
    }
    return undefined
  }
}

// The line fades in, so its colors settle later than its text.
const kv = { animations_enabled: false }

// The variant at the end of the agent/model line and the color it is drawn in.
async function variant(rig: PromptRig) {
  const at = (await rig.settle()).split("\n").findIndex((row) => row.includes("Build · "))
  // One entry per character: neighbours in one color share a span.
  const cells = rig.renderer.currentRenderBuffer
    .getSpanLines()
    [at].spans.flatMap((span) => [...span.text].map((ch) => ({ ch, color: span.fg.toInts().slice(0, 3).join(",") })))
  const line = cells.map((cell) => cell.ch).join("")
  const provider = line.indexOf(" Test") + 1
  const text = line.slice(provider + "Test".length).replace("·", "").trim()
  if (!text) return undefined
  const color = cells[line.lastIndexOf(text)].color
  return { text, tone: color === cells[provider].color ? "dimmed" : "highlighted" }
}

test("a model with variants always names one: the agent's own when it is pinned to the model, else default", async () => {
  for (const [agent, text] of [
    [{}, "default"],
    [pinned, "high"],
    [{ ...pinned, variant: "gone" }, "default"],
  ] as const)
    await withPrompt(async (rig) => expect(await variant(rig)).toEqual({ text, tone: "dimmed" }), { kv, fetch: server(agent) })
  await withPrompt(async (rig) => expect(await variant(rig)).toBeUndefined(), { kv, fetch: server(pinned, [], {}) })
})

test("an agent pinned to another model lends it no variant, and a picked one is highlighted", async () => {
  await withPrompt(
    async (rig) => {
      expect(rig.api.prompt.setProfile!({ model: { providerID: "test", modelID: "other" } }).status).toBe("applied")
      expect(await variant(rig)).toEqual({ text: "default", tone: "dimmed" })
      rig.api.prompt.setProfile!({ variant: "max" })
      expect(await variant(rig)).toEqual({ text: "max", tone: "highlighted" })
    },
    { kv, fetch: server(pinned) },
  )
})

// Serves the session a prompt from home starts, on the row the engine writes for a picked Default. `creating` holds its
// creation back.
function starting(sent: unknown[], creating: Promise<void> = Promise.resolve(), asked = () => {}): FetchHandler {
  const created = {
    id: "ses_started", title: "Started", slug: "ses_started", projectID: "proj_test", directory, version: "0.0.0-test",
    time: { created: 1_700_000_000_000, updated: 1_700_000_000_000 },
    agent: "build", model: { providerID: "test", id: "model", variant: "default" },
  }
  const base = server(pinned, sent)
  return async (url, request) => {
    const answered = await base(url, request)
    if (answered) return answered
    if (url.pathname === "/session" && request.method === "POST") {
      asked()
      await creating
      return json(created)
    }
    if (url.pathname === "/session/ses_started") return json(created)
    if (/^\/session\/ses_started\/(message|todo|diff)$/.test(url.pathname)) return json([])
    if (url.pathname.startsWith("/session/ses_started/message/"))
      return json({ name: "NotFoundError", data: { message: "Message not found" } }, { status: 404 })
    return undefined
  }
}

const inStarted = (rig: PromptRig) =>
  wait(() => rig.api.prompt.snapshot().sessionID === "ses_started" && rig.api.prompt.snapshot().ready)

test("a prompt from home starts its session on the pick it was sent on, whatever is picked while the session is created", async () => {
  const sent: { variant?: string }[] = []
  const creating = Promise.withResolvers<void>()
  let asked = 0
  const fetch = starting(sent, creating.promise, () => asked++)
  await withPrompt(
    async (rig) => {
      expect(await variant(rig)).toEqual({ text: "high", tone: "dimmed" })
      expect(rig.api.prompt.setProfile!({ variant: null }).status).toBe("applied")
      expect(await variant(rig)).toEqual({ text: "default", tone: "dimmed" })
      await rig.press("first")
      await rig.press("\r")
      await wait(() => asked === 1)
      expect(rig.api.prompt.setProfile!({ variant: "max" }).status).toBe("applied")
      creating.resolve()
      await wait(() => sent.length === 1)
      await inStarted(rig)
      await rig.settle()
      await rig.press("second")
      await rig.press("\r")
      await wait(() => sent.length === 2)
      expect(sent.map((body) => body.variant)).toEqual(["default", "default"])
      // What was picked on home meanwhile is still there.
      rig.api.route.navigate("home")
      await wait(() => rig.api.prompt.snapshot().sessionID === null && rig.api.prompt.snapshot().ready)
      expect(rig.api.prompt.profile!().variant).toBe("max")
    },
    { kv, home: true, fetch },
  )
})

test("a session started on Default from home follows the first ordinary message another client sends there", async () => {
  const sent: { variant?: string }[] = []
  await withPrompt(
    async (rig) => {
      expect(rig.api.prompt.setProfile!({ variant: null }).status).toBe("applied")
      await rig.press("first")
      await rig.press("\r")
      await wait(() => sent.length === 1)
      await inStarted(rig)
      expect(await variant(rig)).toEqual({ text: "default", tone: "dimmed" })
      // On the row's agent and model, so the row does not change: only the message says that no variant is chosen.
      const sessionID = "ses_started"
      const info = { id: "msg_other", sessionID, role: "user" as const, agent: "build", model: { providerID: "test", modelID: "model" }, time: { created: Date.now() + 1_000 } }
      const part = { id: "prt_other", sessionID, messageID: "msg_other", type: "text" as const, text: "from another client" }
      rig.emit({ directory, payload: { id: "evt_other", type: "message.updated", properties: { sessionID, info } } })
      rig.emit({ directory, payload: { id: "evt_other_part", type: "message.part.updated", properties: { sessionID, part, time: Date.now() } } })
      await wait(() => rig.api.state.part("msg_other").length === 1)
      expect(await variant(rig)).toEqual({ text: "high", tone: "dimmed" })
      await rig.press("second")
      await rig.press("\r")
      await wait(() => sent.length === 2)
      expect(sent[0].variant).toBe("default")
      expect(sent[1]).not.toHaveProperty("variant")
    },
    { kv, home: true, fetch: starting(sent) },
  )
})

test("the shown variant is no pick: a click opens the picker, and a prompt is sent without one", async () => {
  const sent: { variant?: string }[] = []
  await withPrompt(
    async (rig) => {
      expect(await variant(rig)).toEqual({ text: "high", tone: "dimmed" })
      expect(rig.api.prompt.profile!().variant).toBeNull()
      await rig.press("hello")
      await rig.press("\r")
      await wait(() => sent.length === 1)
      expect(sent[0]).not.toHaveProperty("variant")

      const rows = (await rig.settle()).split("\n")
      const y = rows.findIndex((row) => row.includes("Model Test · high"))
      await rig.click(rows[y].indexOf("high") + 1, y)
      expect(await rig.settle()).toContain("Select variant")
      await rig.press("\x1b")
      expect(await variant(rig)).toEqual({ text: "high", tone: "dimmed" })
    },
    { kv, fetch: server(pinned, sent) },
  )
})
