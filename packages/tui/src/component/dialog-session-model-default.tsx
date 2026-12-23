import type { TuiSessionModelDefaultProfile, TuiSessionModelDefaultRow } from "@opencode-ai/plugin/tui"
import { createMemo, type Accessor } from "solid-js"
import { useTheme } from "../context/theme"
import { escapeBack, useDialog } from "../ui/dialog"
import { DialogSelect } from "../ui/dialog-select"

type Field = "agent" | "model" | "variant" | "save" | "inherit"
type Draft = { agent: string | null; model: string | null; variant: string | null }
// One visit to the editor, shared by all of its screens: a write that answers after the user left, or after they
// opened another screen, must not pull them back to where they were.
type Visit = { step: number; left: boolean; busy: boolean }

type Props = {
  row: Accessor<TuiSessionModelDefaultRow | undefined>
  /** Saves the profile, or drops it with null. False: refused or stale; the owner's catalog is already re-read. */
  write: (profile: TuiSessionModelDefaultProfile | null) => Promise<boolean>
  /** For a subtask default: the categories that run on it, as the host's catalog names them. */
  categories?: string
  /** Back to the advanced options, on this row. */
  onBack: () => void
  draft?: Draft
  cursor?: Field
  visit?: Visit
}

const DEFAULT = ""

