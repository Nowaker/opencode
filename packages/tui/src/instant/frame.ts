export * as InstantFrame from "./frame"

import { TuiLayout } from "../layout"
import { logo } from "../logo"
import { displayPath } from "../runtime"
import { InstantEditor } from "./editor"
import { fitStartupProgress } from "./progress-label"
import { advancedLine, advancedWidth, showsOptionsSummary } from "../component/prompt/prompt-options"
import { AgentDisplay } from "../util/agent-display"
import type { InstantCache } from "./cache"
import type { InstantConfig } from "./config"

// Paints the home screen or the session screen exactly where routes/home.tsx,
// routes/session and the prompt put them, using the geometry from layout.ts,
// as a grid of cells. Flexbox is resolved by hand: the home column centers its
// content between two growing spacers, the logo gaps and the home_bottom block
// shrink first when space runs out, and positions round half up the way Yoga
// rounds them. The session screen anchors the prompt to the bottom of the
// transcript column and puts the sidebar at the right edge.

// The session being opened: its ID (unknown for --continue), its cached
// title and prompt, the "sidebar" kv setting and whether the sidebar shows the
// session ID under the title.
export type SessionView = {
  id?: string
  entry?: InstantCache.Session
  sidebar: "auto" | "hide"
  idLine: boolean
}

export type Input = {
  width: number
  height: number
  config: InstantConfig.Settings
  theme?: Partial<InstantCache.Theme>
  entry?: InstantCache.Directory
  session?: SessionView
  // Whether the home screen shows a tip (TuiLayout.homeTipsShown); shown when unset.
  tips?: boolean
  shortcuts: { agents: string; commands: string }
  // The prompt_options key, shown in the advanced options summary; undefined when it is unbound.
  optionsKey: string | undefined
  cwd: string
  home: string
  version: string
  editor: InstantEditor.Editor
  placeholder: string
  // The new session's title as Vibeterm handed it over, and whether its model is one picked there.
  title?: string
  scroll: number
  queued: boolean
  // Why an Enter was not taken, shown in place of the hints until the text changes.
  notice?: "unconfirmed" | "interrupted" | "commandFirst"
  // A command pressed after the leader was not run. It is said for a moment, whatever else the row shows.
  notRun?: boolean
  // The command in `action` is on no cell that could be shown pressed.
  waiting?: boolean
  // The command a click or a leader key queued, shown pressed until the TUI runs it.
  action?: string
  // Cells a drag outside the prompt selected, from the press to where it is now.
  mark?: Mark
  spinner: number
  startupProgress?: string
}

export type Point = { x: number; y: number }
export type Mark = { from: Point; to: Point }

export type Output = {
  grid: Cell[][]
  cursor: { x: number; y: number }
  text: { x: number; y: number; width: number; rows: number; scroll: number; lines: InstantEditor.Line[] }
  spinner: { x: number; y: number; style: string }[]
  // The cells that run a TUI command when clicked, as the TUI's own elements do.
  targets: Target[]
}

export type Target = { x: number; y: number; width: number; command: string }

export type Rgb = [number, number, number]
export type Cell = { ch: string; fg?: Rgb; bg?: Rgb; bold?: boolean; inverse?: boolean; wide?: boolean }

function rgb(hex: string | undefined): Rgb | undefined {
  if (!hex) return
  const value = hex.replace("#", "")
  if (value.length === 8 && value.slice(6) === "00") return
  return [0, 2, 4].map((at) => parseInt(value.slice(at, at + 2), 16)) as Rgb
}

// theme/index.ts tint(), on 0-255 channels.
function tint(base: Rgb, overlay: Rgb, alpha: number): Rgb {
  return base.map((value, index) => Math.round(value + (overlay[index] - value) * alpha)) as Rgb
}

// The prompt's status-row hints and the commands their keybinds run.
const SHORTCUT_COMMANDS: Record<string, string> = { agents: "agent.cycle", commands: "command.palette.show" }

const width = (text: string) => (/^[\x20-\x7e]*$/.test(text) ? text.length : Bun.stringWidth(text))
const spinnerGlyph = (frame: number) => TuiLayout.Spinner.frames[frame % TuiLayout.Spinner.frames.length]
const lineText = (text: string, line: InstantEditor.Line) =>
  text.slice(line.start, line.cells.at(-1)?.end ?? line.start)

