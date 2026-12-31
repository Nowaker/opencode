import { describe, expect, spyOn, test } from "bun:test"
import { InstantEditor } from "../../src/instant/editor"
import { InstantSession } from "../../src/instant/session"
import { TuiLayout } from "../../src/layout"

const create = (state?: InstantSession.State) =>
  InstantSession.create(
    {
      screen: true,
      config: { instantPrompt: true, earlyInput: true, keybinds: {}, mouse: true },
      entry: {
        agent: { name: "build", label: "Build", color: "#5c9cf5" },
        model: { providerID: "p", modelID: "m", label: "M", provider: "P" },
        at: 0,
      },
      cwd: "/work",
      home: "/home/user",
      version: "1.0.0",
      placeholder: 0,
    },
    state,
  )
const bytes = (text: string) => new TextEncoder().encode(text)
const bound = (keybinds: Record<string, unknown>, init = create().init) => {
  return InstantSession.create({ ...init, config: { ...init.config, keybinds } })
}
const shown = (session: InstantSession.Session) =>
  session.compute(120, 40).grid.map((row) => row.map((cell) => cell.ch).join("")).join("\n")
const createSession = () =>
  InstantSession.create({
    screen: true,
    config: { instantPrompt: true, earlyInput: true, keybinds: {}, mouse: true },
    session: { id: "ses_a", entry: { title: "Fix the build", at: 0 }, sidebar: "auto", idLine: true },
    cwd: "/work",
    home: "/home/user",
    version: "1.0.0",
    placeholder: 0,
  })
const widths = [1, 2, 3, 5, 8, 13, 20, 30, 40, 47, 50, 51, 55, 60, 75, 80, 100, 119, 120, 121, 125, 160]
const heights = [1, 2, 3, 5, 8, 10, 15, 20, 24, 30, 40, 45]

