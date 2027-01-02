import { expect, setDefaultTimeout, test } from "bun:test"
import { delivered } from "../../fixture/bash-exit"
import { json } from "../../fixture/tui-sdk"
import type { NextTurnSource } from "../../../src/component/prompt/next-turn"
import { ENTER, forkID, forkPath, session, sessionID, withApp, type Rig } from "../../fixture/apply-revert"

// The first test in the file also pays for starting the whole app.
setDefaultTimeout(60_000)

const promptPath = `/session/${sessionID}/message`
const created = 1_700_000_000_000

/** A user message another client wrote, as this TUI's server publishes it. */
function arrive(
  rig: Rig,
  id: string,
  at: number,
  agent: string,
  modelID: string,
  variant?: string,
  withPart = true,
  promptOptions?: Record<string, unknown>,
  sessionID: string = session.id,
) {
  rig.emit({
    id: `evt_${id}_${agent}_${modelID}`,
    type: "message.updated",
    properties: {
      sessionID,
      info: {
        id,
        sessionID,
        role: "user",
        agent,
        model: { providerID: "test", modelID, ...(variant ? { variant } : {}) },
        time: { created: created + at },
        ...(promptOptions ? { promptOptions } : {}),
      },
    },
  })
  if (withPart) arrivePart(rig, id, false, undefined, undefined, sessionID)
}

function arrivePart(rig: Rig, messageID: string, ignored = false, text = "Incoming text", more: Record<string, unknown> = {}, sessionID: string = session.id) {
  rig.emit({
    id: `evt_part_${messageID}`,
    type: "message.part.updated",
    properties: {
      sessionID,
      part: { id: `prt_${messageID}`, sessionID, messageID, type: "text", text, ignored, ...more },
      time: created,
    },
  })
}

/** The agent, model and variant a delivery past the composer is sent with: the TUI's current pick. */
async function picked(rig: Rig, n: number, id: string = sessionID) {
  const promptPath = `/session/${id}/message`
  const messageID = `msg_01${String(n).padStart(2, "0")}`
  const sent = rig.gate(promptPath)
  const before = rig.posts(promptPath)
  expect(rig.api.prompt.deliver({ sessionID: id, text: "probe", messageID, partID: `prt_01${String(n).padStart(2, "0")}` }))
    .toMatchObject({ status: "submitted" })
  await rig.until("the probe to reach the server", () => rig.posts(promptPath) === before + 1)
  sent.resolve(json({ info: { id: messageID }, parts: [] }))
  const body = rig.bodies(promptPath).at(-1)
  return { agent: body.agent, model: { providerID: body.model.providerID, modelID: body.model.modelID }, variant: body.variant }
}

const initial = { agent: "build", model: { providerID: "test", modelID: "model" }, variant: undefined }

test("a user message from another client moves the pick, and the next delivery and submit run on it", async () => {
  await withApp({ width: 100, turns: true, choices: true }, async (rig) => {
    await rig.ready("second answer")
    expect(await picked(rig, 1)).toEqual(initial)

    arrive(rig, "msg_0010", 10, "plan", "other", "high")
    await rig.until("the footer to show the adopted model", () => rig.frame().includes("Other"))
    const adopted = { agent: "plan", model: { providerID: "test", modelID: "other" }, variant: "high" }
    expect(await picked(rig, 2)).toEqual(adopted)

    const sent = rig.gate(promptPath)
    rig.setDraft("typed here")
    await rig.press(ENTER)
    await rig.until("the typed prompt to reach the server", () => rig.posts(promptPath) === 3)
    sent.resolve(json({ info: { id: "msg_0099" }, parts: [] }))
    expect(rig.bodies(promptPath).at(-1)).toMatchObject(adopted)
  })
})

test("a one-turn prompt from another client leaves the pick on the session's own choice", async () => {
  await withApp({ width: 100, turns: true, choices: true }, async (rig) => {
    await rig.ready("second answer")
    const once = { agent: "plan", model: { providerID: "test", modelID: "other" }, variant: "high" }
    arrive(rig, "msg_0010", 10, "plan", "other", "high", true, once)
    await rig.until("the one-turn prompt to render", () => rig.messageIDs().includes("msg_0010") && rig.frame().includes("Incoming text"))
    expect(await picked(rig, 1)).toEqual(initial)

    arrive(rig, "msg_0011", 11, "plan", "other", "high")
    await rig.until("the footer to show the adopted model", () => rig.frame().includes("Other"))
    expect(await picked(rig, 2)).toEqual({ agent: "plan", model: { providerID: "test", modelID: "other" }, variant: "high" })
  })
})

test("a message rewritten under the same id moves the pick to what it was rewritten to", async () => {
  await withApp({ width: 100, turns: true, choices: true }, async (rig) => {
    await rig.ready("second answer")
    arrive(rig, "msg_0010", 10, "build", "model")
    expect(await picked(rig, 1)).toEqual(initial)

    arrive(rig, "msg_0010", 10, "plan", "other", "max")
    await rig.until("the footer to show the rewritten model", () => rig.frame().includes("Other"))
    expect(await picked(rig, 2)).toEqual({ agent: "plan", model: { providerID: "test", modelID: "other" }, variant: "max" })
  })
})

test("an ignored notice leaves the unsent composer selection alone, even before its part arrives", async () => {
  await withApp({ width: 100, turns: true, choices: true }, async (rig) => {
    await rig.ready("second answer")
    rig.api.keymap.dispatchCommand("agent.cycle")
    const selected = { ...initial, agent: "plan" }
    expect(await picked(rig, 1)).toEqual(selected)

    const id = "msg_0010"
    arrive(rig, id, 10, "build", "other", "high", false)
    await rig.until("the notice's metadata to sync", () => rig.messageIDs().includes(id))
    expect(await picked(rig, 2)).toEqual(selected)
    arrivePart(rig, id, true)
    await rig.until("the notice to render", () => rig.frame().includes("Incoming text"))
    expect(await picked(rig, 3)).toEqual(selected)
  })
})

test("an open dialog holds the pick, which moves once the dialog closes", async () => {
  await withApp({ width: 100, turns: true, choices: true }, async (rig) => {
    await rig.ready("second answer")
    rig.api.keymap.dispatchCommand("agent.list")
    await rig.until("the agent dialog", () => rig.frame().includes("Select agent"))

    arrive(rig, "msg_0010", 10, "plan", "other", "high")
    await rig.until("the message to sync", () => rig.messageIDs().includes("msg_0010"))
    expect(await picked(rig, 1)).toEqual(initial)

    rig.api.ui.dialog.clear()
    await rig.until("the pick to change after closing the dialog", () => rig.frame().includes("Other"))
    expect(await picked(rig, 2)).toEqual({ agent: "plan", model: { providerID: "test", modelID: "other" }, variant: "high" })
  })
})

test("a choice the person made while the dialog was open wins over the message that arrived meanwhile", async () => {
  await withApp({ width: 100, turns: true, choices: true }, async (rig) => {
    await rig.ready("second answer")
    rig.api.keymap.dispatchCommand("agent.list")
    await rig.until("the agent dialog", () => rig.frame().includes("Select agent"))

    arrive(rig, "msg_0010", 10, "build", "other", "high")
    await rig.until("the message to sync", () => rig.messageIDs().includes("msg_0010"))
    rig.api.keymap.dispatchCommand("agent.cycle")
    rig.api.ui.dialog.clear()
    await rig.until("the dialog to close", () => !rig.frame().includes("Select agent"))
    expect(await picked(rig, 1)).toEqual({ ...initial, agent: "plan" })
  })
})