// The status row under the prompt: what the right side holds and how many rows
// the left side wraps to. Only the left side shrinks (component/prompt).
function statusRow(input: Input, promptWidth: number) {
  const P = TuiLayout.Prompt
  const notice = TuiLayout.StartupNotice
  const reason = input.notRun
    ? notice.notRun
    : input.queued
      ? undefined
      : input.notice
        ? notice[input.notice]
        : input.waiting
          ? notice.waiting
          : undefined
  const refused = reason && width(reason) > promptWidth - P.statusInset ? TuiLayout.startupNoticeShort(reason) : reason
  const noticeWidth = refused ? width(refused) : 1 + notice.gap + width(notice.queued)
  const usage = input.session?.entry?.usage
  const right: [string, string][] = usage
    ? [
        ["", usage],
        [input.shortcuts.commands, "commands"],
      ]
    : [
        [input.shortcuts.agents, "agents"],
        [input.shortcuts.commands, "commands"],
      ]
  const itemWidth = ([key, label]: [string, string]) => (key ? width(key) + 1 : 0) + width(label)
  const shortcutsWidth = right.reduce((sum, item) => sum + itemWidth(item), 0) + P.statusGap * (right.length - 1)
  const shown = input.queued || !!refused
  const sessionNotice = !!input.session && shown
  const rightWidth = sessionNotice ? noticeWidth : shortcutsWidth
  const left = input.session ? displayPath(input.cwd, input.home, input.config.pathRoots) : ""
  const leftLines = left ? InstantEditor.layout(left, Math.max(1, promptWidth - rightWidth - P.statusInset)) : []
  const rows = Math.max(1, leftLines.length)
  return { right, usage, rightWidth, refused, calm: reason === notice.waiting, shown, sessionNotice, noticeWidth, left, leftLines, rows }
}

// `space` is the rows the whole prompt may take, as the TUI passes it to the prompt.
function promptGeometry(input: Input, promptWidth: number, space: number) {
  const P = TuiLayout.Prompt
  const textWidth = promptWidth - P.borderWidth - 2 * P.paddingX
  const lines = InstantEditor.layout(input.editor.text, textWidth)
  const status = statusRow(input, promptWidth)
  const chrome = TuiLayout.promptChromeRows(status.rows)
  const rows = TuiLayout.promptRows({
    min: (input.session ? undefined : input.config.homePromptMinHeight) ?? input.config.promptMinHeight,
    max: (input.session ? undefined : input.config.homePromptMaxHeight) ?? input.config.promptMaxHeight,
    terminalHeight: input.height,
    space: space - chrome,
    keep: input.session ? TuiLayout.Session.transcriptMinRows : 0,
  })
  const textRows = Math.min(Math.max(rows.min, lines.length), rows.max)
  return { textWidth, lines, textRows, status, height: chrome + textRows }
}

