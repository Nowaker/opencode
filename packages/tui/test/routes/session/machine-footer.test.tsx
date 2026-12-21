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
function stampAnswer(rig: Rig, stamp: ReturnType<typeof creator>, variant?: string) {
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

// The footer row spends 4 columns on the session padding and 6 on its own padding and "▣  ". At 36 columns
// "Build · Model · high · 2ms" (26 cells) fits and "@m4max" would make it 35, so the label goes first and the
// timing stays on the footer's row; at 45 columns all 35 fit.
test("a footer too narrow for the machine leaves it out and keeps the timing on its row", async () => {
  await withApp({ width: 36, config: { footer: { variant: "all" } } }, async (rig) => {
    await rig.ready("second answer")
    stampAnswer(rig, creator("m4max"), "high")
    await rig.until("the stamped answer", () => rig.frame().includes("second answer") && rig.frame().includes("high"))
    await rig.evidence("machine-footer-narrow")
    const row = rig.frame().split("\n").find((line) => line.includes("▣") && line.includes("high"))
    expect(row?.trim()).toBe("▣  Build · Model · high · 2ms")
    expect(rig.frame()).not.toContain("@m4max")
  })
  await withApp({ width: 45, config: { footer: { variant: "all" } } }, async (rig) => {
    await rig.ready("second answer")
    stampAnswer(rig, creator("m4max"), "high")
    await rig.until("the stamped answer", () => rig.frame().includes("@m4max"))
    await rig.evidence("machine-footer-fits")
    const row = rig.frame().split("\n").find((line) => line.includes("@m4max"))
    expect(row?.trim()).toBe("▣  Build · Model · high · @m4max · 2ms")
  })
})

// The room is the footer row as laid out, not the terminal: at 45 columns "Build · Model · high · @m4max · 2ms"
// (35 cells) fits that row exactly, and the scrollbar takes cells from it, so with the scrollbar shown the label
// goes and the timing stays on the row. Either way a click on the model opens the model picker on it.
for (const scrollbar of [false, true])
  test(`at the exact boundary the footer fits its row with the scrollbar ${scrollbar ? "shown" : "hidden"}`, async () => {
    await withApp(
      { width: 45, kv: { scrollbar_visible: scrollbar }, config: { footer: { variant: "all" } } },
      async (rig) => {
        await rig.ready("second answer")
        stampAnswer(rig, creator("m4max"), "high")
        await rig.until("the stamped answer", () => rig.frame().includes("Build · Model · high"))
        const footer = () => rig.frame().split("\n").filter((line) => line.includes("▣") && line.includes("high"))
        expect(footer().map((line) => line.replace(/[│┃▐█▌ ]+$/, "").trim())).toEqual([
          scrollbar ? "▣  Build · Model · high · 2ms" : "▣  Build · Model · high · @m4max · 2ms",
        ])
        await rig.evidence(`machine-footer-boundary-scrollbar-${scrollbar ? "on" : "off"}`)
        await rig.click("Model", "high")
        await rig.until("the model picker", () => rig.frame().includes("Select model"))
      },
    )
  })
