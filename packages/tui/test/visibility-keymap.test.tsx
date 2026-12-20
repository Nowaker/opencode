/** @jsxImportSource @opentui/solid */
import type { TextareaRenderable } from "@opentui/core"
import { createDefaultOpenTuiKeymap } from "@opentui/keymap/opentui"
import { testRender, useRenderer } from "@opentui/solid"
import { expect, test } from "bun:test"
import { onCleanup } from "solid-js"
import { TuiConfig } from "../src/config"
import type { TuiKeybind } from "../src/config/keybind"
import { formatKeyBindings, getOpencodeModeStack, OPENCODE_BASE_MODE, registerOpencodeKeymap } from "../src/keymap"

const visibility = [
  "session.transcript_filter",
  "session.toggle.machine_messages",
  "session.toggle.actions",
  "session.toggle.thinking",
] as const
const existing = [
  "session.first",
  "prompt.paste",
  "agent.cycle",
  "prompt.options",
  "app.exit",
  "prompt.paste.raw",
] as const

async function renderKeymap(keybinds: TuiKeybind.KeybindOverrides = {}) {
  const config = TuiConfig.resolve({ keybinds }, { terminalSuspend: false })
  const ran: string[] = []
  const warnings: string[] = []
  let setup: { keymap: ReturnType<typeof createDefaultOpenTuiKeymap>; editor: TextareaRenderable } | undefined
  const app = await testRender(() => {
    const renderer = useRenderer()
    const keymap = createDefaultOpenTuiKeymap(renderer)
    const offWarnings = keymap.on("warning", (warning) => warnings.push(warning.code))
    const offKeymap = registerOpencodeKeymap(keymap, renderer, config)
    const commands = [...visibility, ...existing]
    const offCommands = keymap.registerLayer({
      commands: commands.map((name) => ({ namespace: "palette", name, run: () => void ran.push(name) })),
    })
    const offLayer = keymap.registerLayer({
      mode: OPENCODE_BASE_MODE,
      bindings: config.keybinds.gather("session", commands),
    })
    const offDialog = keymap.registerLayer({
      mode: "dialog",
      commands: [{ name: "dialog.select.submit", run: () => void ran.push("dialog.select.submit") }],
      bindings: config.keybinds.get("dialog.select.submit"),
    })
    onCleanup(() => {
      offDialog()
      offLayer()
      offCommands()
      offKeymap()
      offWarnings()
    })
    return <textarea focused ref={(editor: TextareaRenderable) => (setup = { keymap, editor })} />
  })
  if (!setup) {
    app.renderer.destroy()
    throw new Error("textarea did not mount")
  }
  const target = setup
  return {
    ran,
    warnings,
    editor: target.editor,
    press(...keys: string[]) {
      for (const key of keys) app.renderer.stdin.emit("data", Buffer.from(key))
    },
    hints() {
      const entries = target.keymap.getCommandEntries({
        namespace: "palette",
        visibility: "reachable",
        filter: (command) => visibility.some((name) => name === command.name),
      })
      const bindings = target.keymap.getCommandBindings({ visibility: "registered", commands: visibility })
      return new Map(
        entries.map((entry) => [entry.command.name, formatKeyBindings(bindings.get(entry.command.name), config)]),
      )
    },
    openDialog: () => getOpencodeModeStack(target.keymap).push("dialog"),
    [Symbol.dispose]: () => app.renderer.destroy(),
  }
}

test.each([
  { setting: "omitted", prefix: undefined },
  { setting: "malformed", prefix: "ctrl+" },
])(
  "with an $setting prefix, visibility keys are ordinary typing and palette actions have no phantom prefix",
  async ({ prefix }) => {
    using rig = await renderKeymap({ visibility_leader: prefix })
    rig.press("\x1b[19~", "f", "v", "t", "r", "\x18", "f", "\x18", "v")

    expect(rig.editor.plainText).toBe("fvtr")
    expect(rig.ran).toEqual(["session.transcript_filter", "prompt.paste.raw"])
    expect(rig.hints()).toEqual(
      new Map([
        ["session.transcript_filter", "ctrl+x f"],
        ["session.toggle.machine_messages", undefined],
        ["session.toggle.actions", undefined],
        ["session.toggle.thinking", undefined],
      ]),
    )
    expect(rig.warnings).not.toContain("unknown-token")
  },
)

test.each([
  { prefix: "f8", bytes: "\x1b[19~", other: "\x1b[20~" },
  { prefix: "f9", bytes: "\x1b[20~", other: "\x1b[19~" },
])(
  "$prefix dispatches visibility sequences independently and shows its actual palette binding",
  async ({ prefix, bytes, other }) => {
    using rig = await renderKeymap({ visibility_leader: prefix })
    rig.press(other, "v", bytes, "f", bytes, "v", bytes, "t", bytes, "r", "\x18", "f", "\x18", "v")

    expect(rig.ran).toEqual([...visibility, "session.transcript_filter", "prompt.paste.raw"])
    expect(rig.editor.plainText).toBe("v")
    expect(rig.hints()).toEqual(
      new Map([
        ["session.transcript_filter", `ctrl+x f, ${prefix} f`],
        ["session.toggle.machine_messages", `${prefix} v`],
        ["session.toggle.actions", `${prefix} t`],
        ["session.toggle.thinking", `${prefix} r`],
      ]),
    )
  },
)

test.each([
  { prefix: "ctrl+g", bytes: "\x07", command: "session.first" },
  { prefix: "ctrl+v", bytes: "\x16", command: "prompt.paste" },
  { prefix: "ctrl+i", bytes: "\x09", command: "agent.cycle" },
  { prefix: "tab", bytes: "\x09", command: "agent.cycle" },
  { prefix: "ctrl+o", bytes: "\x0f", command: "prompt.options" },
  { prefix: "ctrl+d", bytes: "\x04", command: "app.exit" },
])("a visibility prefix cannot take $prefix from its existing command", async ({ prefix, bytes, command }) => {
  using rig = await renderKeymap({ visibility_leader: prefix })
  rig.press(bytes, "v")

  expect(rig.ran).toEqual([command])
  expect(rig.editor.plainText).toBe("v")
  expect(rig.hints().get("session.toggle.machine_messages")).toBeUndefined()
})

test("a visibility prefix sharing the remapped normal leader leaves its commands alone", async () => {
  using rig = await renderKeymap({ leader: "f9", visibility_leader: { name: "f9" } })
  rig.press("\x1b[20~", "f", "\x1b[20~", "v")

  expect(rig.ran).toEqual(["session.transcript_filter", "prompt.paste.raw"])
  expect(rig.hints().get("session.transcript_filter")).toBe("f9 f")
})

test("disabling the prefix preserves an explicit alternate key for a visibility action", async () => {
  using rig = await renderKeymap({ display_thinking: "<visibility>r,f9" })
  rig.press("\x1b[20~")

  expect(rig.ran).toEqual(["session.toggle.thinking"])
  expect(rig.hints().get("session.toggle.thinking")).toBe("f9")
})

test("an enabled session prefix leaves an open dialog's keys alone", async () => {
  using rig = await renderKeymap({ visibility_leader: "f8" })
  const close = rig.openDialog()
  rig.press("\x1b[19~", "v", "\r")
  close()

  expect(rig.ran).toEqual(["dialog.select.submit"])
  expect(rig.editor.plainText).toBe("v")
})