export function layout(input: Input) {
  const H = TuiLayout.Home
  const P = TuiLayout.Prompt
  const footerLabel = displayPath(input.cwd, input.home, input.config.pathRoots) + (input.entry?.branch ? ":" + input.entry.branch : "")
  const versionWidth = width(input.version)
  const footerTextWidth = Math.max(1, input.width - 2 * H.footerPaddingX - 2 * H.footerGap - versionWidth)
  const footerLines = InstantEditor.layout(footerLabel, footerTextWidth)
  const footerHeight = 2 * H.footerPaddingY + footerLines.length
  const homeHeight = input.height - footerHeight

  const inner = input.width - 2 * H.paddingX
  const promptWidth = Math.min(inner, TuiLayout.homePromptMaxWidth(input.config.promptMaxWidth, input.width))
  const promptX = Math.round(H.paddingX + (inner - promptWidth) / 2)
  const logoShown =
    input.config.homeLogo !== false &&
    TuiLayout.homeLogoFits({
      height: homeHeight,
      logo: logo.left.length,
      notice: 0,
      sessionTitle: input.config.homeSessionTitle,
    })
  const logoHeight = logoShown ? logo.left.length : 0
  const space = TuiLayout.homePromptSpace({ height: homeHeight, logo: logoHeight, notice: 0 })
  const geometry = promptGeometry(input, promptWidth, space)
  const titleRows =
    input.config.homeSessionTitle && TuiLayout.sessionTitleFits({ space, prompt: geometry.height })
      ? TuiLayout.sessionTitleRows
      : 0
  const promptHeight = H.promptPaddingTop + titleRows + geometry.height
  const logoWidth = logo.left[0].length + 1 + logo.right[0].length
  // A recorded 0 is the tips hidden on an earlier run; shown now, they take their default rows.
  const bottomRows = input.tips === false ? 0 : input.entry?.homeBottomRows || TuiLayout.defaultHomeBottomRows
  const stack = TuiLayout.homeStack({
    height: homeHeight,
    logo: logoHeight,
    prompt: promptHeight,
    bottom: bottomRows,
    position: input.config.homePromptPosition ?? "middle",
  })

  return {
    footer: { lines: footerLines, label: footerLabel, y: homeHeight + H.footerPaddingY, height: footerHeight },
    version: { x: input.width - H.footerPaddingX - versionWidth },
    logo: logoHeight
      ? { x: Math.round(H.paddingX + (inner - logoWidth) / 2), y: Math.round(stack.logoTop) }
      : undefined,
    title: titleRows ? { x: promptX, y: Math.round(stack.promptTop + H.promptPaddingTop), width: promptWidth } : undefined,
    prompt: {
      x: promptX,
      y: Math.round(stack.promptTop + H.promptPaddingTop + titleRows),
      width: promptWidth,
      textX: promptX + P.borderWidth + P.paddingX,
      ...geometry,
    },
  }
}

export function sessionLayout(input: Input & { session: SessionView }) {
  const S = TuiLayout.Session
  const P = TuiLayout.Prompt
  const sidebar = TuiLayout.sessionSidebarVisible({
    width: input.width,
    sidebar: input.session.sidebar,
    open: false,
    child: !!input.session.entry?.child,
  })
  const promptWidth = TuiLayout.sessionContentWidth(input.width, sidebar)
  const geometry = promptGeometry(input, promptWidth, TuiLayout.sessionPromptSpace(input.height))
  return {
    sidebar,
    prompt: {
      x: S.paddingX,
      y: input.height - S.paddingBottom - geometry.height,
      width: promptWidth,
      textX: S.paddingX + P.borderWidth + P.paddingX,
      ...geometry,
    },
  }
}

type Canvas = ReturnType<typeof canvas>

function canvas(input: Input) {
  const grid: Cell[][] = Array.from({ length: input.height }, () =>
    Array.from({ length: input.width }, () => ({ ch: " " })),
  )
  const theme = input.theme
  const colors = {
    background: rgb(theme?.background),
    panel: rgb(theme?.backgroundPanel),
    element: rgb(theme?.backgroundElement),
    text: rgb(theme?.text),
    muted: rgb(theme?.textMuted),
    warning: rgb(theme?.warning),
    error: rgb(theme?.error),
    success: rgb(theme?.success),
  }
  for (const row of grid) for (const cell of row) cell.bg = colors.background
  const spinner: Output["spinner"] = []
  const targets: Target[] = []
  return {
    grid,
    colors,
    spinner,
    targets,
    // Marks the cells from x up to end on row y as running a command on click.
    target(x: number, y: number, end: number, command: string) {
      if (end > x) targets.push({ x, y, width: end - x, command })
    },
    // Text from x on, whole characters only up to `end`. Returns the cell after it.
    put(x: number, y: number, value: string, style: Omit<Cell, "ch"> = {}, end?: number) {
      if (y < 0 || y >= input.height) return x
      for (const { segment: char } of InstantEditor.graphemes(value)) {
        const w = width(char)
        if (end !== undefined && x + w > end) return Math.min(x, end)
        if (x >= 0 && x + w <= input.width) {
          grid[y][x] = { ...style, bg: style.bg ?? grid[y][x].bg, ch: char, wide: w > 1 }
          if (w > 1) grid[y][x + 1] = { ch: "", bg: grid[y][x].bg }
        }
        x += w
      }
      return x
    },
    fill(x: number, y: number, count: number, bg: Rgb | undefined) {
      if (y < 0 || y >= input.height) return
      for (let i = Math.max(0, x); i < Math.min(input.width, x + count); i++)
        grid[y][i] = { ch: " ", bg: bg ?? colors.background }
    },
    // A Spinner component: the glyph, a gap, then the label.
    spin(x: number, y: number, label: string, fg: Rgb | undefined, bg?: Rgb) {
      // A spinner pushed off a small terminal has no cell to animate.
      const cell = grid[y]?.[x]
      if (cell) spinner.push({ x, y, style: sgr({ ch: "", fg, bg: bg ?? cell.bg }) })
      this.put(x, y, spinnerGlyph(input.spinner), { fg, bg })
      return this.put(x + 1 + TuiLayout.StartupNotice.gap, y, label, { fg, bg })
    },
  }
}

