import { expect, setDefaultTimeout, test } from "bun:test"
import { forkID, revertPath, session, sessionID, withApp } from "../../fixture/apply-revert"
import { json } from "../../fixture/tui-sdk"

setDefaultTimeout(60_000)
const abortPath = `/session/${sessionID}/abort`
const otherRevert = `/session/${forkID}/revert`

test.each([false, true].flatMap((bound) => ["stay", "switch", "return"].map((navigation) => ({ bound, navigation }))))(
  "Undo with a held abort: $navigation (bounded=$bound)", async ({ bound, navigation }) => {
    const observed = { draft: "" }
    const rig = await withApp({
      width: 110,
      config: { transcript: { bound_offscreen_history: bound } },
      forkHistory: (rows) => json([{
        info: { ...rows[0].info, id: "msg_other", sessionID: forkID },
        parts: [{ ...rows[0].parts[0], id: "prt_other", messageID: "msg_other", sessionID: forkID, text: "other session prompt" }],
      }]),
    }, async (rig) => {
      await rig.ready("second answer")
      rig.emit({ id: "evt_busy", type: "session.status", properties: { sessionID, status: { type: "busy" } } })
      await rig.until("A is busy", () => rig.api.state.session.status(sessionID)?.type === "busy")
      const abort = rig.gate(abortPath)
      const revert = rig.gate(revertPath)
      const other = rig.gate(otherRevert)
      await rig.press("\x18u")
      await rig.until("A's abort", () => rig.posts(abortPath) === 1)
      if (navigation !== "stay") {
        rig.api.route.navigate("session", { sessionID: forkID })
        await rig.until("B's loaded prompt and composer", () => rig.frame().includes("other session prompt") &&
          rig.api.prompt.snapshot().sessionID === forkID && rig.api.prompt.snapshot().ready)
        rig.setDraft("B's own draft")
      }
      if (navigation === "return") {
        rig.api.route.navigate("session", { sessionID })
        await rig.ready("second answer")
        rig.setDraft("new A view draft")
      }
      abort.resolve(json(true))
      await rig.api.client.session.get({ sessionID })
      if (navigation === "stay") {
        await rig.until("A's revert", () => rig.posts(revertPath) === 1)
        revert.resolve(json({ ...session, revert: { messageID: "msg_0003" } }))
        await rig.until("A's confirmed undo in the composer", () => rig.draft().input === "second question")
      } else {
        revert.resolve(json(session))
      }
      observed.draft = rig.draft().input
      other.resolve(json({ ...session, id: forkID }))
    })
    expect({ ...observed, aborts: rig.posts(abortPath), a: rig.bodies(revertPath), b: rig.bodies(otherRevert) }).toEqual({
      draft: navigation === "stay" ? "second question" : navigation === "switch" ? "B's own draft" : "new A view draft",
      aborts: 1,
      a: navigation === "stay" ? [{ messageID: "msg_0003", files: false }] : [],
      b: [],
    })
  },
)
