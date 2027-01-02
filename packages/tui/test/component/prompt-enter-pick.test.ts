import { expect, setDefaultTimeout, test } from "bun:test"
import { wait, withPrompt } from "../fixture/prompt-app"
import { json } from "../fixture/tui-sdk"

setDefaultTimeout(60_000)

const agents = ["build", "plan"].map((name) => ({ name, mode: "primary", permission: [], options: {}, hidden: false }))

// A screen that stood still for a moment takes both keys at once.
test("a prompt goes out on the agent shown at Enter, and one picked right behind it stays for the next", async () => {
  const sent: string[] = []
  await withPrompt(
    async (rig) => {
      await rig.press("first")
      await rig.press("\r\t")
      await wait(() => sent.length === 1 && rig.text() === "")
      await rig.press("second")
      await rig.press("\r")
      await wait(() => sent.length === 2)
      expect(sent).toEqual(["build", "plan"])
    },
    {
      fetch: async (url, request) => {
        if (url.pathname === "/agent") return json(agents)
        if (request.method !== "POST" || !url.pathname.startsWith("/session")) return
        const body: unknown = await request.json()
        if (body && typeof body === "object" && "agent" in body) sent.push(String(body.agent))
        return json({})
      },
    },
  )
})