type PromptBox = ReturnType<typeof layout>["prompt"]

function paintPrompt(c: Canvas, input: Input, prompt: PromptBox, selected: InstantCache.Selected | undefined) {
  const P = TuiLayout.Prompt
  const { element, text, muted, warning, error, background } = c.colors
  const border = rgb(selected?.agent?.color) ?? rgb(input.theme?.border)
  const contentX = prompt.x + P.borderWidth
  const contentWidth = prompt.width - P.borderWidth
  const metaY = prompt.y + P.paddingTop + prompt.textRows + P.metaPaddingTop
  for (let y = prompt.y; y <= metaY; y++) {
    c.put(prompt.x, y, "┃", { fg: border })
    c.fill(contentX, y, contentWidth, element)
  }
  const textY = prompt.y + P.paddingTop
  const scroll = Math.max(0, Math.min(input.scroll, prompt.lines.length - prompt.textRows))
  const range = input.editor.selection()
  if (!input.editor.text && input.placeholder) c.put(prompt.textX, textY, input.placeholder, { fg: muted, bg: element })
  for (let row = 0; row < prompt.textRows; row++) {
    const line = prompt.lines[row + scroll]
    if (!line) break
    for (const cell of line.cells) {
      const inverse = !!range && cell.offset >= range.start && cell.offset < range.end
      c.put(prompt.textX + cell.col, textY + row, cell.text === "\t" ? "  " : cell.text, {
        fg: text,
        bg: element,
        inverse,
      })
    }
  }

  const lineEnd = contentX + contentWidth - P.paddingX
  const identity = (x: number, value: string, style: Omit<Cell, "ch" | "bg">) =>
    c.put(x, metaY, value, { ...style, bg: element }, lineEnd)
  let identityEnd = prompt.textX - P.advancedGap
  if (selected?.agent) {
    // As the TUI's row draws it under tui.json agent_display.prompt: square, name, both or nothing.
    const agentDisplay = input.config.agentPrompt ?? AgentDisplay.resolve(undefined).prompt
    const agentText = [
      agentDisplay.square ? AgentDisplay.SQUARE : undefined,
      agentDisplay.name === "none"
        ? undefined
        : agentDisplay.name === "shortened"
          ? (selected.agent.short ?? selected.agent.label)
          : selected.agent.label,
    ]
      .filter(Boolean)
      .join(" ")
    let x = agentText ? identity(prompt.textX, agentText, { fg: border }) : prompt.textX - P.metaGap
    if (agentText) c.target(prompt.textX, metaY, x, "agent.list")
    if (selected.auto) x = identity(x + P.metaGap, "auto", { fg: muted })
    if (selected.model) {
      if (agentText || selected.auto) x = identity(x + P.metaGap, "·", { fg: muted })
      const modelX = x + P.metaGap
      x = identity(modelX, selected.model.label, { fg: text })
      x = identity(x + P.metaGap, selected.model.provider, { fg: muted })
      c.target(modelX, metaY, x, "model.list")
      const variant = selected.variant ?? selected.defaultVariant
      if (variant) {
        x = identity(x + P.metaGap, "·", { fg: muted })
        const variantX = x + P.metaGap
        x = identity(variantX, variant, selected.variant ? { fg: warning, bold: true } : { fg: muted })
        c.target(variantX, metaY, x, "variant.list")
      }
    }
    identityEnd = x
  }

  // Nothing has been chosen before the TUI loads, so Advanced names no change.
  if (showsOptionsSummary(input.config.optionsSummary, [])) {
    const parts = advancedLine([], input.optionsKey, lineEnd - identityEnd - P.advancedGap, width)
    const start = lineEnd - advancedWidth(parts, width)
    let x = start
    for (const part of parts) x = c.put(x, metaY, part.text, { fg: part.tone === "key" ? text : muted, bg: element }) + 1
    c.target(start, metaY, lineEnd, "prompt.options")
  }

  const bottomY = metaY + 1
  c.put(prompt.x, bottomY, element ? "╹" : " ", { fg: border })
  for (let x = contentX; x < contentX + contentWidth; x++) c.put(x, bottomY, element ? "▀" : " ", { fg: element })

  const statusY = bottomY + 1
  const status = prompt.status
  status.leftLines.forEach((line, index) =>
    c.put(prompt.x + P.statusInset, statusY + index, lineText(status.left, line), { fg: muted }),
  )
  const right = prompt.x + prompt.width - status.rightWidth
  const noticeX = status.sessionNotice ? right : prompt.x + P.statusInset
  if (status.refused) c.put(noticeX, statusY, status.refused, { fg: status.calm ? text : error, bg: background })
  else if (status.shown) c.spin(noticeX, statusY, TuiLayout.StartupNotice.queued, text, background)
  const homeNoticeFits = P.statusInset + status.noticeWidth + P.statusGap + status.rightWidth <= prompt.width
  if (!status.sessionNotice && (!status.shown || homeNoticeFits)) {
    let x = right
    for (const [key, label] of status.right) {
      const start = x
      if (key) x = c.put(x, statusY, key, { fg: text }) + 1
      x = c.put(x, statusY, label, { fg: muted })
      const command = SHORTCUT_COMMANDS[label]
      if (command) c.target(start, statusY, x, command)
      x += P.statusGap
    }
  }

  const caret = InstantEditor.caretPosition(prompt.lines, input.editor.caret)
  return {
    cursor: { x: prompt.textX + caret.col, y: textY + caret.row - scroll },
    text: { x: prompt.textX, y: textY, width: prompt.textWidth, rows: prompt.textRows, scroll, lines: prompt.lines },
  }
}

