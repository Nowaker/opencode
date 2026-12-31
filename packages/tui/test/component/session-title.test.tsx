import { expect, setDefaultTimeout, test } from "bun:test"
import type { Info } from "../../src/config"
import type { FetchHandler } from "../fixture/tui-sdk"
import { directory, json } from "../fixture/tui-sdk"
import { wait, withPrompt, type PromptRig } from "../fixture/prompt-app"

setDefaultTimeout(60_000)

const on: Info = { home: { session_title: true, tips: false } }
const ref = (modelID: string) => ({ providerID: "test", modelID })
type Asked = { text: string; model?: object; titleModel?: object }
type Reply = (asked: Asked, signal: AbortSignal) => Response | Promise<Response>

function engine(input: { reply?: Reply; model?: object | null | "old"; busy?: boolean } = {}) {
  const asked: Asked[] = []
  const created: Record<string, unknown>[] = []
  const saved: unknown[] = []
  const fetch: FetchHandler = async (url, request) => {
    if (url.pathname === "/session-title/model")
      return input.model === "old"
        ? new Response("<!doctype html>", { headers: { "content-type": "text/html" } })
        : json({ model: input.model === undefined ? ref("small") : input.model })
    if (url.pathname === "/session-title/generate") {
      const body: Asked = await request.json()
      asked.push(body)
      return input.reply?.(body, request.signal) ?? json({ title: "Repair the cache", model: ref("small") })
    }
    if (url.pathname === "/session/status") return json(input.busy ? { ses_prompt_app: { type: "busy" } } : {})
    if (url.pathname === "/global/config" && request.method === "PATCH") {
      saved.push(await request.json())
      return json({})
    }
    if (url.pathname === "/config/providers") {
      const model = (id: string, name: string) => [id, { id, name, providerID: "test" }]
      return json({
        providers: [
          {
            id: "test",
            name: "Test",
            source: "config",
            env: [],
            options: {},
            models: Object.fromEntries([
              model("model", "Model"),
              model("small", "Small One"),
              model("other", "Other One"),
            ]),
          },
        ],
        default: { test: "model" },
      })
    }
    if (url.pathname === "/session" && request.method === "POST") {
      const body = await request.json()
      created.push(body)
      return json({
        id: "ses_started",
        title: body.title ?? "New",
        slug: "s",
        projectID: "p",
        directory,
        version: "0",
        time: { created: 1_700_000_000_000, updated: 1_700_000_000_000 },
      })
    }
    if (/^\/session\/ses_started\/(message|prompt_async)$/.test(url.pathname) && request.method === "POST")
      return json({})
    if (url.pathname.startsWith("/session/ses_started")) return json([])
    return undefined
  }
  return { fetch, asked, created, saved }
}

const row = (frame: string) => frame.split("\n").find((line) => line.trimStart().startsWith("│")) ?? ""
const at = (rig: PromptRig, text: string) => {
  const lines = rig.frame().split("\n")
  const y = lines.findIndex((line) => line.includes(text))
  return { x: lines[y]!.indexOf(text) + 1, y }
}
const press = async (rig: PromptRig, text: string) => {
  const { x, y } = at(rig, text)
  await rig.click(x, y)
}
async function shows(rig: PromptRig, text: string) {
  await wait(() => {
    rig.renderer.requestRender()
    return row(rig.frame()).includes(text)
  }).catch(() => undefined)
  expect(row(await rig.settle())).toContain(text)
}

test("off by default; on, it names the model the engine would use, by model_label", async () => {
  const server = engine()
  await withPrompt(async (rig) => expect(row(await rig.settle())).toBe(""), { home: true, fetch: server.fetch })
  await withPrompt(
    async (rig) => {
      await shows(rig, "Small One")
      expect(row(rig.frame())).toMatch(/│ {2}Title \(optional\) +Small One {2}Generate now/)
    },
    { home: true, config: on, fetch: server.fetch },
  )
  await withPrompt(async (rig) => shows(rig, "test/small  Generate now"), {
    home: true,
    config: { ...on, model_label: "id" },
    fetch: server.fetch,
  })
  await withPrompt(async (rig) => expect(row(await rig.settle())).toBe(""), { config: on, fetch: server.fetch })
})

test("an engine that writes no titles, or has no route for them, leaves a plain field", async () => {
  for (const model of [null, "old"] as const)
    await withPrompt(
      async (rig) => {
        await wait(() => rig.paths.includes("/session-title/model"))
        const line = row(await rig.settle())
        expect(line).toContain("Title (optional)")
        expect(line).not.toContain("Generate")
      },
      { home: true, config: on, fetch: engine({ model }).fetch },
    )
})

