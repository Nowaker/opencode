import { describe, expect, test } from "bun:test"
import HomeTips from "../../src/feature-plugins/home/tips"
import HomeFooter from "../../src/feature-plugins/home/footer"
import { InstantEditor } from "../../src/instant/editor"
import { InstantFrame } from "../../src/instant/frame"
import type { InstantConfig } from "../../src/instant/config"
import type { Info } from "../../src/config"
import { TuiLayout } from "../../src/layout"
import { withPrompt } from "../fixture/prompt-app"
import type { BuiltinTuiPlugin } from "../../src/feature-plugins/builtins"
import { directory, json, type FetchHandler } from "../fixture/tui-sdk"

type Options = {
  width: number
  height: number
  config?: Info
  lines?: number
  kv?: Record<string, unknown>
  plugins?: BuiltinTuiPlugin[]
  fetch?: FetchHandler
}

// As Oh My OpenAgent does for a session: the screen's own prompt gives way to one the plugin draws.
const ownPrompt: BuiltinTuiPlugin = {
  id: "internal:own-prompt",
  tui: async (api) => {
    api.slots.register({
      slots: {
        home_prompt: (_context, value) => api.ui.Prompt({ ref: value.ref }),
        session_prompt: (_context, value) =>
          api.ui.Prompt({
            sessionID: value.session_id,
            visible: value.visible,
            disabled: value.disabled,
            onSubmit: value.on_submit,
            ref: value.ref,
          }),
      },
    })
  },
}

// Where the screen put the logo, the prompt and the footer, read off the rendered frame.
function measure(frame: string) {
  const rows = frame.split("\n")
  const logo = rows.findIndex((row) => row.includes("█▀▀█ █▀▀█ █▀▀█"))
  const bars = rows.flatMap((row, index) => (row.trimStart().startsWith("┃") ? [index] : []))
  return {
    rows,
    logo: logo === -1 ? undefined : logo - 1,
    prompt: bars[0],
    // The bar runs down the padding, the text, the padding and the agent/model row.
    textRows: bars.length - 3,
    // The session title's row above the prompt.
    title: rows.flatMap((row, index) => (row.trimStart().startsWith("│") ? [{ y: index, line: row.trimEnd() }] : []))[0],
    // The agent/model row inside the prompt's frame, up to its right padding.
    line: rows[bars.at(-1) ?? 0]?.trimStart().slice(1).trim(),
    // The frame's bottom edge spans the prompt's width.
    width: (() => {
      const edge = rows.find((row) => row.includes("╹▀")) ?? ""
      return edge.trimEnd().length - edge.indexOf("╹")
    })(),
    status: rows.findIndex((row) => row.includes("ctrl+p commands")),
    footer: rows.findIndex((row) => row.includes(":main")),
    tip: rows.findIndex((row) => row.includes("● Tip")),
  }
}

async function home(options: Options, screen: "home" | "session" = "home") {
  let result: ReturnType<typeof measure> | undefined
  await withPrompt(
    async (rig) => {
      if (options.lines) await rig.press("x\n".repeat(options.lines))
      result = measure(await rig.settle())
    },
    {
      home: screen === "home",
      width: options.width,
      height: options.height,
      config: options.config,
      kv: options.kv,
      plugins: [HomeTips, HomeFooter, ...(options.plugins ?? [])],
      fetch: options.fetch,
    },
  )
  if (!result) throw new Error("the TUI did not render")
  return result
}

// The instant startup screen's input for the same terminal, settings and text.
function instantInput(options: Options): InstantFrame.Input {
  const config = options.config ?? {}
  const settings: InstantConfig.Settings = {
    instantPrompt: true,
    earlyInput: true,
    keybinds: {},
    mouse: true,
    promptMaxWidth: config.prompt?.max_width,
    promptMaxHeight: config.prompt?.max_height,
    promptMinHeight: config.prompt?.min_height,
    homePromptMinHeight: config.home?.prompt_min_height,
    homePromptMaxHeight: config.home?.prompt_max_height,
    homeLogo: config.home?.logo,
    homeTips: config.home?.tips,
    homePromptPosition: config.home?.prompt_position,
    homeSessionTitle: config.home?.session_title,
    optionsSummary: config.prompt?.options_summary,
  }
  return {
    width: options.width,
    height: options.height,
    config: settings,
    entry: { branch: "main", at: 0 },
    tips: config.home?.tips,
    shortcuts: { agents: "tab", commands: "ctrl+p" },
    optionsKey: "ctrl+o",
    cwd: directory,
    home: "/nonexistent",
    version: "local",
    editor: InstantEditor.create({ text: "x\n".repeat(options.lines ?? 0) }),
    placeholder: "",
    scroll: 0,
    queued: false,
    spinner: 0,
  }
}