// The title field above the home prompt, as component/prompt/session-title.tsx draws it. A click on it, its model or
// its button is carried out once the TUI has loaded.
function paintSessionTitle(c: Canvas, input: Input, at: { x: number; y: number; width: number }) {
  const P = TuiLayout.Prompt
  const T = TuiLayout.SessionTitle
  const { element, text, muted } = c.colors
  const label = input.entry?.titleModel ?? ""
  // Without a model known from an earlier start nothing says that this engine generates titles at all.
  const end = TuiLayout.sessionTitleEnd({ width: at.width, model: width(label) })
  const right = at.x + at.width - P.paddingX
  c.put(at.x, at.y, "│", { fg: rgb(input.theme?.border) })
  c.fill(at.x + P.borderWidth, at.y, at.width - P.borderWidth, element)
  const button = label && end.button ? right - T.generate.length : right
  if (button < right) {
    const active = !!input.editor.text.trim()
    c.put(button, at.y, T.generate, { fg: active ? text : muted, bg: element })
    c.target(button, at.y, right, "session.title.generate")
  }
  const model = end.model ? button - T.gap - end.model : button
  if (end.model) {
    c.put(model, at.y, TuiLayout.sessionTitleModel(label, end.model), { fg: muted, bg: element })
    c.target(model, at.y, button - T.gap, "session.title.model")
  }
  const start = at.x + P.borderWidth + P.paddingX
  const stop = model < right ? model - T.gap : right
  c.put(start, at.y, input.title || T.placeholder, { fg: input.title ? text : muted, bg: element }, stop)
  c.target(start, at.y, stop, "session.rename")
}