test("a message naming an agent that is not a primary one leaves the pick alone", async () => {
  await withApp({ width: 100, turns: true, choices: true }, async (rig) => {
    await rig.ready("second answer")
    arrive(rig, "msg_0010", 10, "explore", "other", "high")
    await rig.until("the message to sync", () => rig.messageIDs().includes("msg_0010"))
    expect(await picked(rig, 1)).toEqual(initial)
  })
})

/** A model bump: the session's own engine republishes its row with a new model, and no message. */
function bump(rig: Rig, modelID: string, variant = "default", agent = "build") {
  rig.emit({
    id: `evt_bump_${agent}_${modelID}_${variant}`,
    type: "session.updated",
    properties: { sessionID, info: { ...session, agent, model: { id: modelID, providerID: "test", variant } } },
  })
}

const bumped = (variant?: string) => ({ agent: "build", model: { providerID: "test", modelID: "other" }, variant })

test("a model bump on the session row moves the pick, and the next typed prompt runs on it", async () => {
  await withApp({ width: 100, turns: true, choices: true }, async (rig) => {
    await rig.ready("second answer")
    bump(rig, "other", "max")
    await rig.until("the footer to show the bumped model", () => rig.frame().includes("Other"))
    expect(await picked(rig, 1)).toEqual(bumped("max"))

    const sent = rig.gate(promptPath)
    rig.setDraft("typed after the bump")
    await rig.press(ENTER)
    await rig.until("the typed prompt to reach the server", () => rig.posts(promptPath) === 2)
    sent.resolve(json({ info: { id: "msg_0099" }, parts: [] }))
    expect(rig.bodies(promptPath).at(-1)).toMatchObject(bumped("max"))
  })
})

// Both agents are pinned to Other at high, which the engine applies to a prompt that names no variant.
const pinned = { width: 100, turns: true, choices: true, pinned: true }
const line = (agent: string, variant: string) => `${agent} · Other Test · ${variant}`

/** The other session, whose row is on the same agent and model and says "default" without anybody's pick. */
async function openOther(rig: Rig) {
  rig.emit({
    id: "evt_other_row",
    type: "session.updated",
    properties: { sessionID: forkID, info: { ...session, id: forkID, agent: "build", model: { id: "other", providerID: "test", variant: "default" } } },
  })
  await rig.until("the other row to sync", () => rig.api.state.session.get(forkID)?.model?.id === "other")
  rig.api.route.navigate("session", { sessionID: forkID })
  await shows(rig, forkID)
}

async function comeBack(rig: Rig) {
  rig.api.route.navigate("session", { sessionID })
  await shows(rig, sessionID)
  await rig.ready("second answer")
}

const pickDefault = (rig: Rig, id: string = sessionID) =>
  expect(rig.api.prompt.setProfile?.({ sessionID: id, variant: null })?.status).toBe("applied")

test("a row that says default without a pick names no variant, here or in another session with a pinned agent", async () => {
  await withApp(pinned, async (rig) => {
    await rig.ready("second answer")
    bump(rig, "other")
    await rig.until("the agent's own variant", () => rig.frame().includes(line("Build", "high")))
    expect(await picked(rig, 1)).toEqual(bumped())
    await openOther(rig)
    await rig.until("the other session's variant", () => rig.frame().includes(line("Build", "high")))
    expect(await picked(rig, 2, forkID)).toEqual(bumped())
  })
})

test("a Default picked by hand is sent by name, belongs to its session and agent, and is found again unsent", async () => {
  await withApp(pinned, async (rig) => {
    await rig.ready("second answer")
    bump(rig, "other")
    await rig.until("the agent's own variant", () => rig.frame().includes(line("Build", "high")))
    pickDefault(rig)
    await rig.until("the picked Default", () => rig.frame().includes(line("Build", "default")))
    expect(await picked(rig, 1)).toEqual(bumped("default"))

    await openOther(rig)
    await rig.until("the other session's variant", () => rig.frame().includes(line("Build", "high")))
    expect(await picked(rig, 2, forkID)).toEqual(bumped())
    // A named variant picked there stays there too, though model.json remembers it for the model.
    expect(rig.api.prompt.setProfile?.({ sessionID: forkID, variant: "max" })?.status).toBe("applied")
    await comeBack(rig)
    await rig.until("this session's Default again", () => rig.frame().includes(line("Build", "default")))
    expect(await picked(rig, 3)).toEqual(bumped("default"))

    // Tab to the other agent and back: each keeps its own.
    await rig.press("\t")
    await rig.until("the other agent", () => rig.frame().includes("Plan · Other"))
    expect((await picked(rig, 4)).variant).not.toBe("default")
    await rig.press("\t")
    await rig.until("the first agent's Default", () => rig.frame().includes(line("Build", "default")))
  })
})

test("a newer message replaces the whole pick: with default it is taken over, without a variant none is chosen", async () => {
  await withApp(pinned, async (rig) => {
    await rig.ready("second answer")
    bump(rig, "other")
    await rig.until("the agent's own variant", () => rig.frame().includes(line("Build", "high")))
    // The row said "default" before, so the server does not change it: only the message tells.
    arrive(rig, "msg_0010", 200, "build", "other", "default")
    await rig.until("the Default picked elsewhere", () => rig.frame().includes(line("Build", "default")))
    expect(await picked(rig, 1)).toEqual(bumped("default"))
    arrive(rig, "msg_0011", 201, "build", "other")
    await rig.until("the agent's own variant again", () => rig.frame().includes(line("Build", "high")))
    expect(await picked(rig, 2)).toEqual(bumped())
  })
})

test("a Default picked here stays while the row of the prompt it was sent on arrives before its message", async () => {
  await withApp(pinned, async (rig) => {
    await rig.ready("second answer")
    bump(rig, "other", "max")
    await rig.until("the bumped variant", () => rig.frame().includes(line("Build", "max")))
    pickDefault(rig)
    expect(await send(rig, "at the model's default")).toMatchObject(bumped("default"))
    bump(rig, "other")
    await rig.until("the row to sync", () => rig.api.state.session.get(sessionID)?.model?.variant === "default")
    expect(await picked(rig, 1)).toEqual(bumped("default"))
  })
})

test("a Default the server refused to run is still picked", async () => {
  await withApp(pinned, async (rig) => {
    await rig.ready("second answer")
    bump(rig, "other")
    await rig.until("the agent's own variant", () => rig.frame().includes(line("Build", "high")))
    pickDefault(rig)
    const refused = rig.gate(promptPath)
    rig.setDraft("refused")
    await rig.press(ENTER)
    await rig.until("the prompt to leave for the server", () => rig.posts(promptPath) === 1 && rig.api.prompt.read().input === "")
    refused.resolve(json({ name: "PromptAdmissionError", data: { message: "no", possiblyAccepted: false } }, { status: 400 }))
    await rig.until("the draft to come back", () => rig.api.prompt.read().input === "refused")
    // Not sent, so it was picked by hand and a bump does not move it.
    bump(rig, "model")
    await rig.until("the row to sync", () => rig.api.state.session.get(sessionID)?.model?.id === "model")
    expect(await picked(rig, 1)).toEqual(bumped("default"))
  })
})

test("a delivery that repeats the choice before it chooses nothing, and one that names another is followed", async () => {
  await withApp(pinned, async (rig) => {
    await rig.ready("second answer")
    bump(rig, "other")
    arrive(rig, "msg_0010", 200, "build", "other", "default")
    await rig.until("the Default picked elsewhere", () => rig.frame().includes(line("Build", "default")))
    const deliver = async (id: string, at: number, variant?: string) => {
      arrive(rig, id, at, "build", "other", variant, false)
      arrivePart(rig, id, false, "a finish notice", { metadata: { vibetermInboxReceipt: { version: 1, partIds: [] } } })
      await rig.until("the delivery to sync", () => rig.api.state.part(id).length === 1)
    }
    await deliver("msg_0011", 201)
    await deliver("msg_0012", 202)
    expect(await picked(rig, 1)).toEqual(bumped("default"))
    await deliver("msg_0013", 203, "max")
    await rig.until("the variant the delivery named", () => rig.frame().includes(line("Build", "max")))
  })
})

