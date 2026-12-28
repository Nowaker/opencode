import { expect, setDefaultTimeout, test } from "bun:test"
import type { TuiPluginApi } from "@opencode-ai/plugin/tui"
import { wait, withPrompt } from "../fixture/prompt-app"
import { json } from "../fixture/tui-sdk"

setDefaultTimeout(30_000)

const sends = (sent: unknown[]) => async (url: URL, request: Request) => {
  if (request.method !== "POST" || !url.pathname.startsWith("/session")) return
  sent.push(await request.json())
  return json({})
}

function stopCommand(api: TuiPluginApi) {
  const runs: string[] = []
  api.command?.register(() => [
    { title: "Stop it", value: "test.stop", slash: { name: "stop-it", aliases: ["halt"] }, onSelect: () => void runs.push("stop") },
  ])
  return runs
}

async function type(rig: { press(bytes: string): Promise<void> }, text: string) {
  for (const char of text) await rig.press(char)
}

for (const text of ["/stop-it", "/stop-it ", "/halt  "])
  test(`${JSON.stringify(text)} and Enter runs the command and sends nothing`, async () => {
    const sent: unknown[] = []
    await withPrompt(async (rig) => {
      const runs = stopCommand(rig.api)
      await type(rig, text)
      await rig.press("\r")
      await wait(() => runs.length > 0 || sent.length > 0)
      expect(runs).toEqual(["stop"])
      expect(sent).toEqual([])
      expect(rig.text()).toBe("")
    }, { fetch: sends(sent) })
  })

test("a command followed by words is still a prompt", async () => {
  const sent: unknown[] = []
  await withPrompt(async (rig) => {
    const runs = stopCommand(rig.api)
    await type(rig, "/stop-it is what I typed")
    await rig.press("\r")
    await wait(() => sent.length > 0)
    expect(sent).toMatchObject([{ parts: [{ type: "text", text: "/stop-it is what I typed" }] }])
    expect(runs).toEqual([])
  }, { fetch: sends(sent) })
})

test("a project's command comes before an alias of the same name, not before a command's own name", async () => {
  const sent: unknown[] = []
  const send = sends(sent)
  await withPrompt(async (rig) => {
    const runs = stopCommand(rig.api)
    await wait(() => rig.paths.includes("/command"))
    await type(rig, "/halt ")
    await rig.press("\r")
    await wait(() => sent.length > 0 || runs.length > 0)
    expect(sent).toMatchObject([{ command: "halt" }])
    expect(runs).toEqual([])
    await type(rig, "/stop-it ")
    await rig.press("\r")
    await wait(() => sent.length > 1 || runs.length > 0)
    expect(sent).toHaveLength(1)
    expect(runs).toEqual(["stop"])
  }, {
    fetch: async (url, request) =>
      url.pathname === "/command"
        ? json(["halt", "stop-it"].map((name) => ({ name, template: "x", source: "command", hints: [] })))
        : send(url, request),
  })
})