function paintHome(c: Canvas, input: Input) {
  const { background, text, muted, panel } = c.colors
  const box = layout(input)
  const logoMuted = muted ?? [128, 128, 128]
  const logoText = text ?? [255, 255, 255]
  const paintLogo = (line: string, x: number, y: number, fg: Rgb, bold: boolean) => {
    const shadow = tint(background ?? [0, 0, 0], fg, 0.25)
    for (const char of line) {
      if (char === "_") c.put(x, y, " ", { fg, bg: shadow, bold })
      else if (char === "^") c.put(x, y, "▀", { fg, bg: shadow, bold })
      else if (char === "~") c.put(x, y, "▀", { fg: shadow, bold })
      else if (char === ",") c.put(x, y, "▄", { fg: shadow, bold })
      else c.put(x, y, char, { fg, bold })
      x++
    }
  }
  const at = box.logo
  if (at)
    logo.left.forEach((line, index) => {
      paintLogo(line, at.x, at.y + index, logoMuted, false)
      paintLogo(logo.right[index], at.x + line.length + 1, at.y + index, logoText, true)
    })

  if (box.title) paintSessionTitle(c, input, box.title)
  const result = paintPrompt(c, input, box.prompt, input.entry)

  const H = TuiLayout.Home
  box.footer.lines.forEach((line, index) =>
    c.put(H.footerPaddingX, box.footer.y + index, lineText(box.footer.label, line), { fg: muted }),
  )
  c.put(box.version.x, box.footer.y, input.version, { fg: muted })

  const loading = TuiLayout.StartupLoading
  const notice = TuiLayout.StartupNotice
  const overhead = 2 * loading.paddingX + 1 + notice.gap
  const loadingY = input.height - 1 - loading.bottom
  // A progress label is wider than the notice it replaces: keep it between the footer's directory and version.
  const footerLine = box.footer.lines[loadingY - box.footer.y]
  const left = footerLine ? H.footerPaddingX + width(lineText(box.footer.label, footerLine)) + H.footerGap : 0
  const right = footerLine && loadingY === box.footer.y ? box.version.x - H.footerGap : input.width
  const room = right - left - overhead
  const progress = input.startupProgress && room >= width(notice.loading) ? input.startupProgress : undefined
  const label = progress ? fitStartupProgress(`${notice.loading} ${progress}`, room) : notice.loading
  const loadingWidth = overhead + width(label)
  const centered = Math.round((input.width - loadingWidth) / 2)
  const loadingX = progress ? Math.min(Math.max(centered, left), right - loadingWidth) : centered
  c.fill(loadingX, loadingY, loadingWidth, panel)
  c.spin(loadingX + loading.paddingX, loadingY, label, muted, panel ?? background)
  return result
}

function paintSession(c: Canvas, input: Input & { session: SessionView }) {
  const S = TuiLayout.Session
  const B = TuiLayout.Sidebar
  const { text, muted, panel, success } = c.colors
  const box = sessionLayout(input)
  const selected = input.session.entry?.agent ? input.session.entry : input.entry

  const notice = TuiLayout.StartupNotice
  const label = input.startupProgress
    ? fitStartupProgress(`${notice.sessionLoading} ${input.startupProgress}`, box.prompt.width - 1 - notice.gap)
    : notice.sessionLoading
  c.spin(S.paddingX, S.logPaddingTop, label, muted)
  const result = paintPrompt(c, input, box.prompt, selected)
  if (!box.sidebar) return result

  const left = input.width - B.width
  for (let y = 0; y < input.height; y++) c.fill(left, y, B.width, panel)
  const x = left + B.paddingX
  const inner = B.width - 2 * B.paddingX
  let y = B.paddingY
  const title = input.session.entry?.title ?? input.session.id
  if (title) {
    for (const line of InstantEditor.layout(title, inner - B.contentPaddingRight - B.titlePaddingRight)) {
      c.target(x, y, c.put(x, y, lineText(title, line), { fg: text, bg: panel, bold: true }), "session.rename")
      y++
    }
    if (input.session.idLine && input.session.id) c.put(x, y++, input.session.id, { fg: muted, bg: panel })
    y += B.gap
  }
  c.spin(x, y, TuiLayout.StartupNotice.loading, muted, panel)

  // The sidebar footer: the directory, a gap, then "• OpenCode <version>".
  const directory = displayPath(input.cwd, input.home, input.config.pathRoots)
  const path = directory + (input.entry?.branch ? ":" + input.entry.branch : "")
  const nameAt = directory.lastIndexOf("/") + 1
  const pathLines = InstantEditor.layout(path, inner)
  const version = "• OpenCode " + input.version
  const versionLines = InstantEditor.layout(version, inner)
  const versionY = input.height - B.paddingY - versionLines.length
  const pathY = versionY - B.footerGap - pathLines.length
  pathLines.forEach((line, index) =>
    line.cells.forEach((cell) =>
      c.put(x + cell.col, pathY + index, cell.text, { fg: cell.offset < nameAt ? muted : text, bg: panel }),
    ),
  )
  const versionStyle = (offset: number): Omit<Cell, "ch"> => {
    if (offset === 0) return { fg: success, bg: panel }
    if (offset >= 2 && offset < 6) return { fg: muted, bg: panel, bold: true }
    if (offset >= 6 && offset < 10) return { fg: text, bg: panel, bold: true }
    return { fg: muted, bg: panel }
  }
  versionLines.forEach((line, index) =>
    line.cells.forEach((cell) => c.put(x + cell.col, versionY + index, cell.text, versionStyle(cell.offset))),
  )
  return result
}

