import { expect, setDefaultTimeout, test } from "bun:test"
import { wait, withPrompt, type PromptRig } from "../fixture/prompt-app"
import { json } from "../fixture/tui-sdk"

setDefaultTimeout(30_000)

const sessionID = "ses_prompt_app"
const refused = () => json({ name: "PromptAdmissionError", data: { message: "Held for review", possiblyAccepted: false } }, { status: 400 })

// A session with one server command, whose command and shell runs wait for the test to answer them.
async function held(body: (rig: PromptRig, runs: { path: string; answer(response: Response): void }[]) => Promise<void>) {
  const runs: { path: string; answer(response: Response): void }[] = []
  await withPrompt((rig) => body(rig, runs), {
    fetch: (url, request) => {
      if (url.pathname === "/command") return json([{ name: "work", description: "Work", template: "saved", source: "command", hints: [] }])
      if (request.method !== "POST" || !/\/(command|shell)$/.test(url.pathname)) return
      const run = Promise.withResolvers<Response>()
      runs.push({ path: url.pathname, answer: run.resolve })
      return run.promise
    },
  })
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
  test(`a refused ${kind} comes back to its own session's prompt, above what was typed since`, async () => {
    await held(async (rig, runs) => {
      for (const char of typed) await rig.press(char)
      await rig.press("\r")
      await wait(() => runs.length === 1)
      expect(runs[0].path).toBe(`/session/${sessionID}/${kind}`)
      await home(rig)
      runs[0].answer(refused())
      await rig.settle()
      // Home's prompt, and whoever types in it, has nothing to do with it.
      expect(rig.text()).toBe("")
      expect(rig.frame()).not.toContain("Not sent")
      for (const char of "newer") await rig.press(char)
      expect(rig.text()).toBe("newer")

      await back(rig)
      await wait(() => rig.text() !== "newer")
      expect(rig.text()).toContain(shown)
      expect(rig.text()).toContain("newer")
      expect(rig.text().indexOf(shown)).toBeLessThan(rig.text().indexOf("newer"))
      expect(await rig.settle()).toContain("Not sent: Held for review")
    })
  })

  test(`a ${kind} whose outcome is unknown comes back to its own session's prompt, in its own mode`, async () => {
    await held(async (rig, runs) => {
      for (const char of typed) await rig.press(char)
      await rig.press("\r")
      await wait(() => runs.length === 1)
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

test("a prompt refused while another screen was open keeps what was typed there", async () => {
  const post = Promise.withResolvers<Response>()
  let sent = false
  await withPrompt(
    async (rig) => {
      for (const char of "first words") await rig.press(char)
      await rig.press("\r")
      await wait(() => sent)
      await home(rig)
      for (const char of "newer") await rig.press(char)
      post.resolve(refused())
      await rig.settle()
      expect(rig.text()).toBe("newer")
      await back(rig)
      await wait(() => rig.text() !== "newer")
      expect(rig.text()).toBe("first words\n\n--\n\nnewer")
    },
    {
      fetch: (url, request) => {
        if (request.method !== "POST" || url.pathname !== `/session/${sessionID}/message`) return
        sent = true
        return post.promise
      },
    },
  )
})
