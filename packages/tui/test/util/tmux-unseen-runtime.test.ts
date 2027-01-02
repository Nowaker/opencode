import { expect, setDefaultTimeout, test } from "bun:test"
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import path from "node:path"

setDefaultTimeout(60_000)

const program = process.env.VIBETERM_TMUX_BIN || Bun.which("tmux")
const fixture = path.resolve(import.meta.dir, "../fixture/tmux-unseen.ts")

function tmux(socket: string, ...args: string[]) {
  const result = Bun.spawnSync([program!, "-u", "-S", socket, "-f", "/dev/null", ...args], {
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: path.dirname(socket), LANG: "en_US.UTF-8", TERM: "xterm-256color" },
  })
  if (result.exitCode !== 0) throw new Error(`tmux ${args[0]}: ${result.stderr.toString()}`)
  return result.stdout.toString().trim()
}

async function until<A>(what: string, read: () => A | Promise<A>): Promise<NonNullable<A>> {
  const deadline = Date.now() + 30_000
  while (true) {
    const value = await read()
    if (value) return value as NonNullable<A>
    if (Date.now() > deadline) throw new Error(`never happened: ${what}`)
    await Bun.sleep(20)
  }
}

/** A tmux with the window `hold`; `start` adds the TUI, `terminal` attaches a terminal, itself a pane of another tmux. */
async function rig(run: (rig: Rig) => Promise<void>) {
  // Not under the temporary folder: with a longer path the tmux socket could not be opened.
  const dir = await mkdtemp("/tmp/tun-")
  const made = setup(dir)
  try {
    await run(made)
  } finally {
    for (const socket of [made.outer, made.inner]) {
      try {
        tmux(socket, "kill-server")
      } catch {
        // Already gone, or never started.
      }
    }
    await rm(dir, { recursive: true, force: true })
  }
}

type Rig = ReturnType<typeof setup>

function setup(home: string) {
  const inner = path.join(home, "i")
  const outer = path.join(home, "o")
  const result = path.join(home, "result")
  const t = (...args: string[]) => tmux(inner, ...args)
  t("new-session", "-d", "-s", "main", "-n", "hold", "sleep 120")
  t("set-option", "-g", "focus-events", "on")
  let terminals = 0
  const lines = async () => (await readFile(result, "utf8").catch(() => "")).split("\n").filter(Boolean)
  return {
    home,
    inner,
    outer,
    result,
    t,
    lines,
    async terminal(session = "main") {
      const command = `env -u TMUX '${program}' -u -S '${inner}' attach-session -t ${session}`
      const count = ++terminals
      tmux(outer, "new-session", "-d", "-x", "100", "-y", "30", command)
      await until("the terminal attached", () => t("list-clients").split("\n").filter(Boolean).length === count)
    },
    start(where: string[], env: Record<string, string> = {}, command = "new-window") {
      const vars = Object.entries({ RESULT: result, VIBETERM_TMUX_BIN: program!, ...env }).flatMap(([key, value]) => ["-e", `${key}=${value}`])
      const [window, pane] = t(
        command, ...where, "-P", "-F", "#{window_id} #{pane_id}", "-c", path.dirname(fixture), ...vars, process.execPath, fixture,
      ).split(" ")
      return { window, pane }
    },
    asked: () => until("tmux's answer was used", async () => (await lines()).find((line) => line.startsWith("asked"))),
    told: (event: string) => until(event, async () => (await lines()).at(-1) === event),
  }
}

// `pane_private_modes` came with tmux 3.8; under an older one no tab is ever told that it is unseen.
const supported = await (async () => {
  if (!program) return false
  let modes = false
  await rig(async ({ t }) => {
    modes = t("display-message", "-p", "#{pane_private_modes}").length > 0
  })
  return modes
})()
const live = test.skipIf(!supported)

live("a tab opened behind another is told once that nobody sees it, and again when it is opened", () =>
  rig(async (tab) => {
    await tab.terminal()
    const { window } = tab.start(["-d", "-t", "main:"])
    expect(await tab.asked()).toBe("asked false")
    expect(await tab.lines()).toEqual(["blur", "asked false"])
    tab.t("select-window", "-t", window)
    await tab.told("focus")
    tab.t("select-window", "-t", "main:hold")
    await tab.told("blur")
  }),
)

live("a tab opened in front is never told so", () =>
  rig(async (tab) => {
    await tab.terminal()
    tab.start(["-t", "main:"])
    await tab.asked()
    expect((await tab.lines()).filter((line) => line !== "focus")).not.toContain("blur")
    tab.t("select-window", "-t", "main:hold")
    await tab.told("blur")
  }),
)

live("a tab in front with the keyboard in its sidebar is not told so", () =>
  rig(async (tab) => {
    await tab.terminal()
    const sidebar = tab.t("new-window", "-t", "main:", "-P", "-F", "#{pane_id}", "sleep 120")
    tab.start(["-d", "-t", sidebar], {}, "split-window")
    expect(await tab.asked()).toBe("asked null")
  }),
)

