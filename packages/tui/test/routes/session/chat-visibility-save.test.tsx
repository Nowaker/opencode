/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import { watch } from "node:fs"
import { writeFile } from "node:fs/promises"
import path from "node:path"
import { testRender } from "@opentui/solid"
import { createSignal, onMount } from "solid-js"
import { TuiConfigProvider } from "../../../src/config"
import { KVProvider } from "../../../src/context/kv"
import { ThemeProvider } from "../../../src/context/theme"
import { ChatVisibilitySaveControls, createChatVisibilitySaveController } from "../../../src/routes/session/chat-visibility-save"
import type { ChatVisibilityChanges } from "../../../src/routes/session/chat-visibility-save"
import { readChatVisibilitySettings } from "../../../src/routes/session/chat-visibility-settings"
import type { ChatVisibilityReadResult } from "../../../src/routes/session/chat-visibility-settings"
import { tmpdir } from "../../fixture/fixture"
import { TestTuiContexts } from "../../fixture/tui-environment"
import { createTuiResolvedConfig } from "../../fixture/tui-runtime"

const first = "ses_visibility_first"
const second = "ses_visibility_second"
const resolved = {
  status: "ok",
  fields: { thinking: { value: "header", source: "global" } },
  scopes: {
    session: { label: "Session", token: "session-token", leaves: { thinking: { value: null, revision: 3 } } },
    project: { reason: "no_verified_catalog_project" },
    category: { reason: "no_enclosing_workspace_category" },
    global: { label: "Global", token: "global-token", leaves: { thinking: { value: "header", revision: 8 } } },
  },
} as const satisfies ChatVisibilityReadResult

async function fixture<T>(script: string, run: (directory: string) => Promise<T>) {
  await using tmp = await tmpdir()
  const command = path.join(tmp.path, "vibeterm-chat-visibility")
  await writeFile(command, `#!${process.execPath}
const bytes = await Bun.stdin.text()
const input = JSON.parse(bytes)
const reply = (data) => console.log(JSON.stringify({ version: 1, ...data }))
if (input.version !== 1) process.exit(1)
const requests = Bun.file(import.meta.dir + "/requests.json")
const previous = await requests.exists() ? await requests.json() : []
const settings = ${JSON.stringify(resolved)}
if (input.op === "save") await Bun.write(requests, JSON.stringify([...previous, input]))
${script}
`, { mode: 0o700 })
  const original = process.env.VIBETERM_CHAT_VISIBILITY_COMMAND
  process.env.VIBETERM_CHAT_VISIBILITY_COMMAND = command
  try {
    return await run(tmp.path)
  } finally {
    if (original === undefined) delete process.env.VIBETERM_CHAT_VISIBILITY_COMMAND
    if (original !== undefined) process.env.VIBETERM_CHAT_VISIBILITY_COMMAND = original
  }
}

function rig(refresh?: (id: string) => Promise<ChatVisibilityReadResult>, slowAfterMs?: number) {
  const [sessionId, setSession] = createSignal(first)
  const [read, setRead] = createSignal<ChatVisibilityReadResult>(resolved)
  const [changes, setChanges] = createSignal<ChatVisibilityChanges>({ thinking: null, "tools.only.safe": false })
  const acknowledged: ChatVisibilityChanges[] = []
  const controller = createChatVisibilitySaveController({
    sessionId, read, changes, slowAfterMs,
    snapshot: () => {
      const fields = changes()
      return { fields, acknowledge: () => { acknowledged.push(fields) } }
    },
    refresh: async (id) => {
      const result = await (refresh ?? readChatVisibilitySettings)(id)
      if (sessionId() === id) setRead(result)
      return result
    },
  })
  const action = (label: string) => {
    const selected = controller.actions().find((item) => item.label === label)
    if (!selected) throw new Error(`No action: ${label}`)
    return selected.run
  }
  return { ...controller, action, acknowledged, setChanges, setRead, setSession }
}

/** Resolves when the fixture's command creates this file. */
function once(directory: string, file: string) {
  return new Promise<void>((resolve) => {
    const watcher = watch(directory, (_event, name) => {
      if (name !== file) return
      watcher.close()
      resolve()
    })
  })
}

