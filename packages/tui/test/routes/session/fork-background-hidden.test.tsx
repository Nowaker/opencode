import { expect, setDefaultTimeout, test } from "bun:test"
import { ENTER, forkPath, session, sessionID, withApp } from "../../fixture/apply-revert"
import { json } from "../../fixture/tui-sdk"

setDefaultTimeout(60_000)

test.each([
  { limit: 1, target: undefined },
  { limit: 2, target: "msg_0003" },
].flatMap((scenario) => [false, true].map((bound) => ({ ...scenario, bound }))))("background fork from the last prompt with $limit recent rows (bounded=$bound)", async ({ limit, target, bound }) => {
  const noticePath = `/session/${sessionID}/message`
  const observed = { warned: false, confirmed: false }
  const rig = await withApp({
    width: 110,
    turns: true,
    config: { transcript: { max_messages: limit, keep_first_prompt: true, bound_offscreen_history: bound } },
    history: (url, rows) => json(url.searchParams.get("order") === "asc" ? rows.slice(0, 1) : rows.slice(-limit), {
      headers: { "x-total-count": String(rows.length) },
    }),
  }, async (rig) => {
    await rig.until("the cropped transcript", () => rig.frame().includes("second answer") && rig.api.prompt.snapshot().focused)
    const fork = rig.gate(forkPath)
    const notice = rig.gate(noticePath)
    const warning = () => rig.frame().includes("Load all hidden messages")
    const confirm = () => rig.frame().includes("Fork this session from the last prompt")
    rig.api.keymap.dispatchCommand("session.fork.background.last-prompt")
    await rig.until("the fork confirmation or warning", () => warning() || confirm())
    observed.warned = warning()
    observed.confirmed = confirm()
    if (!observed.confirmed) return
    await rig.press(ENTER)
    await rig.until("the fork request", () => rig.posts(forkPath) === 1)
    fork.resolve(json(session))
    await rig.until("the fork notice", () => rig.posts(noticePath) === 1)
    notice.resolve(json({}))
  })
  expect(observed).toEqual({ warned: target === undefined, confirmed: target !== undefined })
  expect(rig.bodies(forkPath)).toMatchObject(target === undefined ? [] : [{ messageID: target }])
  expect(rig.posts(noticePath)).toBe(target === undefined ? 0 : 1)
})
