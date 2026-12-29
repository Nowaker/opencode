import type { TuiSubtaskModelPick, TuiSubtaskModelRow, TuiSubtaskModels } from "@opencode-ai/plugin/tui"
import { useTerminalDimensions } from "@opentui/solid"
import { createMemo, For, type Accessor } from "solid-js"
import { useTheme } from "../context/theme"
import { DialogSelect, type DialogSelectRef } from "../ui/dialog-select"
import { useSessionDialog } from "../ui/session-dialog"
import { useToast } from "../ui/toast"
import { Locale } from "../util/locale"
import {
  modelAndVariant,
  subtaskFooter,
  subtaskKey,
  subtaskModelLabel,
  type SubtaskModelsChoice,
} from "./prompt/subtask-models"

type Props = {
  models: Accessor<TuiSubtaskModels | undefined>
  /** Saves one choice and says how many rows it set or picks it dropped; undefined when nothing was saved. */
  write: (choice: SubtaskModelsChoice) => Promise<number | undefined>
  /** Back to the advanced options, on this row. */
  onBack: () => void
  cursor?: string
  /** The search this screen opens with, when a step back returns to it. */
  filter?: string
  visit?: Visit
}

// One visit to these screens, shared by all of them, so that a second choice waits for the first one's answer.
type Visit = { busy: boolean }

