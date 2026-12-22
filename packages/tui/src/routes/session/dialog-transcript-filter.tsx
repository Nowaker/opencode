import { TextAttributes, type ScrollBoxRenderable } from "@opentui/core"
import { useTerminalDimensions } from "@opentui/solid"
import { createComputed, createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show, untrack, type JSX } from "solid-js"
import { useTheme } from "../../context/theme"
import { useSync } from "../../context/sync"
import { useTuiConfig } from "../../config"
import { useBindings } from "../../keymap"
import { useDialog } from "../../ui/dialog"
import { onClick } from "../../ui/click"
import { getScrollAcceleration } from "../../util/scroll"
import { Locale } from "../../util/locale"
import { TranscriptFilter } from "./transcript-filter"
import type { ChatVisibilityField, ChatVisibilityScope } from "./chat-visibility-settings"

// Second-level rows offered for tool calls: the session's most used tools, then "Other tools".
const TOP_TOOLS = 10

type NamedKind = "tools" | "file_actions"
type ToggleKind = Exclude<TranscriptFilter.Kind, "thinking">

export type TranscriptFilterControls = {
  selection(): TranscriptFilter.Selection
  thinking(): "stream" | "header" | "compact"
  toolsMode(): "all" | "important" | "compact"
  toggleKind(kind: ToggleKind): void
  toggleName(kind: NamedKind, name?: string, pin?: readonly string[]): void
  cycleThinking(): void
  cycleTools(): void
  source?(field: ChatVisibilityField): ChatVisibilityScope | undefined
}

export type TranscriptFilterSaveAction = {
  readonly id: string
  readonly label: string
  readonly disabled?: boolean
  run(): void
}

type Row = { readonly label: string; readonly count?: number } & (
  | { readonly id: ToggleKind; readonly kind: ToggleKind; readonly name?: undefined }
  | { readonly id: ChatVisibilityField; readonly kind: NamedKind; readonly name: string | null }
  | { readonly id: "thinking"; readonly kind: "thinking" }
  | { readonly id: "tools_mode"; readonly kind: "tools-mode" }
  | { readonly id: `save:${string}`; readonly kind: "save"; readonly action: TranscriptFilterSaveAction }
)

const promptLabels: Partial<Record<TranscriptFilter.Kind, string>> = {
  forwarded_prompts: "VT-forwarded prompts",
  machine_prompts: "Machine messages",
  question_answers: "Question answers",
}