test("an unsent pick on home stays however often home is left and opened again", async () => {
  await withApp({ width: 100, turns: true, choices: true }, async (rig) => {
    await rig.ready("second answer")
    rig.api.route.navigate("home")
    await shows(rig, null)
    const other = { providerID: "test", modelID: "other" }
    expect(rig.api.prompt.setProfile?.({ sessionID: null, agent: "plan", model: other, variant: "max" })?.status).toBe("applied")
    for (const visit of [1, 2, 3]) {
      await comeBack(rig)
      expect(rig.api.prompt.profile?.(), `the session, visit ${visit}`).toMatchObject({ agent: "build", variant: null })
      rig.api.route.navigate("home")
      await shows(rig, null)
      expect(rig.api.prompt.profile?.(), `home, visit ${visit}`).toMatchObject({ agent: "plan", model: other, variant: "max" })
    }
  })
})

test("history that loads after the row tells that Default was picked, and still does not undo a bump", async () => {
  const loaded = Promise.withResolvers<void>()
  const row = { agent: "build", model: { id: "other", providerID: "test", variant: "default" } }
  const chose = (messages: readonly unknown[]) =>
    messages.map((entry) => {
      const { info, ...rest } = entry as { info: { role: string } }
      return { ...rest, info: info.role === "user" ? { ...info, agent: "build", model: { providerID: "test", modelID: "other", variant: "default" } } : info }
    })
  const history = (_url: URL, messages: readonly unknown[]) => loaded.promise.then(() => json(chose(messages)))
  await withApp({ ...pinned, row, history }, async (rig) => {
    await rig.until("the row's model at the agent's own variant", () => rig.frame().includes(line("Build", "high")))
    loaded.resolve()
    await rig.ready("second answer")
    await rig.until("the Default its last prompt was sent on", () => rig.frame().includes(line("Build", "default")))
    expect(await picked(rig, 1)).toEqual(bumped("default"))
    bump(rig, "other", "max")
    await rig.until("the bump", () => rig.frame().includes(line("Build", "max")))
  })
})

test("a user message after the bump moves the pick again", async () => {
  await withApp({ width: 100, turns: true, choices: true }, async (rig) => {
    await rig.ready("second answer")
    bump(rig, "other", "max")
    await rig.until("the footer to show the bumped model", () => rig.frame().includes("Other"))
    // As the server does for a prompt on another choice than the row's: the row first, then the message.
    bump(rig, "model")
    arrive(rig, "msg_0010", 200, "build", "model")
    await rig.until("the footer to leave the bumped model", () => !rig.frame().includes("Other"))
    expect(await picked(rig, 1)).toEqual(initial)
  })
})

test("a session update that leaves the model alone changes nothing", async () => {
  await withApp({ width: 100, turns: true, choices: true }, async (rig) => {
    await rig.ready("second answer")
    bump(rig, "model")
    await rig.until("the row to sync", () => rig.api.state.session.get(sessionID)?.model?.id === "model")
    arrive(rig, "msg_0010", 200, "plan", "other", "high")
    await rig.until("the footer to show the message's model", () => rig.frame().includes("Other"))
    rig.emit({ id: "evt_title", type: "session.updated", properties: { sessionID, info: { ...session, title: "Renamed", agent: "build", model: { id: "model", providerID: "test", variant: "default" } } } })
    await rig.until("the title to sync", () => rig.api.state.session.get(sessionID)?.title === "Renamed")
    expect(await picked(rig, 1)).toEqual({ agent: "plan", model: { providerID: "test", modelID: "other" }, variant: "high" })
  })
})

test("an open dialog holds a bump until it closes", async () => {
  await withApp({ width: 100, turns: true, choices: true }, async (rig) => {
    await rig.ready("second answer")
    rig.api.keymap.dispatchCommand("agent.list")
    await rig.until("the agent dialog", () => rig.frame().includes("Select agent"))
    bump(rig, "other", "high")
    await rig.until("the bump to sync", () => rig.api.state.session.get(sessionID)?.model?.id === "other")
    expect(await picked(rig, 1)).toEqual(initial)
    rig.api.ui.dialog.clear()
    await rig.until("the dialog to close", () => !rig.frame().includes("Select agent"))
    expect(await picked(rig, 2)).toEqual(bumped("high"))
  })
})

/** Types a prompt and sends it on the pick; returns what the server got. */
async function send(rig: Rig, text: string) {
  const before = rig.posts(promptPath)
  const sent = rig.gate(promptPath)
  rig.setDraft(text)
  await rig.press(ENTER)
  await rig.until("the typed prompt to reach the server", () => rig.posts(promptPath) === before + 1)
  sent.resolve(json({ info: { id: "msg_0099" }, parts: [] }))
  return rig.bodies(promptPath).at(-1)
}

type Pending = "permission" | "question"

/** A request of the running turn, which takes the prompt's place until it is answered. */
async function ask(rig: Rig, kind: Pending) {
  if (kind === "permission")
    rig.emit({
      id: "evt_asked",
      type: "permission.asked",
      properties: { id: "per_1", sessionID, permission: "bash", patterns: ["ls"], metadata: { command: "ls" }, always: [] },
    })
  if (kind === "question")
    rig.emit({
      id: "evt_asked",
      type: "question.asked",
      properties: { id: "que_1", sessionID, questions: [{ question: "Which one?", header: "Pick", options: [{ label: "First", description: "" }] }] },
    })
  await rig.until(`the ${kind}`, () => rig.frame().includes(kind === "permission" ? "Permission required" : "Which one?"))
}

async function answer(rig: Rig, kind: Pending) {
  if (kind === "permission")
    rig.emit({ id: "evt_answered", type: "permission.replied", properties: { sessionID, requestID: "per_1", reply: "once" } })
  if (kind === "question")
    rig.emit({ id: "evt_answered", type: "question.replied", properties: { sessionID, requestID: "que_1", answers: [["First"]] } })
  await rig.until("the prompt again", () => rig.api.prompt.snapshot().ready && rig.api.prompt.snapshot().focused)
}

const byHand = {
  agent: async (rig: Rig) => {
    await rig.press("\t")
    await rig.until("the agent under the prompt", () => rig.frame().includes("Plan · Model"))
  },
  model: async (rig: Rig) => {
    rig.api.keymap.dispatchCommand("model.list")
    await rig.until("the model dialog", () => rig.frame().includes("Select model") && rig.filterFocused())
    await rig.press("Other")
    await rig.until("the model filtered", () => rig.frame().includes("Other"))
    await rig.press(ENTER)
    // A model with variants asks for one next; closing that keeps its default.
    await rig.until("the variant dialog", () => rig.frame().includes("Select variant"))
    rig.api.ui.dialog.clear()
    await rig.until("the model under the prompt", () => rig.frame().includes("Build · Other") && !rig.frame().includes("Select variant"))
  },
}

