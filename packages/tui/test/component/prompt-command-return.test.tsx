import { expect, setDefaultTimeout, test } from "bun:test"
import { wait, withPrompt, type PromptRig } from "../fixture/prompt-app"
import { json } from "../fixture/tui-sdk"

setDefaultTimeout(30_000)

const sessionID = "ses_prompt_app"
const refused = () => json({ name: "PromptAdmissionError", data: { message: "Held for review", possiblyAccepted: false } }, { status: 400 })

type Run = { path: string; answer(response: Response): void }

// A session with one server command, whose command and shell runs wait for the test to answer them. `messages` are the
// texts sent as ordinary messages.
async function held(body: (rig: PromptRig, runs: Run[], messages: string[]) => Promise<void>) {
  const runs: Run[] = []
  const messages: string[] = []
  await withPrompt((rig) => body(rig, runs, messages), {
    // Wide enough for the toast to stand beside the chat.
    width: 200,
    height: 40,
    fetch: async (url, request) => {
      if (url.pathname === "/command") return json([{ name: "work", description: "Work", template: "saved", source: "command", hints: [] }])
      if (request.method !== "POST") return
      if (url.pathname === `/session/${sessionID}/message`) {
        const sent: { parts: { type: string; text?: string }[] } = await request.json()
        messages.push(sent.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join())
        return json({})
      }
      if (!/\/(command|shell)$/.test(url.pathname)) return
      const run = Promise.withResolvers<Response>()
      runs.push({ path: url.pathname, answer: run.resolve })
      return run.promise
    },
  })
}

async function type(rig: PromptRig, text: string) {
  for (const char of text) await rig.press(char)
}

/** Sends `text` and waits until its run is held. */
async function send(rig: PromptRig, runs: Run[], text: string) {
  const count = runs.length + 1
  await type(rig, text)
  await rig.press("\r")
  await wait(() => runs.length === count)
}

async function home(rig: PromptRig) {
  rig.api.route.navigate("home")
  await wait(() => rig.api.route.current.name === "home")
  await rig.settle()
}

async function back(rig: PromptRig) {
  rig.api.route.navigate("session", { sessionID })
  await wait(() => rig.api.route.current.name === "session")
  await rig.settle()
}

for (const [kind, typed, shown] of [["command", "/work saved", "/work saved"], ["shell", "!printf saved", "printf saved"]] as const) {
  test(`a refused ${kind} comes back to its own session's prompt, below what was typed since, and Enter runs nothing`, async () => {
    await held(async (rig, runs, messages) => {
      await send(rig, runs, typed)
      expect(runs[0].path).toBe(`/session/${sessionID}/${kind}`)
      await home(rig)
      runs[0].answer(refused())
      await rig.settle()
      // Home's prompt, and whoever types in it, has nothing to do with it.
      expect(rig.text()).toBe("")
      expect(rig.frame()).not.toContain("Not sent")
      await type(rig, "newer")

      await back(rig)
      await wait(() => rig.text() !== "newer")
      expect(rig.text()).toBe(`newer\n\n--\n\n${typed}`)
      const frame = (await rig.settle()).replace(/\s+/g, " ")
      expect(frame).toContain("Not sent: Held for review")
      expect(frame).toContain("below the text that was there")
      // The caret is still where it was in the new text.
      await type(rig, "er")
      await rig.press("\r")
      await wait(() => messages.length === 1)
      expect(messages).toEqual([`newerer\n\n--\n\n${typed}`])
      expect(runs).toHaveLength(1)
    })
  })

  test(`a ${kind} whose outcome is unknown comes back to its own session's prompt, in its own mode`, async () => {
    await held(async (rig, runs) => {
      await send(rig, runs, typed)
      await home(rig)
      runs[0].answer(new Response("bad gateway", { status: 502 }))
      await rig.settle()
      expect(rig.text()).toBe("")
      await back(rig)
      await wait(() => rig.text() !== "")
      expect(rig.text()).toBe(shown)
      expect(rig.api.prompt.read().mode).toBe(kind === "shell" ? "shell" : "normal")
      expect(await rig.settle()).toContain("It isn't known whether this was sent")
      expect(runs).toHaveLength(1)
    })
  })
}

for (const own of ["", "newer"])
  test(`two refused runs come back in the order they were sent, ${own ? "below what was typed since" : "into an empty prompt"}`, async () => {
    await held(async (rig, runs, messages) => {
      await type(rig, "/work on ")
      await rig.press("\x1b[200~one\ntwo\nthree\x1b[201~")
      await rig.press("\r")
      await wait(() => runs.length === 1)
      await send(rig, runs, "!printf saved")
      await home(rig)
      runs[1].answer(refused())
      runs[0].answer(refused())
      await rig.settle()
      if (own) await type(rig, own)
      await back(rig)
      await wait(() => rig.text().includes("printf saved"))
      // On top the command would run with the rest as its arguments; the line above it keeps it from that.
      const top = own ? `${own}\n\n` : ""
      expect(rig.text().replace(/\[Pasted[^\]]*\] ?/, "[PASTED]")).toBe(`${top}--\n\n/work on [PASTED]\n\n--\n\n!printf saved`)
      await rig.settle()
      await rig.press("\r")
      await wait(() => messages.length === 1)
      expect(messages[0].replace(/ +$/gm, "")).toBe(`${top}--\n\n/work on one\ntwo\nthree\n\n--\n\n!printf saved`)
      expect(runs).toHaveLength(2)
    })
  })

test("a refused prompt that comes back above a shell line makes both a message", async () => {
  const post = Promise.withResolvers<Response>()
  const sent: string[] = []
  await withPrompt(
    async (rig) => {
      await type(rig, "first words")
      await rig.press("\r")
      await wait(() => sent.length === 1)
      await type(rig, "!printf saved")
      expect(rig.api.prompt.read().mode).toBe("shell")
      post.resolve(refused())
      await wait(() => rig.text().includes("first words"))
      expect(rig.text()).toBe("first words\n\n--\n\n!printf saved")
      expect(rig.api.prompt.read().mode).toBe("normal")
      await type(rig, "Z")
      expect(rig.text()).toBe("first words\n\n--\n\n!printf savedZ")
      await rig.press("\r")
      await wait(() => sent.length === 2)
      expect(sent[1]).toBe(`/session/${sessionID}/message`)
    },
    {
      fetch: (url, request) => {
        if (request.method !== "POST" || !url.pathname.startsWith(`/session/${sessionID}/`)) return
        sent.push(url.pathname)
        return sent.length === 1 ? post.promise : json({})
      },
    },
  )
})

test("prompts refused while another screen was open come back in their order, above what was typed there", async () => {
  const posts: PromiseWithResolvers<Response>[] = []
  await withPrompt(
    async (rig) => {
      for (const text of ["first words", "second words"]) {
        const count = posts.length + 1
        await type(rig, text)
        await rig.press("\r")
        await wait(() => posts.length === count)
      }
      await home(rig)
      await type(rig, "newer")
      posts.toReversed().forEach((post) => post.resolve(refused()))
      await rig.settle()
      expect(rig.text()).toBe("newer")
      await back(rig)
      await wait(() => rig.text().includes("first words"))
      expect(rig.text()).toBe("first words\n\n--\n\nsecond words\n\n--\n\nnewer")
    },
    {
      fetch: (url, request) => {
        if (request.method !== "POST" || url.pathname !== `/session/${sessionID}/message`) return
        const post = Promise.withResolvers<Response>()
        posts.push(post)
        return post.promise
      },
    },
  )
})
