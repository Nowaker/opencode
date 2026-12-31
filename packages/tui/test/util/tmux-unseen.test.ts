import { afterEach, expect, test } from "bun:test"
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { tmuxTabUnseen } from "../../src/util/tmux-unseen"

const dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

/** An environment inside tmux whose `tmux` is `script`, and the arguments that program was called with. */
async function inTmux(script: string, extra: NodeJS.ProcessEnv = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "tmux-unseen-"))
  dirs.push(dir)
  const calls = path.join(dir, "calls")
  await writeFile(calls, "")
  await writeFile(path.join(dir, "tmux"), `#!/bin/sh\necho "$@" >> '${calls}'\n${script}\n`)
  await chmod(path.join(dir, "tmux"), 0o755)
  return {
    env: { PATH: `${dir}:/usr/bin:/bin`, TMUX: "/tmp/tmux-1/default,1,0", TMUX_PANE: "%7", TERM: "tmux-256color", ...extra },
    calls: () => readFile(calls, "utf8"),
  }
}

const unix = test.skipIf(process.platform === "win32")

unix("a tab is unseen when no terminal shows it and tmux will report its opening", async () => {
  const rig = await inTmux("echo '1 0 7,25,1004,2004'")
  expect(await tmuxTabUnseen(rig.env)).toBe(true)
  expect(await rig.calls()).toBe("display-message -p -t %7 #{focus-events} #{window_active_clients} #{pane_private_modes}\n")
})

unix.each([
  ["one terminal shows it", "echo '1 1 7,25,1004'"],
  ["two terminals show it", "echo '1 2 7,25,1004'"],
  ["tmux reports no focus", "echo '0 0 7,25,1004'"],
  ["tmux has not read the request for focus reports yet", "echo '1 0 7,25'"],
  ["another mode only looks like it", "echo '1 0 7,25,11004'"],
  ["tmux is too old to list the modes", "echo '1 0 '"],
  ["tmux prints nothing", "echo"],
  ["tmux refuses", "echo '1 0 1004'; exit 1"],
])("a tab counts as seen when %s", async (_, script) => {
  expect(await tmuxTabUnseen((await inTmux(script)).env)).toBe(false)
})

unix("a tab counts as seen when there is no tmux program", async () => {
  expect(await tmuxTabUnseen({ ...(await inTmux("")).env, PATH: "/nonexistent" })).toBe(false)
})

unix("asks nothing outside a tmux pane", async () => {
  for (const extra of [
    { TMUX: undefined },
    { TMUX_PANE: undefined },
    { TERM: "xterm-256color" },
    { ZELLIJ: "0" },
    { STY: "1.pts-0.box" },
  ]) {
    const rig = await inTmux("echo '1 0 1004'", extra)
    expect(await tmuxTabUnseen(rig.env)).toBe(false)
    expect(await rig.calls()).toBe("")
  }
})
