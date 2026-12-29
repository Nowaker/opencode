import { expect, setDefaultTimeout, test } from "bun:test"
import { json } from "../../fixture/tui-sdk"
import { ENTER, sessionID, withApp, type Rig } from "../../fixture/apply-revert"
import type { NextTurnSource } from "../../../src/component/prompt/next-turn"

// The first test in the file also pays for starting the whole app.
setDefaultTimeout(60_000)

const promptPath = `/session/${sessionID}/message`
const initial = { agent: "build", model: { providerID: "test", modelID: "model" }, variant: null }
const other = { providerID: "test", modelID: "other" }

/** Types and sends a prompt, and answers what it was sent with. */
async function typed(rig: Rig, text: string) {
  const sent = rig.gate(promptPath)
  const before = rig.posts(promptPath)
  rig.setDraft(text)
  await rig.press(ENTER)
  await rig.until("the typed prompt to reach the server", () => rig.posts(promptPath) === before + 1)
  sent.resolve(json({ info: { id: `msg_09${before}` }, parts: [] }))
  const body = rig.bodies(promptPath).at(-1)
  return { agent: body.agent, model: { providerID: body.model.providerID, modelID: body.model.modelID }, variant: body.variant }
}

test("a profile set through the plugin API is what the next typed prompt runs on", async () => {
  await withApp({ width: 100, turns: true, choices: true }, async (rig) => {
    await rig.ready("second answer")
    expect(rig.api.prompt.setsProfile).toBe(true)
    expect(rig.api.prompt.profile?.()).toEqual(initial)

    const result = rig.api.prompt.setProfile?.({ sessionID, agent: "plan", model: other, variant: "max" })
    const chosen = { agent: "plan", model: other, variant: "max" }
    expect(result).toEqual({ status: "applied", profile: chosen })
    await rig.until("the footer to show the chosen model", () => rig.frame().includes("Other"))
    expect(await typed(rig, "on the chosen profile")).toEqual(chosen)
  })
})

test("a model or variant the TUI could not pick is refused and changes nothing", async () => {
  await withApp({ width: 100, turns: true, choices: true }, async (rig) => {
    await rig.ready("second answer")
    const set = rig.api.prompt.setProfile!
    expect(set({ model: { providerID: "test", modelID: "missing" } })).toEqual({ status: "refused", reason: "model", profile: initial })
    // The current model has no variants, and the requested one only high and max.
    expect(set({ variant: "high" })).toEqual({ status: "refused", reason: "variant", profile: initial })
    expect(set({ model: other, variant: "low" })).toEqual({ status: "refused", reason: "variant", profile: initial })
    expect(set({ agent: "explore" })).toEqual({ status: "refused", reason: "agent", profile: initial })
    expect(set({ sessionID: "ses_another", agent: "plan" })).toEqual({ status: "refused", reason: "session", profile: initial })
    expect(set({ model: "test/other" } as never)).toEqual({ status: "refused", reason: "invalid", profile: initial })
    expect(await typed(rig, "still on the first profile")).toEqual({ ...initial, variant: undefined })
  })
})

test("a profile naming some fields leaves the others as they were", async () => {
  await withApp({ width: 100, turns: true, choices: true }, async (rig) => {
    await rig.ready("second answer")
    const set = rig.api.prompt.setProfile!
    expect(set({ model: other })).toEqual({ status: "applied", profile: { ...initial, model: other } })
    expect(set({ variant: "high" })).toEqual({ status: "applied", profile: { ...initial, model: other, variant: "high" } })
    expect(set({ agent: "plan" })).toMatchObject({ status: "applied", profile: { agent: "plan" } })
    // Back on build, its own model choice and that model's variant are still there.
    expect(set({ agent: "build" })).toEqual({ status: "applied", profile: { agent: "build", model: other, variant: "high" } })
    expect(set({ variant: null })).toEqual({ status: "applied", profile: { agent: "build", model: other, variant: null } })
    expect(await typed(rig, "on the default variant")).toEqual({ agent: "build", model: other, variant: "default" })
  })
})

test("a pending next-turn override is reported beside the profile, and setting a profile leaves it pending", async () => {
  const pending = { agent: "plan", model: other, variant: "max" }
  const writes: unknown[] = []
  const nextTurn: NextTurnSource = {
    read: async () => ({ sessionID, ownerEpoch: "epoch-1", revision: "1", pending }),
    write: async (request) => {
      writes.push(request)
      throw new Error("unused")
    },
    subscribe: () => () => {},
    applied: () => undefined,
  }
  await withApp({ width: 100, turns: true, choices: true, nextTurn }, async (rig) => {
    await rig.ready("second answer")
    await rig.until("the owner's override to load", () => rig.api.prompt.profile?.().nextTurn !== undefined)
    expect(rig.api.prompt.profile?.()).toEqual({ ...initial, nextTurn: pending })

    expect(rig.api.prompt.setProfile?.({ sessionID, model: other })).toEqual({
      status: "applied",
      profile: { ...initial, model: other, nextTurn: pending },
    })
    expect(writes).toEqual([])
  })
})