test("a typed title goes with the first prompt; Enter, Down and Escape lead from the field to the prompt", async () => {
  const server = engine()
  await withPrompt(
    async (rig) => {
      await rig.press("\x12")
      await rig.press("My title")
      await shows(rig, "My title")
      expect(rig.text()).toBe("")
      await rig.press("\r")
      await rig.press("one")
      for (const key of ["\x1b[B", "\x1b"]) {
        await press(rig, "My title")
        await rig.press(key)
        await Bun.sleep(60)
        await rig.press("+")
      }
      expect(rig.text()).toBe("one++")
      expect(rig.api.prompt.read()).toMatchObject({ title: "My title" })
      expect(server.created).toEqual([])
      await rig.press("\r")
      await wait(() => server.created.length === 1)
      expect(server.created[0]).toMatchObject({ title: "My title" })
      expect(server.created[0]).not.toHaveProperty("titleModel")
      expect(server.asked).toEqual([])
    },
    { home: true, config: on, fetch: server.fetch },
  )
})

test("Generate now needs prompt text, fills the field from it, and the title goes with the prompt", async () => {
  const server = engine()
  await withPrompt(
    async (rig) => {
      await shows(rig, "Generate now")
      await press(rig, "Generate now")
      expect(server.asked).toEqual([])
      await rig.press("fix the cache")
      await press(rig, "Generate now")
      await shows(rig, "Repair the cache")
      expect(server.asked).toEqual([{ text: "fix the cache", model: ref("model") }])
      await rig.press("!")
      expect(rig.text()).toBe("fix the cache!")
      await rig.press("\r")
      await wait(() => server.created.length === 1)
      expect(server.created[0]).toMatchObject({ title: "Repair the cache" })
    },
    { home: true, config: on, fetch: server.fetch },
  )
})

test("a title typed while one is written stays", async () => {
  const written = Promise.withResolvers<Response>()
  const server = engine({ reply: () => written.promise })
  await withPrompt(
    async (rig) => {
      await shows(rig, "Generate now")
      await rig.press("fix the cache")
      await press(rig, "Generate now")
      await shows(rig, "Cancel")
      await press(rig, "Title (optional)")
      await rig.press("Mine")
      written.resolve(json({ title: "Theirs", model: ref("small") }))
      await shows(rig, "Generate now")
      expect(row(rig.frame())).toContain("Mine")
      expect(row(rig.frame())).not.toContain("Theirs")
    },
    { home: true, config: on, fetch: server.fetch },
  )
})

test("a title being written can be cancelled, by its button and by Escape in the field", async () => {
  let stopped = 0
  const server = engine({
    reply: (_, signal) =>
      new Promise((_resolve, reject) => signal.addEventListener("abort", () => (stopped++, reject(signal.reason)))),
  })
  await withPrompt(
    async (rig) => {
      await shows(rig, "Generate now")
      await rig.press("fix the cache")
      await press(rig, "Generate now")
      await shows(rig, "Cancel")
      await press(rig, "Cancel")
      await shows(rig, "Generate now")
      expect(stopped).toBe(1)
      await press(rig, "Generate now")
      await shows(rig, "Cancel")
      await press(rig, "Title (optional)")
      await rig.press("\x1b")
      await shows(rig, "Generate now")
      expect(stopped).toBe(2)
      expect(row(rig.frame())).toContain("Title (optional)")
    },
    { home: true, config: on, fetch: server.fetch },
  )
})

test("a failure says why in the field until the next key", async () => {
  const server = engine({
    reply: () => json({ _tag: "UpstreamError", message: "Credit balance is too low" }, { status: 502 }),
  })
  await withPrompt(
    async (rig) => {
      await shows(rig, "Generate now")
      await rig.press("fix the cache")
      await press(rig, "Generate now")
      await shows(rig, "No title: Credit balance is too low")
      await press(rig, "No title")
      await rig.press("Mine")
      await rig.press("\x7f\x7f\x7f\x7f")
      await shows(rig, "Title (optional)")
    },
    { home: true, config: on, fetch: server.fetch },
  )
})

test("a model picked for this title writes it, also when the engine does so after the first prompt", async () => {
  const server = engine()
  await withPrompt(
    async (rig) => {
      await shows(rig, "Small One")
      await press(rig, "Small One")
      expect(await rig.settle()).toMatch(/Default +test\/small/)
      await rig.press("other")
      await rig.press("\r")
      await shows(rig, "Other One")
      await rig.press("fix the cache")
      expect(rig.api.prompt.read()).toMatchObject({ titleModel: ref("other") })
      await rig.press("\r")
      await wait(() => server.created.length === 1)
      expect(server.created[0]).toMatchObject({ titleModel: ref("other") })
      expect(server.created[0]).not.toHaveProperty("title")
      expect(server.saved).toEqual([])
    },
    { home: true, config: on, fetch: server.fetch },
  )
})

test("Make default saves the title agent's model and leaves this title to it", async () => {
  const server = engine()
  await withPrompt(
    async (rig) => {
      await shows(rig, "Small One")
      await rig.press("\x12")
      await rig.press("\t")
      await rig.press("\r")
      await rig.press("other")
      await rig.press("\x07")
      await wait(() => server.saved.length === 1)
      expect(server.saved).toEqual([{ agent: { title: { model: "test/other" } } }])
      expect(rig.api.prompt.read().titleModel).toBeUndefined()
    },
    { home: true, config: on, fetch: server.fetch },
  )
})

