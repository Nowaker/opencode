/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import { mkdir } from "node:fs/promises"
import { testRender } from "@opentui/solid"
import type { ToolPart } from "@opencode-ai/sdk/v2"
import { onMount } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import { TuiConfigProvider } from "../../../src/config"
import { KVProvider } from "../../../src/context/kv"
import { ThemeProvider } from "../../../src/context/theme"
import { RunningToolProgress } from "../../../src/routes/session/tool-live-progress"
import { tmpdir } from "../../fixture/fixture"
import { TestTuiContexts } from "../../fixture/tui-environment"
import { createTuiResolvedConfig } from "../../fixture/tui-runtime"

test("repaints the same running tool part twice before the tool can settle", async () => {
  await using tmp = await tmpdir()
  await mkdir(`${tmp.path}/state`)
  await Bun.write(`${tmp.path}/state/kv.json`, "{}")
  const state = `${tmp.path}/state`
  const startedAt = Date.now()
  const [part, setPart] = createStore<ToolPart>({ id: "prt_held", callID: "call_held", tool: "vibeterm_test",
    sessionID: "ses_test", messageID: "msg_test", type: "tool",
    state: { status: "running", input: {}, time: { start: startedAt } },
  })
  const ready = Promise.withResolvers<void>()
  function Row() {
    onMount(() => ready.resolve())
    return <RunningToolProgress state={part.state} />
  }
  const app = await testRender(() => (
    <TestTuiContexts paths={{ state }}>
      <TuiConfigProvider config={createTuiResolvedConfig()}>
        <KVProvider>
          <ThemeProvider mode="dark"><Row /></ThemeProvider>
        </KVProvider>
      </TuiConfigProvider>
    </TestTuiContexts>
  ), { width: 80, height: 12 })

  const advance = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  const phaseTwo = Promise.withResolvers<void>()
  const phase = (label: string, tail: string[]) => setPart(reconcile({ ...part,
    state: { status: "running", input: {}, time: { start: startedAt },
      metadata: { vibetermProgress: { current: { label, startedAt }, tail } } },
  }))
  const execution = (async () => {
    phase("Opening project", ["fetching branch"])
    await advance.promise
    phase("Opening tab", ["setting window name"])
    phaseTwo.resolve()
    await finish.promise
    setPart(reconcile({ ...part, state: { status: "completed", input: {}, output: "done", title: "done",
      metadata: {}, time: { start: startedAt, end: Date.now() } } }))
  })()
  try {
    await ready.promise
    await app.renderOnce()
    expect(app.captureCharFrame()).toMatch(/Opening project · \d+s[ \n]+fetching branch/)
    advance.resolve()
    await Promise.race([phaseTwo.promise, execution])
    await app.renderOnce()
    const second = app.captureCharFrame()
    expect(second).toMatch(/Opening tab · \d+s[ \n]+setting window name/)
    expect(second).not.toContain("Opening project")
    expect(part.state.status).toBe("running")
    finish.resolve()
    await execution
    await app.renderOnce()
    expect(app.captureCharFrame()).not.toContain("Opening tab")
  } finally {
    advance.resolve()
    finish.resolve()
    await execution
    app.renderer.destroy()
  }
})
