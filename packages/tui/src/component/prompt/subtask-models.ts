import type {
  TuiSessionOptions,
  TuiSessionOptionsSource,
  TuiSubtaskModelRow,
  TuiSubtaskModels,
  TuiSubtaskModelsWrite,
  TuiSubtaskTarget,
} from "@opencode-ai/plugin/tui"
import { batch, createSignal, onCleanup, type Accessor } from "solid-js"
import { errorMessage } from "../../util/error"
import { Locale } from "../../util/locale"

/** The host's read-only row for subtasks, which these models take the place of once the owner lists them. */
export const SubtaskModelKey = "session.subtaskModel"

/** `seen` is the list the person chose from: the owner refuses the choice once its picks or its rows are others. */
export type SubtaskModelsChoice = Pick<TuiSubtaskModelsWrite, "targets" | "pick"> & { seen: TuiSubtaskModels }
type Extension = NonNullable<TuiSessionOptions["extensions"]>["subtaskModels"]

export function readySubtaskModels(options: TuiSessionOptions | undefined): TuiSubtaskModels | undefined {
  const state = options?.extensions?.subtaskModels?.state
  return state?.kind === "ready" ? state : undefined
}

export const subtaskKey = (target: TuiSubtaskTarget) => `${target.kind}:${target.name}`

/** Whether the row's subtasks run on this session's pick. */
export const pickCounts = (models: TuiSubtaskModels, row: TuiSubtaskModelRow) =>
  row.pick !== null && row.pickUsable && models.notApplied === undefined

export function subtaskModelLabel(models: TuiSubtaskModels, id: string | null) {
  if (id === null) return "OpenCode's default"
  return models.models.find((item) => item.id === id)?.label ?? id
}

/** A model and its variant in `room` columns. The model is shortened, never the variant. */
export function modelAndVariant(model: string, variant: string | null, room = Number.POSITIVE_INFINITY) {
  if (variant === null) return Locale.truncate(model, room)
  return `${Locale.truncate(model, Math.max(1, room - variant.length - 1))} ${variant}`
}

/** What the row's subtasks run on now. */
export function subtaskFooter(models: TuiSubtaskModels, row: TuiSubtaskModelRow, room?: number) {
  const runs: { model: string | null; variant: string | null } =
    row.pick && pickCounts(models, row) ? row.pick : row.setting
  if (row.unavailable !== undefined && runs === row.setting) return "can't run now"
  return modelAndVariant(subtaskModelLabel(models, runs.model), runs.variant, room)
}

const picked = (models: TuiSubtaskModels) => models.rows.filter((row) => row.pick !== null)

export function subtaskSummary(models: TuiSubtaskModels) {
  const count = picked(models).length
  return { text: count === 0 ? "OMO's settings" : `${count} of ${models.rows.length} picked`, changed: count > 0 }
}

/** How the prompt line names the picks: `session subtask models 2`, or that none of them is used here. */
export function subtaskModelsChange(models: TuiSubtaskModels) {
  const rows = picked(models)
  if (rows.length === 0) return []
  return [`session subtask models ${rows.length}${rows.some((row) => pickCounts(models, row)) ? "" : " not used"}`]
}

/** The owner's subtask models for the prompt's session: asked, kept until the next answer, and written. */
export function createSubtaskModels<T extends { source?: TuiSessionOptionsSource }>(input: {
  target: Accessor<T>
  onSaved: () => void
  onFailure: (message: string) => void
}) {
  const [result, setResult] = createSignal<{ target: T; value: Extension }>()
  const [reading, setReading] = createSignal(false)
  let epoch = 0
  onCleanup(() => {
    epoch++
    setReading(false)
  })
  const value = () => (result()?.target === input.target() ? result()?.value : undefined)

  function refresh(target: T, sessionID: string) {
    const read = target.source?.readSubtaskModels
    const own = ++epoch
    setReading(Boolean(read))
    if (!read) return
    void read({ sessionID })
      .catch(() => undefined)
      .then((catalog) => {
        if (own !== epoch) return
        batch(() => {
          setResult({ target, value: catalog?.sessionID === sessionID ? catalog.extensions?.subtaskModels : undefined })
          setReading(false)
        })
      })
  }

  /** How many picks the choice changed; undefined when nothing was saved, which `onFailure` explained. */
  async function write(target: T, sessionID: string, choice: SubtaskModelsChoice): Promise<number | undefined> {
    const save = target.source?.writeSubtaskModels
    const state = target === input.target() ? value()?.state : undefined
    if (!save || state?.kind !== "ready") {
      // Another session or tab took this one's place under the open screen.
      input.onFailure("The session's owner is not available, so nothing was saved. Open Advanced options again.")
      return
    }
    ++epoch
    setReading(false)
    try {
      const reply = await save({
        sessionID,
        key: "session.subtaskModels",
        ifOwnerEpoch: choice.seen.ownerEpoch,
        ifRevision: choice.seen.revision,
        targets: choice.targets,
        pick: choice.pick,
      })
      if (target !== input.target()) return
      const saved = reply.catalog?.sessionID === sessionID ? reply.catalog.extensions?.subtaskModels : undefined
      if (saved) setResult({ target, value: saved })
      else refresh(target, sessionID)
      if (reply.kind === "ready") {
        input.onSaved()
        return saved?.changed ?? 0
      }
      input.onFailure(
        reply.error === "stale_revision"
          ? "The subtask models were changed elsewhere, so nothing was saved. The list shows what holds now."
          : "The session's tab changed, so nothing was saved. Choose again.",
      )
    } catch (error) {
      if (target !== input.target()) return
      // The owner may have saved it and only the answer was lost.
      refresh(target, sessionID)
      input.onFailure(errorMessage(error))
    }
  }

  return { value, reading, refresh, write }
}
