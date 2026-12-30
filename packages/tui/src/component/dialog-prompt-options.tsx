import type { TuiPromptOptions, TuiSessionModelDefaultWrite, TuiSessionOptionRow, TuiSessionOptions } from "@opencode-ai/plugin/tui"
import { useTerminalDimensions } from "@opentui/solid"
import { createEffect, createMemo, type Accessor } from "solid-js"
import { useLocal } from "../context/local"
import { useTheme } from "../context/theme"
import { DialogSelect, type DialogSelectRef } from "../ui/dialog-select"
import { useSessionDialog } from "../ui/session-dialog"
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
  /** The search the list opens with, when a step back returns to it. */
  filter?: string
}

// Vibeterm's detail on the Spawn row for the sessions a saved choice does not reach (opencode-tools `_lib/session-options`).
const COORDINATOR_SESSIONS = "[coordinator] sessions"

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
    const writeSubtasks = props.writeSubtaskModels
    if (row.row.key === SubtaskModelKey && writeSubtasks) {
      if (readySubtaskModels(props.catalog())) {
        dialog.replace(() => (
          <DialogSubtaskModels models={() => readySubtaskModels(props.catalog())} write={writeSubtasks} onBack={back} />
        ), undefined, back)
        return
      }
      if (props.subtaskModelsReading?.()) {
        dialog.replace(() => (
          <DialogLoading title="Subtask models" loading={props.subtaskModelsReading!} onLoaded={() => open(row)} />
        ), undefined, back)
        return
      }
    }
    const defaults = () => props.catalog()?.extensions?.modelDefaults?.state
    const state = defaults()
    const writeDefault = props.writeModelDefault
    if (!state && writeDefault && props.modelDefaultsReading?.() && row.row.key === SpawnModelKey) {
      dialog.replace(() => (
        <DialogLoading title={row.title} loading={props.modelDefaultsReading!} onLoaded={() => open(row)} />
      ), undefined, back)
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
            coordinators={row.row.details?.find((detail) => detail.label === COORDINATOR_SESSIONS)?.value}
            onBack={back}
          />
        ), undefined, back)
        return
      }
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
          ...(row.row.details ?? []).map((detail) => ({
            title: detail.label,
            value: detail.label,
            // A value the label leaves no room for goes below it, whole.
            ...(detail.label.length + detail.value.length + 2 <= detailWidth() ? { footer: detail.value } : { details: wrap(detail.value, detailWidth()) }),
          })),
        ]}
        onSelect={back}
        footer={blocked(row.row.key) ? <text fg={theme.warning}>{blocked(row.row.key)}</text> : undefined}
      />
    ), undefined, back)
    dialog.setSize("large")
  }

  // What a line of details may take, as DialogSelect draws it.
  const detailWidth = () => Math.min(76, wide() - 12)

  /** Why the row is read-only although a session's owner can offer to edit it. */
  function blocked(key: string) {
    const extensions = props.catalog()?.extensions
    const state = key === SpawnModelKey ? extensions?.modelDefaults?.state : key === SubtaskModelKey ? extensions?.subtaskModels?.state : undefined
    if (state?.kind !== "unsupported") return
    // This tab started before an update of the host's options, so only a restart makes the row editable.
    if (state.reason === "older-engine") return "Restart this tab to edit"
    if (state.reason === "owner-unavailable") return "This session's tab isn't answering, so nothing can be changed now"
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

/** `text` in lines of at most `width` columns, broken between words. */
function wrap(text: string, width: number) {
  return text.split(" ").reduce<string[]>((lines, word) => {
    const last = lines.at(-1)
    return last !== undefined && last.length + word.length < width ? [...lines.slice(0, -1), `${last} ${word}`] : [...lines, word]
  }, [])
}

// Stands in for a row's own screen until the session's owner has answered.
function DialogLoading(props: { title: string; loading: Accessor<boolean>; onLoaded: () => void }) {
  const { theme } = useTheme()
  createEffect(() => {
    if (!props.loading()) props.onLoaded()
  })
  return (
    <DialogSelect<string>
      title={props.title}
      options={[]}
      emptyView={
        <box paddingLeft={4} paddingRight={4} paddingTop={1}>
          <text fg={theme.textMuted}>Loading…</text>
        </box>
      }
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
