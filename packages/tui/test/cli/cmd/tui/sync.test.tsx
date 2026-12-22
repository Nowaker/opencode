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

  test("the provider catalog loads when it is first needed, and a later bootstrap refreshes it", async () => {
    await using tmp = await tmpdir()
    await Bun.write(`${tmp.path}/kv.json`, "{}")
    let requests = 0
    const refreshed = Promise.withResolvers<void>()
    const { app, sync } = await mount((url) => {
      if (url.pathname !== "/provider") return
      if (++requests === 3) refreshed.resolve()
      if (requests === 1) return new Response("unavailable", { status: 500 })
      return json({ all: [], default: {}, connected: [`request-${requests}`] })
    }, tmp.path)

    try {
      await sync.bootstrap()
      expect(requests).toBe(0)

      await expect(sync.loadProviderCatalog()).rejects.toBeDefined()
      await Promise.all([sync.loadProviderCatalog(), sync.loadProviderCatalog()])
      expect(requests).toBe(2)
      expect(sync.data.provider_next.connected).toEqual(["request-2"])

      await sync.bootstrap()
      await refreshed.promise
      await sync.loadProviderCatalog()
      expect(requests).toBe(3)
      expect(sync.data.provider_next.connected).toEqual(["request-3"])
    } finally {
      app.renderer.destroy()
    }
  })
})