// A spawn or subtask model default's own screen, opened from its row in the advanced options. Agent, model and
// variant are edited as a draft and kept only by Save, because a profile without a model cannot be saved; Inherit
// drops the saved profile. Both go back to the advanced options once the owner applies them, and so does a refusal,
// since the owner's revision this visit started from is then stale. The choices are the owner's catalog only: a saved agent or model it no longer offers is
// shown as it was saved, marked unavailable, and is never offered. Escape steps back one screen, keeping the draft:
// from a part's choices to here, on that part, and from here to the advanced options, where the draft is dropped.
export function DialogSessionModelDefault(props: Props) {
  const dialog = useDialog()
  const { theme } = useTheme()
  const visit = props.visit ?? { step: 0, left: false, busy: false }
  const draft = createMemo(() => props.draft ?? fromStored(props.row()?.stored ?? null))
  const title = createMemo(() => (props.row()?.key === "session.subtaskModel" ? "Subtask model" : "Spawn model"))
  const agentLabel = (id: string) => props.row()?.agents.find((agent) => agent.id === id)?.label
  const model = (id: string | null) => props.row()?.models.find((item) => item.id === id)
  const variants = (id: string | null) => model(id)?.variants ?? []

  function open(next: { draft?: Draft; cursor?: Field }) {
    visit.step++
    dialog.replace(() => (
      <DialogSessionModelDefault
        row={props.row}
        write={props.write}
        categories={props.categories}
        onBack={props.onBack}
        visit={visit}
        draft={next.draft}
        cursor={next.cursor}
      />
    ))
  }

  function leave() {
    visit.left = true
    visit.step++
    props.onBack()
  }

  function save(profile: TuiSessionModelDefaultProfile | null, done: () => void) {
    if (visit.busy) return
    visit.busy = true
    const step = visit.step
    void props
      .write(profile)
      .then(
        (applied) => applied,
        () => false,
      )
      .then((applied) => {
        visit.busy = false
        if (visit.left || visit.step !== step || dialog.stack.length === 0) return
        // A refusal or a stale revision goes back to the advanced options, which show what the owner now holds.
        if (!applied) return leave()
        done()
      })
  }

  function pickAgent() {
    const value = draft()
    dialog.replace(() => (
      <DialogSelect<string>
        title={`${title()}: agent`}
        current={value.agent ?? DEFAULT}
        bindings={escapeBack(() => open({ draft: value, cursor: "agent" }))}
        options={[
          { title: "Tool's default", value: DEFAULT },
          ...(props.row()?.agents ?? []).map((agent) => ({ title: agent.label, value: agent.id })),
        ]}
        onSelect={(option) => open({ draft: { ...value, agent: option.value || null }, cursor: "agent" })}
      />
    ))
  }

  function pickModel() {
    const value = draft()
    dialog.replace(() => (
      <DialogSelect<string>
        title={`${title()}: model`}
        current={value.model ?? undefined}
        bindings={escapeBack(() => open({ draft: value, cursor: "model" }))}
        options={(props.row()?.models ?? []).map((item) => ({
          title: item.label,
          value: item.id,
          footer: item.label === item.id ? undefined : item.id,
        }))}
        onSelect={(option) => {
          // A variant the new model does not have would make the profile unusable, so it goes with the old model.
          const variant = value.variant !== null && variants(option.value).includes(value.variant) ? value.variant : null
          open({ draft: { ...value, model: option.value, variant }, cursor: "model" })
        }}
      />
    ))
  }

  function pickVariant() {
    const value = draft()
    dialog.replace(() => (
      <DialogSelect<string>
        title={`${title()}: variant`}
        current={value.variant ?? DEFAULT}
        bindings={escapeBack(() => open({ draft: value, cursor: "variant" }))}
        options={[
          // Auto-switch moves a turn only from an explicit variant.
          { title: "Model's default", value: DEFAULT, footer: "auto-switch stays off" },
          ...variants(value.model).map((variant) => ({ title: variant, value: variant })),
        ]}
        onSelect={(option) => open({ draft: { ...value, variant: option.value || null }, cursor: "variant" })}
      />
    ))
  }

  const options = createMemo(() => {
    const row = props.row()
    if (!row) return []
    const value = draft()
    const agent = value.agent
    const marked = (shown: string, available: boolean) => (available ? shown : `${shown} (unavailable)`)
    const agentShown = agent === null ? "Tool's default" : (agentLabel(agent) ?? agent)
    const modelShown = value.model === null ? "Choose a model" : (model(value.model)?.label ?? value.model)
    const savable =
      model(value.model) !== undefined &&
      (agent === null || agentLabel(agent) !== undefined) &&
      (value.variant === null || variants(value.model).includes(value.variant))
    return [
      { title: "Agent", value: "agent" as Field, footer: marked(agentShown, agent === null || agentLabel(agent) !== undefined) },
      { title: "Model", value: "model" as Field, footer: marked(modelShown, value.model === null || model(value.model) !== undefined) },
      ...(value.model !== null && (variants(value.model).length > 0 || value.variant !== null)
        ? [
            {
              title: "Variant",
              value: "variant" as Field,
              footer: marked(value.variant ?? "Model's default", value.variant === null || variants(value.model).includes(value.variant)),
            },
          ]
        : []),
      ...(savable && !same(value, row.stored)
        ? [{ title: "Save", value: "save" as Field, footer: <span style={{ fg: theme.textMuted }}>Unsaved changes</span> }]
        : []),
      ...(row.stored
        ? [{ title: "Inherit", value: "inherit" as Field, footer: <span style={{ fg: theme.textMuted }}>Drop the saved choice</span> }]
        : []),
    ]
  })

  return (
    <DialogSelect<Field>
      title={title()}
      initialCursor={props.cursor}
      bindings={escapeBack(leave)}
      options={options()}
      emptyView={
        <box paddingLeft={4} paddingRight={4} paddingTop={1}>
          <text fg={theme.textMuted}>The session's owner is not available; nothing to edit.</text>
        </box>
      }
      footer={
        props.row() ? (
          <text fg={theme.textMuted}>
            {/* A category's own model, and the built-in categories tied to one, come before a subtask default. */}
            {props.row()!.key === "session.subtaskModel"
              ? `Used by categories without their own model${props.categories ? `:\n${props.categories}` : ""}\n`
              : ""}
            In effect: {props.row()!.resolved.label} · {props.row()!.resolved.source.label}
          </text>
        ) : undefined
      }
      onSelect={(option) => {
        // An owner that cannot run a saved model offers nothing to pick: the saved one is only shown and dropped.
        if (option.value !== "inherit" && props.row()?.models.length === 0) return
        if (option.value === "agent") return pickAgent()
        if (option.value === "model") return pickModel()
        if (option.value === "variant") return pickVariant()
        if (option.value === "inherit") return save(null, leave)
        const value = draft()
        if (value.model === null) return
        save({ agent: value.agent, model: value.model, variant: value.variant }, leave)
      }}
    />
  )
}

function fromStored(stored: TuiSessionModelDefaultProfile | null): Draft {
  return { agent: stored?.agent ?? null, model: stored?.model ?? null, variant: stored?.variant ?? null }
}

function same(draft: Draft, stored: TuiSessionModelDefaultProfile | null) {
  const saved = fromStored(stored)
  return draft.agent === saved.agent && draft.model === saved.model && draft.variant === saved.variant
}
