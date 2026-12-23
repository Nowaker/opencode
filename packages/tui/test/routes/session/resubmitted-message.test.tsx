import { expect, setDefaultTimeout, test } from "bun:test"
import type { UserMessage } from "@opencode-ai/sdk/v2"
import { ENTER, sessionID, withApp } from "../../fixture/apply-revert"
import { json } from "../../fixture/tui-sdk"

setDefaultTimeout(60_000)

const originalID = "msg_0003"
const linked = {
  info: {
    id: "msg_linked001",
    sessionID,
    role: "user",
    agent: "hidden-fixture-agent",
    model: { providerID: "second-provider", modelID: "different-model", variant: "high" },
    time: { created: new Date(2023, 10, 16, 12, 34).getTime() },
    resubmittedFrom: originalID,
  } satisfies UserMessage,
  parts: [],
}

test("partless resubmissions show their own footers in order without repeating the original body or footer", async () => {
  const again = {
    ...linked,
    info: {
      ...linked.info,
      id: "msg_linked002",
      agent: "plan",
      time: { created: new Date(2023, 10, 17, 15, 46).getTime() },
      model: { providerID: "third-provider", modelID: "next-model" },
    },
  }
  await withApp({
    width: 120,
    config: { datetime_format: { date: "YYYY-MM-DD", time: "HH:mm" }, footer: { message_id: "user" } },
    history: (_url, messages) => json([...messages, linked, again]),
  }, async (rig) => {
    await rig.ready("second answer")
    const rows = rig.frame().split("\n")
    expect(rows.filter((row) => row.includes("second question"))).toHaveLength(1)
    expect(rows.filter((row) => row.includes(originalID)).map((row) => row.replace("┃", "").replace("[ actions ]", "").trim())).toEqual([originalID])
    const afterAnswer = rows.slice(rows.findIndex((row) => row.includes("second answer")) + 1)
    expect(afterAnswer.filter((row) => row.includes("resubmitted")).map((row) => row.trim())).toEqual([
      "Hidden-Fixture-Agent · second-provider/different-model · high · 12:34 · 2023-11-16 · msg_linked001 · resubmitted",
      "Plan · third-provider/next-model · 15:46 · 2023-11-17 · msg_linked002 · resubmitted",
    ])
  })
})

test.each(["footer", "timeline"] as const)("the %s jumps to an original beyond the first hidden page", async (via) => {
  await withApp({
    width: 80,
    config: { transcript: { max_messages: 2 }, datetime_format: { date: "YYYY-MM-DD", time: "HH:mm" } },
    history: (url, messages) => {
      const answer = messages.find((message) => message.info.id === "msg_0004")
      if (!answer) throw new Error("Missing second answer fixture")
      const filler = Array.from({ length: 52 }, (_, index) => {
        const id = `msg_filler_${String(index).padStart(2, "0")}`
        return {
          info: { ...answer.info, id, time: { created: answer.info.time.created + index + 1 } },
          parts: answer.parts.map((part) => ({ ...part, id: `prt_${id}`, messageID: id, text: `later reply ${index}` })),
        }
      })
      const all = [...messages, ...filler, linked]
      const before = url.searchParams.get("before")
      const limit = Number(url.searchParams.get("limit") ?? all.length)
      const page = before
        ? all.slice(0, all.findIndex((message) => message.info.id === before)).slice(-limit)
        : url.searchParams.get("order") === "asc" ? all.slice(0, limit) : all.slice(-limit)
      return json(page, { headers: { "x-total-count": String(all.length) } })
    },
  }, async (rig) => {
    await rig.until("the recent answer and composer", () =>
      rig.api.prompt.snapshot().focused && rig.frame().includes("later reply 51"),
    )
    expect(rig.frame()).not.toContain("second question")
    expect(rig.messageIDs()).not.toContain(originalID)
    if (via === "footer") {
      await rig.click("resubmitted")
    } else {
      await rig.palette("Jump to message", true)
      await rig.press(ENTER)
      await rig.until("the timeline to take focus", () => rig.filterFocused() && rig.frame().includes("Timeline"))
      const dialogRows = rig.frame().split("\n")
      const linkedRow = dialogRows.slice(dialogRows.findIndex((row) => row.includes("Timeline")) + 1)
        .find((row) => row.includes("resubmitted"))
      expect(linkedRow?.trim()).toEndWith("Jump to original")
      expect(linkedRow?.toLowerCase()).not.toContain(linked.info.agent)
      await rig.press(ENTER)
    }
    await rig.until("the original prompt to appear instead of the current footer", () =>
      rig.frame().includes("second question") && !rig.frame().includes("resubmitted"),
    )
    expect(rig.frame()).not.toContain("Message Actions")
  })
})