test("Make default leaves the config alone while a session in the tab works, and says so", async () => {
  const server = engine({ busy: true })
  await withPrompt(
    async (rig) => {
      await shows(rig, "Small One")
      const makeDefault = async () => {
        await rig.press("\x12")
        await rig.press("\t")
        await rig.press("\r")
        await rig.press("other")
        await rig.press("\x07")
      }
      await makeDefault()
      await wait(() => {
        rig.renderer.requestRender()
        return rig.frame().includes("A session is still working in this tab")
      })
      expect(server.saved).toEqual([])
      rig.emit({
        directory,
        payload: {
          id: "evt_idle",
          type: "session.status",
          properties: { sessionID: "ses_prompt_app", status: { type: "idle" } },
        },
      })
      await wait(() => rig.api.state.session.status("ses_prompt_app")?.type === "idle")
      await rig.press("\r")
      await makeDefault()
      await wait(() => server.saved.length === 1)
    },
    { home: true, config: on, fetch: server.fetch },
  )
})

test("a prompt sent in another session leaves the title typed on the home screen", async () => {
  const server = engine()
  await withPrompt(
    async (rig) => {
      await shows(rig, "Small One")
      await rig.press("\x12")
      await rig.press("Mine")
      await shows(rig, "Mine")
      rig.api.route.navigate("session", { sessionID: "ses_prompt_app" })
      await wait(() => rig.api.prompt.snapshot().sessionID === "ses_prompt_app" && rig.api.prompt.snapshot().ready)
      await rig.press("go on")
      await rig.press("\r")
      await wait(() => rig.text() === "")
      rig.api.route.navigate("home")
      await wait(() => rig.api.prompt.snapshot().sessionID === null)
      await shows(rig, "Mine")
      // Left there, it would go on to the next home prompt mounted, in the next test.
      await rig.press("\x12")
      await rig.press("\x03")
      await shows(rig, "Title (optional)")
    },
    { home: true, config: on, fetch: server.fetch },
  )
})

test("Tab reaches Generate now without leaving the field, and typing goes on in it", async () => {
  const server = engine()
  await withPrompt(
    async (rig) => {
      await shows(rig, "Generate now")
      await rig.press("fix the cache")
      await rig.press("\x12")
      await rig.press("\t")
      await rig.press("\t")
      await rig.press("\r")
      await shows(rig, "Repair the cache")
      await rig.press(" now")
      await shows(rig, "Repair the cache now")
      await rig.press("\x03")
      await shows(rig, "Title (optional)")
      expect(rig.text()).toBe("fix the cache")
    },
    { home: true, config: on, fetch: server.fetch },
  )
})

test("a plugin reads the title with the draft and puts it back, and it survives another screen", async () => {
  const server = engine()
  await withPrompt(
    async (rig) => {
      await shows(rig, "Small One")
      const { generation, sha256, partsSha256, acceptsTitle, revision } = rig.api.prompt.snapshot()
      expect(acceptsTitle).toBe(true)
      const draft = {
        generation,
        sha256,
        partsSha256,
        correlationId: "restore",
        text: "fix it",
        title: "Saved title",
        titleModel: ref("other"),
      }
      expect(rig.api.prompt.replace(draft).status).toBe("accepted")
      await shows(rig, "Other One")
      expect(row(rig.frame())).toContain("Saved title")
      expect(rig.api.prompt.read()).toMatchObject({ input: "fix it", title: "Saved title", titleModel: ref("other") })
      expect(rig.api.prompt.snapshot().revision).toBeGreaterThan(revision)
      rig.api.route.navigate("session", { sessionID: "ses_prompt_app" })
      await wait(() => rig.api.prompt.snapshot().sessionID === "ses_prompt_app")
      expect(rig.api.prompt.read().title).toBeUndefined()
      expect(rig.api.prompt.snapshot().acceptsTitle).toBeUndefined()
      rig.api.route.navigate("home")
      await wait(() => rig.api.prompt.snapshot().sessionID === null)
      await shows(rig, "Saved title")
      // An empty title empties the field, and without a model it is the configured one's again.
      const now = rig.api.prompt.snapshot()
      expect(
        rig.api.prompt.replace({
          generation: now.generation,
          sha256: now.sha256,
          partsSha256: now.partsSha256,
          correlationId: "clear",
          text: "fix it",
          title: "",
        }).status,
      ).toBe("accepted")
      await shows(rig, "Small One")
      expect(row(rig.frame())).toContain("Title (optional)")
      // Left there, they would go on to the next home prompt mounted, in the next test.
      await rig.press("\r")
      await wait(() => server.created.length === 1)
    },
    { home: true, config: on, fetch: server.fetch },
  )
})
