export * as TuiLayout from "./layout"

// Geometry of the home screen, the session screen and the prompt. The JSX in
// routes/home.tsx, routes/session, component/prompt and the home and sidebar
// feature plugins reads these, and so does the instant startup prompt, which
// paints the same screens before the TUI framework loads. Keep this module
// free of imports for that reason.

export const Home = {
  paddingX: 2,
  logoGapAbove: 4,
  // The gap above the logo shrinks to this, never to nothing, when the prompt needs the room.
  logoGapMin: 1,
  logoGapBelow: 1,
  promptPaddingTop: 1,
  tipsPaddingTop: 3,
  tipsMaxWidth: 75,
  footerPaddingX: 2,
  footerPaddingY: 1,
  footerGap: 2,
} as const

// Rows the home_bottom slot (the tips) takes before the startup cache has
// measured it: the tips' top padding and one line of tip.
export const defaultHomeBottomRows = Home.tipsPaddingTop + 1

export const Prompt = {
  borderWidth: 1,
  paddingX: 2,
  paddingTop: 1,
  metaPaddingTop: 1,
  metaGap: 1,
  statusGap: 2,
  defaultMaxWidth: 75,
  autoWidthRatio: 0.7,
  minMaxHeight: 6,
  maxHeightRatio: 1 / 3,
  statusInset: 1,
  // Where a compact prompt lays out the rows it leaves out, to measure them: far above any screen.
  offscreenTop: -10_000,
} as const

export const Session = {
  paddingX: 2,
  paddingBottom: 1,
  gap: 1,
  logPaddingTop: 1,
  wideWidth: 120,
  promptMaxRatio: 0.5,
  transcriptMinRows: 4,
} as const

export const Sidebar = {
  width: 42,
  paddingY: 1,
  paddingX: 2,
  contentPaddingRight: 1,
  titlePaddingRight: 1,
  gap: 1,
  footerPaddingTop: 1,
  footerGap: 1,
} as const

// The sidebar sits beside the transcript on a terminal wider than
// Session.wideWidth unless the user hid it ("sidebar" in kv.json), and as an
// overlay when opened on a narrower one. A subagent session never shows it.
export function sessionSidebarVisible(input: {
  width: number
  sidebar: "auto" | "hide"
  open: boolean
  child: boolean
}) {
  if (input.child) return false
  if (input.open) return true
  return input.sidebar === "auto" && input.width > Session.wideWidth
}

export function sessionContentWidth(width: number, sidebarVisible: boolean) {
  return width - (sidebarVisible ? Sidebar.width : 0) - 2 * Session.paddingX
}

// The session ID line under the sidebar title: tui.json's sidebar.session_id decides on every start
// when it is set; unset, the /session-id toggle is remembered as "sidebar_session_id" in kv.json, and
// with neither, development builds show it and release builds do not.
export function sidebarShowsSessionId(input: { kv?: unknown; configured?: boolean; channel: string }) {
  if (input.configured !== undefined) return input.configured
  if (typeof input.kv === "boolean") return input.kv
  return input.channel !== "latest"
}

// tui.json's home.tips decides on every start when it is set; the tips toggle then lasts until
// the TUI exits. Unset, the toggle is remembered as "tips_hidden" in kv.json, and with neither the
// home screen shows a tip. kv.json persists every value read with a default alongside any later
// write, so letting it win would let a value nobody chose mask the config.
export function homeTipsShown(input: { kv?: unknown; configured?: boolean }) {
  if (input.configured !== undefined) return input.configured
  return typeof input.kv === "boolean" ? !input.kv : true
}

export const StartupLoading = {
  bottom: 1,
  paddingX: 1,
} as const

export const StartupNotice = {
  loading: "Loading…",
  queued: "OpenCode still loading, will submit shortly",
  changed: "Not submitted: agent/model/variant changed",
  sessionLoading: "Loading session…",
  gap: 1,
} as const

export const Spinner = {
  frames: ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"],
  interval: 80,
} as const

export const HomePlaceholders = {
  normal: ["Fix a TODO in the codebase", "What is the tech stack of this project?", "Fix broken tests"],
  shell: ["ls -la", "git status", "pwd"],
}

export function promptPlaceholder(mode: "normal" | "shell", example: string) {
  if (mode === "shell") return `Run a command… "${example}"`
  return `Ask anything… "${example}"`
}

// A prompt size from tui.json: a count of rows or columns, or a percentage such as "80%" of the
// space the prompt has once every other element has the room it always keeps.
export type Size = number | string

export type PromptPosition = "top" | "middle" | "bottom"