test.each([
  { choice: "agent", kind: "permission" },
  { choice: "agent", kind: "question" },
  { choice: "model", kind: "permission" },
  { choice: "model", kind: "question" },
] as const)("a $kind leaves the $choice picked by hand alone, and the next Enter sends on it", async ({ choice, kind }) => {
  await withApp({ width: 100, turns: true, choices: true }, async (rig) => {
    await rig.ready("second answer")
    await byHand[choice](rig)
    await ask(rig, kind)
    await answer(rig, kind)
    const sent = rig.gate(promptPath)
    await rig.press("next")
    await rig.press(ENTER)
    await rig.until("the prompt to reach the server", () => rig.posts(promptPath) === 1)
    sent.resolve(json({ info: { id: "msg_0099" }, parts: [] }))
    expect(rig.bodies(promptPath)[0]).toMatchObject(
      choice === "agent" ? { agent: "plan", model: { modelID: "model" } } : { agent: "build", model: { modelID: "other" } },
    )
  })
})

test("a model bump during a permission moves the pick once it is answered", async () => {
  await withApp({ width: 100, turns: true, choices: true }, async (rig) => {
    await rig.ready("second answer")
    await ask(rig, "permission")
    bump(rig, "other", "max")
    await answer(rig, "permission")
    expect(await picked(rig, 1)).toEqual(bumped("max"))
    // Followed, not picked by hand, so the next change during a permission is followed as well.
    await ask(rig, "question")
    bump(rig, "model")
    await answer(rig, "question")
    expect(await picked(rig, 2)).toEqual(initial)
  })
})

test("a choice made by hand before a permission wins over a bump during it, and one after it was sent on moves it", async () => {
  await withApp({ width: 100, turns: true, choices: true }, async (rig) => {
    await rig.ready("second answer")
    await byHand.agent(rig)
    await ask(rig, "permission")
    bump(rig, "other", "max")
    await answer(rig, "permission")
    expect(await picked(rig, 1)).toEqual({ ...initial, agent: "plan" })
    await send(rig, "on my own pick")
    bump(rig, "other", "high")
    await rig.until("the footer to show the bumped model", () => rig.frame().includes("Build · Other"))
    expect(await picked(rig, 2)).toEqual(bumped("high"))
  })
})

test.each(["another session", "the home screen"])("coming back from %s finds the pick made by hand, unsent", async (from) => {
  await withApp({ width: 100, turns: true, choices: true }, async (rig) => {
    await rig.ready("second answer")
    await byHand.agent(rig)
    if (from === "the home screen") rig.api.route.navigate("home")
    if (from === "another session") {
      rig.emit({
        id: "evt_fork_row",
        type: "session.updated",
        properties: { sessionID: forkID, info: { ...session, id: forkID, agent: "plan", model: { id: "other", providerID: "test", variant: "high" } } },
      })
      rig.api.route.navigate("session", { sessionID: forkID })
      await rig.until("the other session's choice", () => rig.frame().includes("Plan · Other"))
    }
    await rig.until("the other prompt", () => rig.api.prompt.snapshot().sessionID !== sessionID && rig.api.prompt.snapshot().ready)
    rig.api.route.navigate("session", { sessionID })
    await rig.until("this session's prompt", () => rig.api.prompt.snapshot().sessionID === sessionID && rig.api.prompt.snapshot().ready)
    await rig.until("this session's pick", () => rig.frame().includes("Plan · Model"))
    expect(await picked(rig, 1)).toEqual({ ...initial, agent: "plan" })
  })
})

test.each([true, false])("leaving the session's screen and coming back keeps the pick, history dropped meanwhile: %p", async (bound) => {
  const config = { transcript: { bound_offscreen_history: bound } }
  await withApp({ width: 100, turns: true, choices: true, config }, async (rig) => {
    await rig.ready("second answer")
    bump(rig, "model")
    await rig.until("the row to sync", () => rig.api.state.session.get(sessionID)?.model?.id === "model")
    await byHand.agent(rig)
    // A screen without a prompt of its own, as a subagent's session is.
    rig.api.route.navigate("elsewhere")
    await rig.until("the transcript to go", () => !rig.frame().includes("second answer"))
    if (bound) await rig.until("the history to be dropped", () => rig.messageIDs().length === 0)
    rig.api.route.navigate("session", { sessionID })
    await rig.ready("second answer")
    expect(await picked(rig, 1)).toEqual({ ...initial, agent: "plan" })
  })
})

const shows = (rig: Rig, id: string | null) =>
  rig.until(`the prompt of ${id}`, () => rig.api.prompt.snapshot().sessionID === id && rig.api.prompt.snapshot().ready)

test("a pick made in a fork without messages stays there", async () => {
  await withApp({ width: 100, turns: true, choices: true }, async (rig) => {
    await rig.ready("second answer")
    const forked = rig.gate(forkPath)
    await rig.actions("first question")
    await rig.click("Fork")
    forked.resolve(json({ ...session, id: forkID }))
    await shows(rig, forkID)
    await byHand.agent(rig)
    rig.api.route.navigate("session", { sessionID })
    await shows(rig, sessionID)
    await rig.ready("second answer")
    expect(await picked(rig, 1)).toEqual(initial)
  })
})

test("the first prompt of a session, from another client, leaves a pick made by hand alone until the person goes back", async () => {
  await withApp({ width: 100, turns: true, choices: true }, async (rig) => {
    await rig.ready("second answer")
    const forked = rig.gate(forkPath)
    await rig.actions("first question")
    await rig.click("Fork")
    forked.resolve(json({ ...session, id: forkID }))
    await shows(rig, forkID)
    await byHand.agent(rig)
    arrive(rig, "msg_0010", 10, "build", "other", "high", true, undefined, forkID)
    await rig.until("the prompt to show", () => rig.frame().includes("Incoming text"))
    expect(await picked(rig, 1, forkID)).toEqual({ ...initial, agent: "plan" })
    await rig.press("\t")
    await rig.until("the footer to show what the session runs on", () => rig.frame().includes("Build · Other"))
    expect(await picked(rig, 2, forkID)).toEqual(bumped("high"))
  })
})

const cycling: Record<string, (rig: Rig) => void | Promise<void>> = {
  "Tab, the agent": (rig) => rig.press("\t"),
  "Ctrl+T, the variant": (rig) => rig.press("\x14"),
  "F2, the recent model": (rig) => void rig.api.keymap.dispatchCommand("model.cycle_recent"),
}

test.each(Object.keys(cycling).flatMap((key) => [[key, "permission"], [key, "subagent"]] as const))(
  "what cycles the pick does nothing where no prompt shows it: %s, on the screen of a %s",
  async (key, screen) => {
    await withApp({ width: 100, turns: true, choices: true, subagent: true }, async (rig) => {
      await rig.ready("second answer")
      // On a model with variants, and with another recent one to move to.
      for (const modelID of ["model", "other"])
        expect(rig.api.prompt.setProfile?.({ sessionID, model: { providerID: "test", modelID } })?.status).toBe("applied")
      const start = await picked(rig, 1)
      expect(start).toEqual(bumped())
      await cycling[key](rig)
      const moved = await picked(rig, 2)
      expect(moved).not.toEqual(start)

      if (screen === "permission") await ask(rig, "permission")
      if (screen === "subagent") {
        rig.api.route.navigate("session", { sessionID: forkID })
        await rig.until("the subagent's screen", () => rig.frame().includes("Parent") && !rig.frame().includes("second answer"))
      }
      await cycling[key](rig)
      if (screen === "permission") await answer(rig, "permission")
      if (screen === "subagent") {
        rig.api.route.navigate("session", { sessionID })
        await rig.ready("second answer")
      }
      expect(await picked(rig, 3)).toEqual(moved)
    })
  },
)

