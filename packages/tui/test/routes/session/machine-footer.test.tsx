import { expect, setDefaultTimeout, test } from "bun:test"
import { rgb, sessionID, withApp, type Rig } from "../../fixture/apply-revert"
import { directory } from "../../fixture/tui-sdk"

setDefaultTimeout(60_000)

const created = 1_700_000_000_000
const creator = (machine: string | null, machineId = `id-${machine ?? "unnamed"}-0123456789`) => ({
  machineId,
  machine,
  hostname: null,
  platform: "darwin",
  objectId: "msg_0004",
  at: created,
  source: "stamped" as const,
})

// The transcript's second answer again, now carrying the stamp Vibeterm writes on every message.
function stampAnswer(rig: Rig, stamp: ReturnType<typeof creator>, variant?: string, effectiveModelID?: string) {
  rig.emit({
    id: `evt_stamp_${stamp.machineId}`,
    type: "message.updated",
    properties: {
      sessionID,
      info: {
        id: "msg_0004",
        sessionID,
        role: "assistant",
        parentID: "msg_0003",
        mode: "build",
        agent: "build",
        providerID: "test",
        modelID: "model",
        path: { cwd: directory, root: directory },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { created: created + 5, completed: created + 6 },
        finish: "stop",
        ...(variant ? { variant } : {}),
        ...(effectiveModelID ? { effectiveModelID } : {}),
        vibeterm: { creator: stamp },
      },
    },
  })
}

function stampPrompt(rig: Rig, machine: string) {
  rig.emit({
    id: `evt_stamp_prompt_${machine}`,
    type: "message.updated",
    properties: {
      sessionID,
      info: {
        id: "msg_0003",
        sessionID,
        role: "user",
        agent: "build",
        model: { providerID: "test", modelID: "model" },
        time: { created: created + 4 },
        vibeterm: { creator: { ...creator(machine), objectId: "msg_0003" } },
      },
    },
  })
}

test("an assistant footer names the machine that wrote the message, dim, after the model", async () => {
  await withApp({ width: 100 }, async (rig) => {
    await rig.ready("second answer")
    stampAnswer(rig, creator("m4max"))
    await rig.until("the stamped footer", () => rig.frame().includes("Build · Model · @m4max · 2ms"))
    // The first answer has no stamp, so its footer is unchanged.
    expect(rig.frame()).toContain("Build · Model · 2ms")
    expect(rig.fg("@m4max")).toEqual(rgb(rig.theme().textMuted))
    await rig.evidence("machine-footer-assistant")
    // The name it was written under, not where the session lives now; an unnamed machine shows its id's start.
    stampAnswer(rig, creator(null, "8b1f2c3d-aaaa-bbbb"))
    await rig.until("the unnamed machine", () => rig.frame().includes("Build · Model · @8b1f2c3d · 2ms"))
  })
})

test("an assistant footer names the model that ran when it is not the one asked for", async () => {
  await withApp({ width: 100 }, async (rig) => {
    await rig.ready("second answer")
    stampAnswer(rig, creator("m4max"), undefined, "model-regular")
    await rig.until("both models", () => rig.frame().includes("Build · Model (ran as model-regular) · @m4max · 2ms"))
  })
})

test("footer.machine chooses where it shows: off hides it, user adds it below the prompt", async () => {
  await withApp({ width: 100, config: { footer: { machine: "none", variant: "all" } } }, async (rig) => {
    await rig.ready("second answer")
    stampPrompt(rig, "mini")
    // The variant makes the stamped update visible, so the frame below is the one drawn after it.
    stampAnswer(rig, creator("m4max"), "high")
    await rig.until("the stamped answer", () => rig.frame().includes("Build · Model · high · 2ms"))
    expect(rig.frame()).not.toContain("@")
  })
  await withApp({ width: 100, config: { footer: { machine: "user" } } }, async (rig) => {
    await rig.ready("second answer")
    stampPrompt(rig, "mini")
    stampAnswer(rig, creator("m4max"))
    await rig.until("the prompt's machine", () => rig.frame().includes("@mini"))
    expect(rig.frame()).not.toContain("@m4max")
    expect(rig.fg("@mini")).toEqual(rgb(rig.theme().textMuted))
    await rig.evidence("machine-footer-user")
  })
})
