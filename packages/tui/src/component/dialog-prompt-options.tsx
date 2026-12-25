import type { TuiPromptOptions, TuiSessionModelDefaultWrite, TuiSessionOptionRow, TuiSessionOptions } from "@opencode-ai/plugin/tui"
import { useTerminalDimensions } from "@opentui/solid"
import { createEffect, createMemo, type Accessor } from "solid-js"
import { useLocal } from "../context/local"
import { useTheme } from "../context/theme"
import { escapeBack, useDialog } from "../ui/dialog"
import { DialogSelect } from "../ui/dialog-select"
import { Locale } from "../util/locale"
import { DialogNextTurn } from "./dialog-next-turn"
import { DialogSessionModelDefault } from "./dialog-session-model-default"
import { DialogSubtaskModels } from "./dialog-subtask-models"
import type { NextTurnProfile, NextTurnState } from "./prompt/next-turn"
import {
  SpawnModelKey,
  advancedRows,
  PriorityChoices,
  readyModelDefaults,
  turnChoices,
  type AdvancedRow,
  type DefaultPromptPriority,
  type NextTurnRow,
} from "./prompt/prompt-options"
import { readySubtaskModels, SubtaskModelKey, type SubtaskModelsChoice } from "./prompt/subtask-models"

type Choice = { [K in keyof TuiPromptOptions]-?: { key: K; value: TuiPromptOptions[K] } }[keyof TuiPromptOptions]

type Props = {
  options: Accessor<TuiPromptOptions>
  defaultPriority: Accessor<DefaultPromptPriority>
  session: boolean
  /** The host's options for this prompt and session; undefined in a stock opencode, which shows this prompt's rows only. */
  catalog: Accessor<TuiSessionOptions | undefined>
  onChoose: (choice: Choice) => void
  onSession: (row: TuiSessionOptionRow, value: string) => void
  writeModelDefault?: (input: Omit<TuiSessionModelDefaultWrite, "sessionID">) => Promise<boolean>
  /** The session's owner is still answering what `writeModelDefault` may change. */
  modelDefaultsReading?: Accessor<boolean>
  /** Saves one choice of subtask models; absent when the host's source has none. */
  writeSubtaskModels?: (choice: SubtaskModelsChoice) => Promise<number | undefined>
  subtaskModelsReading?: Accessor<boolean>
  /** The session's next-turn override; absent when its owner offers none, which leaves the row out. */
  nextTurn?: {
    state: Accessor<NextTurnState | undefined>
    row: Accessor<NextTurnRow | undefined>
    write: (profile: NextTurnProfile | null) => Promise<unknown>
  }
  /** The row the cursor starts on, when the modal reopens after a choice. */
  cursor?: string
}

const rowKey = (row: AdvancedRow) =>
  row.kind === "prompt" ? `prompt.${row.key}` : row.kind === "nextTurn" ? "session.nextTurn" : row.row.key

