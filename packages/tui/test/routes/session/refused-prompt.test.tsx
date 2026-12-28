import { expect, setDefaultTimeout, test } from "bun:test"
import type { TuiTurnErrorInput } from "@opencode-ai/plugin/tui"
import { wait, withPrompt, type PromptRig } from "../../fixture/prompt-app"
import { directory, json } from "../../fixture/tui-sdk"

setDefaultTimeout(60_000)

const refusal = "Hephaestus requires a GPT-family model (got claude-opus-5-6). Use Sisyphus for non-GPT models."
const refused = () =>
  json({ name: "PromptAdmissionError", data: { message: refusal, possiblyAccepted: false } }, { status: 400 })
const fault = () =>
  json(
    { name: "UnknownError", data: { message: "Unexpected server error. Check server logs for details.", ref: "err_1a2b3c4d" } },
    { status: 500 },
  )

// The text behind the bars of the chat, on one line: the toast stands beside it and repeats the reason.
const chat = (rig: PromptRig) =>
  rig
    .frame()
    .split("\n")
    .map((line) => /^\s*┃?\s*(.*?)(?:\s{3,}.*|┃.*)?$/.exec(line)?.[1] ?? "")
    .join(" ")
    .replace(/\s+/g, " ")

async function click(rig: PromptRig, label: string) {
  const lines = rig.frame().split("\n")
  const y = lines.findIndex((line) => line.includes(label))
  if (y === -1) throw new Error(`"${label}" is not on screen:\n${rig.frame()}`)
  await rig.click(lines[y].indexOf(label) + 1, y)
}

// A draft that came back outlives its test in the process, and the next prompt would start with it.
async function clear(rig: PromptRig) {
  const placed = rig.api.prompt.replace({ ...rig.api.prompt.snapshot(), correlationId: crypto.randomUUID(), text: "" })
  expect(placed.status).toBe("accepted")
  await rig.settle()
}

const send = async (rig: PromptRig, text: string) => {
  await rig.press(`\x1b[200~${text}\x1b[201~`)
  await rig.press("\r")
}

const answering = (path: string, reply: () => Response) => (url: URL, request: Request) =>
  url.pathname.endsWith(path) && request.method === "POST" ? reply() : undefined

test("a refused prompt keeps the whole reason in the chat, and the text goes back to the prompt", async () => {
  const replies = [refused, () => json({})]
  await withPrompt(
    async (rig) => {
      await send(rig, "first words")
      await wait(() => chat(rig).includes("back to the prompt"))
      expect(rig.text()).toBe("first words")
      expect(chat(rig)).toContain(`Not sent: ${refusal} Your text went back to the prompt. `)
      expect(chat(rig)).not.toContain("SUBMITTING")

      // The reason outlives the toast and the note below the prompt, which the next prompt clears.
      await rig.press("\r")
      await wait(() => rig.text() === "")
      await rig.settle()
      expect(chat(rig)).toContain(`Not sent: ${refusal}`)
    },
    { width: 240, height: 40, fetch: answering("/message", () => replies.shift()!()) },
  )
})

test("text typed since stays below the refused text, and the chat says so", async () => {
  const gate = Promise.withResolvers<Response>()
  await withPrompt(
    async (rig) => {
      await send(rig, "first words")
      await rig.press("newer")
      gate.resolve(refused())
      await wait(() => chat(rig).includes("Not sent: Hephaestus"))
      expect(rig.text()).toBe("first words\n\n--\n\nnewer")
      expect(chat(rig)).toContain("Your text went back to the prompt, above what you had typed since.")
      await clear(rig)
    },
    {
      width: 240,
      height: 40,
      fetch: async (url, request) =>
        url.pathname.endsWith("/message") && request.method === "POST" ? gate.promise : undefined,
    },
  )
})

test("a server fault is worded by the plugin that words failed turns, with the stored error one click away", async () => {
  const asked: TuiTurnErrorInput[] = []
  await withPrompt(
    async (rig) => {
      await send(rig, "first words")
      await wait(() => chat(rig).includes("Not sent: OpenCode had a fault"))
      expect(asked.at(-1)).toMatchObject({ sessionID: "ses_prompt_app", newest: false, error: { name: "UnknownError" } })
      expect(rig.text()).toBe("first words")
      expect(chat(rig)).not.toContain("the whole error")
      await click(rig, "details")
      await wait(() => chat(rig).includes("the whole error"))
      await clear(rig)
    },
    {
      width: 240,
      height: 40,
      fetch: answering("/message", fault),
      plugins: [
        {
          id: "internal:turn-error-words",
          tui: async (api) => {
            api.turnErrors.register({
              describe(input) {
                asked.push(input)
                return { title: "OpenCode had a fault", details: () => "the whole error" }
              },
            })
          },
        },
      ],
    },
  )
})

