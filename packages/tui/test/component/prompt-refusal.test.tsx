import { expect, setDefaultTimeout, test } from "bun:test"
import { useLocal } from "../../src/context/local"
import { usePromptAdmission, type Refusal } from "../../src/prompt/admission"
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

for (const [draft, endpoint, divergence] of [
  ["hello", "message", false],
  ["foreign", "message", true],
  ["/work saved", "command", false],
  ["!echo saved", "shell", false],
] as const) {
  test(`a refused ${endpoint} (${draft}) retains the route sent before the selection changed`, async () => {
    const sessionID = "ses_prompt_app"
    const gate = Promise.withResolvers<void>()
    let read: (() => Refusal[]) | undefined
    let select: (() => string | undefined) | undefined
    let sent: Record<string, unknown> | undefined
    await withPrompt(async (rig) => {
      try {
        for (const char of draft) await rig.press(char)
        await rig.press("\r")
        await wait(() => sent !== undefined && rig.text() === "")
        expect(sent?.agent).toBe("build")
        expect(select?.()).toBe("other")
      } finally {
        gate.resolve()
      }
      await wait(() => read?.().length === 1)
      expect(read?.()[0]).toMatchObject({
        messageID: sent?.messageID,
        profile: { agent: "build", model: { providerID: "test", modelID: "model" } },
      })
    }, {
      plugins: [{ id: "refusal-data-probe", async tui(api) {
        api.slots.register({ slots: { session_prompt(_context, props) {
          const admission = usePromptAdmission()
          const local = useLocal()
          read = () => admission.refusals(sessionID)
          select = () => {
            local.agent.set("other")
            return local.agent.current()?.name
          }
          return <api.ui.Prompt sessionID={props.session_id} ref={props.ref} disabled={props.disabled} />
        } } })
      } }],
      fetch: async (url, request) => {
        if (url.pathname === "/agent") return json(["build", "other"].map((name) => ({ name, mode: "primary", permission: [], options: {}, hidden: false })))
        if (url.pathname === "/command") return json([{ name: "work", description: "Work", template: "saved" }])
        if (request.method !== "POST" || url.pathname !== `/session/${sessionID}/${endpoint}`) return
        sent = await request.json()
        await gate.promise
        if (divergence) return json({ code: "execution-home-elsewhere", sessionId: sessionID, machineId: "machine-elsewhere", machine: "elsewhere", hostname: null, message: refusal }, { status: 409 })
        return json({ name: "PromptAdmissionError", data: { message: refusal, possiblyAccepted: false } }, { status: 400 })
      },
    })
  })
}