/** What the two status lines under the list show. */
async function controls(directory: string, controller: ReturnType<typeof createChatVisibilitySaveController>) {
  await Bun.write(path.join(directory, "kv.json"), "{}")
  const ready = Promise.withResolvers<void>()
  function Slot() {
    onMount(() => ready.resolve())
    return <ChatVisibilitySaveControls controller={controller} />
  }
  const app = await testRender(() => (
    <TestTuiContexts paths={{ state: directory }}>
      <TuiConfigProvider config={createTuiResolvedConfig()}>
        <KVProvider>
          <ThemeProvider mode="dark" source={{ discover: async () => ({}) }}>
            <Slot />
          </ThemeProvider>
        </KVProvider>
      </TuiConfigProvider>
    </TestTuiContexts>
  ), { width: 54, height: 2 })
  try {
    await ready.promise
    await app.renderOnce()
    return app.captureCharFrame()
  } finally {
    app.renderer.destroy()
  }
}

test("the first click saves only edited leaves at the selected scope's revisions", async () => {
  await fixture(`
    if (input.op === "read") reply(settings)
    if (input.op === "save" && input.sessionId === "${first}" && input.scope === "global" && input.token === "global-token" &&
        Object.keys(input.changes).length === 2 && input.changes.thinking?.revision === 8 && input.changes.thinking?.value === null &&
        input.changes["tools.only.safe"]?.revision === 0 && input.changes["tools.only.safe"]?.value === false) {
      reply({ status: "saved", requestId: input.requestId })
    }
  `, async (directory) => {
    const view = rig()
    const save = view.action("Save to Global")
    const pending = save()
    expect(view.state()?.outcome?.status).toBe("saving")
    await save()
    await pending
    expect(view.state()?.outcome).toEqual({ status: "saved", scope: "global" })
    expect(await Bun.file(path.join(directory, "requests.json")).json()).toHaveLength(1)
  })
})

test("a conflict refreshes scoped revisions without retrying or acknowledging the draft", async () => {
  await fixture(`
    settings.scopes.session.leaves.thinking.revision = 4
    if (input.op === "read") reply(settings)
    if (input.op === "save") reply(input.changes.thinking.revision === 4
      ? { status: "saved", requestId: input.requestId }
      : { status: "conflict", fields: ["thinking"] })
  `, async (directory) => {
    const view = rig()
    await view.action("Save to Session")()
    expect(view.state()?.outcome?.status).toBe("conflict")
    expect(view.acknowledged).toHaveLength(0)
    expect(await Bun.file(path.join(directory, "requests.json")).json()).toHaveLength(1)
    await view.action("Save to Session")()
    expect(view.state()?.outcome?.status).toBe("saved")
  })
})

test("retry after a mismatched receipt uses the original write and draft despite newer edits", async () => {
  await fixture(`
    if (input.op === "read") reply(settings)
    if (input.op === "save") reply({ status: "saved", requestId:
      previous.length && JSON.stringify(previous[0]) === JSON.stringify(input) ? input.requestId : "wrong-request" })
  `, async () => {
    const view = rig()
    await view.action("Save to Session")()
    expect(view.state()?.outcome?.status).toBe("uncertain")
    expect(view.acknowledged).toHaveLength(0)

    view.setChanges({ thinking: "compact" })
    view.setSession(second)
    expect(view.state()?.outcome).toBeUndefined()
    view.setSession(first)
    await view.action("Retry Session save")()
    expect(view.state()?.outcome?.status).toBe("saved")
    expect(view.acknowledged).toEqual([{ thinking: null, "tools.only.safe": false }])
  })
})

