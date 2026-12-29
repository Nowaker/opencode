import type { TuiPromptOptions, TuiSessionOptionRow, TuiSessionOptions } from "@opencode-ai/plugin/tui"
import { useTerminalDimensions } from "@opentui/solid"
import { createMemo, type Accessor } from "solid-js"
import { useLocal } from "../context/local"
import { useTheme } from "../context/theme"
import { DialogSelect, type DialogSelectRef } from "../ui/dialog-select"
import { useSessionDialog } from "../ui/session-dialog"
import { Locale } from "../util/locale"
import { DialogNextTurn } from "./dialog-next-turn"
import type { NextTurnProfile, NextTurnState } from "./prompt/next-turn"
import {
  advancedRows,
  PriorityChoices,
  turnChoices,
  type AdvancedRow,
  type DefaultPromptPriority,
  type NextTurnRow,
} from "./prompt/prompt-options"

type Choice = { [K in keyof TuiPromptOptions]-?: { key: K; value: TuiPromptOptions[K] } }[keyof TuiPromptOptions]

type Props = {
  options: Accessor<TuiPromptOptions>
  defaultPriority: Accessor<DefaultPromptPriority>
  session: boolean
  /** The host's options for this prompt and session; undefined in a stock opencode, which shows this prompt's rows only. */
  catalog: Accessor<TuiSessionOptions | undefined>
  onChoose: (choice: Choice) => void
  onSession: (row: TuiSessionOptionRow, value: string) => void
  /** The session's next-turn override; absent when its owner offers none, which leaves the row out. */
  nextTurn?: {
    state: Accessor<NextTurnState | undefined>
    row: Accessor<NextTurnRow | undefined>
    write: (profile: NextTurnProfile | null) => Promise<unknown>
  }
  /** The row the cursor starts on, when the modal reopens after a choice. */
  cursor?: string
  /** The search the list opens with, when a step back returns to it. */
  filter?: string
}

const rowKey = (row: AdvancedRow) =>
  row.kind === "prompt" ? `prompt.${row.key}` : row.kind === "nextTurn" ? "session.nextTurn" : row.row.key