const instant = (options: Options) => InstantFrame.layout(instantInput(options))

describe("home screen layout", () => {
  test("a prompt taller than the screen stays above the footer, one row below the logo's gap", async () => {
    const screen = await home({ width: 100, height: 30, lines: 40, config: { prompt: { max_height: 999 } } })
    expect(screen.logo).toBe(1)
    expect(screen.status).toBe(screen.footer - 2)
    expect(screen.textRows).toBe(16)
  }, 30_000)

  test("a prompt a plugin draws gets the same rows as the screen's own", async () => {
    for (const height of [16, 24, 50])
      for (const max_height of [999, "50%", undefined])
        for (const screen of ["home", "session"] as const) {
          const options = { width: 100, height, lines: 80, config: { prompt: { max_height } } }
          const own = await home(options, screen)
          const plugin = await home({ ...options, plugins: [ownPrompt] }, screen)
          expect([screen, height, max_height, plugin.prompt, plugin.textRows]).toEqual([screen, height, max_height, own.prompt, own.textRows])
        }
  }, 120_000)

  test("a small terminal keeps the prompt on screen at its default height", async () => {
    const screen = await home({ width: 60, height: 16, lines: 20 })
    expect(screen.status).toBeGreaterThan(0)
    expect(screen.status).toBeLessThan(screen.footer)
    expect(screen.logo).toBeGreaterThanOrEqual(1)
  }, 30_000)

  test("on a terminal too short for the logo and a row to type in, the logo gives way", async () => {
    const screen = await home({ width: 60, height: 12, lines: 3, config: { home: { tips: false } } })
    expect(screen.logo).toBeUndefined()
    // 9 rows above the footer less the padding and 5 rows around the text.
    expect(screen.textRows).toBe(3)
    expect(screen.status).toBe(screen.footer - 2)
  }, 30_000)

  test("top and bottom positions pin the logo and prompt, and the prompt grows away from the edge", async () => {
    const top = await home({ width: 100, height: 30, config: { home: { prompt_position: "top", tips: false } } })
    expect(top.logo).toBe(1)
    expect(top.prompt).toBe(1 + 4 + 1 + 1)
    const topTall = await home({
      width: 100,
      height: 30,
      lines: 5,
      config: { home: { prompt_position: "top", tips: false } },
    })
    expect(topTall.prompt).toBe(top.prompt)
    expect(topTall.status).toBe(top.status + 5)

    const bottom = await home({ width: 100, height: 30, config: { home: { prompt_position: "bottom", tips: false } } })
    expect(bottom.status).toBe(bottom.footer - 2)
    expect(bottom.prompt - bottom.logo!).toBe(4 + 1 + 1)
    const bottomTall = await home({
      width: 100,
      height: 30,
      lines: 5,
      config: { home: { prompt_position: "bottom", tips: false } },
    })
    expect(bottomTall.status).toBe(bottom.status)
    expect(bottomTall.prompt).toBe(bottom.prompt - 5)
    expect(bottomTall.prompt - bottomTall.logo!).toBe(4 + 1 + 1)
  }, 60_000)

  test("the logo and the tip can be hidden, and home.tips wins over the remembered tips toggle", async () => {
    const shown = await home({ width: 100, height: 30 })
    expect(shown.logo).toBeDefined()
    expect(shown.tip).toBeGreaterThan(shown.status)
    const hidden = await home({ width: 100, height: 30, config: { home: { logo: false, tips: false } } })
    expect(hidden.logo).toBeUndefined()
    expect(hidden.tip).toBe(-1)
    const toggled = await home({
      width: 100,
      height: 30,
      config: { home: { tips: false } },
      kv: { tips_hidden: false },
    })
    expect(toggled.tip).toBe(-1)
    const remembered = await home({ width: 100, height: 30, kv: { tips_hidden: true } })
    expect(remembered.tip).toBe(-1)
  }, 60_000)

  test("at the bottom the prompt sits on the footer, the tip above the logo", async () => {
    const config: Info = { home: { prompt_position: "bottom" }, prompt: { min_height: 8, max_height: 999 } }
    const screen = await home({ width: 160, height: 45, config })
    expect(screen.status).toBe(screen.footer - 2)
    expect(screen.textRows).toBe(8)
    expect(screen.tip).toBeGreaterThan(-1)
    expect(screen.tip).toBeLessThan(screen.logo!)
    const tall = await home({ width: 160, height: 45, lines: 60, config })
    expect(tall.status).toBe(tall.footer - 2)
    expect(tall.logo).toBe(1)
  }, 60_000)

  test("the reported config: bottom, no logo or tip, min_height 8, max_height 999", async () => {
    const config: Info = {
      home: { prompt_position: "bottom", logo: false, tips: false },
      prompt: { min_height: 8, max_height: 999, max_width: 999 },
    }
    for (const [width, height] of [
      [160, 45],
      [220, 60],
    ]) {
      const screen = await home({ width, height, config, kv: { tips_hidden: false } })
      expect(screen.status).toBe(screen.footer - 2)
      expect(screen.textRows).toBe(8)
      expect(screen.tip).toBe(-1)
    }
  }, 60_000)

  test("home.prompt_min_height and home.prompt_max_height size the home prompt alone", async () => {
    const config: Info = {
      home: { prompt_position: "bottom", tips: false, logo: false, prompt_min_height: "35%", prompt_max_height: "80%" },
      prompt: { max_height: 999 },
    }
    // 42 rows above the footer, less the padding and 5 rows around the text, leave 36.
    const start = await home({ width: 160, height: 45, config })
    expect(start.textRows).toBe(12)
    expect(start.status).toBe(start.footer - 2)
    const tall = await home({ width: 160, height: 45, lines: 60, config })
    expect(tall.textRows).toBe(28)
    const session = await home({ width: 160, height: 45, config }, "session")
    expect(session.textRows).toBe(1)
  }, 60_000)

  test("min_height starts the prompt taller, and percentages size it from the room it has", async () => {
    const start = await home({ width: 100, height: 30, config: { prompt: { min_height: 5 } } })
    expect(start.textRows).toBe(5)
    // 27 rows above the footer: the logo and the row above it, the padding and 5 rows around the text leave 16.
    const percent = await home({
      width: 100,
      height: 30,
      lines: 40,
      config: { prompt: { min_height: "25%", max_height: "50%", max_width: "50%" } },
    })
    expect(percent.textRows).toBe(8)
    expect(percent.width).toBe(48)
    const empty = await home({ width: 100, height: 30, config: { prompt: { min_height: "25%" } } })
    expect(empty.textRows).toBe(4)
  }, 60_000)

  test("Advanced shares the agent/model line, at its right end, and takes no row of its own", async () => {
    const tall = (summary: "always" | "changed") =>
      home({ width: 100, height: 30, lines: 40, config: { prompt: { max_height: 999, options_summary: summary } } })
    const shown = await tall("always")
    const plain = await tall("changed")
    expect(shown.line).toMatch(/^.*Build · Model Test {2,}≡ Advanced ctrl\+o$/)
    // The prompt is 75 wide: the bar, then 2 cells of padding on each side of the line.
    expect(Bun.stringWidth(shown.line!)).toBe(75 - 1 - 2 * 2)
    expect(plain.line).not.toContain("≡")
    expect(shown.textRows).toBe(plain.textRows)
  }, 30_000)

  test("in a narrow terminal Advanced gives way to the model, as on the instant screen", async () => {
    const seen: string[] = []
    for (const width of [100, 48, 44, 40, 34, 31, 30, 28, 26, 24]) {
      const options: Options = { width, height: 24, config: { prompt: { options_summary: "always" }, home: { tips: false } } }
      const screen = await home(options)
      const input = instantInput(options)
      const grid = InstantFrame.render({
        ...input,
        entry: {
          ...input.entry!,
          agent: { name: "build", label: "Build", color: "#ffffff" },
          model: { providerID: "test", modelID: "model", label: "Model", provider: "Test" },
        },
      }).grid
      const painted = measure(grid.map((row) => row.map((cell) => cell.ch).join("")).join("\n"))
      expect({ width, line: screen.line }).toEqual({ width, line: painted.line })
      // Narrower still, the line is cut at its end rather than squeezed into its parts.
      const room = width - 2 * 2 - 1 - 2 * 2
      if (room < 18) expect(screen.line).toBe("Build · Model Test".slice(0, room).trim())
      else seen.push(screen.line!.split("Build · Model Test")[1].trim())
    }
    expect(new Set(seen)).toEqual(new Set(["≡ Advanced ctrl+o", "≡ ctrl+o", "≡", ""]))
  }, 60_000)

  const cases: Options[] = [
    { width: 100, height: 30, config: { home: { tips: false } } },
    { width: 100, height: 30, lines: 40, config: { prompt: { max_height: 999 }, home: { tips: false } } },
    { width: 60, height: 16, lines: 20, config: { home: { tips: false } } },
    { width: 100, height: 30, lines: 40, config: { prompt: { options_summary: "always" }, home: { tips: false } } },
    {
      width: 120,
      height: 50,
      lines: 12,
      config: { prompt: { min_height: "20%", max_height: "60%" }, home: { tips: false } },
    },
    { width: 100, height: 30, lines: 3, config: { home: { prompt_position: "top", tips: false } } },
    { width: 100, height: 30, lines: 30, config: { home: { prompt_position: "bottom", tips: false } } },
    { width: 80, height: 20, lines: 4, config: { home: { prompt_position: "bottom", logo: false, tips: false } } },
    { width: 80, height: 12, lines: 10, config: { prompt: { max_height: "100%" }, home: { tips: false } } },
    { width: 60, height: 12, lines: 3, config: { home: { tips: false } } },
    { width: 60, height: 13, lines: 3, config: { home: { prompt_position: "top", tips: false } } },
    { width: 160, height: 45, lines: 2, config: { home: { prompt_position: "bottom" }, prompt: { min_height: 8 } } },
    {
      width: 160,
      height: 45,
      lines: 2,
      config: { home: { prompt_position: "bottom", tips: false, prompt_min_height: "35%" }, prompt: { min_height: 8 } },
    },
  ]
  for (const options of cases)
    test(`the instant screen paints the same layout: ${JSON.stringify(options)}`, async () => {
      const screen = await home(options)
      const frame = instant(options)
      expect({ logo: screen.logo, prompt: screen.prompt, textRows: screen.textRows }).toEqual({
        logo: frame.logo?.y,
        prompt: frame.prompt.y,
        textRows: frame.prompt.textRows,
      })
    }, 30_000)

  const titleModel: FetchHandler = (url) =>
    url.pathname === "/session-title/model" ? json({ model: { providerID: "test", modelID: "model" } }) : undefined
  const titled = (options: Options): Options => ({
    ...options,
    fetch: titleModel,
    config: { ...options.config, home: { ...options.config?.home, tips: false, session_title: true } },
  })
  // The last is the setup it was asked for on: at the bottom, no logo, heights as percentages.
  for (const options of [
    ...cases,
    { width: 34, height: 24, lines: 1 },
    { width: 44, height: 24, lines: 1 },
    { width: 80, height: 24 },
    { width: 80, height: 24, lines: 7 },
    { width: 80, height: 14 },
    { width: 80, height: 13, lines: 3 },
    {
      width: 160,
      height: 45,
      lines: 30,
      config: {
        home: { prompt_position: "bottom", logo: false, prompt_min_height: "35%" },
        prompt: { max_height: "50%", max_width: 999 },
      },
    },
  ] satisfies Options[])
    test(`with the session title field, too: ${JSON.stringify(options)}`, async () => {
      const wanted = titled(options)
      const screen = await home(wanted)
      const input = instantInput(wanted)
      const frame = InstantFrame.render({ ...input, entry: { ...input.entry!, titleModel: "Model" } })
      const painted = measure(frame.grid.map((row) => row.map((cell) => cell.ch).join("")).join("\n"))
      expect({ logo: screen.logo, prompt: screen.prompt, textRows: screen.textRows, title: screen.title }).toEqual({
        logo: painted.logo,
        prompt: painted.prompt,
        textRows: painted.textRows,
        title: painted.title,
      })
      // The prompt has the rows it has without the field, and stays above the footer.
      expect(screen.textRows).toBeGreaterThanOrEqual((await home({ ...options, config: { ...options.config, home: { ...options.config?.home, tips: false } } })).textRows)
      if (screen.title) expect(screen.prompt - screen.title.y).toBe(2)
    }, 30_000)

  test("on a small terminal the logo gives way first, then the field, and never a row of the prompt", async () => {
    const seen = await Promise.resolve([24, 16, 14, 12, 11]).then(async (heights) => {
      const rows = []
      for (const height of heights) {
        const screen = await home(titled({ width: 80, height }))
        rows.push({ height, logo: screen.logo !== undefined, title: screen.title !== undefined, textRows: screen.textRows })
      }
      return rows
    })
    expect(seen).toEqual([
      { height: 24, logo: true, title: true, textRows: 1 },
      { height: 16, logo: false, title: true, textRows: 1 },
      { height: 14, logo: false, title: true, textRows: 1 },
      { height: 12, logo: false, title: true, textRows: 1 },
      { height: 11, logo: false, title: false, textRows: 1 },
    ])
  }, 60_000)

  test("a title typed before the field had to hide is still there when it fits again", async () => {
    await withPrompt(
      async (rig) => {
        await rig.press("\x12")
        await rig.press("My title")
        await rig.press("\r")
        await rig.press("x\n".repeat(20))
        expect(measure(await rig.settle()).title).toBeUndefined()
        expect(rig.api.prompt.read().title).toBe("My title")
        await rig.press("\x03")
        expect(measure(await rig.settle()).title?.line).toContain("My title")
        // A prompt closed with a title hands it to the next one mounted, which is the next test's.
        await rig.press("\x12")
        await rig.press("\x03")
      },
      { home: true, width: 80, height: 16, config: { home: { session_title: true, tips: false, logo: false }, prompt: { max_height: 999 } }, fetch: titleModel },
    )
  }, 30_000)
})

