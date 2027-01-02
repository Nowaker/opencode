/** @jsxImportSource @opentui/solid */
import { describe, expect, test } from "bun:test"
import { tmpdir } from "../../../fixture/fixture"
import { json, mount, wait } from "./sync-fixture"
import type { GlobalEvent } from "@opencode-ai/sdk/v2"

function branchEvent(branch: string, workspace?: string): GlobalEvent {
  return {
    directory: "/tmp/other",
    project: "proj_test",
    workspace,
    payload: {
      id: `evt_vcs_${branch}`,
      type: "vcs.branch.updated",
      properties: { branch },
    },
  }
}

describe("tui sync", () => {
  test("an older read that finishes after a forced re-read does not overwrite it", async () => {
    await using tmp = await tmpdir()
    await Bun.write(`${tmp.path}/kv.json`, "{}")
    const sessionID = "ses_reread"
    const messageID = "msg_reread"
    const sessionPath = `/session/${sessionID}`
    const session = {
      id: sessionID,
      slug: "reread",
      projectID: "proj_test",
      directory: "/tmp/opencode/packages/tui",
      version: "test",
      time: { created: 1, updated: 1 },
      title: "Older session",
    }
    const newerSession = { ...session, title: "Newer session", time: { created: 1, updated: 2 } }
    const history = (created: number, text: string) => [
      {
        info: {
          id: messageID,
          sessionID,
          role: "user" as const,
          time: { created },
          agent: "build",
          model: { providerID: "test", modelID: "test" },
        },
        parts: [{ id: "prt_reread", sessionID, messageID, type: "text" as const, text }],
      },
    ]
    const olderHistory = history(1, "Older text")
    const newerHistory = history(2, "Newer text")
    const olderRequested = Promise.withResolvers<void>()
    const olderResponse = Promise.withResolvers<Response>()
    let sessionReads = 0
    let historyReads = 0
    const { app, sync } = await mount((url) => {
      if (url.pathname === sessionPath) return json(++sessionReads === 1 ? session : newerSession)
      if (url.pathname === `${sessionPath}/todo` || url.pathname === `${sessionPath}/diff`) return json([])
      if (url.pathname !== `${sessionPath}/message`) return
      if (++historyReads !== 1) return json(newerHistory)
      olderRequested.resolve()
      return olderResponse.promise
    }, tmp.path)

    const olderRead = sync.session.sync(sessionID)
    try {
      await olderRequested.promise
      await sync.session.sync(sessionID, { force: true, wait: (request) => request })
      const state = () => ({
        session: sync.session.get(sessionID),
        messages: sync.data.message[sessionID],
        parts: sync.data.part[messageID],
      })
      const expected = {
        session: newerSession,
        messages: newerHistory.map((message) => message.info),
        parts: newerHistory.flatMap((message) => message.parts),
      }
      expect(state()).toEqual(expected)

      olderResponse.resolve(json(olderHistory))
      await olderRead

      expect(state()).toEqual(expected)
    } finally {
      olderResponse.resolve(json(olderHistory))
      await olderRead.finally(() => app.renderer.destroy())
    }
  })

  test("refresh scopes sessions by default and lists project sessions when disabled", async () => {
    await using tmp = await tmpdir()
    await Bun.write(`${tmp.path}/kv.json`, "{}")
    const { app, kv, sync, session } = await mount(undefined, tmp.path)

    try {
      expect(kv.get("session_directory_filter_enabled", true)).toBe(true)
      expect(session.at(-1)?.searchParams.get("roots")).toBeNull()
      expect(session.at(-1)?.searchParams.get("scope")).toBeNull()
      expect(session.at(-1)?.searchParams.get("path")).toBe("packages/tui")

      kv.set("session_directory_filter_enabled", false)
      await sync.session.refresh()

      expect(session.at(-1)?.searchParams.get("scope")).toBe("project")
      expect(session.at(-1)?.searchParams.get("path")).toBeNull()
      expect(session.at(-1)?.searchParams.get("roots")).toBeNull()
    } finally {
      app.renderer.destroy()
    }
  })

  test("vcs branch updates only apply for the active workspace", async () => {
    await using tmp = await tmpdir()
    await Bun.write(`${tmp.path}/kv.json`, "{}")
    const { app, emit, project, sync } = await mount(undefined, tmp.path)

    try {
      expect(sync.data.vcs?.branch).toBe("main")

      project.workspace.set("ws_a")
      emit(branchEvent("other", "ws_b"))
      await Bun.sleep(30)

      expect(sync.data.vcs?.branch).toBe("main")

      emit(branchEvent("feature", "ws_a"))
      await wait(() => sync.data.vcs?.branch === "feature")

      expect(sync.data.vcs?.branch).toBe("feature")
    } finally {
      app.renderer.destroy()
    }
  })
})
