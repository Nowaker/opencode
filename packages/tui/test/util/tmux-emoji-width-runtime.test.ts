import { expect, setDefaultTimeout, test } from "bun:test"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import path from "node:path"

setDefaultTimeout(60_000)

const option = "variation-selector-always-wide"
const fixture = path.resolve(import.meta.dir, "../fixture/tmux-emoji-width.ts")

function tmux(home: string, ...args: string[]) {
  return Bun.spawnSync(["tmux", "-u", "-S", path.join(home, "s"), "-f", "/dev/null", ...args], {
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home, LANG: "en_US.UTF-8" },
  })
}

async function scratch<A>(run: (home: string) => Promise<A>) {
  // Not under the temporary folder: with a longer path the tmux socket could not be opened.
  const home = await mkdtemp("/tmp/tew-")
  try {
    return await run(home)
  } finally {
    tmux(home, "kill-server")
    await rm(home, { recursive: true, force: true })
  }
}

// tmux has the option since 3.6; an older one is asked nothing here.
const supported = Bun.which("tmux") !== null && await scratch(async (home) => {
  tmux(home, "new-session", "-d", "sleep 60")
  return tmux(home, "show-options", "-sv", option).exitCode === 0
})

function draw(wide: "on" | "off", env: Record<string, string> = {}) {
  return scratch(async (home) => {
    const result = path.join(home, "result")
    tmux(home, "new-session", "-d", "-x", "70", "-y", "40", "sleep 60")
    expect(tmux(home, "set-option", "-s", option, wide).exitCode).toBe(0)
    const vars = Object.entries({ RESULT: result, ...env }).flatMap(([key, value]) => ["-e", `${key}=${value}`])
    expect(tmux(home, "new-window", "-c", path.dirname(fixture), ...vars, process.execPath, fixture).exitCode).toBe(0)
    const deadline = Date.now() + 40_000
    while (true) {
      const screen = tmux(home, "capture-pane", "-p").stdout.toString()
      if (screen.includes("drawn")) {
        const rows = screen.split("\n").map((line) => line.trimEnd())
        return {
          lines: rows.slice(0, 6),
          wraps: rows.slice(6, 8),
          table: rows.filter((line) => /^│a/.test(line)).map((line) => line.replace(/ +│/g, "│")),
          ...JSON.parse(await readFile(result, "utf8")) as { capabilities: Record<string, unknown>; child: string },
        }
      }
      if (Date.now() > deadline) throw new Error(`the fixture drew nothing:\n${screen}`)
      await Bun.sleep(50)
    }
  })
}

const symbols = ["⚠️", "☑️", "↩️", "✅", "❓", "🗑️"]

test.skipIf(!supported).each([["here", {}], ["over SSH", { SSH_CONNECTION: "1 2 3 4" }]] as const)(
  "%s tmux keeps emoji with a variation selector and the text behind them",
  async (_, env) => {
    const [shown, plain] = [await draw("on", env), await draw("on", { ...env, PLAIN: "1" })]
    expect(shown.lines).toEqual(symbols.map((symbol) => `A${symbol}BC|`))
    expect(shown.wraps).toEqual([symbols.map(() => "1234567").join("   "), symbols.map((symbol) => `${symbol}ab`).join("      ")])
    expect(shown.table).toEqual(symbols.map((symbol) => `│a${symbol}b│c${symbol} d│`))
    // The width is all that changes, and a program started from here never sees the switch.
    expect(shown.capabilities).toEqual({ ...plain.capabilities, unicode: "unicode" })
    expect(shown.child).toBe("unset")
  },
)

test.skipIf(!supported)("with the option off everything is as without the workaround", async () => {
  const [shown, plain] = [await draw("off"), await draw("off", { PLAIN: "1" })]
  expect(shown).toEqual(plain)
  expect(shown.lines.slice(0, 5)).toEqual(symbols.slice(0, 5).map((symbol) => `A${symbol}BC|`))
})