export function size(value: Size | undefined, space: number) {
  if (typeof value !== "string") return value
  return Math.max(1, Math.floor((space * Number(value.slice(0, -1))) / 100))
}

// A percentage is of the home column's width inside its padding.
export function homePromptMaxWidth(configured: Size | "auto" | undefined, terminalWidth: number) {
  if (configured === "auto") return Math.max(Prompt.defaultMaxWidth, Math.floor(terminalWidth * Prompt.autoWidthRatio))
  return size(configured, terminalWidth - 2 * Home.paddingX) ?? Prompt.defaultMaxWidth
}

// The padding rows above the prompt's text and above its agent/model row; a compact prompt has none.
export function promptPadding(compact = false) {
  return compact ? { top: 0, meta: 0 } : { top: Prompt.paddingTop, meta: Prompt.metaPaddingTop }
}

// The rows the prompt's agent/model row, the auto-switch rows under it (0 when there are none) and
// its status row lay out to at the prompt's width. Each can wrap.
export type PromptChromeRows = { meta: number; active: number; status: number }

// What the prompt draws around its text. A compact prompt has no padding rows and no auto-switch
// rows, and holds its agent/model row and status row to one row each; `edge`, `meta` and `status`
// say whether it keeps its bottom edge, its agent/model row and its status row at all.
export type PromptChrome = { compact: boolean; edge: boolean; meta: boolean; status: boolean }

export const fullPromptChrome: PromptChrome = { compact: false, edge: true, meta: true, status: true }

// Rows `chrome` takes around the text when its rows lay out as `rows`.
export function promptChromeHeight(chrome: PromptChrome, rows: PromptChromeRows) {
  if (!chrome.compact) return Prompt.paddingTop + Prompt.metaPaddingTop + rows.meta + rows.active + 1 + rows.status
  return Number(chrome.meta) + Number(chrome.edge) + Number(chrome.status)
}

// Rows the prompt adds around its text with its full chrome: the padding above it, the padding and
// agent/model row below it, the frame's bottom edge and the status row, which can wrap to `statusRows`.
export function promptChromeRows(statusRows: number) {
  return promptChromeHeight(fullPromptChrome, { meta: 1, active: 0, status: statusRows })
}

// The chrome a prompt that may take `limit` rows keeps around one row of text, given the rows its
// chrome lays out to. It keeps all of it while that fits. Otherwise it goes compact and then gives up,
// in this order, its bottom edge, its agent/model row and its status row, until one row of text fits.
// Its rows lay out the same at any height, so the choice depends only on the size and the content.
export function promptChrome(limit: number | undefined, rows: PromptChromeRows): PromptChrome {
  if (limit === undefined || promptChromeHeight(fullPromptChrome, rows) < limit) return fullPromptChrome
  return compactPromptChrome(limit)
}

// The compact chrome a prompt that may take `limit` rows keeps around one row of text, whatever its rows lay
// out to: it holds each to one row, so this needs no measure.
export function compactPromptChrome(limit: number): PromptChrome {
  const room = limit - 1
  return { compact: true, status: room >= 1, meta: room >= 2, edge: room >= 3 }
}

// The text area starts `min` rows tall and grows with its text up to `max`, then scrolls. `space`
// is the rows it has on screen: neither bound exceeds it, so the prompt never grows past the
// screen, and a percentage is of it. Where the space is not known yet, a percentage is of the
// terminal height and the text area keeps to the terminal less the prompt's own rows, so a
// prompt laid out before its column is measured cannot put its caret below the screen. `limit`,
// where given, caps the text area further without changing what a percentage is of.
export function promptRows(input: {
  min?: Size
  max?: Size
  terminalHeight: number
  space?: number
  limit?: number
}) {
  const space = input.space === undefined ? undefined : Math.max(1, input.space)
  const fallback = Math.max(Prompt.minMaxHeight, Math.floor(input.terminalHeight * Prompt.maxHeightRatio))
  const configured = size(input.max, space ?? input.terminalHeight) ?? fallback
  const room = Math.min(space ?? input.terminalHeight - promptChromeRows(1), input.limit ?? Infinity)
  const max = Math.max(1, Math.min(configured, room))
  return { min: Math.min(max, Math.max(1, size(input.min, space ?? input.terminalHeight) ?? 1)), max }
}

// Rows the home prompt may take, chrome included: the home column less the logo with the row it
// always keeps above it, the update notice and the prompt's top padding. The gap below the logo
// and the tips give their rows up first.
export function homePromptSpace(input: { height: number; logo: number; notice: number }) {
  return input.height - (input.logo > 0 ? input.logo + Home.logoGapMin : 0) - input.notice - Home.promptPaddingTop
}