const ALL = "all"
const CLEAR = "clear"
const DEFAULT = ""
const OMO_SETTING = "Use OMO's setting"
const tables = [
  { kind: "category", heading: "Categories", all: "All categories" },
  { kind: "agent", heading: "Named agents", all: "All named agents" },
] as const
const allOf = (kind: string) => `${ALL}:${kind}`
const tableOf = (value: string) => tables.find((table) => allOf(table.kind) === value)
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`

// The models this session picked for its subtasks, one row per category and named agent, each showing what it runs on
// now. A choice is saved at once: model, then effort, for one row, a table or every row. The rows and their settings
// come from the owner; a category or agent switched off there is not listed. Escape steps back one screen.
export function DialogSubtaskModels(props: Props) {
  const dialog = useSessionDialog()
  const toast = useToast()
  const { theme } = useTheme()
  const dimensions = useTerminalDimensions()
  dialog.setSize("large")
  const visit = props.visit ?? { busy: false }
  let list: DialogSelectRef<string> | undefined
  const reopen = (cursor: string, filter = "") =>
    dialog.replace(() => (
      <DialogSubtaskModels
        models={props.models}
        write={props.write}
        onBack={props.onBack}
        visit={visit}
        cursor={cursor}
        filter={filter}
      />
    ), undefined, props.onBack)
  // What a dialog `size` columns wide has for its text, and for a row's value beside its title.
  const textRoom = (size: number) => Math.min(size, dimensions().width - 2) - 6
  const valueRoom = (size: number, title: string) => Math.max(8, textRoom(size) - 4 - 3 - title.length - 2)
  // One line, beside the "esc" in the corner: a title that wraps takes its lines from the list.
  const shortTitle = (size: number, title: string) => Locale.truncate(title, Math.max(1, textRoom(size) - 6))

  const rowsOf = (value: string) => {
    const rows = props.models()?.rows ?? []
    if (value === ALL) return rows
    const table = tableOf(value)
    return rows.filter((row) => (table ? row.kind === table.kind : subtaskKey(row) === value))
  }

  function save(cursor: string, choice: SubtaskModelsChoice, done?: (count: number) => string) {
    if (visit.busy) return
    visit.busy = true
    // An answer that comes once another screen is open moves nobody.
    const screen = dialog.stack.at(-1)
    void props.write(choice).then((count) => {
      visit.busy = false
      if (count !== undefined && done) toast.show({ message: done(count), variant: "info", duration: 4000 })
      if (dialog.stack.at(-1) === screen) reopen(cursor)
    })
  }

  function choose(value: string, initialCursor?: string, initialFilter?: string) {
    const filter = list?.filter
    let choices: DialogSelectRef<string> | undefined
    const models = props.models()
    const rows = rowsOf(value)
    if (!models || rows.length === 0) return
    const single = value === ALL || tableOf(value) ? undefined : rows[0]
    const title = value === ALL ? "all rows" : (tableOf(value)?.all.toLowerCase() ?? rows[0].name)
    const label = (pick: TuiSubtaskModelPick) => modelAndVariant(subtaskModelLabel(models, pick.model), pick.variant)
    const set = (pick: TuiSubtaskModelPick | null) =>
      save(
        value,
        { seen: models, targets: rows.map(({ kind, name }) => ({ kind, name })), pick },
        // One row shows its own change; of several, not all may be in view.
        single
          ? undefined
          : (count) =>
              pick ? `${plural(count, "row")} changed to ${label(pick)}` : `${plural(count, "pick")} cleared`,
      )
    dialog.replace(() => (
      <DialogSelect<string>
        title={shortTitle(60, `Subtask models: ${title}`)}
        current={single?.pick?.model}
        ref={(ref) => (choices = ref)}
        initialCursor={initialCursor}
        initialFilter={initialFilter}
        options={[
          ...(rows.some((row) => row.pick !== null)
            ? [
                {
                  title: OMO_SETTING,
                  value: DEFAULT,
                  footer:
                    single &&
                    modelAndVariant(
                      subtaskModelLabel(models, single.setting.model),
                      single.setting.variant,
                      valueRoom(60, OMO_SETTING),
                    ),
                },
              ]
            : []),
          ...models.models.map((model) => ({ title: model.label, value: model.id, category: model.id.split("/")[0] })),
        ]}
        footer={single && note(models, single)}
        onSelect={(option) => {
          if (option.value === DEFAULT) return set(null)
          const variants = models.models.find((model) => model.id === option.value)?.variants ?? []
          if (variants.length === 0) return set({ model: option.value, variant: null })
          const own = single?.pick?.model === option.value ? (single.pick.variant ?? DEFAULT) : undefined
          const typed = choices?.filter
          dialog.replace(() => (
            <DialogSelect<string>
              title={shortTitle(60, `${title}: ${subtaskModelLabel(models, option.value)}`)}
              current={own}
              options={[
                { title: "Model's default", value: DEFAULT },
                ...variants.map((variant) => ({ title: variant, value: variant })),
              ]}
              onSelect={(variant) => set({ model: option.value, variant: variant.value || null })}
            />
          ), undefined, () => choose(value, option.value, typed))
        }}
      />
    ), undefined, () => reopen(value, filter))
  }

  /** What the row's own screen says about it beside the choices. */
  function note(models: TuiSubtaskModels, row: TuiSubtaskModelRow) {
    const lines = [
      ...(row.pick && !row.pickUsable
        ? [
            `your pick: ${modelAndVariant(subtaskModelLabel(models, row.pick.model), row.pick.variant)}, not available here`,
          ]
        : []),
      ...(row.unavailable === undefined ? [] : [`No subtask can start on OMO's setting now: ${row.unavailable}`]),
    ]
    return lines.length > 0 ? <Notes lines={lines} width={textRoom(60)} /> : undefined
  }

  const options = createMemo(() => {
    const models = props.models()
    if (!models) return []
    const drops = models.rows.filter((row) => row.pick !== null).length + models.otherPicks
    return [
      ...(models.rows.length > 0 ? [{ title: "All rows", value: ALL, footer: "choose a model" }] : []),
      ...(drops > 0 ? [{ title: "Clear all", value: CLEAR, footer: plural(drops, "pick") }] : []),
      ...tables.flatMap((table) => {
        const rows = models.rows.filter((row) => row.kind === table.kind)
        if (rows.length === 0) return []
        return [
          { title: table.all, value: allOf(table.kind), category: table.heading, footer: "choose a model" },
          ...rows.map((row) => ({
            title: row.name,
            value: subtaskKey(row),
            category: table.heading,
            footer: subtaskFooter(models, row, valueRoom(88, row.name)),
            ...(row.pick ? { gutter: () => <text fg={theme.warning}>•</text> } : {}),
          })),
        ]
      }),
    ]
  })

  return (
    <DialogSelect<string>
      title="Subtask models"
      ref={(ref) => (list = ref)}
      initialCursor={props.cursor}
      initialFilter={props.filter}
      options={options()}
      emptyView={
        props.models() ? undefined : (
          <box paddingLeft={4} paddingRight={4} paddingTop={1}>
            <text fg={theme.textMuted}>The session's owner is not available; nothing to edit.</text>
          </box>
        )
      }
      footer={
        props.models() ? (
          <Notes
            width={textRoom(88)}
            lines={
              props.models()!.notApplied === undefined
                ? [
                    "• your pick, in this session only. The rest is OMO's setting.",
                    "A subtask that asks for a provider ignores your picks.",
                  ]
                : [`Your picks don't count in this session: ${props.models()!.notApplied}`]
            }
          />
        ) : undefined
      }
      onSelect={(option) => {
        const seen = props.models()
        if (option.value === CLEAR && seen)
          return save(ALL, { seen, targets: "all", pick: null }, (count) => `${plural(count, "pick")} cleared`)
        choose(option.value)
      }}
    />
  )
}

// Below this many lines the terminal has no room for more than one line of notes and a row of the list.
const SHORT_TERMINAL = 20

function Notes(props: { lines: readonly string[]; width: number }) {
  const { theme } = useTheme()
  const dimensions = useTerminalDimensions()
  const width = () => Math.max(1, props.width)
  const lines = () =>
    dimensions().height < SHORT_TERMINAL
      ? props.lines.slice(0, 1).map((line) => Locale.truncate(line, width()))
      : props.lines
  return (
    <box width={width()} flexDirection="column">
      <For each={lines()}>{(line) => <text fg={theme.textMuted}>{line}</text>}</For>
    </box>
  )
}
