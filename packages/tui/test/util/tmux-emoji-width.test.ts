import { afterEach, expect, test } from "bun:test"
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import * as EmojiWidth from "../../src/util/tmux-emoji-width"

// A loaded machine can take longer to start the script than the TUI waits for tmux.
const tmuxWidthKeys = (env: NodeJS.ProcessEnv) => EmojiWidth.tmuxWidthKeys(env, 20_000)

const dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

/** An environment inside tmux whose `tmux` is `script`, and the arguments that program was called with. */
async function inTmux(script: string, extra: NodeJS.ProcessEnv = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "tmux-emoji-width-"))
  dirs.push(dir)
  const calls = path.join(dir, "calls")
  await writeFile(calls, "")
  await writeFile(path.join(dir, "tmux"), `#!/bin/sh\necho "$@" >> '${calls}'\n${script}\n`)
  await chmod(path.join(dir, "tmux"), 0o755)
  return {
    env: { PATH: `${dir}:/usr/bin:/bin`, TMUX: "/tmp/tmux-1/default,1,0", TERM: "tmux-256color", ...extra },
    calls: () => readFile(calls, "utf8"),
  }
}

const unix = test.skipIf(process.platform === "win32")

unix("asks tmux once whether it draws these emoji two columns wide", async () => {
  const on = await inTmux("echo on")
  expect(await tmuxWidthKeys(on.env)).toContain("OPENTUI_FORCE_UNICODE")
  expect(await on.calls()).toBe("show-options -sv variation-selector-always-wide\n")
  expect(await tmuxWidthKeys((await inTmux("echo off")).env)).toBeUndefined()
})

unix("leaves everything as it is when tmux refuses, is missing or does not answer", async () => {
  expect(await tmuxWidthKeys((await inTmux("echo on; exit 1")).env)).toBeUndefined()
  expect(await tmuxWidthKeys({ ...(await inTmux("echo on")).env, PATH: "/nonexistent" })).toBeUndefined()
  expect(await EmojiWidth.tmuxWidthKeys((await inTmux("trap '' TERM; exec sleep 600")).env)).toBeUndefined()
})

unix("asks the tmux Vibeterm runs on before the first one in PATH", async () => {
  const first = await inTmux("echo off")
  const own = await inTmux("echo on")
  const program = path.join(own.env.PATH.split(":")[0], "tmux")
  expect(await tmuxWidthKeys({ ...first.env, VIBETERM_TMUX_BIN: program })).toContain("OPENTUI_FORCE_UNICODE")
  expect(await first.calls()).toBe("")
})

unix("starts nothing outside tmux, in another terminal or multiplexer started from it, or over a chosen width", async () => {
  for (const extra of [
    { TMUX: undefined },
    { TERM: "xterm-256color" },
    { ZELLIJ: "0" },
    { STY: "1.pts-0.box" },
    { OPENTUI_FORCE_WCWIDTH: "1" },
    { OPENTUI_FORCE_UNICODE: "1" },
    { OPENTUI_FORCE_NOZWJ: "1" },
  ]) {
    const rig = await inTmux("echo on", extra)
    expect(await tmuxWidthKeys(rig.env)).toBeUndefined()
    expect(await rig.calls()).toBe("")
  }
})

unix("over SSH forwards only what the OpenTUI patch forwards there, and the switch", async () => {
  for (const key of ["SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY", "MOSH_CONNECTION"]) {
    const rig = await inTmux("echo on", { [key]: "1" })
    expect(await tmuxWidthKeys(rig.env)).toEqual([
      "TMUX", "ZELLIJ", "ZELLIJ_SESSION_NAME", "ZELLIJ_PANE_ID", "STY", "TERM", "OPENTUI_FORCE_UNICODE",
    ])
  }
})
