/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import path from "node:path"
import type { TerminalColors } from "@opentui/core"
import { testRender, useRenderer } from "@opentui/solid"
import { onMount, type ParentProps } from "solid-js"
import { TuiConfigProvider } from "../../src/config"
import { KVProvider } from "../../src/context/kv"
import { ThemeProvider } from "../../src/context/theme"
import { tmpdir } from "../fixture/fixture"
import { TestTuiContexts } from "../fixture/tui-environment"
import { createTuiResolvedConfig } from "../fixture/tui-runtime"

// A terminal that has not answered the color query yet, and the moments the theme's children mount and themes are read.
async function open(root: string, theme: string) {
  await Bun.write(path.join(root, "kv.json"), "{}")
  const palette = Promise.withResolvers<TerminalColors>()
  const discovered = Promise.withResolvers<void>()
  const mounted = Promise.withResolvers<void>()
  let shown = false

  function SilentTerminal(props: ParentProps) {
    useRenderer().getPalette = () => palette.promise
    return props.children
  }
  function Child() {
    onMount(() => {
      shown = true
      mounted.resolve()
    })
    return <text>ready</text>
  }

  const app = await testRender(() => (
    <TestTuiContexts paths={{ state: root }}>
      <TuiConfigProvider config={createTuiResolvedConfig({ theme })}>
        <KVProvider>
          <SilentTerminal>
            <ThemeProvider
              mode="dark"
              source={{
                discover: async () => {
                  discovered.resolve()
                  return {}
                },
                subscribeRefresh: () => () => {},
              }}
            >
              <Child />
            </ThemeProvider>
          </SilentTerminal>
        </KVProvider>
      </TuiConfigProvider>
    </TestTuiContexts>
  ))
  return { app, palette, discovered: discovered.promise, mounted: mounted.promise, shown: () => shown }
}

test("a theme with its own colors is shown before the terminal reports its palette", async () => {
  await using tmp = await tmpdir()
  const view = await open(tmp.path, "opencode")
  try {
    await view.mounted
    expect(view.shown()).toBe(true)
  } finally {
    view.palette.reject(new Error("closed"))
    view.app.renderer.destroy()
  }
})

test("the system theme still waits for the terminal's palette", async () => {
  await using tmp = await tmpdir()
  const view = await open(tmp.path, "system")
  try {
    await view.discovered
    await view.app.renderOnce()
    expect(view.shown()).toBe(false)
    view.palette.reject(new Error("no answer"))
    await view.mounted
    expect(view.shown()).toBe(true)
  } finally {
    view.app.renderer.destroy()
  }
})
