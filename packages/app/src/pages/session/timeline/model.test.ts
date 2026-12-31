import { describe, expect, test } from "bun:test"
import type { AssistantMessage, Message, UserMessage } from "@opencode-ai/sdk/v2"
import {
  isTimelineReady,
  loadOlderTimeline,
  revertTo,
  selectRevertedUserMessages,
  selectUserMessages,
  selectVisibleUserMessages,
} from "./model"

const user = (id: string) => ({ id, role: "user" }) as UserMessage
const assistant = (id: string) => ({ id, role: "assistant" }) as AssistantMessage

describe("timeline model", () => {
  test("selects users and applies the revert boundary", () => {
    const messages: Message[] = [user("msg_z"), assistant("msg_a"), user("msg_b"), user("msg_c")]
    const users = selectUserMessages(messages)

    expect(users.map((message) => message.id)).toEqual(["msg_z", "msg_b", "msg_c"])
    expect(selectVisibleUserMessages(users, { messageID: "msg_b" }).map((message) => message.id)).toEqual(["msg_z"])
    expect(selectVisibleUserMessages(users)).toBe(users)
  })

  test("a message stored beside the undo stays visible and is not one of the undone", () => {
    const users = [user("msg_a"), user("msg_b"), user("msg_c"), user("msg_d"), user("msg_e")]
    const ids = (messages: UserMessage[]) => messages.map((message) => message.id)
    const revert = { messageID: "msg_b", kept: ["msg_d"] }

    expect(ids(selectVisibleUserMessages(users, revert))).toEqual(["msg_a", "msg_d"])
    expect(ids(selectRevertedUserMessages(users, revert))).toEqual(["msg_b", "msg_c", "msg_e"])
    expect(selectRevertedUserMessages(users)).toEqual([])
    expect(selectRevertedUserMessages(users, { messageID: "msg_gone", kept: ["msg_d"] })).toEqual([])
  })

  test("moving the undo keeps what is stored beside it, unless that is what is taken back", () => {
    const revert = { messageID: "msg_b", kept: ["msg_d", "msg_e"] }

    expect(revertTo(revert, "msg_a")).toEqual({ messageID: "msg_a", kept: ["msg_d", "msg_e"] })
    expect(revertTo(revert, "msg_e")).toEqual({ messageID: "msg_b", kept: ["msg_d"] })
    expect(revertTo(undefined, "msg_a")).toEqual({ messageID: "msg_a", kept: undefined })
  })

  test("waits for an assistant-only load to hydrate its user root", () => {
    expect(isTimelineReady([assistant("msg_2")], true)).toBe(false)
    expect(isTimelineReady([user("msg_1"), assistant("msg_2")], true)).toBe(true)
    expect(isTimelineReady([], false)).toBe(true)
  })

  test("loads exactly one opaque cursor page", async () => {
    let calls = 0
    const anchors: Array<string | boolean> = []

    await loadOlderTimeline({
      sessionID: () => "ses_test",
      more: () => true,
      loading: () => false,
      loadMore: async () => {
        calls += 1
      },
      before: () => anchors.push("before"),
      after: (done) => anchors.push("after", done),
    })

    expect(calls).toBe(1)
    expect(anchors).toEqual(["before", "after", true])
  })

  test("stops when a page adds no raw messages", async () => {
    let calls = 0
    await loadOlderTimeline({
      sessionID: () => "ses_test",
      more: () => true,
      loading: () => false,
      loadMore: async () => {
        calls += 1
      },
    })

    expect(calls).toBe(1)
  })

  test("does not restore an anchor after the session changes", async () => {
    let sessionID = "ses_old"
    let restore = 0

    await loadOlderTimeline({
      sessionID: () => sessionID,
      more: () => true,
      loading: () => false,
      loadMore: async () => {
        sessionID = "ses_new"
      },
      after: () => {
        restore += 1
      },
    })

    expect(restore).toBe(0)
  })

  test("releases the anchor when loading history fails", async () => {
    let restore = 0

    await expect(
      loadOlderTimeline({
        sessionID: () => "ses_test",
        more: () => true,
        loading: () => false,
        loadMore: async () => {
          throw new Error("history failed")
        },
        after: () => {
          restore += 1
        },
      }),
    ).rejects.toThrow("history failed")

    expect(restore).toBe(1)
  })
})