live("a tab somebody opened while tmux was answering stays in view", () =>
  rig(async (tab) => {
    await tab.terminal()
    // Takes tmux's answer while the tab is behind, opens the tab, and hands the answer over only after the TUI knows.
    const slow = path.join(tab.home, "slow-tmux")
    await writeFile(
      slow,
      `#!/bin/sh
answer=$('${program}' "$@")
echo "$answer" > '${tab.home}/answer'
'${program}' select-window -t "$TMUX_PANE"
while ! grep -q focus '${tab.result}' 2>/dev/null; do sleep 0.02; done
echo "$answer"
`,
    )
    await chmod(slow, 0o755)
    tab.start(["-d", "-t", "main:"], { VIBETERM_TMUX_BIN: slow })
    expect(await tab.asked()).toBe("asked true")
    expect(await readFile(path.join(tab.home, "answer"), "utf8")).toMatch(/^1 0 .*1004/)
    expect(await tab.lines()).toEqual(["focus", "asked true"])
  }),
)

live("a tab one of two terminals shows is not told so, and one neither shows is told when the second opens it", () =>
  rig(async (tab) => {
    tab.t("new-session", "-d", "-t", "main", "-s", "second")
    await tab.terminal()
    await tab.terminal("second")
    const { window } = tab.start(["-d", "-t", "main:"])
    expect(await tab.asked()).toBe("asked false")
    tab.t("select-window", "-t", `second:${window}`)
    await tab.told("focus")
    tab.t("select-window", "-t", "main:hold")
    expect(tab.t("display-message", "-p", "-t", window, "#{window_active_clients}")).toBe("1")
  }),
)

live("a tab only the second terminal shows is not told so, with the keyboard in another pane of it", () =>
  rig(async (tab) => {
    const sidebar = tab.t("new-window", "-d", "-t", "main:", "-P", "-F", "#{pane_id}", "sleep 120")
    tab.t("new-session", "-d", "-t", "main", "-s", "second")
    await tab.terminal()
    await tab.terminal("second")
    tab.t("select-window", "-t", `second:${tab.t("display-message", "-p", "-t", sidebar, "#{window_id}")}`)
    tab.start(["-d", "-t", sidebar], {}, "split-window")
    expect(await tab.asked()).toBe("asked null")
  }),
)

const inputs = [
  ["a key", (tab: Rig, pane: string) => tab.t("send-keys", "-t", pane, "x")],
  ["a mouse event", (tab: Rig, pane: string) => tab.t("send-keys", "-t", pane, "-l", "\x1b[<35;5;5M")],
  ["a paste", (tab: Rig, pane: string) => tab.t("set-buffer", "text", ";", "paste-buffer", "-p", "-t", pane)],
  ["a resize", (tab: Rig, pane: string) => tab.t("resize-pane", "-t", pane, "-x", "40")],
] as const

live.each(inputs)("a tab opened with the keyboard in its sidebar draws at full speed again after %s", (_, act) =>
  rig(async (tab) => {
    await tab.terminal()
    const sidebar = tab.t("new-window", "-d", "-t", "main:", "-P", "-F", "#{pane_id}", "sleep 120")
    const { pane } = tab.start(["-d", "-h", "-t", sidebar], {}, "split-window")
    expect(await tab.asked()).toBe("asked false")
    tab.t("select-window", "-t", tab.t("display-message", "-p", "-t", sidebar, "#{window_id}"))
    expect(await tab.lines()).toEqual(["blur", "asked false"])
    act(tab, pane)
    await until("the tab counts as seen", async () => (await tab.lines()).includes("focus"))
  }),
)

/** A tmux program that holds its answer number `held` back until `release` ran; `answered` resolves once it has it. */
async function holdAnswer(tab: Rig, held: number) {
  const slow = path.join(tab.home, "slow-tmux")
  const file = (name: string) => path.join(tab.home, name)
  await writeFile(
    slow,
    `#!/bin/sh
answer=$('${program}' "$@")
echo asked >> '${file("calls")}'
if [ "$(wc -l < '${file("calls")}')" -eq ${held} ]; then
  echo "$answer" > '${file("held")}'
  while [ ! -e '${file("release")}' ]; do sleep 0.02; done
fi
echo "$answer"
`,
  )
  await chmod(slow, 0o755)
  return {
    env: { VIBETERM_TMUX_BIN: slow },
    answered: () => until("tmux answered", () => readFile(file("held"), "utf8").catch(() => "")),
    release: () => writeFile(file("release"), ""),
    questions: async () => (await readFile(file("calls"), "utf8")).split("\n").length - 1,
  }
}

const activity = async (tab: Rig) => Number(await readFile(`${tab.result}.activity`, "utf8").catch(() => "0"))
const answers = async (tab: Rig) => (await readFile(`${tab.result}.answers`, "utf8").catch(() => "")).split("\n").filter(Boolean)

