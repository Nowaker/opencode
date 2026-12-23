/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import { json, mount } from "./sync-fixture"

test("a command list emptied by another workspace's failure does not count as loaded again", async () => {
  const failing = new Set<string>()
  const { app, sync } = await mount((url) => {
    if (url.pathname !== "/command") return
    const workspace = url.searchParams.get("workspace") ?? ""
    if (failing.has(workspace)) return json({ message: "no commands" }, { status: 500 })
    return json([{ name: "init", template: "", hints: [] }])
  })
  try {
    await sync.loadCommands("wrk_a")
    expect([sync.data.command_status, sync.data.command.length]).toEqual(["ready", 1])
    failing.add("wrk_a")
    await sync.loadCommands("wrk_a")
    expect([sync.data.command_status, sync.data.command.length]).toEqual(["ready", 1])
    failing.add("wrk_b")
    await sync.loadCommands("wrk_b")
    expect([sync.data.command_status, sync.data.command.length]).toEqual(["failed", 0])
    await sync.loadCommands("wrk_a")
    expect([sync.data.command_status, sync.data.command.length]).toEqual(["failed", 0])
  } finally {
    app.renderer.destroy()
  }
})