// The prompt's advanced options: one row per option with what it is set to and why. Enter opens that
// option's choices and comes back here; a read-only row shows what it is made of. Escape in a row's own screen
// comes back here too, on that row; only Escape here closes the modal.
export function DialogAdvancedOptions(props: Props) {
  const dialog = useDialog()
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
  // A value never pushes its label off the row: it gets what the longest label leaves of the dialog, less the
  // dialog's and the row's padding.
  const valueRoom = createMemo(() => {
    const labels = Math.max(...rows().map((row) => row.title.length))
    return Math.max(8, Math.min(88, dimensions().width - 2) - 4 - 6 - 3 - labels - 2)
  })
  const reopen = (cursor: string) => dialog.replace(() => <DialogAdvancedOptions {...props} cursor={cursor} />)

  function open(row: AdvancedRow) {
    const back = () => reopen(rowKey(row))
    if (row.kind === "nextTurn") {
      const nextTurn = props.nextTurn
      if (!nextTurn) return
      dialog.replace(() => <DialogNextTurn state={nextTurn.state} write={nextTurn.write} onBack={back} />)
      return
    }
    if (row.kind === "prompt") {
      const choices = promptChoices(row.key, props.session)
      const current = choices.find((choice) => choice.value === props.options()[row.key])?.label
      return pick(row.title, choices, current, back, (choice) => {
        props.onChoose({ key: row.key, value: choice.value } as Choice)
        back()
      })
    }
    const writeSubtasks = props.writeSubtaskModels
    if (row.row.key === SubtaskModelKey && writeSubtasks) {
      if (readySubtaskModels(props.catalog())) {
        dialog.replace(() => (
          <DialogSubtaskModels models={() => readySubtaskModels(props.catalog())} write={writeSubtasks} onBack={back} />
        ))
        return
      }
      if (props.subtaskModelsReading?.()) {
        dialog.replace(() => (
          <DialogLoading title="Subtask models" loading={props.subtaskModelsReading!} onLoaded={() => open(row)} onBack={back} />
        ))
        return
      }
    }
    const defaults = () => props.catalog()?.extensions?.modelDefaults?.state
    const state = defaults()
    const writeDefault = props.writeModelDefault
    if (!state && writeDefault && props.modelDefaultsReading?.() && row.row.key === SpawnModelKey) {
      dialog.replace(() => (
        <DialogLoading title={row.title} loading={props.modelDefaultsReading!} onLoaded={() => open(row)} onBack={back} />
      ))
      return
    }
    if (state?.kind === "ready" && writeDefault) {
      const selected = readyModelDefaults(props.catalog()).find((item) => item.key === row.row.key)
      if (selected) {
        dialog.replace(() => (
          <DialogSessionModelDefault
            row={() => {
              const owner = defaults()
              if (owner?.kind === "ready" && owner.ownerEpoch === state.ownerEpoch) {
                return readyModelDefaults(props.catalog()).find((item) => item.key === selected.key)
              }
            }}
            write={(value) => writeDefault({ key: selected.key, ifOwnerEpoch: state.ownerEpoch, ifRevision: state.revision, value })}
            onBack={back}
          />
        ))
        return
      }
    }
    const choices = row.row.editable ? (row.row.choices ?? []) : []
    if (choices.length > 0) {
      const current = choices.find((choice) => choice.value === row.row.value)?.label
      return pick(row.title, choices, current, back, (choice) => {
        props.onSession(row.row, choice.value)
        back()
      })
    }
    dialog.replace(() => (
      <DialogSelect<string>
        title={`${row.title} (read-only)`}
        options={[
          { title: row.row.resolved, value: "", footer: row.row.source.label },
          ...(row.row.details ?? []).map((detail) => ({ title: detail.label, value: detail.label, footer: detail.value })),
        ]}
        bindings={escapeBack(back)}
        onSelect={back}
        footer={
          // This tab started before an update of the host's options, so only a restart makes the row editable.
          outdated(row.row.key) ? (
            <text fg={theme.warning}>Restart this tab to edit</text>
          ) : undefined
        }
      />
    ))
    dialog.setSize("large")
  }

  /** Whether the row is read-only only because this tab is too old for its owner's answer. */
  function outdated(key: string) {
    const extensions = props.catalog()?.extensions
    const state = key === SpawnModelKey ? extensions?.modelDefaults?.state : key === SubtaskModelKey ? extensions?.subtaskModels?.state : undefined
    return state?.kind === "unsupported" && state.reason === "older-engine"
  }

  function pick<T extends { label: string }>(
    title: string,
    choices: readonly T[],
    current: string | undefined,
    back: () => void,
    choose: (choice: T) => void,
  ) {
    dialog.replace(() => (
      <DialogSelect<string>
        title={title}
        current={current}
        bindings={escapeBack(back)}
        options={choices.map((choice) => ({ title: choice.label, value: choice.label }))}
        onSelect={(option) => {
          const choice = choices.find((item) => item.label === option.value)
          if (choice) choose(choice)
        }}
      />
    ))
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
      initialCursor={props.cursor}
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

// Stands in for a row's own screen until the session's owner has answered.
function DialogLoading(props: { title: string; loading: Accessor<boolean>; onLoaded: () => void; onBack: () => void }) {
  const { theme } = useTheme()
  createEffect(() => {
    if (!props.loading()) props.onLoaded()
  })
  return (
    <DialogSelect<string>
      title={props.title}
      options={[]}
      bindings={escapeBack(props.onBack)}
      emptyView={
        <box paddingLeft={4} paddingRight={4} paddingTop={1}>
          <text fg={theme.textMuted}>Loading…</text>
        </box>
      }
    />
  )
}

function promptChoices(key: keyof TuiPromptOptions, session: boolean): readonly { value: TuiPromptOptions[typeof key]; label: string }[] {
  if (key === "priority") return PriorityChoices
  return turnChoices(session)
}