// The logo gives way on a terminal too short for it and a prompt with one row to type in.
export function homeLogoFits(input: { height: number; logo: number; notice: number }) {
  return homePromptSpace(input) - promptChromeRows(1) >= 1
}

// The gap above the session prompt. A column too short for Session.transcriptMinRows of transcript
// and a prompt with its full chrome and one row of text gives it up before the prompt gives up any
// of its chrome (promptChrome).
export function sessionPromptGap(columnHeight: number) {
  const room = columnHeight - Session.paddingBottom - Session.gap - Session.transcriptMinRows
  return room < promptChromeRows(1) + 1 ? 0 : Session.gap
}

// Rows the session prompt may take, chrome included: the transcript column less its bottom
// padding and the gap above the prompt. The transcript gives its rows up.
export function sessionPromptSpace(columnHeight: number) {
  return columnHeight - Session.paddingBottom - sessionPromptGap(columnHeight)
}

// Rows the session prompt grows to, chrome included, before its text scrolls, whatever
// prompt.max_height says (999, "100%"): Session.promptMaxRatio of the transcript column, or its
// chrome and Prompt.minMaxHeight rows of text on a short column, and never so much that the
// transcript keeps fewer than Session.transcriptMinRows. One row of text stays however little
// that leaves; the prompt gives up its chrome first (promptChrome).
export function sessionPromptLimit(columnHeight: number) {
  const share = Math.max(Math.floor(columnHeight * Session.promptMaxRatio), promptChromeRows(1) + Prompt.minMaxHeight)
  return Math.max(1, Math.min(share, sessionPromptSpace(columnHeight) - Session.transcriptMinRows))
}

// The rows of the home column from the top: the spacer, the gap above the logo, the gap below it
// and the home_bottom block (the tips), given the logo's rows (0 when hidden) and the rows of
// everything from the update notice to the prompt's bottom. The prompt sits in the middle, or at
// the top or bottom with the logo above it. At the bottom the tips go above the logo instead of
// below the prompt, so the prompt sits on the footer. When the column is too short, the gaps and
// the tips shrink in proportion to their size, as flexbox would, the gap above the logo no further
// than Home.logoGapMin. The TUI sets these heights itself: Yoga does not shrink a box with a height.
// `logoTop` and `promptTop` are the rows above the logo and above the update notice.
export function homeStack(input: {
  height: number
  logo: number
  prompt: number
  bottom: number
  position: PromptPosition
}) {
  const gaps = input.logo > 0 ? [homeLogoGapAbove(input.position), Home.logoGapBelow] : [0, 0]
  const mins = [input.logo > 0 ? Home.logoGapMin : 0, 0, 0]
  const sizes = shrink([...gaps, input.bottom], mins, input.height - input.logo - input.prompt).map(Math.floor)
  const free = Math.max(0, input.height - input.logo - input.prompt - sizes.reduce((sum, value) => sum + value, 0))
  const spacer = input.position === "middle" ? free / 2 : input.position === "bottom" ? free : 0
  const tipsAbove = homeTipsAbove(input.position)
  const logoTop = spacer + (tipsAbove ? sizes[2] : 0) + sizes[0]
  return {
    spacer,
    gapAbove: sizes[0],
    gapBelow: sizes[1],
    bottom: sizes[2],
    tipsAbove,
    logoTop,
    promptTop: logoTop + input.logo + sizes[1],
  }
}

export function homeTipsAbove(position: PromptPosition) {
  return position === "bottom"
}

export function homeLogoGapAbove(position: PromptPosition) {
  return position === "middle" ? Home.logoGapAbove : Home.logoGapMin
}

// Flexbox shrinking: each size gives up room in proportion to itself until they fit in `room`;
// one that reaches its minimum stops there and the rest give up the remainder.
function shrink(sizes: number[], mins: number[], room: number) {
  const result = [...sizes]
  const frozen = sizes.map((value, index) => value <= mins[index])
  for (;;) {
    const over = result.reduce((sum, value) => sum + value, 0) - room
    const basis = sizes.reduce((sum, value, index) => (frozen[index] ? sum : sum + value), 0)
    if (over <= 0 || basis === 0) return result
    const next = result.map((value, index) => (frozen[index] ? value : sizes[index] - (over * sizes[index]) / basis))
    const fixed = next.map((value, index) => !frozen[index] && value < mins[index])
    if (!fixed.some(Boolean)) return next
    fixed.forEach((hit, index) => {
      if (!hit) return
      frozen[index] = true
      result[index] = mins[index]
    })
  }
}