live.each(inputs)("%s in a tab opened without the focus overtakes tmux's answer that nobody sees it", (_, act) =>
  rig(async (tab) => {
    await tab.terminal()
    const question = await holdAnswer(tab, 1)
    const sidebar = tab.t("new-window", "-d", "-t", "main:", "-P", "-F", "#{pane_id}", "sleep 120")
    const { pane } = tab.start(["-d", "-h", "-t", sidebar], question.env, "split-window")
    expect(await question.answered()).toMatch(/^1 0 .*1004/)
    const before = await activity(tab)
    tab.t("select-window", "-t", tab.t("display-message", "-p", "-t", sidebar, "#{window_id}"))
    act(tab, pane)
    await until("the input arrived", async () => (await activity(tab)) > before)
    await question.release()
    expect(await tab.asked()).toBe("asked null")
    expect(await answers(tab)).toEqual(["null"])
  }),
)

live("input overtakes the answer to the second question too", () =>
  rig(async (tab) => {
    await tab.terminal()
    const question = await holdAnswer(tab, 2)
    const sidebar = tab.t("new-window", "-d", "-t", "main:", "-P", "-F", "#{pane_id}", "sleep 120")
    const { pane } = tab.start(["-d", "-h", "-t", sidebar], question.env, "split-window")
    expect(await tab.asked()).toBe("asked false")
    tab.t("send-keys", "-t", pane, "x")
    expect(await question.answered()).toMatch(/^1 0 .*1004/)
    const before = await activity(tab)
    tab.t("select-window", "-t", tab.t("display-message", "-p", "-t", sidebar, "#{window_id}"))
    tab.t("send-keys", "-t", pane, "y")
    await until("the input arrived", async () => (await activity(tab)) > before)
    await question.release()
    await until("the second answer was used", async () => (await answers(tab)).length === 2)
    expect(await answers(tab)).toEqual(["false", "true"])
  }),
)

live("a tab nobody sees is told so again after the first input a program typed into it, not after the next", () =>
  rig(async (tab) => {
    await tab.terminal()
    const question = await holdAnswer(tab, 0)
    const { window, pane } = tab.start(["-d", "-t", "main:"], question.env)
    expect(await tab.asked()).toBe("asked false")
    tab.t("send-keys", "-t", pane, "x")
    await tab.told("blur")
    expect(await tab.lines()).toEqual(["blur", "asked false", "focus", "key x", "blur"])
    tab.t("send-keys", "-t", pane, "y")
    await tab.told("key y")
    // That no third question is planned here is checked without a clock in tmux-unseen.test.ts.
    expect(await question.questions()).toBe(2)
    tab.t("select-window", "-t", window)
    tab.t("select-window", "-t", "main:hold")
    await tab.told("blur")
  }),
)

live("once tmux reported the focus, a key no longer changes the state", () =>
  rig(async (tab) => {
    await tab.terminal()
    const { window, pane } = tab.start(["-d", "-t", "main:"])
    expect(await tab.asked()).toBe("asked false")
    tab.t("select-window", "-t", window)
    await tab.told("focus")
    tab.t("select-window", "-t", "main:hold")
    await tab.told("blur")
    tab.t("send-keys", "-t", pane, "x")
    await tab.told("key x")
    expect(await tab.lines()).toEqual(["blur", "asked false", "focus", "blur", "key x"])
  }),
)

live("a warm spare from another session is told when its tab is opened", () =>
  rig(async (tab) => {
    tab.t("new-session", "-d", "-s", "warm", "sleep 120")
    await tab.terminal()
    const { window } = tab.start(["-d", "-t", "warm:"])
    expect(await tab.asked()).toBe("asked false")
    tab.t("move-window", "-d", "-a", "-s", window, "-t", "main:")
    tab.t("select-window", "-t", window)
    await tab.told("focus")
  }),
)

live("a TUI started in a hidden pane is told when it is swapped into the tab in front", () =>
  rig(async (tab) => {
    tab.t("new-session", "-d", "-s", "stage", "sleep 120")
    await tab.terminal()
    const loader = tab.t("new-window", "-t", "main:", "-P", "-F", "#{pane_id}", "sleep 120")
    const { pane } = tab.start(["-d", "-t", "stage:"])
    expect(await tab.asked()).toBe("asked false")
    tab.t("swap-pane", "-d", "-s", pane, "-t", loader)
    await tab.told("focus")
  }),
)

live("a tab started before any terminal is attached is told when one attaches to it", () =>
  rig(async (tab) => {
    tab.start(["-t", "main:"])
    expect(await tab.asked()).toBe("asked false")
    await tab.terminal()
    await tab.told("focus")
  }),
)

live("without focus reports from tmux no tab is told so, because nothing would tell it that it was opened", () =>
  rig(async (tab) => {
    tab.t("set-option", "-g", "focus-events", "off")
    await tab.terminal()
    tab.start(["-d", "-t", "main:"])
    expect(await tab.asked()).toBe("asked null")
    expect(await tab.lines()).toEqual(["asked null"])
  }),
)