export function DialogTranscriptFilter(props: {
  sessionID: string
  controls: TranscriptFilterControls
  save?: JSX.Element
  saveActions?: readonly TranscriptFilterSaveAction[]
}) {
  const dialog = useDialog()
  const { theme } = useTheme()
  const tuiConfig = useTuiConfig()
  const sync = useSync()
  createComputed(on(() => props.sessionID, (id) => onCleanup(sync.session.hold(id))))
  const dimensions = useTerminalDimensions()
  const scrollAcceleration = createMemo(() => getScrollAcceleration(tuiConfig))
  const counts = untrack(() =>
    TranscriptFilter.count(sync.data.message[props.sessionID] ?? [], (id) => sync.data.part[id] ?? []),
  )
  const topTools = counts.tools.slice(0, TOP_TOOLS)
  const selection = createMemo(() => props.controls.selection())
  const [cursor, setCursor] = createSignal<Row>()
  // The list's measured width, so a long name is cut in the middle: MCP tools share long prefixes.
  const [listWidth, setListWidth] = createSignal(56)
  let scroll: ScrollBoxRenderable | undefined

  const kinds: Row[] = [
    { id: "thinking", kind: "thinking", label: "Thinking", count: counts.kinds.thinking },
    { id: "tools_mode", kind: "tools-mode", label: "Tools baseline" },
    ...TranscriptFilter.Kinds.filter((kind) => kind.key !== "thinking").map(({ key, label }) => ({
      id: key,
      kind: key,
      label: promptLabels[key] ?? label,
      count: counts.kinds[key],
    })),
  ]
  const named: Record<NamedKind, Row[]> = {
    tools: [
      ...topTools.map((tool): Row => ({ ...tool, id: `tools.only.${tool.name}`, kind: "tools", label: tool.name })),
      {
        id: "tools.other",
        kind: "tools",
        label: "Other tools",
        name: null,
        count: counts.tools.slice(TOP_TOOLS).reduce((sum, tool) => sum + tool.count, 0),
      },
    ],
    file_actions: TranscriptFilter.FileActions.toSorted((a, b) => counts.files[b.key] - counts.files[a.key]).map(
      (action) => ({
        id: `file_actions.only.${action.key}`,
        kind: "file_actions",
        label: action.label,
        name: action.key,
        count: counts.files[action.key],
      }),
    ),
  }
  const saves = createMemo(() =>
    (props.saveActions ?? []).map(
      (action): Row => ({ id: `save:${action.id}`, kind: "save", label: action.label, action }),
    ),
  )
  const rows = createMemo(() => [
    ...kinds.flatMap((row) =>
      (row.kind === "tools" || row.kind === "file_actions") && !selection()[row.kind].shown
        ? [row, ...named[row.kind]]
        : [row],
    ),
    ...saves(),
  ])
  const selected = createMemo(() => {
    const row = cursor()
    if (!row) return 0
    const list = rows()
    const index = list.findIndex((item) => item.id === row.id)
    if (index >= 0) return index
    const fallback =
      row.kind === "save"
        ? list.findLastIndex((item) => item.kind === "save" && !item.action.disabled)
        : list.findIndex((item) => item.id === row.kind)
    return fallback >= 0 ? fallback : list.length - saves().length - 1
  })
  const selectedID = createMemo(() => rows()[selected()]?.id)
  let pendingReveal = false
  createEffect(
    on([cursor, selectedID], ([anchor, target], previous) => {
      pendingReveal = anchor?.kind === "save" && anchor === previous?.[0] && target !== previous[1]
    }),
  )

  function mode(row: Row) {
    if (row.kind === "thinking") return props.controls.thinking()
    if (row.kind === "tools-mode") return props.controls.toolsMode()
  }

  function marker(row: Row) {
    if (row.kind === "save") return row.action.disabled ? "    " : "›   "
    if (row.kind === "tools-mode" || row.kind === "thinking") return "↻   "
    const group = selection()[row.kind]
    const checked =
      row.name === undefined ? group.shown : row.name === null ? group.other : (group.only[row.name] ?? group.other)
    return checked ? "[x] " : "[ ] "
  }

  function toggle(row: Row) {
    if (row.kind === "save") {
      if (!row.action.disabled) row.action.run()
      return
    }
    const controls = props.controls
    if (row.kind === "tools-mode") return controls.cycleTools()
    if (row.kind === "thinking") return controls.cycleThinking()
    if (row.name === undefined) return controls.toggleKind(row.kind)
    const pin = row.name === null ? topTools.map((tool) => tool.name) : undefined
    return controls.toggleName(row.kind, row.name ?? undefined, pin)
  }

  function moveTo(index: number) {
    const list = rows()
    const next = (index + list.length) % list.length
    setCursor(list[next])
    reveal(next)
  }

  function reveal(index: number) {
    if (!scroll || scroll.isDestroyed) return
    const y = index - scroll.scrollTop
    if (y < 0) scroll.scrollBy(y)
    if (y >= scroll.viewport.height) scroll.scrollBy(y - scroll.viewport.height + 1)
  }

  // Only the list scrolls. Keep its height independent of expansion so the close target never moves.
  const height = createMemo(() => {
    const terminalHeight = dimensions().height
    const chrome = props.save ? 9 : 7
    return Math.max(1, Math.min(kinds.length, terminalHeight - Math.ceil(terminalHeight / 4) - chrome))
  })

  useBindings(() => ({
    commands: [
      {
        name: "dialog.select.prev",
        title: "Previous entry kind",
        category: "Dialog",
        run: () => moveTo(selected() - 1),
      },
      { name: "dialog.select.next", title: "Next entry kind", category: "Dialog", run: () => moveTo(selected() + 1) },
      {
        name: "dialog.select.page_up",
        title: "Page up",
        category: "Dialog",
        run: () => moveTo(Math.max(0, selected() - height())),
      },
      {
        name: "dialog.select.page_down",
        title: "Page down",
        category: "Dialog",
        run: () => moveTo(Math.min(rows().length - 1, selected() + height())),
      },
      { name: "dialog.select.home", title: "First entry kind", category: "Dialog", run: () => moveTo(0) },
      { name: "dialog.select.end", title: "Last entry kind", category: "Dialog", run: () => moveTo(rows().length - 1) },
      { name: "dialog.select.submit", title: "Close", category: "Dialog", run: () => dialog.clear() },
    ],
    bindings: [
      ...tuiConfig.keybinds.gather("dialog.select", [
        "dialog.select.prev",
        "dialog.select.next",
        "dialog.select.page_up",
        "dialog.select.page_down",
        "dialog.select.home",
        "dialog.select.end",
        "dialog.select.submit",
      ]),
      {
        key: "space",
        desc: "Change the selected option",
        group: "Dialog",
        cmd: () => {
          const row = rows()[selected()]
          if (row) toggle(row)
        },
      },
    ],
  }))

  onMount(() => dialog.setSize("medium"))

  return (
    <box paddingLeft={2} paddingRight={2} paddingBottom={1} gap={1}>
      <box flexDirection="row" justifyContent="space-between" gap={2}>
        <text attributes={TextAttributes.BOLD} fg={theme.text} wrapMode="none">
          Chat visibility
        </text>
        <text fg={theme.textMuted} wrapMode="none" {...onClick(() => dialog.clear())}>
          esc
        </text>
      </box>
      <scrollbox
        ref={(value: ScrollBoxRenderable) => (scroll = value)}
        height={height()}
        scrollAcceleration={scrollAcceleration()}
        renderAfter={() => {
          if (!pendingReveal) return
          pendingReveal = false
          // Scroll bounds are current only after the new rows have been laid out.
          reveal(selected())
        }}
        onSizeChange={function () {
          setListWidth(this.width)
        }}
      >
        <For each={rows()}>
          {(row, index) => {
            const current = () => selected() === index()
            const disabled = row.kind === "save" && row.action.disabled
            const state = () => mode(row)
            const count = row.count ? row.count.toLocaleString("en-US") : ""
            const indent = "name" in row ? 5 : 1
            const available = () => listWidth() - indent - 5 - (count ? count.length + 1 : 0) - (state() ? 10 : 0)
            const source = () => {
              if (!current() || row.kind === "save") return
              const scope = props.controls.source?.(row.id)
              if (!scope) return
              const label = `From ${Locale.titlecase(scope)}`
              if (row.label.length + label.length + 1 <= available()) return label
            }
            const fg = () => {
              if (disabled) return theme.textMuted
              if (current()) return theme.selectedListItemText
              return row.count === 0 && !state() ? theme.textMuted : theme.text
            }
            return (
              <box
                flexDirection="row"
                gap={1}
                height={1}
                flexShrink={0}
                paddingLeft={indent}
                paddingRight={1}
                backgroundColor={current() ? (disabled ? theme.backgroundElement : theme.primary) : undefined}
                {...onClick(() => {
                  if (row.kind !== "save" || !current()) setCursor(row)
                  toggle(row)
                })}
              >
                <text flexGrow={1} flexShrink={1} wrapMode="none" fg={fg()}>
                  {marker(row)}
                  {Locale.truncateMiddle(row.label, Math.max(1, available()))}
                </text>
                <Show when={source()}>
                  <text flexShrink={0} fg={theme.selectedListItemText} wrapMode="none">
                    {source()}
                  </text>
                </Show>
                <Show when={state()}>
                  {(value) => (
                    <text flexShrink={0} fg={current() ? theme.selectedListItemText : theme.text} wrapMode="none">
                      {Locale.titlecase(value()).padStart(9)}
                    </text>
                  )}
                </Show>
                <Show when={count}>
                  <text flexShrink={0} fg={current() ? theme.selectedListItemText : theme.textMuted}>
                    {count}
                  </text>
                </Show>
              </box>
            )
          }}
        </For>
      </scrollbox>
      <box flexShrink={0}>
        <Show when={props.save}>
          <box height={2} overflow="hidden">
            {props.save}
          </box>
        </Show>
        <text fg={theme.textMuted} wrapMode="none">
          Unsaved edits last until exit.
        </text>
        <box flexDirection="row" justifyContent="flex-end" gap={2}>
          <text fg={theme.text} wrapMode="none">
            space <span style={{ fg: theme.textMuted }}>change</span>
          </text>
          <text fg={theme.text} wrapMode="none" flexShrink={0} {...onClick(() => dialog.clear())}>
            enter <span style={{ fg: theme.textMuted }}>close</span>
          </text>
        </box>
      </box>
    </box>
  )
}