describe("session prompt layout", () => {
  test("a prompt taller than the screen stays on it and leaves the transcript its rows", async () => {
    for (const max_height of [999, "100%", undefined])
      for (const height of [40, 24, 14]) {
        const screen = await home({ width: 100, height, lines: 60, config: { prompt: { max_height } } }, "session")
        const last = screen.rows.findLastIndex((row) => row.includes("interrupt"))
        expect(last).toBe(height - 2)
        // The gap above the prompt, then at least four rows of transcript.
        expect(screen.prompt).toBeGreaterThanOrEqual(1 + TuiLayout.Session.transcriptMinRows)
      }
  }, 60_000)

  test("the instant session screen sizes the prompt the same way", async () => {
    for (const options of [
      { width: 100, height: 24, lines: 40, config: { prompt: { max_height: 999 } } },
      { width: 100, height: 14, lines: 40, config: {} },
      { width: 100, height: 24, lines: 2, config: { prompt: { min_height: "30%", max_height: "50%" } } },
    ] satisfies Options[]) {
      const screen = await home(options, "session")
      const frame = InstantFrame.sessionLayout({
        ...instantInput(options),
        session: { id: "ses_prompt_app", sidebar: "auto", idLine: false },
      })
      expect({ prompt: screen.prompt, textRows: screen.textRows }).toEqual({
        prompt: frame.prompt.y,
        textRows: frame.prompt.textRows,
      })
    }
  }, 60_000)

  test("Advanced shares the session's line with its archived label", async () => {
    let line = ""
    await withPrompt(
      async (rig) => {
        line = measure(await rig.settle()).line!
      },
      {
        width: 100,
        height: 24,
        config: { prompt: { options_summary: "always" } },
        session: { time: { created: 1, updated: 1, archived: 2 } },
      },
    )
    expect(line).toMatch(/Build · Model Test {2,}archived {2}≡ Advanced ctrl\+o$/)
  }, 30_000)

  test("a plugin's content on the right of the line stays, beside Advanced", async () => {
    const plugin: BuiltinTuiPlugin = {
      id: "test:right",
      tui: async (api) => {
        api.slots.register({ slots: { session_prompt_right: () => <text>plugin</text> } })
      },
    }
    let line = ""
    await withPrompt(
      async (rig) => {
        line = measure(await rig.settle()).line!
      },
      { width: 100, height: 24, plugins: [plugin], config: { prompt: { options_summary: "always" } } },
    )
    expect(line).toMatch(/Build · Model Test {2,}plugin {2}≡ Advanced ctrl\+o$/)
  }, 30_000)

  test("a click on Advanced opens the options, and one on the empty part of the line does not", async () => {
    await withPrompt(
      async (rig) => {
        const rows = (await rig.settle()).split("\n")
        const y = rows.findIndex((row) => row.includes("≡ Advanced"))
        const x = rows[y].indexOf("≡ Advanced")
        await rig.click(x - 4, y)
        expect(await rig.settle()).not.toContain("This prompt")
        await rig.click(x + 3, y)
        expect(await rig.settle()).toContain("This prompt")
      },
      { width: 100, height: 30, config: { prompt: { options_summary: "always" } } },
    )
  }, 30_000)

  test("min_height and a percentage max_height size the session prompt", async () => {
    const start = await home({ width: 100, height: 24, config: { prompt: { min_height: 4 } } }, "session")
    expect(start.textRows).toBe(4)
    // 24 rows less the bottom padding, the gap and 5 rows around the text leave 17; half is 8.
    const half = await home({ width: 100, height: 24, lines: 30, config: { prompt: { max_height: "50%" } } }, "session")
    expect(half.textRows).toBe(8)
  }, 30_000)
})
