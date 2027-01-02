import type { CliRenderer } from "@opentui/core"
import { afterEach, expect, spyOn, test } from "bun:test"
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { reportUnseenTab, tmuxTabUnseen } from "../../src/util/tmux-unseen"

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

/** A renderer that takes every answer; `ends` are the callbacks it was given, `next` waits for one more. */
function fakeRenderer() {
  const ends: (() => void)[] = []
  let arrived = Promise.withResolvers<void>()
  const state = {
    activity: 0,
    focusReported: false,
    isDestroyed: false,
    assumeUnfocused(_activity: number, ended: () => void) {
      ends.push(ended)
      arrived.resolve()
      arrived = Promise.withResolvers<void>()
    },
  }
  return { state, ends, next: () => arrived.promise, renderer: state as unknown as CliRenderer }
}

const unseen = "echo '1 0 1004'"
const questions = async (rig: { calls: () => Promise<string> }) => (await rig.calls()).split("\n").length - 1

unix("two rounds of input in a tab nobody sees lead to exactly two questions", async () => {
  const rig = await inTmux(unseen)
  const fake = fakeRenderer()
  await reportUnseenTab(fake.renderer, rig.env)
  const second = fake.next()
  fake.ends[0]!()
  await second
  const timers = spyOn(globalThis, "setTimeout")
  try {
    fake.ends[1]!()
    // Neither a later question nor one at once: asking tmux starts a timer as well.
    expect(timers).not.toHaveBeenCalled()
  } finally {
    timers.mockRestore()
  }
  expect(await questions(rig)).toBe(2)
})

unix.each(["focusReported", "isDestroyed"] as const)("asks no second time once %s is true", async (reason) => {
  const rig = await inTmux(unseen)
  const fake = fakeRenderer()
  await reportUnseenTab(fake.renderer, rig.env)
  const timers = spyOn(globalThis, "setTimeout")
  try {
    fake.ends[0]!()
    expect(timers).toHaveBeenCalledTimes(1)
    clearTimeout(timers.mock.results[0]!.value as ReturnType<typeof setTimeout>)
    fake.state[reason] = true
    const fire = timers.mock.calls[0]![0] as () => void
    fire()
    expect(timers).toHaveBeenCalledTimes(1)
  } finally {
    timers.mockRestore()
  }
  expect(await questions(rig)).toBe(1)
})
