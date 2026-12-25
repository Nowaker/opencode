import { expect, test } from "bun:test"
import type { GlobalEvent, OpencodeClient } from "@opencode-ai/sdk/v2"
import { createRoot } from "solid-js"
import { createBackgroundActivity } from "../../../src/routes/session/background-activity"

test("a view that closed asks for no more lists, and does not end the watch of the one after it", async () => {
  const listed: string[] = []
  const list = async ({ sessionID }: { sessionID: string }) => {
    listed.push(sessionID)
    return { data: [{ id: sessionID, tool: "bash", title: "make", startedAt: 1, status: "running" }] }
  }
  let emit: (event: GlobalEvent) => void = () => {}
  await createRoot(async (dispose) => {
    const activity = createBackgroundActivity({
      client: () => ({ experimental: { background: { list } } }) as unknown as OpencodeClient,
      on: (handler) => {
        emit = handler
        return () => {}
      },
    })
    const changed = (sessionID: string) => {
      emit({ directory: "/", payload: { id: "evt_1", type: "session.background.changed", properties: { sessionID } } })
      return Bun.sleep(0)
    }

    const closeFirst = activity.watch("ses_first")
    await changed("ses_first")
    const closeSecond = activity.watch("ses_second")
    closeFirst()
    await changed("ses_second")
    expect(activity.items().map(({ id }) => id)).toEqual(["ses_second"])

    closeSecond()
    expect(activity.items()).toEqual([])
    listed.length = 0
    await changed("ses_second")
    expect(listed).toEqual([])
    dispose()
  })
})