/** What automatic compaction writes on the agent and model of the turn it interrupts: its request, then the continuation. */
async function compact(rig: Rig) {
  arrive(rig, "msg_0020", 300, "build", "model", undefined, false)
  rig.emit({
    id: "evt_part_compaction",
    type: "message.part.updated",
    properties: { sessionID, part: { id: "prt_0020", sessionID, messageID: "msg_0020", type: "compaction", auto: true }, time: created },
  })
  arrive(rig, "msg_0021", 301, "build", "model", undefined, false)
  rig.emit({
    id: "evt_part_continue",
    type: "message.part.updated",
    properties: {
      sessionID,
      part: { id: "prt_0021", sessionID, messageID: "msg_0021", type: "text", text: "Continue", synthetic: true, metadata: { compaction_continue: true } },
      time: created,
    },
  })
  await rig.until("the compaction to sync", () => rig.messageIDs().includes("msg_0021"))
}

test("automatic compaction leaves a pick made by hand alone", async () => {
  await withApp({ width: 100, turns: true, choices: true }, async (rig) => {
    await rig.ready("second answer")
    await byHand.agent(rig)
    await compact(rig)
    expect(await send(rig, "after the compaction")).toMatchObject({ agent: "plan", model: { modelID: "model" } })
  })
})

test("automatic compaction does not take back a model bump", async () => {
  await withApp({ width: 100, turns: true, choices: true }, async (rig) => {
    await rig.ready("second answer")
    bump(rig, "other", "max")
    await rig.until("the footer to show the bumped model", () => rig.frame().includes("Other"))
    await compact(rig)
    expect(await picked(rig, 1)).toEqual(bumped("max"))
  })
})

test.each([true, false])("applying a revert does not bring back an older message's choice, picked by hand: %p", async (hand) => {
  await withApp({ width: 100, turns: true, choices: true }, async (rig) => {
    await rig.ready("second answer")
    arrive(rig, "msg_0010", 10, "build", "other", "high")
    await rig.until("the footer to show the message's model", () => rig.frame().includes("Build · Other"))
    if (hand) {
      await rig.press("\t")
      await rig.until("the agent under the prompt", () => rig.frame().includes("Plan · Model"))
    }
    const before = await picked(rig, 1)
    rig.emit({ id: "evt_removed", type: "message.removed", properties: { sessionID, messageID: "msg_0010" } })
    await rig.until("the reverted message to go", () => !rig.messageIDs().includes("msg_0010"))
    expect(await picked(rig, 2)).toEqual(before)
    // The next message is new again.
    if (hand) return
    arrive(rig, "msg_0011", 11, "plan", "model")
    await rig.until("the footer to show the new message's agent", () => rig.frame().includes("Plan · Model"))
  })
})

test("a prompt from another client leaves a pick made by hand alone until that has been sent on", async () => {
  await withApp({ width: 100, turns: true, choices: true }, async (rig) => {
    await rig.ready("second answer")
    await byHand.agent(rig)
    arrive(rig, "msg_0010", 10, "build", "other", "high")
    await rig.until("the message to sync", () => rig.messageIDs().includes("msg_0010"))
    expect(await send(rig, "on my own pick")).toMatchObject({ agent: "plan", model: { modelID: "model" } })
    // The engine can store it on another agent, as it does for Hephaestus with a Claude model; the pick follows that.
    arrive(rig, "msg_0011", 11, "build", "other", "max")
    await rig.until("the footer to show the stored choice", () => rig.frame().includes("Build · Other"))
    expect(await picked(rig, 1)).toEqual(bumped("max"))
  })
})

function planExit(rig: Rig, compacted?: number) {
  rig.emit({
    id: "evt_plan_exit",
    type: "message.part.updated",
    properties: {
      sessionID,
      part: {
        id: "prt_plan_exit", sessionID, messageID: "msg_0004", type: "tool", callID: "call_plan_exit", tool: "plan_exit",
        state: { status: "completed", input: {}, output: "", title: "", metadata: {}, time: { start: created, end: created, compacted } },
      },
      time: created,
    },
  })
  return rig.until("the finished tool to sync", () => rig.api.state.part("msg_0004").some((part) => part.id === "prt_plan_exit"))
}

const synced = (rig: Rig, modelID: string, agent = "build") =>
  rig.until("the row to sync", () => {
    const row = rig.api.state.session.get(sessionID)
    return row?.model?.id === modelID && row.agent === agent
  })

test.each(["before", "after"])(
  "leaving plan mode is no pick made by hand, and one made after it holds, the tool's message arriving %s it completes",
  async (order) => {
    await withApp({ width: 100, turns: true, choices: true }, async (rig) => {
      await rig.ready("second answer")
      bump(rig, "model", "default", "plan")
      await rig.until("the agent under the prompt", () => rig.frame().includes("Plan · Model"))
      if (order === "after") await planExit(rig)
      arrive(rig, "msg_0011", 11, "build", "other", "high")
      await rig.until("the footer to show the message's model", () => rig.frame().includes("Build · Other"))
      if (order === "before") await planExit(rig)
      expect(await picked(rig, 1)).toEqual(bumped("high"))

      await byHand.agent(rig)
      bump(rig, "other", "max")
      await synced(rig, "other")
      expect(await picked(rig, 2)).toEqual({ ...initial, agent: "plan" })
    })
  },
)

test.each([
  { what: "model", gone: "other", from: { modelID: "other", variant: "max", agent: "build" }, to: { modelID: "model", variant: "default", agent: "plan" } },
  { what: "agent", gone: "plan", from: { modelID: "model", variant: "default", agent: "plan" }, to: { modelID: "other", variant: "max", agent: "build" } },
])("a $what the server no longer lists is no pick made by hand", async ({ gone, from, to }) => {
  const missing: string[] = []
  await withApp({ width: 100, turns: true, choices: true, gone: missing }, async (rig) => {
    // The transcript names agents and models too, so this asks the prompt itself.
    const on = (label: string, agent: string, modelID: string) =>
      rig.until(label, () => {
        const profile = rig.api.prompt.profile?.()
        return profile?.agent === agent && profile.model?.modelID === modelID
      })
    await rig.ready("second answer")
    bump(rig, from.modelID, from.variant, from.agent)
    await on("the prompt to follow the bump", from.agent, from.modelID)
    missing.push(gone)
    rig.emit({ id: "evt_disposed", type: "server.instance.disposed", properties: { directory: session.directory } })
    await on("the prompt to fall back", "build", "model")
    bump(rig, to.modelID, to.variant, to.agent)
    await on("the prompt to follow the next bump", to.agent, to.modelID)
  })
})

test("a change a pick made by hand kept out is followed once the person goes back to the old choice", async () => {
  await withApp({ width: 100, turns: true, choices: true }, async (rig) => {
    await rig.ready("second answer")
    bump(rig, "model")
    await synced(rig, "model")
    await byHand.agent(rig)
    bump(rig, "other", "max")
    await synced(rig, "other")
    expect(await picked(rig, 1)).toEqual({ ...initial, agent: "plan" })
    await rig.press("\t")
    await rig.until("the footer to show the bumped model", () => rig.frame().includes("Build · Other"))
    expect(await picked(rig, 2)).toEqual(bumped("max"))
  })
})

test("a model bump is followed also while the session's own agent is gone, but not over a pick made by hand", async () => {
  await withApp({ width: 100, turns: true, choices: true }, async (rig) => {
    await rig.ready("second answer")
    bump(rig, "other", "max", "retired")
    await rig.until("the footer to show the bumped model", () => rig.frame().includes("Build · Other"))
    expect(await picked(rig, 1)).toEqual(bumped("max"))

    // The transcript says "Build · Model" too, so this asks for the row.
    bump(rig, "model", "default", "retired")
    await synced(rig, "model", "retired")
    await rig.until("the prompt to follow the next one", () => rig.api.prompt.profile?.().model?.modelID === "model")
    await byHand.agent(rig)
    bump(rig, "other", "high", "retired")
    await synced(rig, "other", "retired")
    expect(await picked(rig, 2)).toEqual({ ...initial, agent: "plan" })
    // Kept out, it is due once the person goes back to the old choice.
    await rig.press("\t")
    await rig.until("the footer to show the change kept out", () => rig.frame().includes("Build · Other"))
    expect(await picked(rig, 3)).toEqual(bumped("high"))
  })
})

