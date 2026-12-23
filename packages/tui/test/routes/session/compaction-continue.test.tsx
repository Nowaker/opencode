import { expect, setDefaultTimeout, test } from "bun:test"
import type { Part } from "@opencode-ai/sdk/v2"
import { directory } from "../../fixture/tui-sdk"
import { sessionID, withApp, type Rig } from "../../fixture/apply-revert"

setDefaultTimeout(60_000)

const created = 1_700_000_000_000

function user(rig: Rig, id: string, agent: string, model: { providerID: string; modelID: string; variant?: string }) {
  rig.emit({
    id: `evt_${id}`,
    type: "message.updated",
    properties: { sessionID, info: { id, sessionID, role: "user", agent, model, time: { created: created + 10 } } },
  })
}

function part(rig: Rig, part: Part) {
  rig.emit({ id: `evt_${part.id}`, type: "message.part.updated", properties: { sessionID, part, time: created } })
}

test("the continuation after an automatic compaction shows its profile and text under the divider, never as QUEUED", async () => {
  await withApp({ width: 160 }, async (rig) => {
    await rig.ready("second answer")
    rig.emit({ id: "evt_busy", type: "session.status", properties: { sessionID, status: { type: "busy" } } })
    user(rig, "msg_0101", "build", { providerID: "test", modelID: "model" })
    part(rig, { id: "prt_0101", sessionID, messageID: "msg_0101", type: "compaction", auto: true })
    // The summary is still streaming, so a prompt after it would wait behind the turn.
    rig.emit({
      id: "evt_msg_0102",
      type: "message.updated",
      properties: {
        sessionID,
        info: {
          id: "msg_0102",
          sessionID,
          role: "assistant",
          parentID: "msg_0101",
          mode: "compaction",
          agent: "compaction",
          providerID: "test",
          modelID: "model",
          path: { cwd: directory, root: directory },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: created + 11 },
        },
      },
    })
    user(rig, "msg_0103", "hephaestus", { providerID: "test", modelID: "model", variant: "high" })
    part(rig, {
      id: "prt_0103",
      sessionID,
      messageID: "msg_0103",
      type: "text",
      text: "Continue if you have next steps, or stop and ask for clarification if you are unsure how to proceed.",
      synthetic: true,
      metadata: { compaction_continue: true },
    })
    user(rig, "msg_0104", "build", { providerID: "test", modelID: "model" })
    part(rig, { id: "prt_0104", sessionID, messageID: "msg_0104", type: "text", text: "plugin note", synthetic: true })

    await rig.until("the continuation line", () => rig.frame().includes("Continue if you have next steps"))
    const frame = rig.frame()
    expect(frame).toContain("automatic · after compaction · Hephaestus · Model · high")
    expect(frame).not.toContain("QUEUED")
    const lines = frame.split("\n")
    expect(lines.findIndex((line) => line.includes("Compaction ─"))).toBeLessThan(
      lines.findIndex((line) => line.includes("automatic · after compaction")),
    )
    // Any other text opencode wrote for the model shows as automatic input too.
    expect(frame).toContain("plugin note")
  })
})

test.each([
  ["shortened", "automatic · after compaction · Hephaestus · Model"],
  ["none", "automatic · after compaction · Model"],
] as const)("agent_display.notices %s decides the agent in the continuation's label", async (name, label) => {
  await withApp({ width: 160, config: { agent_display: { notices: { name } } } }, async (rig) => {
    await rig.ready("second answer")
    user(rig, "msg_0103", "Hephaestus - Deep Agent", { providerID: "test", modelID: "model" })
    part(rig, {
      id: "prt_0103",
      sessionID,
      messageID: "msg_0103",
      type: "text",
      text: "Continue if you have next steps",
      synthetic: true,
      metadata: { compaction_continue: true },
    })
    await rig.until("the continuation's label", () => rig.frame().includes(label))
  })
})