test.each([
  ["a lost acknowledgement and a vanished scope", true],
  ["unknown_outcome and an unavailable read", false],
] as const)("recovers the original committed receipt after %s without replaying the write", async (_condition, scopeGone) => {
  await fixture(`
    const commits = Bun.file(import.meta.dir + "/commits.json")
    const committed = await commits.exists() ? await commits.json() : []
    if (input.op === "read") {
      settings.scopes.session = { reason: "scope_unavailable" }
      reply(${scopeGone} ? settings : { status: "unavailable", reason: "scope_unavailable" }); process.exit(0)
    }
    const receipt = committed.find((entry) => entry.requestId === input.requestId)
    if (!receipt) {
      await Bun.write(commits, JSON.stringify([...committed, { requestId: input.requestId, bytes }]))
      if (${scopeGone}) process.exit(1)
      reply({ status: "unavailable", reason: "unknown_outcome" }); process.exit(0)
    }
    if (receipt.bytes !== bytes || previous.length === 1) reply({ status: "unavailable", reason: "unknown_outcome" })
    else if (previous.length === 2) reply({ status: "unavailable", reason: "scope_unavailable" })
    else reply({ status: "saved", requestId: receipt.requestId })
  `, async (directory) => {
    const view = rig()
    await view.action("Save to Session")()
    expect(view.state()?.outcome?.status).toBe("uncertain")

    const retry = view.action("Retry Session save")
    view.setRead(await readChatVisibilitySettings(first))
    view.setChanges({ thinking: "compact" })
    await retry()
    expect(view.state()?.outcome).toMatchObject({ status: "uncertain", reason: "unknown_outcome" })
    expect(view.actions().map((action) => action.label)).toEqual(["Retry Session save"])
    await view.action("Retry Session save")()
    expect(view.state()?.outcome).toMatchObject({ status: "uncertain", reason: "scope_unavailable" })
    expect(view.acknowledged).toHaveLength(0)
    await view.action("Retry Session save")()

    expect(view.state()?.outcome).toMatchObject({ status: "saved", scope: "session" })
    expect(await Bun.file(path.join(directory, "commits.json")).json()).toHaveLength(1)
    expect(await Bun.file(path.join(directory, "requests.json")).json()).toHaveLength(4)
  })
})

test("a retry waits as long as the first save, also when the settings can't be read any more", async () => {
  await fixture(`
    if (previous.length === 0) reply({ status: "unavailable", reason: "unknown_outcome" })
    else await new Promise((resolve) => setTimeout(resolve, 60_000))
  `, async () => {
    const view = rig()
    // With 2 seconds on top, far shorter than the wait for Tools that name no limit.
    view.setRead({ ...resolved, saveLimitMs: 1 })
    await view.action("Save to Session")()
    view.setRead({ status: "unavailable", reason: "timeout" })
    const startedAt = performance.now()
    await view.action("Retry Session save")()
    expect(view.state()?.outcome).toMatchObject({ status: "uncertain", reason: "timeout" })
    expect(performance.now() - startedAt).toBeLessThan(10_000)
  })
}, 30_000)

test("a definite refusal keeps the draft and permits a fresh save after refreshing", async () => {
  await fixture(`
    if (input.op === "read") reply(settings)
    if (input.op === "save" && previous.length === 0) reply({ status: "unavailable", reason: "scope_unavailable" })
    if (input.op === "save" && previous[0]?.requestId !== input.requestId && previous.length > 0) {
      reply({ status: "saved", requestId: input.requestId })
    }
  `, async () => {
    const view = rig()
    await view.action("Save to Session")()
    expect(view.state()?.outcome?.status).toBe("unavailable")
    expect(view.acknowledged).toHaveLength(0)

    await view.action("Refresh settings")()
    await view.action("Save to Session")()
    expect(view.state()?.outcome?.status).toBe("saved")
  })
})

test("a late receipt for another session stays there, and a failed saved refresh can recover without another write", async () => {
  await fixture(`reply({ status: "saved", requestId: input.requestId })`, async (directory) => {
    const entered = Promise.withResolvers<string>()
    const held = Promise.withResolvers<ChatVisibilityReadResult>()
    let recovering = false
    const view = rig(async (id) => {
      if (recovering) return resolved
      entered.resolve(id)
      return held.promise
    })
    const pending = view.action("Save to Session")()
    view.setSession(second)
    expect(await entered.promise).toBe(first)
    expect(view.state()?.outcome).toBeUndefined()
    held.resolve({ status: "unavailable", reason: "timeout" })
    await pending
    expect(view.state()?.outcome).toBeUndefined()
    view.setSession(first)
    expect(view.state()).toMatchObject({ outcome: { status: "saved", scope: "session" }, refresh: "failed" })
    expect(view.acknowledged).toHaveLength(0)
    recovering = true
    await view.action("Refresh settings")()
    expect(view.state()).toMatchObject({ outcome: { status: "saved", scope: "session" }, refresh: "ok" })
    expect(view.acknowledged).toHaveLength(1)
    expect(await Bun.file(path.join(directory, "requests.json")).json()).toHaveLength(1)
  })
})

