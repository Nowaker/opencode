import { expect, setDefaultTimeout, test } from "bun:test"
import { wait, withPrompt } from "../fixture/prompt-app"
import { json } from "../fixture/tui-sdk"

setDefaultTimeout(30_000)

const refusal = "prompt not sent: ENOSPC writing continuation claim"

test("a prompt a chat.message hook refused comes back whole and shows the hook's message", async () => {
  const sends: Record<string, unknown>[] = []
  await withPrompt(
    async (rig) => {
      for (const char of "see ") await rig.press(char)
      await rig.press("\x1b[200~one\ntwo\nthree\x1b[201~")
      const draft = { text: rig.text(), parts: rig.parts() }
      expect(draft.parts).toMatchObject([{ type: "text", text: "one\ntwo\nthree" }])
      await rig.press("\r")
      await wait(() => rig.frame().includes("Failed to send prompt"))
      expect(rig.frame().replace(/\s+/g, " ")).toContain(refusal)
      expect(sends).toHaveLength(1)
      expect(rig.text()).toBe(draft.text)
      expect(rig.parts()).toEqual(draft.parts)
      expect(rig.frame()).toContain("restored to the prompt")
    },
    {
      // Wide enough for the toast to stand beside the chat.
      width: 200,
      height: 30,
      fetch: async (url, request) => {
        if (!url.pathname.endsWith("/message") || request.method !== "POST") return
        sends.push(await request.json())
        return json({ name: "PromptAdmissionError", data: { message: refusal, possiblyAccepted: false } }, { status: 400 })
      },
    },
  )
})