test("a refused slash command keeps its reason in the chat too", async () => {
  await withPrompt(
    async (rig) => {
      await wait(() => rig.paths.includes("/command"))
      await rig.settle()
      await send(rig, "/deploy now")
      await wait(() => chat(rig).includes("back to the prompt"))
      expect(chat(rig)).toContain(`Not sent: ${refusal}`)
      expect(rig.text()).toBe("/deploy now")
      await clear(rig)
    },
    {
      width: 240,
      height: 40,
      fetch: (url, request) =>
        url.pathname === "/command"
          ? json([{ name: "deploy", description: "Deploy", template: "deploy", hints: [] }])
          : answering("/command", refused)(url, request),
    },
  )
})

test("a refused prompt follows the Errors choice of Chat visibility", async () => {
  await withPrompt(
    async (rig) => {
      await send(rig, "first words")
      await wait(() => chat(rig).includes("▸ Prompt not sent"))
      expect(chat(rig)).not.toContain("Your text went back to the prompt.")
      await click(rig, "Prompt not sent")
      await wait(() => chat(rig).includes("Your text went back to the prompt."))
      await clear(rig)
    },
    { width: 240, height: 40, config: { transcript: { show: { errors: false } } }, fetch: answering("/message", refused) },
  )
})

// What stands between answers in the server's manner of speaking; only the status gives it away.
const timeout = () => json({ _tag: "Timeout", message: "Request Timeout" }, { status: 408 })

test("a proxy that gives up on a prompt still being accepted leaves it unconfirmed, not refused", async () => {
  await withPrompt(
    async (rig) => {
      await send(rig, "first words")
      await wait(() => chat(rig).includes("UNCONFIRMED"))
      expect(chat(rig)).toContain("first words")
      expect(rig.frame()).not.toContain("Not sent")
      // Nothing to send twice by accident; the text is a command away.
      expect(rig.text()).toBe("")
      rig.api.keymap.dispatchCommand("prompt.unconfirmed.restore")
      await wait(() => rig.text() === "first words")
      await clear(rig)
    },
    { width: 240, height: 40, fetch: answering("/message", timeout) },
  )
})

test("a prompt found under another text part may have run, so it is neither refused nor put back", async () => {
  await withPrompt(
    async (rig) => {
      await send(rig, "first words")
      await wait(() => chat(rig).includes("ALREADY STORED"))
      expect(rig.frame()).toContain("This message is already in the session")
      expect(rig.frame()).not.toContain("Resend")
      expect(rig.frame()).not.toContain("Not sent")
      expect(rig.text()).toBe("")
      await click(rig, "Restore text")
      await wait(() => rig.text() === "first words")
      await clear(rig)
    },
    {
      width: 240,
      height: 40,
      fetch: (url, request) => {
        const messageID = /\/message\/(msg_\w+)$/.exec(url.pathname)?.[1]
        if (!messageID) return answering("/message", fault)(url, request)
        const own = { sessionID: "ses_prompt_app", messageID }
        return json({
          info: { id: messageID, sessionID: own.sessionID, role: "user", agent: "build", model: { providerID: "test", modelID: "model" }, time: { created: Date.now() } },
          parts: [{ id: "prt_from_a_hook", ...own, type: "text", text: `first words, in ${directory}` }],
        })
      },
    },
  )
})

for (const [name, reply] of [
  ["a proxy gave up on", timeout],
  ["the server failed in", fault],
] as const)
  test(`a slash command ${name} is not called unsent, and its text comes back`, async () => {
    await withPrompt(
      async (rig) => {
        await wait(() => rig.paths.includes("/command"))
        await rig.settle()
        await send(rig, "/deploy now")
        await wait(() => rig.text() === "/deploy now")
        const frame = await rig.settle()
        expect(frame).toContain("It isn't known whether this was sent")
        expect(frame).not.toContain("Not sent")
        await clear(rig)
      },
      {
        width: 240,
        height: 40,
        fetch: (url, request) =>
          url.pathname === "/command"
            ? json([{ name: "deploy", description: "Deploy", template: "deploy", hints: [] }])
            : answering("/command", reply)(url, request),
      },
    )
  })