describe("instant session", () => {
  test.each([
    ["home", () => create()],
    ["session", createSession],
  ] as const)("the %s frame replaces and clears startup progress without moving the prompt", (_, make) => {
    const session = make()
    const render = () => session.compute(120, 40)
    const screen = () =>
      render()
        .grid.map((row) => row.map((cell) => cell.ch).join(""))
        .join("\n")
    session.input(bytes("draft"))
    const before = screen()
    const cursor = render().cursor

    session.setStartupProgress("Checking a fixture")
    expect(screen()).toContain("Checking a fixture")
    expect(render().cursor).toEqual(cursor)

    session.setStartupProgress("Reading another fixture")
    expect(screen()).toContain("Reading another fixture")
    expect(screen()).not.toContain("Checking a fixture")

    session.setStartupProgress(undefined)
    expect(screen()).toBe(before)
  })

  test.each([80, 120, 160])("home startup progress at %i columns leaves the footer directory and version whole", (columns) => {
    const session = InstantSession.create({
      ...create().init,
      cwd: "/work/a-long-project-directory-name/nested/deeper",
      home: "/home/user",
    })
    session.setStartupProgress("Initialize plugins (12.3s) · Configure plugin 1 (12.2s) · Load terminal data (4.1s) · +2 more")
    const footer = session
      .compute(columns, 30)
      .grid.map((row) => row.map((cell) => cell.ch).join(""))
      .find((row) => row.includes("/work/a-long"))
    expect(footer).toContain("/work/a-long-project-directory-name/nested/deeper ")
    expect(footer?.trimEnd().endsWith(" 1.0.0")).toBe(true)
    expect(footer).toContain("Loading…")
  })

  test("every terminal size paints and animates, home and session, idle and queued", () => {
    for (const make of [() => create(), createSession]) {
      for (const queued of [false, true]) {
        const session = make()
        if (queued) session.input(bytes("fix it\r"))
        for (const width of widths) {
          for (const height of heights) {
            session.compute(width, height)
            // The second frame of a size only moves the spinners.
            expect(() => session.compute(width, height)).not.toThrow()
            session.tick()
          }
        }
      }
    }
  })

  test("a click in the same read as the typing lands on the typed text", () => {
    const session = create()
    const frame = session.compute(120, 40)
    const x = frame.text.x + 1 + 1
    const y = frame.text.y + 1
    session.input(bytes(`hello world\x1b[D\x1b[D\x1b[DX\x1b[<0;${x};${y}M\x1b[<0;${x};${y}mY`))
    expect(session.editor.text).toBe("hYello woXrld")
  })

  test("a line feed in the first read is an Enter typed before raw mode and is dropped", () => {
    const session = create()
    session.input(bytes("abc\ndef"), true)
    expect(session.editor.text).toBe("abcdef")
    expect(session.queued).toBeUndefined()
  })

  test("Enter queues the submit with the selection the screen shows", () => {
    const session = create()
    session.input(bytes("fix it\r"))
    expect(session.queued).toEqual({ selection: { agent: "build", providerID: "p", modelID: "m", variant: undefined } })
    session.input(bytes("\x1b"))
    session.flushEscape()
    expect(session.queued).toBeUndefined()
  })

  test("an edit and its undo in one read cancel Enter until it is pressed again", () => {
    const session = create()
    session.input(bytes("fix it\r"))
    session.input(bytes("X\x1a"))
    expect(session.editor.text).toBe("fix it")
    expect(session.queued).toBeUndefined()
    session.input(bytes("\r\x1b[D"))
    expect(session.queued).toEqual({ selection: { agent: "build", providerID: "p", modelID: "m", variant: undefined } })
  })

  test("ctrl+c quits only while the prompt is empty", () => {
    const session = create()
    session.input(bytes("x"))
    expect(session.input(bytes("\x03"))).toBeUndefined()
    expect(session.editor.text).toBe("")
    expect(session.input(bytes("\x03"))).toBe("quit")
  })

  test("agent_display.prompt draws the agent's square, full, short or no name, and keeps a click target", () => {
    const paint = (agentPrompt: InstantSession.Init["config"]["agentPrompt"]) => {
      const frame = InstantSession.create({
        screen: true,
        config: { instantPrompt: true, earlyInput: true, keybinds: {}, mouse: true, agentPrompt },
        entry: {
          agent: { name: "Sisyphus - ultraworker", label: "Sisyphus - Ultraworker", short: "Sisyphus", color: "#5c9cf5" },
          model: { providerID: "p", modelID: "m", label: "M", provider: "P" },
          at: 0,
        },
        cwd: "/work",
        home: "/home/user",
        version: "1.0.0",
        placeholder: 0,
      }).compute(120, 40)
      const model = frame.targets.find((target) => target.command === "model.list")!
      const agent = frame.targets.find((target) => target.command === "agent.list")
      const row = frame.grid[model.y].map((cell) => cell.ch).join("")
      return { meta: row.slice(frame.text.x, model.x + model.width).trim(), agent }
    }
    expect(paint(undefined).meta).toBe("Sisyphus - Ultraworker · M P")
    expect(paint({ name: "full", square: false }).meta).toBe("Sisyphus - Ultraworker · M P")
    expect(paint({ name: "shortened", square: true }).meta).toBe("■ Sisyphus · M P")
    expect(paint({ name: "shortened", square: true }).agent?.width).toBe("■ Sisyphus".length)
    expect(paint({ name: "none", square: true }).meta).toBe("■ · M P")
    expect(paint({ name: "none", square: false }).meta).toBe("M P")
    expect(paint({ name: "none", square: false }).agent).toBeUndefined()
  })

  test("a click on the agent, model, hints or session title queues the command the TUI runs for it", () => {
    const click = (x: number, y: number) => `\x1b[<0;${x + 1};${y + 1}M\x1b[<0;${x + 1};${y + 1}m`
    const home = create()
    const frame = home.compute(120, 40)
    expect(frame.targets.map((target) => target.command)).toEqual([
      "agent.list",
      "model.list",
      "agent.cycle",
      "command.palette.show",
    ])
    for (const target of frame.targets) {
      home.input(bytes(click(target.x + target.width - 1, target.y)))
      expect(home.action).toBe(target.command)
    }
    const model = frame.targets.find((target) => target.command === "model.list")!
    home.input(bytes(click(model.x, model.y)))
    const pressed = home.compute(120, 40).grid[model.y].slice(model.x, model.x + model.width)
    expect(pressed.every((cell) => cell.inverse)).toBe(true)
    expect(create(home.state()).action).toBe("model.list")
    home.input(bytes("\x1b"))
    home.flushEscape()
    expect(home.action).toBeUndefined()

    const session = createSession()
    const title = session.compute(160, 40).targets.find((target) => target.command === "session.rename")!
    session.input(bytes(click(title.x, title.y)))
    expect(session.action).toBe("session.rename")
  })

  test("prompt.options_summary always paints Advanced at the end of the agent/model line, and a click on it opens the options", () => {
    const init = create().init
    const always = InstantSession.create({ ...init, config: { ...init.config, optionsSummary: "always" } })
    const frame = always.compute(120, 40)
    const target = frame.targets.find((item) => item.command === "prompt.options")!
    const row = frame.grid[target.y].map((cell) => cell.ch).join("")
    expect(row).toMatch(/ P {2,}≡ Advanced ctrl\+o +$/)
    expect(target.y).toBe(frame.targets.find((item) => item.command === "model.list")!.y)
    always.input(bytes(`\x1b[<0;${target.x + 1};${target.y + 1}M\x1b[<0;${target.x + 1};${target.y + 1}m`))
    expect(always.action).toBe("prompt.options")
  })

  test("a variant nobody picked is painted dimmed, opens the picker, and stays out of the queued selection", () => {
    const init = create().init
    const entry = { ...init.entry!, variant: undefined, defaultVariant: "high" }
    const session = InstantSession.create({ ...init, entry })
    const frame = session.compute(120, 40)
    const target = frame.targets.find((item) => item.command === "variant.list")!
    const cells = frame.grid[target.y].slice(target.x, target.x + target.width)
    const provider = frame.targets.find((item) => item.command === "model.list")!
    expect(cells.map((cell) => cell.ch).join("")).toBe("high")
    expect(cells.every((cell) => !cell.bold)).toBe(true)
    expect(cells[0].fg).toEqual(frame.grid[provider.y][provider.x + provider.width - 1].fg)
    session.input(bytes("hello\r"))
    expect(session.queued).toMatchObject({ selection: { variant: undefined } })
  })

  test("a name of several code points is painted in the cells a terminal gives it", () => {
    const init = create().init
    const entry = { ...init.entry!, model: { providerID: "p", modelID: "m", label: "👩‍💻 M", provider: "P" } }
    const frame = InstantSession.create({ ...init, entry }).compute(120, 40)
    const model = frame.targets.find((item) => item.command === "model.list")!
    expect(frame.grid[model.y].slice(model.x, model.x + model.width).map((cell) => cell.ch)).toEqual(["👩‍💻", "", " ", "M", " ", "P"])
  })

  test("an unbound prompt_options key leaves Advanced without a key hint", () => {
    const init = create().init
    const unbound = InstantSession.create({
      ...init,
      config: { ...init.config, optionsSummary: "always", keybinds: { prompt_options: "none" } },
    })
    const frame = unbound.compute(120, 40)
    const target = frame.targets.find((item) => item.command === "prompt.options")!
    const row = frame.grid[target.y].map((cell) => cell.ch).join("")
    expect(row).toMatch(/≡ Advanced +$/)
  })

  test.each([{}, { prompt_options: ["<leader>o", "o", "ctrl+k"] }, { prompt_options: "none" }])("uses only supported configured Advanced chords ($prompt_options)", (keybinds) => {
    const init = create().init
    const session = InstantSession.create({ ...init, config: { ...init.config, keybinds } })
    session.input(bytes("hello"))
    expect(session.action).toBeUndefined()
    session.input(bytes("\x0f"))
    const defaultKey = !keybinds.prompt_options
    expect(session.action).toBe(defaultKey ? "prompt.options" : undefined)
    session.input(bytes("\x0b"))
    expect(session.action).toBe(defaultKey || Array.isArray(keybinds.prompt_options) ? "prompt.options" : undefined)
    expect(session.editor.text).toBe("hello")
    expect(session.queued).toBeUndefined()
  })

  test.each([
    { keys: "\x18m", keybinds: {}, action: "model.list", text: "hello" },
    { keys: "\x1b[120;5um", keybinds: {}, action: "model.list", text: "hello" },
    { keys: "\x18m typed on", keybinds: {}, action: "model.list", text: "hello typed on" },
    { keys: "\x18z", keybinds: {}, action: undefined, text: "helloz" },
    { keys: "\x18\x18m", keybinds: {}, action: undefined, text: "hellom" },
    { keys: "\x18\x7fm", keybinds: {}, action: undefined, text: "hellom" },
    { keys: "\x18\x1b[27um", keybinds: {}, action: undefined, text: "hellom" },
    { keys: "\x18\x1b[200~m\x1b[201~", keybinds: {}, action: undefined, text: "hellom" },
    { keys: "\x18m", keybinds: { leader: "ctrl+g" }, action: undefined, text: "hellom" },
    { keys: "\x07m", keybinds: { leader: "ctrl+g" }, action: "model.list", text: "hello" },
    { keys: "\x07m", keybinds: { leader: ["ctrl+x", "ctrl+g"] }, action: undefined, text: "hellom" },
    { keys: ",m", keybinds: { leader: "," }, action: "model.list", text: "hello" },
    { keys: " a,mb,z,,c", keybinds: { leader: "," }, action: "model.list", text: "hello abz,c" },
    { keys: "\x18k", keybinds: { model_list: ["f2", { key: "<leader>k" }] }, action: "model.list", text: "hello" },
    { keys: "\x18m", keybinds: { model_list: "none" }, action: undefined, text: "hellom" },
  ])("a key after the leader is what it is in the loaded prompt: $keys with $keybinds", ({ keys, keybinds, action, text }) => {
    const session = bound(keybinds)
    session.input(bytes("hello"))
    session.input(bytes(keys))
    expect([session.action, session.editor.text]).toEqual([action, text])
  })

  test.each(["n", "c", "u", "r", "v", "e", "y", "1", "\x1b[B", "x", "q"])("a command that acts is not kept for later, and the line says so for a moment: %j", (key) => {
    const clock = spyOn(Date, "now").mockReturnValue(1_000)
    try {
      const session = createSession()
      session.input(bytes("hello\r\x18" + key))
      expect([session.action, session.editor.text, !!session.queued]).toEqual([undefined, "hello", true])
      expect(shown(session)).toContain(TuiLayout.StartupNotice.notRun)
      clock.mockReturnValue(4_000)
      expect(session.tick()).toContain(TuiLayout.StartupNotice.queued)
      expect(shown(session)).not.toContain(TuiLayout.StartupNotice.notRun)
    } finally {
      clock.mockRestore()
    }
  })

  test("every other command of a leader key waits, and what a person binds there does not if it acts", () => {
    const defaults = InstantEditor.leaderBindings().map((binding) => binding.command)
    const waits = (key: string, keybinds = {}) => {
      const session = bound(keybinds, createSession().init)
      session.input(bytes("hello\x18" + key))
      return session.action
    }
    expect([..."abfgjlmpst"].map((key) => waits(key))).toEqual(["agent.list", "session.sidebar.toggle", "session.transcript_filter",
      "session.timeline", "background.activity", "session.list", "model.list", "session.toggle.provenance", "opencode.status", "theme.switch"])
    // On the home screen, one that only a session has would never open.
    const home = create()
    expect([..."abfgjlmpst"].filter((key) => {
      home.input(bytes("\x1b[27u\x18" + key))
      if (!home.action) expect(shown(home)).toContain(TuiLayout.StartupNotice.notRun)
      return home.action
    }).join("")).toBe("almst")
    expect(defaults).toContain("session.compact")
    for (const name of ["session_share", "session_interrupt", "session_pause", "input_clear", "prompt_stash", "prompt_submit", "terminal_suspend"])
      expect(waits("z", { [name]: "<leader>z" })).toBeUndefined()
  })

  test("the leader with q leaves an empty prompt at once and never one with text", () => {
    const empty = create()
    expect(empty.input(bytes("\x18q"))).toBe("quit")
    for (const session of [create(), createSession()]) {
      expect(session.input(bytes("x\r\x18q"))).toBeUndefined()
      expect([session.action, session.editor.text, !!session.queued]).toEqual([undefined, "x", true])
    }
  })

  test("an Enter before a command stays, and one after it has to be pressed again", () => {
    const first = create()
    first.input(bytes("send it\r\x18m"))
    expect([!!first.queued, first.action, first.notice]).toEqual([true, "model.list", undefined])
    const model = (session: ReturnType<typeof create>) => {
      const at = session.compute(120, 40).targets.find((target) => target.command === "model.list")!
      return `\x1b[<0;${at.x + 1};${at.y + 1}M\x1b[<0;${at.x + 1};${at.y + 1}m`
    }
    for (const pick of [() => "\x18m", model]) {
      const session = create()
      session.input(bytes("send it"))
      session.input(bytes(pick(session)))
      session.input(bytes("\r"))
      expect([!!session.queued, session.action, session.notice]).toEqual([false, "model.list", "commandFirst"])
      expect(shown(session)).toContain(TuiLayout.StartupNotice.commandFirst)
    }
  })

  test("a command with nothing on the screen to highlight says that it waits", () => {
    const session = create()
    session.input(bytes("\x18l"))
    expect(shown(session)).toContain(TuiLayout.StartupNotice.waiting)
    session.input(bytes("\x18m"))
    expect(shown(session)).not.toContain(TuiLayout.StartupNotice.waiting)
    session.input(bytes("\x18l\x1b[27u"))
    expect(shown(session)).not.toContain(TuiLayout.StartupNotice.waiting)
  })

  test("a key read long after the leader is typed, and one read by the next screen in time is not", () => {
    const clock = spyOn(Date, "now").mockReturnValue(1_000)
    try {
      const session = create()
      session.input(bytes("\x18"))
      expect(session.pendingLeader).toMatchObject({ name: "x", ctrl: true })
      const next = create(session.state())
      clock.mockReturnValue(2_999)
      next.input(bytes("m"))
      expect([next.action, next.editor.text]).toEqual(["model.list", ""])
      clock.mockReturnValue(3_000)
      expect(session.pendingLeader).toBeUndefined()
      session.input(bytes("m"))
      expect([session.action, session.editor.text]).toEqual([undefined, "m"])
    } finally {
      clock.mockRestore()
    }
  })

  test("a leader key two commands share runs the one of the screen shown", () => {
    const run = (session: ReturnType<typeof create>) => {
      session.input(bytes("\x18h"))
      return session.action
    }
    expect([run(create()), run(createSession())]).toEqual(["tips.toggle", "session.toggle.conceal"])
  })

  test("a press dragged off its cell queues nothing", () => {
    const session = create()
    const model = session.compute(120, 40).targets.find((target) => target.command === "model.list")!
    session.input(bytes(`\x1b[<0;${model.x + 1};${model.y + 1}M\x1b[<0;${model.x + 2};${model.y + 1}m`))
    expect(session.action).toBeUndefined()
  })

  test("a drag anywhere outside the prompt marks the cells and copies their text on release", () => {
    const copied: string[] = []
    const home = InstantSession.create(create().init, undefined, { copy: (text) => copied.push(text) })
    const grid = home.compute(120, 40).grid
    const y = grid.findIndex((row) => row.map((cell) => cell.ch).join("").includes("1.0.0"))
    const x = grid[y].map((cell) => cell.ch).join("").indexOf("1.0.0")
    home.input(bytes(`\x1b[<0;${x + 1};${y + 1}M\x1b[<32;${x + 5};${y + 1}M`))
    const marked = home.compute(120, 40).grid[y]
    expect(marked.slice(x, x + 5).every((cell) => cell.inverse)).toBe(true)
    expect(marked[x + 5].inverse).toBeFalsy()
    expect(copied).toEqual([])
    home.input(bytes(`\x1b[<0;${x + 5};${y + 1}m`))
    expect(copied).toEqual(["1.0.0"])
    expect(home.action).toBeUndefined()
    // The mark stays shown until the next key.
    expect(home.compute(120, 40).grid[y][x].inverse).toBe(true)
    home.input(bytes("a"))
    expect(home.compute(120, 40).grid[y][x].inverse).toBeFalsy()
  })

  test("a drag across rows of the session screen copies them in reading order, a backward drag too", () => {
    const copied: string[] = []
    const session = InstantSession.create(createSession().init, undefined, { copy: (text) => copied.push(text) })
    const grid = session.compute(160, 40).grid
    const line = (y: number) => grid[y].map((cell) => cell.ch).join("")
    const titleY = grid.findIndex((_, y) => line(y).includes("Fix the build"))
    const titleX = line(titleY).indexOf("Fix the build")
    const idX = line(titleY + 1).indexOf("ses_a")
    const drag = (from: [number, number], to: [number, number]) =>
      session.input(
        bytes(`\x1b[<0;${from[0] + 1};${from[1] + 1}M\x1b[<32;${to[0] + 1};${to[1] + 1}M\x1b[<0;${to[0] + 1};${to[1] + 1}m`),
      )
    drag([titleX, titleY], [idX + 4, titleY + 1])
    drag([idX + 4, titleY + 1], [titleX, titleY])
    expect(copied).toHaveLength(2)
    expect(copied[0]).toBe(copied[1])
    expect(copied[0].split("\n").map((row) => row.trim())).toEqual(["Fix the build", "ses_a"])
  })

  test("a drag inside the prompt selects its text and copies it; a click copies nothing", () => {
    const copied: string[] = []
    const home = InstantSession.create(create().init, undefined, { copy: (text) => copied.push(text) })
    home.input(bytes("hello world"))
    const text = home.compute(120, 40).text
    const row = text.y + 1
    home.input(bytes(`\x1b[<0;${text.x + 1};${row}M\x1b[<0;${text.x + 1};${row}m`))
    expect(copied).toEqual([])
    home.input(bytes(`\x1b[<0;${text.x + 1};${row}M\x1b[<32;${text.x + 6};${row}M\x1b[<0;${text.x + 6};${row}m`))
    expect(copied).toEqual(["hello"])
    expect(home.editor.selection()).toEqual({ start: 0, end: 5 })
  })

  test("state carries over to a new session", () => {
    const first = create()
    first.input(bytes("hello\x1b[1;2D\x1b[1;2D"))
    const second = create(first.state())
    expect(second.editor.text).toBe("hello")
    expect(second.editor.selection()).toEqual(first.editor.selection())
  })
})