export function render(input: Input): Output {
  const c = canvas(input)
  const result = input.session ? paintSession(c, { ...input, session: input.session }) : paintHome(c, input)
  for (const at of c.targets.filter((target) => target.command === input.action))
    for (let x = at.x; x < at.x + at.width; x++) {
      const cell = c.grid[at.y]?.[x]
      if (cell) cell.inverse = true
    }
  if (input.mark) for (const [y, first, last] of markedRows(c.grid, input.mark))
    for (let x = first; x <= last; x++) c.grid[y][x].inverse = true
  return { grid: c.grid, spinner: c.spinner, targets: c.targets, ...result }
}

// The command at a cell, if a click there runs one.
export function targetAt(output: Output, x: number, y: number) {
  return output.targets.find((at) => at.y === y && x >= at.x && x < at.x + at.width)?.command
}

// The text of the marked cells as drawn, one line per row, the way a terminal
// copies a selection: rows run in reading order, wide characters count once and
// trailing blanks are dropped.
export function markedText(grid: Cell[][], mark: Mark) {
  return markedRows(grid, mark)
    .map(([y, first, last]) =>
      grid[y]
        .slice(first, last + 1)
        .map((cell) => cell.ch)
        .join("")
        .trimEnd(),
    )
    .join("\n")
}

// [row, first column, last column] of every row the mark covers, in reading
// order: the start row from the start column, the end row up to the end
// column, and the rows between them whole.
function markedRows(grid: Cell[][], mark: Mark): [number, number, number][] {
  const forward = mark.from.y < mark.to.y || (mark.from.y === mark.to.y && mark.from.x <= mark.to.x)
  const [start, end] = forward ? [mark.from, mark.to] : [mark.to, mark.from]
  const rows: [number, number, number][] = []
  for (let y = Math.max(0, start.y); y <= Math.min(grid.length - 1, end.y); y++) {
    const width = grid[y].length
    const first = y === start.y ? Math.max(0, start.x) : 0
    const last = y === end.y ? Math.min(width - 1, end.x) : width - 1
    if (first <= last) rows.push([y, first, last])
  }
  return rows
}

function sgr(cell: Cell) {
  const codes = ["0"]
  if (cell.bold) codes.push("1")
  if (cell.inverse) codes.push("7")
  if (cell.fg) codes.push(`38;2;${cell.fg.join(";")}`)
  if (cell.bg) codes.push(`48;2;${cell.bg.join(";")}`)
  return `\x1b[${codes.join(";")}m`
}

export function serialize(grid: Cell[][]) {
  const out: string[] = []
  grid.forEach((row, y) => {
    out.push(`\x1b[${y + 1};1H`)
    let last = ""
    for (const cell of row) {
      if (cell.ch === "") continue
      const style = sgr(cell)
      if (style !== last) out.push(style)
      last = style
      out.push(cell.ch)
    }
  })
  out.push("\x1b[0m")
  return out.join("")
}

// Repaints only the spinner glyphs, so animation costs a few bytes per frame.
export function spinnerFrame(output: Output, frame: number) {
  return (
    output.spinner.map((at) => `\x1b[${at.y + 1};${at.x + 1}H${at.style}${spinnerGlyph(frame)}`).join("") + "\x1b[0m"
  )
}