// The prompt's advanced options: one row per option with what it is set to and why. Enter opens that
// option's choices and comes back here, as Escape does; a read-only row shows what it is made of.
export function DialogAdvancedOptions(props: Props) {
  const dialog = useSessionDialog()
  const { theme } = useTheme()
  const local = useLocal()
  const dimensions = useTerminalDimensions()
  // Values such as `inherit · Sisyphus - ultraworker · anthropic/claude-opus-5-5 high` need the wide dialog.
  dialog.setSize("large")
  const rows = createMemo(() =>
    advancedRows({
      options: props.options(),
      defaultPriority: props.defaultPriority(),
      session: props.session,
      catalog: props.catalog(),
      nextTurn: props.nextTurn?.row(),
    }),
  )
  const wide = () => Math.min(88, dimensions().width - 2)
  // A value never pushes its label off the row: it gets what the longest label leaves of the dialog, less the
  // dialog's and the row's padding.
  const valueRoom = createMemo(() => {
    const labels = Math.max(...rows().map((row) => row.title.length))
    return Math.max(8, wide() - 4 - 6 - 3 - labels - 2)
  })
  let list: DialogSelectRef<string> | undefined
  const reopen = (cursor: string, filter = "") =>
    dialog.replace(() => <DialogAdvancedOptions {...props} cursor={cursor} filter={filter} />)

  // Every row's edit goes through here, so a picker for a row that is read-only today (the models) drops in as
  // choices from the host, or as one more branch.
  function open(row: AdvancedRow) {
    const filter = list?.filter
    // A step back finds the list as it was left; after a choice it starts over, on the row that changed.
    const back = () => reopen(rowKey(row), filter)
    const done = () => reopen(rowKey(row))
    if (row.kind === "nextTurn") {
      const nextTurn = props.nextTurn
      if (!nextTurn) return
      dialog.replace(() => <DialogNextTurn state={nextTurn.state} write={nextTurn.write} onBack={back} onCleared={done} />, undefined, back)
      return
    }
    if (row.kind === "prompt") {
      const choices = promptChoices(row.key, props.session, props.catalog())
      const current = choices.find((choice) => choice.value === props.options()[row.key])?.label
      return pick(row.title, choices, current, back, (choice) => {
        props.onChoose({ key: row.key, value: choice.value } as Choice)
        done()
      })
    }
    const choices = row.row.editable ? (row.row.choices ?? []) : []
    if (choices.length > 0) {
      const current = choices.find((choice) => choice.value === row.row.value)?.label
      return pick(row.title, choices, current, back, (choice) => {
        props.onSession(row.row, choice.value)
        done()
      })
    }
    dialog.replace(() => (
      <DialogSelect<string>
        title={`${row.title} (read-only)`}
        options={[
          { title: row.row.resolved, value: "", footer: row.row.source.label },
          ...(row.row.details ?? []).map((detail) => ({ title: detail.label, value: detail.label, footer: detail.value })),
        ]}
        onSelect={back}
      />
    ), undefined, back)
    dialog.setSize("large")
  }

  // A choice such as "As the settings say" is followed by what it comes to now, dimmed; that needs the wide dialog too.
  function pick<T extends { label: string; detail?: string }>(
    title: string, choices: readonly T[], current: string | undefined, back: () => void, choose: (choice: T) => void,
  ) {
    dialog.replace(() => (
      <DialogSelect<string>
        title={title}
        current={current}
        options={choices.map((choice) => ({
          title: choice.label,
          value: choice.label,
          description: choice.detail && `  ${Locale.truncate(choice.detail, Math.max(8, wide() - 14 - choice.label.length))}`,
          dimDescription: true,
        }))}
        onSelect={(option) => {
          const choice = choices.find((item) => item.label === option.value)
          if (choice) choose(choice)
        }}
      />
    ), undefined, back)
    if (choices.some((choice) => choice.detail)) dialog.setSize("large")
  }

  // A changed value shows in the warning color, except the next-turn override: an agent's own color can be the warning
  // color, so there the agent keeps its color and the model and status words ("· until used") stay in muted text.
  function footer(row: AdvancedRow) {
    const text = Locale.truncate(row.footer, valueRoom())
    if (row.kind === "nextTurn") {
      if (!row.agent || !text.startsWith(row.agent.title)) return text
      return (
        <span>
          <span style={{ fg: local.agent.color(row.agent.name) }}>{row.agent.title}</span>
          {text.slice(row.agent.title.length)}
        </span>
      )
    }
    return row.changed ? <span style={{ fg: theme.warning }}>{text}</span> : text
  }

  return (
    <DialogSelect<string>
      title="Advanced options"
      ref={(ref) => (list = ref)}
      initialCursor={props.cursor}
      initialFilter={props.filter}
      options={rows().map((row) => ({
        title: row.title,
        value: rowKey(row),
        category: row.kind === "prompt" ? "This prompt" : props.session ? "This session" : "New session",
        footer: footer(row),
      }))}
      onSelect={(option) => {
        const row = rows().find((item) => rowKey(item) === option.value)
        if (row) open(row)
      }}
    />
  )
}

function promptChoices(
  key: keyof TuiPromptOptions, session: boolean, catalog: TuiSessionOptions | undefined,
): readonly { value: TuiPromptOptions[typeof key]; label: string; detail?: string }[] {
  if (key === "priority") return PriorityChoices
  const host = catalog?.rows.find((row) => row.key === `prompt.${key}`)?.choices
  // The host names the choice this prompt has when nothing is picked; here it is `undefined`.
  const unpicked = session ? "session" : "inherit"
  return turnChoices(session).map((choice) => ({
    ...choice,
    detail: host?.find((item) => item.value === (choice.value ?? unpicked))?.detail,
  }))
}