test("a session's row that names a subagent leaves the pick alone, model included", async () => {
  await withApp({ width: 100, turns: true, choices: true }, async (rig) => {
    await rig.ready("second answer")
    bump(rig, "other", "max", "explore")
    await synced(rig, "other", "explore")
    expect(await picked(rig, 1)).toEqual(initial)
  })
})

test("a session whose last prompt ran on a subagent opens without that prompt's model", async () => {
  const loaded = Promise.withResolvers<void>()
  const row = { agent: "explore", model: stored("other", "max") }
  const history = lateHistory(loaded.promise, { agent: "explore", model: on("other", "max") })
  await withApp({ width: 100, turns: true, choices: true, row, history }, async (rig) => {
    await hasRow(rig, "other")
    expect(rig.api.prompt.profile?.()).toMatchObject({ agent: "build", model: { modelID: "model" } })
    loaded.resolve()
    await rig.ready("second answer")
    expect(await picked(rig, 1)).toEqual(initial)
  })
})

test("a send the server refuses leaves the pick made by hand in force", async () => {
  await withApp({ width: 100, turns: true, choices: true }, async (rig) => {
    await rig.ready("second answer")
    await byHand.agent(rig)
    const refused = rig.gate(promptPath)
    rig.setDraft("refused")
    await rig.press(ENTER)
    await rig.until("the prompt to leave for the server", () => rig.posts(promptPath) === 1 && rig.api.prompt.read().input === "")
    refused.resolve(json({ name: "PromptAdmissionError", data: { message: "no", possiblyAccepted: false } }, { status: 400 }))
    await rig.until("the draft to come back", () => rig.api.prompt.read().input === "refused")
    bump(rig, "other", "max")
    await synced(rig, "other")
    const again = rig.gate(promptPath)
    await rig.press(ENTER)
    await rig.until("the prompt to reach the server again", () => rig.posts(promptPath) === 2)
    again.resolve(json({ info: { id: "msg_0099" }, parts: [] }))
    expect(rig.bodies(promptPath).at(-1)).toMatchObject({ agent: "plan", model: { modelID: "model" } })
  })
})

test.each([[["first", "second"]], [["second", "first"]]])("two sends in a row the server refuses, %p, leave the pick made by hand in force", async (order) => {
  await withApp({ width: 100, turns: true, choices: true }, async (rig) => {
    await rig.ready("second answer")
    await byHand.agent(rig)
    const answers: Record<string, ReturnType<Rig["gate"]>> = {}
    for (const [index, text] of ["first", "second"].entries()) {
      answers[text] = rig.gate(promptPath)
      // Typed: a plugin may not replace the draft while the first one is on its way.
      for (const char of text) await rig.press(char)
      await rig.press(ENTER)
      await rig.until("the prompt to leave for the server", () => rig.posts(promptPath) === index + 1 && rig.api.prompt.read().input === "")
    }
    for (const text of order) {
      answers[text]!.resolve(json({ name: "PromptAdmissionError", data: { message: "no", possiblyAccepted: false } }, { status: 400 }))
      await rig.until("the draft to come back", () => rig.api.prompt.read().input.includes(text))
    }
    bump(rig, "other", "max")
    await synced(rig, "other")
    expect(await picked(rig, 1)).toEqual({ ...initial, agent: "plan" })
  })
})

test("a !command, whose message names no variant, leaves the variant alone", async () => {
  await withApp({ width: 100, turns: true, choices: true }, async (rig) => {
    await rig.ready("second answer")
    bump(rig, "other", "max")
    await rig.until("the footer to show the bumped model", () => rig.frame().includes("Build · Other"))
    // One of an engine that marks it, and one from before that, told by its text.
    for (const [id, text, metadata] of [
      ["msg_0020", "a command ran", { shell_command: true }],
      ["msg_0021", "The following tool was executed by the user", undefined],
    ] as const) {
      arrive(rig, id, 300, "build", "other", undefined, false)
      arrivePart(rig, id, false, text, { synthetic: true, metadata })
      await rig.until("the message to sync", () => rig.api.state.part(id).length === 1)
    }
    expect(await picked(rig, 1)).toEqual(bumped("max"))
    // Any other message without a variant says that none is chosen.
    arrive(rig, "msg_0022", 301, "build", "other")
    await rig.until("the variant to go", () => rig.api.prompt.profile?.().variant === null)
    expect(await picked(rig, 2)).toEqual(bumped())
  })
})

test("a prompt compaction copies under a new ID does not take back a model bump", async () => {
  await withApp({ width: 100, turns: true, choices: true }, async (rig) => {
    await rig.ready("second answer")
    bump(rig, "other", "max")
    await rig.until("the footer to show the bumped model", () => rig.frame().includes("Build · Other"))
    arrive(rig, "msg_0020", 300, "build", "model")
    await rig.until("the copy to sync", () => rig.messageIDs().includes("msg_0020"))
    expect(await picked(rig, 1)).toEqual(bumped("max"))
  })
})

test("history that loads after the session's row does not take back a model bump made since its last prompt", async () => {
  const loaded = Promise.withResolvers<void>()
  const row = { agent: "build", model: { id: "other", providerID: "test", variant: "max" } }
  const history = (_url: URL, messages: readonly unknown[]) => loaded.promise.then(() => json(messages))
  await withApp({ width: 100, turns: true, choices: true, row, history }, async (rig) => {
    const model = () => rig.api.prompt.profile?.().model?.modelID
    await rig.until("the prompt to take the row's model", () => model() === "other")
    expect(rig.messageIDs()).toEqual([])
    loaded.resolve()
    await rig.ready("second answer")
    expect(await picked(rig, 1)).toEqual(bumped("max"))
    // A change after that is followed as before.
    bump(rig, "model")
    await rig.until("the prompt to follow the next bump", () => model() === "model")
  })
})

/** A session's history that waits for `loaded`, and whose prompts all ran on `chose`. */
function lateHistory(loaded: Promise<void>, chose: { agent: string; model: { providerID: string; modelID: string; variant?: string } }) {
  return (_url: URL, messages: readonly { info: { role: string } }[]) =>
    loaded.then(() =>
      json(messages.map((entry) => (entry.info.role === "user" ? { ...entry, info: { ...entry.info, ...chose } } : entry))))
}
const stored = (id: string, variant?: string) => ({ id, providerID: "test", ...(variant ? { variant } : {}) })
const on = (modelID: string, variant?: string) => ({ providerID: "test", modelID, ...(variant ? { variant } : {}) })
const hasRow = (rig: Rig, modelID: string) =>
  rig.until("the prompt to have the row", () =>
    rig.api.prompt.snapshot().sessionID === sessionID && rig.api.prompt.snapshot().ready &&
    rig.api.state.session.get(sessionID)?.model?.id === modelID)

