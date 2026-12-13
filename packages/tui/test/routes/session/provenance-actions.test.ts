import { expect, setDefaultTimeout, test } from "bun:test"
import { parseProvenanceBlock } from "../../../src/util/vibeterm-provenance"
import { sessionID, withApp, type Rig } from "../../fixture/apply-revert"

// The first test in the file also pays for starting the whole app.
setDefaultTimeout(60_000)

const created = 1_700_000_000_000
const compactBlock = "[vibeterm_metadata]\ncall: vibeterm_prompt_session\n[/vibeterm_metadata]"
const fullBlock = [
  "[vibeterm_metadata]",
  "call: vibeterm_prompt_session",
  "sent_at_local: 2026-10-19T03:58:07-05:00",
  "[/vibeterm_metadata]",
].join("\n")
const delivered = (body: string) => `${compactBlock}\n\n---\n\n${body}`

// A user message with one text part per entry, each carrying a stored delivery record when it names one.
function arrive(rig: Rig, id: string, parts: { text: string; block?: string }[]) {
  rig.emit({
    id: `evt_${id}`,
    type: "message.updated",
    properties: {
      sessionID,
      info: {
        id,
        sessionID,
        role: "user",
        agent: "build",
        model: { providerID: "test", modelID: "model" },
        time: { created: created + 10 },
      },
    },
  })
  parts.forEach((part, index) =>
    rig.emit({
      id: `evt_part_${id}_${index}`,
      type: "message.part.updated",
      properties: {
        sessionID,
        time: created,
        part: {
          id: `prt_${id}_${index}`,
          sessionID,
          messageID: id,
          type: "text",
          text: part.text,
          ...(part.block
            ? {
                metadata: {
                  vibeterm: {
                    schema: 1,
                    provenance: { block: part.block, entries: parseProvenanceBlock(part.block), modelText: part.text },
                  },
                },
              }
            : {}),
        },
      },
    }),
  )
}

async function openActions(rig: Rig, label: string) {
  await rig.until(`"${label}" on screen`, () => rig.frame().includes(label))
  await rig.click(label)
  await rig.until("the message menu", () => rig.frame().includes("Message Actions"))
  return rig.frame()
}

async function closeActions(rig: Rig) {
  rig.api.ui.dialog.clear()
  await rig.until("the message menu to close", () => !rig.frame().includes("Message Actions"))
}

test("Message Actions offers only Copy provenance when the section above the prompt has nothing more to show", async () => {
  await withApp({ width: 100 }, async (rig) => {
    await rig.ready("second answer")
    // The stored record renders the very fields the section already shows.
    arrive(rig, "msg_0101", [{ text: delivered("same fields body"), block: compactBlock }])
    const same = await openActions(rig, "same fields body")
    expect(same).toContain("Copy provenance")
    expect(same).not.toContain("Expand provenance")
    expect(same).not.toContain("Collapse provenance")
    await closeActions(rig)

    // A record on a later text part has full detail, but no section above the prompt draws it.
    arrive(rig, "msg_0102", [{ text: "plain lead text" }, { text: delivered("later part body"), block: fullBlock }])
    const later = await openActions(rig, "plain lead text")
    expect(later).toContain("Copy provenance")
    expect(later).not.toContain("Expand provenance")
    await closeActions(rig)
  })
})

test("Message Actions expands the section above the prompt when its record shows more, then offers to collapse it", async () => {
  await withApp({ width: 100 }, async (rig) => {
    await rig.ready("second answer")
    arrive(rig, "msg_0201", [{ text: delivered("detail body"), block: fullBlock }])
    await rig.until("the section's expander", () => rig.frame().includes("Click to expand"))
    const closed = await openActions(rig, "detail body")
    expect(closed).toContain("Copy provenance")
    await rig.click("Expand provenance")
    await rig.until(
      "the section to open and the menu to close",
      () => rig.frame().includes("sent_at_local: 2026-10-19T03:58:07-05:00") && !rig.frame().includes("Message Actions"),
    )
    expect(rig.frame()).toContain("Click to collapse")

    const open = await openActions(rig, "detail body")
    expect(open).toContain("Collapse provenance")
    expect(open).not.toContain("Expand provenance")
    await closeActions(rig)
  })
})
