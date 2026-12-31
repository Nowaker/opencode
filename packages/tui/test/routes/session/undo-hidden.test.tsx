import { expect, setDefaultTimeout, test } from "bun:test"
import { ENTER, revertPath, session, sessionID, withApp } from "../../fixture/apply-revert"
import { json } from "../../fixture/tui-sdk"

setDefaultTimeout(60_000)

const abortPath = `/session/${sessionID}/abort`
const cases: readonly {
  readonly name: string
  readonly limit?: number
  readonly cut?: string
  readonly busy?: boolean
  readonly pinned?: boolean
  readonly large?: boolean
  readonly files?: boolean
  readonly target?: string
  readonly loadAbove?: boolean
  readonly cutDuringAbort?: string
}[] = [
  { name: "idle with only an answer below the divider", limit: 1 },
  { name: "running with only an answer below the divider", limit: 1, busy: true },
  { name: "only an answer with no pinned prompt", limit: 1, pinned: false },
  { name: "a hidden cut despite a loaded prompt", limit: 2, cut: "msg_0001", pinned: false, busy: true },
  { name: "a cut at the first row below the divider", limit: 2, cut: "msg_0003", busy: true },
  { name: "only an answer between divider and cut", limit: 2, cut: "msg_0005", busy: true, files: true },
  { name: "a loaded prompt below the divider", limit: 2, target: "msg_0003" },
  { name: "a loaded prompt and cut below the divider", limit: 2, cut: "msg_0004", target: "msg_0003" },
  { name: "nothing hidden", limit: 4, target: "msg_0003" },
  { name: "a cut that becomes unsafe during abort", limit: 2, busy: true, cutDuringAbort: "msg_0003" },
  { name: "over 100 rows with default limit, pinned first and /undo", large: true },
  { name: "over 100 rows with default limit, pinned first and /undo-files", large: true, files: true },
  { name: "a prompt loaded above the divider with no cut", large: true, loadAbove: true },
  { name: "a prompt and cut both loaded above the divider", large: true, loadAbove: true, cut: "msg_0004", target: "msg_0003" },
]

test.each(cases.flatMap((scenario) => [false, true].map((bound) => ({ ...scenario, bound }))))("Undo checks hidden history: $name (bounded=$bound)", async (scenario) => {
  let warned = false
  const rig = await withApp({
    width: 110,
    config: { transcript: { max_messages: scenario.limit, keep_first_prompt: scenario.pinned, bound_offscreen_history: scenario.bound } },
    history: (url, rows) => {
      const replies = scenario.large ? Array.from({ length: 225 }, (_, index) => {
        const id = `msg_reply_${String(index).padStart(3, "0")}`
        return {
          info: { ...rows[3].info, id, time: { created: rows[3].info.time.created + index + 1 } },
          parts: [{ ...rows[3].parts[0], id: `prt_${id}`, messageID: id, text: "tail answer" }],
        }
      }) : []
      const all = scenario.cut === "msg_0005" ? [...rows, {
        info: { ...rows[2].info, id: "msg_0005", time: { created: rows[3].info.time.created + 1 } },
        parts: [],
      }] : [...rows, ...replies]
      const limit = Number(url.searchParams.get("limit") ?? all.length)
      const after = url.searchParams.get("after")
      const page = after ? all.slice(all.findIndex((row) => row.info.id === after) + 1).slice(0, limit)
        : url.searchParams.get("order") === "asc" ? all.slice(0, limit) : all.slice(-limit)
      return json(page, { headers: { "x-total-count": String(all.length) } })
    },
  }, async (rig) => {
    const latest = scenario.large && !scenario.limit ? "msg_reply_224" : "msg_0004"
    await rig.until("history and focused composer", () => rig.messageIDs().includes(latest) && rig.api.prompt.snapshot().focused)
    if (scenario.large && scenario.limit === undefined) expect(rig.messageIDs()).toHaveLength(101)
    if (scenario.loadAbove) {
      rig.api.keymap.dispatchCommand("session.hidden.above.100")
      await rig.until("the prompt loaded above the divider", () => rig.messageIDs().includes("msg_0003"))
      expect(rig.messageIDs()).not.toContain("msg_reply_120")
    }
    if (scenario.cut) rig.updated({ messageID: scenario.cut })
    const status = scenario.busy ? "busy" : "idle"
    rig.emit({ id: "evt_undo_status", type: "session.status", properties: { sessionID, status: { type: status } } })
    await rig.until("stored cut and turn status", () =>
      rig.api.state.session.get(sessionID)?.revert?.messageID === scenario.cut && rig.api.state.session.status(sessionID)?.type === status,
    )
    const abort = rig.gate(abortPath)
    const reverting = rig.gate(revertPath)
    const warning = () => rig.frame().includes("Load all hidden messages")
    await rig.press(scenario.files ? "/undo-files" : "/undo")
    await rig.until("the Undo command menu", () => rig.frame().includes("Undo previous message"))
    await rig.press(ENTER)
    await rig.until("the warning or a request", () => warning() || rig.posts(abortPath) + rig.posts(revertPath) > 0)
    if (rig.posts(abortPath)) {
      if (scenario.cutDuringAbort) {
        rig.updated({ messageID: scenario.cutDuringAbort })
        await rig.until("the changed cut", () => rig.api.state.session.get(sessionID)?.revert?.messageID === scenario.cutDuringAbort)
      }
      abort.resolve(json(true))
      await rig.until("the warning or revert after abort", () => warning() || rig.posts(revertPath) > 0)
    }
    reverting.resolve(json(session))
    warned = warning()
  })
  expect({ warning: warned, aborts: rig.posts(abortPath), reverts: rig.bodies(revertPath) }).toEqual({
    warning: scenario.target === undefined,
    aborts: scenario.cutDuringAbort ? 1 : 0,
    reverts: scenario.target === undefined ? [] : [{ messageID: scenario.target, files: !!scenario.files }],
  })
})