// "retired" is an agent or a model the server dropped. `elsewhere` is the agent of the screen before.
test.each([
  {
    what: "the row's model is gone: the prompt's model, the row's agent",
    row: { agent: "build", model: stored("retired") }, chose: { agent: "plan", model: on("other", "max") },
    first: { agent: "build", modelID: "model" }, opens: bumped("max"), elsewhere: "plan",
  },
  {
    what: "the row's agent is gone: the prompt's agent, the row's model and variant",
    row: { agent: "retired", model: stored("other", "high") }, chose: { agent: "plan", model: on("model") },
    first: { agent: "build", modelID: "other" }, opens: { ...bumped("high"), agent: "plan" }, elsewhere: "build",
  },
  {
    what: "both are gone: the prompt's choice",
    row: { agent: "retired", model: stored("retired") }, chose: { agent: "plan", model: on("other", "max") },
    first: { agent: "build", modelID: "model" }, opens: { ...bumped("max"), agent: "plan" }, elsewhere: "build",
  },
  {
    what: "the agent is gone in both: the agent that is there, the row's model and variant",
    row: { agent: "retired", model: stored("other", "high") }, chose: { agent: "retired", model: on("model") },
    first: { agent: "build", modelID: "other" }, opens: bumped("high"), elsewhere: "build",
  },
])("a session opens when $what", async ({ row, chose, first, opens, elsewhere }) => {
  const loaded = Promise.withResolvers<void>()
  await withApp({ width: 100, turns: true, choices: true, row, history: lateHistory(loaded.promise, chose) }, async (rig) => {
    // The row first: what works of it is on the prompt before any message is there.
    await hasRow(rig, row.model.id)
    await rig.until("the working half of the row", () => rig.api.prompt.profile?.().model?.modelID === first.modelID)
    expect(rig.api.prompt.profile?.().agent).toBe(first.agent)
    if (row.model.id === "retired")
      await rig.until("the missing model to be named", () => rig.frame().includes("test/retired is not valid"))
    expect(rig.messageIDs()).toEqual([])
    loaded.resolve()
    await rig.ready("second answer")
    expect(await picked(rig, 1)).toEqual(opens)

    // Both at once: opened again, from a home screen that is on something else.
    const at = () => rig.api.prompt.snapshot()
    rig.api.route.navigate("home")
    await rig.until("the home prompt", () => at().sessionID === null && at().ready)
    expect(rig.api.prompt.setProfile?.({ sessionID: null, agent: elsewhere, model: on("model") })?.status).toBe("applied")
    rig.api.route.navigate("session", { sessionID })
    await rig.until("this session's prompt", () => at().sessionID === sessionID && at().ready)
    await rig.ready("second answer")
    expect(await picked(rig, 2)).toEqual(opens)
    // Later changes on the row are followed as before.
    bump(rig, "model")
    await rig.until("the bump", () => rig.api.prompt.profile?.().model?.modelID === "model")
  })
})

test("a pick made by hand before the history loads stays, also when the row's agent is gone", async () => {
  const loaded = Promise.withResolvers<void>()
  const row = { agent: "retired", model: stored("other", "high") }
  const history = lateHistory(loaded.promise, { agent: "plan", model: on("other", "max") })
  await withApp({ width: 100, turns: true, choices: true, row, history }, async (rig) => {
    await hasRow(rig, "other")
    await rig.until("the row's model", () => rig.api.prompt.profile?.().model?.modelID === "other")
    expect(rig.api.prompt.setProfile?.({ sessionID, model: on("model") })?.status).toBe("applied")
    loaded.resolve()
    await rig.ready("second answer")
    expect(await picked(rig, 1)).toEqual(initial)
  })
})

test("a variant read from model.json after the session has opened does not count as picked by hand", async () => {
  const read = Promise.withResolvers<void>()
  const lateModels = { value: { variant: { "test/model": "high" } }, after: read.promise }
  await withApp({ width: 100, turns: true, choices: true, history: () => json([]), lateModels }, async (rig) => {
    await rig.until("the session's prompt", () => rig.api.prompt.snapshot().sessionID === sessionID && rig.frame().includes("Build"))
    expect(rig.api.prompt.snapshot().ready).toBe(false)
    read.resolve()
    await rig.until("the prompt to be ready", () => rig.api.prompt.snapshot().ready)
    arrive(rig, "msg_0010", 10, "plan", "other", "max")
    await rig.until("the prompt to follow", () => rig.api.prompt.profile?.().model?.modelID === "other")
    expect(await picked(rig, 1)).toEqual({ agent: "plan", model: { providerID: "test", modelID: "other" }, variant: "max" })
  }).finally(read.resolve)
})

test("opening a session whose model is gone leaves the model that stays on its own variant", async () => {
  await withApp({ width: 100, turns: true, choices: true }, async (rig) => {
    await rig.ready("second answer")
    expect(rig.api.prompt.setProfile?.({ sessionID, model: on("other"), variant: "high" })?.status).toBe("applied")
    rig.emit({
      id: "evt_gone_row",
      type: "session.updated",
      properties: { sessionID: forkID, info: { ...session, id: forkID, agent: "build", model: stored("retired") } },
    })
    await rig.until("the row to sync", () => rig.api.state.session.get(forkID)?.model?.id === "retired")
    rig.api.route.navigate("session", { sessionID: forkID })
    await rig.until("the missing model to be named", () => rig.frame().includes("test/retired is not valid"))
    expect(rig.api.prompt.profile?.()).toMatchObject({ model: { modelID: "other" }, variant: "high" })
  })
})

test("a background notice from OMO does not move the pick off the session's row", async () => {
  await withApp({ width: 100, turns: true, choices: true }, async (rig) => {
    await rig.ready("second answer")
    bump(rig, "other", "max")
    await rig.until("the footer to show the bumped model", () => rig.frame().includes("Build · Other"))
    arrive(rig, "msg_0020", 300, "plan", "model", undefined, false)
    arrivePart(rig, "msg_0020", false, "Background task done\n<!-- OMO_INTERNAL_INITIATOR -->")
    await rig.until("the notice to sync", () => rig.api.state.part("msg_0020").length === 1)
    expect(await picked(rig, 1)).toEqual(bumped("max"))
  })
})

test("nor does a notice that carries no marker in its text", async () => {
  await withApp({ width: 100, turns: true, choices: true }, async (rig) => {
    await rig.ready("second answer")
    bump(rig, "other", "max")
    await rig.until("the footer to show the bumped model", () => rig.frame().includes("Build · Other"))
    arrive(rig, "msg_0020", 300, "plan", "model", undefined, false)
    const notice = delivered("3 failed", undefined, { status: "failed, exit code 5", id: "bash_1" })
    arrivePart(rig, "msg_0020", false, notice.text, { metadata: notice.metadata })
    await rig.until("the notice to sync", () => rig.api.state.part("msg_0020").length === 1)
    expect(await picked(rig, 1)).toEqual(bumped("max"))
  })
})

const heldOverride: NextTurnSource = {
  read: async () => ({ sessionID, ownerEpoch: "epoch", revision: "1", pending: { agent: "build" } }),
  write: async () => {
    throw new Error("not written here")
  },
  subscribe: () => () => {},
  applied: () => undefined,
}

test.each([
  { what: "a !command", mode: "shell" as const, nextTurn: undefined, path: `/session/${sessionID}/shell` },
  { what: "a prompt that runs on a next-turn override", mode: "normal" as const, nextTurn: heldOverride, path: promptPath },
])("$what does not release a pick made by hand", async ({ mode, nextTurn, path }) => {
  await withApp({ width: 100, turns: true, choices: true, nextTurn }, async (rig) => {
    await rig.ready("second answer")
    if (nextTurn) await rig.until("the override to load", () => rig.api.prompt.profile?.().nextTurn !== undefined)
    await byHand.agent(rig)
    const sent = rig.gate(path)
    const { generation, sha256, partsSha256 } = rig.api.prompt.snapshot()
    expect(rig.api.prompt.replace({ generation, sha256, partsSha256, correlationId: "draft", text: "ls", mode }).status).toBe("accepted")
    await rig.press(ENTER)
    await rig.until("it to reach the server", () => rig.posts(path) === 1)
    sent.resolve(json({ info: { id: "msg_0099" }, parts: [] }))
    bump(rig, "other", "max")
    await synced(rig, "other")
    expect(await picked(rig, 1)).toEqual({ ...initial, agent: "plan" })
  })
})