test("a save the settings master can't be reached for names it, keeps the edits and can be tried again at once", async () => {
  await fixture(`
    if (input.op === "read") reply(settings)
    if (input.op === "save") reply(previous.length === 0
      ? { status: "unavailable", reason: "master_unreachable", machine: "m4max" }
      : { status: "saved", requestId: input.requestId })
  `, async (directory) => {
    const view = rig()
    await view.action("Save to Global")()
    expect(view.acknowledged).toHaveLength(0)
    const frame = await controls(directory, view)
    expect(frame).toContain("Global was not saved.")
    expect(frame).toContain("m4max can't be reached. Try again.")
    await view.action("Save to Global")()
    expect(view.state()?.outcome?.status).toBe("saved")
    expect(view.acknowledged).toEqual([{ thinking: null, "tools.only.safe": false }])
  })
})

test("a save that takes long says so and stays one save, and its end takes the line away", async () => {
  await fixture(`
    if (input.op === "read") reply(settings)
    if (input.op === "save") {
      const { watch } = await import("node:fs")
      await new Promise((resolve) => {
        const watcher = watch(import.meta.dir, (_event, name) => { if (name === "go") { watcher.close(); resolve() } })
        Bun.write(import.meta.dir + "/waiting", "1")
      })
      reply({ status: "saved", requestId: input.requestId })
    }
  `, async (directory) => {
    const view = rig(undefined, 1)
    const started = once(directory, "waiting")
    const saving = view.action("Save to Global")()
    await started
    const frame = await controls(directory, view)
    expect(frame).toContain("Saving to Global…")
    expect(frame).toContain("Still saving…")
    expect(view.actions()).toEqual([])
    await Bun.write(path.join(directory, "go"), "1")
    await saving
    expect(view.state()?.outcome).toEqual({ status: "saved", scope: "global" })
    expect(await Bun.file(path.join(directory, "requests.json")).json()).toHaveLength(1)
  })
})

test("a machine the settings master no longer takes settings from is told so", async () => {
  await fixture(`if (input.op === "save") reply({ status: "unavailable", reason: "retired-machine", machine: "m4max" })`, async (directory) => {
    const view = rig()
    await view.action("Save to Global")()
    expect(await controls(directory, view)).toContain("This machine was retired. m4max refuses it.")
  })
})

test("a refusal names the machine a session lives on, and opening the dialog reads again without interrupting a save", async () => {
  await fixture(`if (input.op === "save") reply({ status: "unavailable", reason: "session_elsewhere", machine: "mini" })`, async (directory) => {
    const reads: string[] = []
    const view = rig(async (id) => {
      reads.push(id)
      return resolved
    })
    view.reread()
    expect(reads).toEqual([first])
    const saving = view.action("Save to Session")()
    view.reread()
    expect(reads).toEqual([first])
    await saving
    expect(await controls(directory, view)).toContain("This session lives on mini. Save it there.")
  })
})

test("only supported scopes offer save actions, and an incompatible peer keeps the view usable", async () => {
  await fixture(`reply({ version: 2 })`, async (directory) => {
    const view = rig()
    expect(view.actions().map((item) => item.label)).toEqual(["Save to Session", "Save to Global"])
    view.setChanges({})
    expect(view.actions().every((item) => item.disabled)).toBe(true)
    view.setRead(await readChatVisibilitySettings(first))
    expect(view.actions().map((item) => item.label)).toEqual(["Refresh settings"])

    const frame = await controls(directory, view)
    expect(frame).toMatch(/saving unavailable/i)
    expect(frame).toMatch(/incompatible.*version/i)
    expect(await Bun.file(path.join(directory, "requests.json")).exists()).toBe(false)
  })
})