test("a plan_exit that pruning publishes again does not change the agent", async () => {
  await withApp({ width: 100, turns: true, choices: true }, async (rig) => {
    await rig.ready("second answer")
    bump(rig, "model", "default", "plan")
    await rig.until("the agent under the prompt", () => rig.frame().includes("Plan · Model"))
    await planExit(rig, created)
    expect(await picked(rig, 1)).toEqual({ ...initial, agent: "plan" })
  })
})

test("a model chosen by hand marks the text of the next prompt only, also the model it already was", async () => {
  await withApp({ width: 120, turns: true, choices: true }, async (rig) => {
    await rig.ready("second answer")
    const send = async (text: string) => {
      const before = rig.posts(promptPath)
      const sent = rig.gate(promptPath)
      await rig.press(text)
      await rig.press(ENTER)
      await rig.until(`"${text}" to reach the server`, () => rig.posts(promptPath) === before + 1)
      const body = rig.bodies(promptPath).at(-1)
      sent.resolve(json({ info: { id: body.messageID }, parts: [] }))
      await rig.until("an empty prompt", () => rig.api.prompt.snapshot().ready && rig.api.prompt.read().input === "")
      return { modelID: body.model.modelID, marks: body.parts.map((part: { metadata?: unknown }) => part.metadata) }
    }
    const choose = async (model: string) => {
      rig.api.keymap.dispatchCommand("model.list")
      await rig.until("the model list", () => rig.filterFocused() && rig.frame().includes("Select model"))
      await rig.press(model)
      await rig.press(ENTER)
      await rig.until("the list to close", () => !rig.frame().includes("Select model"))
      // A model with variants asks for one next; closing that keeps its default.
      rig.api.ui.dialog.clear()
      await rig.until("the prompt", () => !rig.frame().includes("Select variant") && rig.api.prompt.snapshot().ready)
    }
    const mark = { vibetermModelPicked: true }
    expect(await send("nothing chosen")).toEqual({ modelID: "model", marks: [undefined] })
    await choose("Model")
    expect(await send("the same model")).toEqual({ modelID: "model", marks: [mark] })
    expect(await send("once only")).toEqual({ modelID: "model", marks: [undefined] })
    await choose("Other")
    expect(await send("another model")).toEqual({ modelID: "other", marks: [mark] })
  })
})

/** Holds typed prompts between their Enter and their sending, as a slow disk does. */
function slowSend(rig: Rig) {
  const entered = Promise.withResolvers<void>()
  const saved = Promise.withResolvers<void>()
  rig.api.prompt.observeTyping?.({
    event() {},
    beforeSubmit() {
      entered.resolve()
      return saved.promise
    },
  })
  return { entered: entered.promise, save: () => saved.resolve() }
}

test("a model chosen behind an Enter is for the next prompt, and marks only that one", async () => {
  await withApp({ width: 120, turns: true, choices: true, favorites: [on("model"), on("other")] }, async (rig) => {
    await rig.ready("second answer")
    const slow = slowSend(rig)
    const reached = async (count: number) => {
      await rig.until("the prompt to reach the server", () => rig.posts(promptPath) === count)
      const body = rig.bodies(promptPath).at(-1)
      return { model: body.model.modelID, marks: body.parts.map((part: { metadata?: unknown }) => part.metadata) }
    }
    const first = rig.gate(promptPath)
    rig.setDraft("first")
    await rig.press(ENTER)
    await slow.entered
    rig.api.keymap.dispatchCommand("model.cycle_favorite")
    await rig.until("the other model", () => rig.api.prompt.profile?.().model?.modelID === "other")
    slow.save()
    expect(await reached(1)).toEqual({ model: "model", marks: [undefined] })
    first.resolve(json({ info: { id: rig.bodies(promptPath).at(-1).messageID }, parts: [] }))
    await rig.until("an empty prompt", () => rig.api.prompt.snapshot().ready && rig.api.prompt.read().input === "")

    const second = rig.gate(promptPath)
    await rig.press("second")
    await rig.press(ENTER)
    expect(await reached(2)).toEqual({ model: "other", marks: [{ vibetermModelPicked: true }] })
    second.resolve(json({ info: { id: rig.bodies(promptPath).at(-1).messageID }, parts: [] }))
  })
})

test("a model bump between an Enter and its sending does not count as a pick made by hand", async () => {
  await withApp({ width: 120, turns: true, choices: true }, async (rig) => {
    await rig.ready("second answer")
    const model = () => rig.api.prompt.profile?.().model?.modelID
    const slow = slowSend(rig)
    const sent = rig.gate(promptPath)
    rig.setDraft("on its way")
    await rig.press(ENTER)
    await slow.entered
    bump(rig, "other", "max")
    await rig.until("the bump", () => model() === "other")
    slow.save()
    await rig.until("the prompt to reach the server", () => rig.posts(promptPath) === 1)
    expect(rig.bodies(promptPath).at(-1).model.modelID).toBe("model")
    sent.resolve(json({ info: { id: rig.bodies(promptPath).at(-1).messageID }, parts: [] }))
    bump(rig, "model")
    await rig.until("the next bump", () => model() === "model")
  })
})

test("a change back to a model that was sent on before, between an Enter and its sending, stays what the session chose", async () => {
  await withApp({ width: 120, turns: true, choices: true }, async (rig) => {
    await rig.ready("second answer")
    const profile = () => rig.api.prompt.profile?.().model
    const send = async (text: string, count: number) => {
      const sent = rig.gate(promptPath)
      await rig.press(text)
      await rig.press(ENTER)
      return async () => {
        await rig.until("the prompt to reach the server", () => rig.posts(promptPath) === count)
        sent.resolve(json({ info: { id: rig.bodies(promptPath).at(-1).messageID }, parts: [] }))
        await rig.until("an empty prompt", () => rig.api.prompt.snapshot().ready && rig.api.prompt.read().input === "")
      }
    }
    await (await send("on the first model", 1))()
    bump(rig, "other")
    await rig.until("the other model", () => profile()?.modelID === "other")
    const slow = slowSend(rig)
    const arrived = await send("on the other model", 2)
    await slow.entered
    bump(rig, "model")
    await rig.until("the first model again", () => profile()?.modelID === "model")
    slow.save()
    await arrived()
    expect(rig.bodies(promptPath).at(-1).model.modelID).toBe("other")
    bump(rig, "other", "max")
    await rig.until("the next change", () => profile()?.modelID === "other")
  })
})

test("a prompt the server refuses gives back that its model was chosen by hand", async () => {
  await withApp({ width: 120, turns: true, choices: true, favorites: [on("model"), on("other")] }, async (rig) => {
    await rig.ready("second answer")
    const marks = () => rig.bodies(promptPath).at(-1).parts.map((part: { metadata?: unknown }) => part.metadata)
    rig.api.keymap.dispatchCommand("model.cycle_favorite")
    await rig.until("the other model", () => rig.api.prompt.profile?.().model?.modelID === "other")
    for (const count of [1, 2]) {
      const refused = rig.gate(promptPath)
      if (count === 1) await rig.press("refused")
      await rig.press(ENTER)
      await rig.until("the prompt to leave for the server", () => rig.posts(promptPath) === count && rig.api.prompt.read().input === "")
      expect(marks()).toEqual([{ vibetermModelPicked: true }])
      refused.resolve(json({ name: "PromptAdmissionError", data: { message: "no", possiblyAccepted: false } }, { status: 400 }))
      await rig.until("the draft to come back", () => rig.api.prompt.read().input === "refused")
    }
  })
})
