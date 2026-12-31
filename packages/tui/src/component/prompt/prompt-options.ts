import type { TuiPromptOptions, TuiSessionModelDefaultRow, TuiSessionOptionRow, TuiSessionOptions } from "@opencode-ai/plugin/tui"
import { isRecord } from "../../util/record"
import { readySubtaskModels, SubtaskModelKey, subtaskModelsChange, subtaskSummary } from "./subtask-models"

// One prompt's own priority, auto-switch and auto-return, in the prompt's advanced options modal. The
// vocabulary is Vibeterm's per-prompt options (opencode-tools `_lib/prompt-options/wire.ts`), sent as
// the prompt's `promptOptions`: the engine applies `autoSwitch` and `autoReturn` to that turn only, and
// stores `priority` without acting on it.

export type PromptPriority = NonNullable<TuiPromptOptions["priority"]>
export type DefaultPromptPriority = Exclude<PromptPriority, "now">
export type TurnChoice = NonNullable<TuiPromptOptions["autoSwitch"]>

export const DefaultPromptPriority: DefaultPromptPriority = "P1"

export const PriorityChoices: readonly { value: PromptPriority; label: string }[] = [
  { value: "P0", label: "P0 urgent" },
  { value: "P1", label: "P1 high" },
  { value: "P2", label: "P2 normal" },
  { value: "P3", label: "P3 low" },
  { value: "now", label: "Now" },
]

// `undefined` is "the session's saved choice". A new session has none, so there it is the rules and
// defaults, the same as `inherit`, and only one of the two is offered.
export function turnChoices(session: boolean): readonly { value: TurnChoice | undefined; label: string }[] {
  return [
    ...(session ? [{ value: undefined, label: "Session" }] : []),
    { value: session ? ("inherit" as const) : undefined, label: "Inherit" },
    { value: "on", label: "On" },
    { value: "off", label: "Off" },
  ]
}

/** Each choice that differs from its default, as the summary line names it: `P0 · auto-switch off`. */
export function changedPromptOptions(options: TuiPromptOptions, defaultPriority: DefaultPromptPriority) {
  return [
    ...(options.priority === undefined || options.priority === defaultPriority ? [] : [options.priority]),
    ...(options.autoSwitch === undefined ? [] : [`auto-switch ${options.autoSwitch}`]),
    ...(options.autoReturn === undefined ? [] : [`auto-return ${options.autoReturn}`]),
  ]
}

/** The prompt request's `promptOptions`: the choices made, with the priority always named. */
export function promptOptionsRequest(options: TuiPromptOptions, defaultPriority: DefaultPromptPriority) {
  return { promptOptions: { ...options, priority: options.priority ?? defaultPriority } }
}

/** Options as a composer hands them over: anything outside the vocabulary is dropped, not refused. */
export function readPromptOptions(value: TuiPromptOptions | undefined): TuiPromptOptions {
  const priority = PriorityChoices.find((choice) => choice.value === value?.priority)?.value
  const choice = (item: unknown) => (["inherit", "on", "off"] as const).find((known) => known === item)
  const autoSwitch = choice(value?.autoSwitch)
  const autoReturn = choice(value?.autoReturn)
  return {
    ...(priority && { priority }),
    ...(autoSwitch && { autoSwitch }),
    ...(autoReturn && { autoReturn }),
  }
}

export type OptionsSummaryMode = "always" | "changed" | "never"

/** Whether the prompt's agent/model line ends with Advanced (tui.json `prompt.options_summary`). */
export function showsOptionsSummary(mode: OptionsSummaryMode | undefined, changed: readonly string[]) {
  if (mode === "always") return true
  if (mode === "never") return false
  return changed.length > 0
}

// In CP437 as well as every monospace font, so the Linux console draws it too and it needs no fallback.
const AdvancedGlyph = "≡"

export type AdvancedPart = { text: string; tone: "name" | "changed" | "key" }

/**
 * Advanced as the prompt's agent/model line ends with it, one space between parts: `≡ Advanced ctrl+o`, or
 * `≡ Advanced P0 · auto-switch off ctrl+o`. In a tight line the changes shorten first, then the word goes, then the
 * key; without room for the glyph, nothing is left.
 */
export function advancedLine(
  changed: readonly string[],
  key: string | undefined,
  room: number,
  width: (text: string) => number,
): AdvancedPart[] {
  const name = (text: string): AdvancedPart => ({ text, tone: "name" })
  const list = (count: number): AdvancedPart[] =>
    changed.length === 0
      ? []
      : [{ text: [...changed.slice(0, count), ...(count < changed.length ? ["…"] : [])].join(" · "), tone: "changed" }]
  const hint: AdvancedPart[] = key ? [{ text: key, tone: "key" }] : []
  const forms = [
    ...Array.from({ length: changed.length + 1 }, (_, cut) => [
      name(`${AdvancedGlyph} Advanced`),
      ...list(changed.length - cut),
      ...hint,
    ]),
    [name(AdvancedGlyph), ...list(0), ...hint],
    [name(AdvancedGlyph), ...list(0)],
  ]
  return forms.find((parts) => advancedWidth(parts, width) <= room) ?? []
}

export function advancedWidth(parts: readonly AdvancedPart[], width: (text: string) => number) {
  return width(parts.map((part) => part.text).join(" "))
}

/**
 * The session's own changed options, as the summary names them after the prompt's: `session priority low`. A saved
 * model default is only named, `session spawn model`, because its value would take most of the line, and of the
 * subtask models only how many are picked, `session subtask models 2`.
 */
export function changedSessionOptions(options: TuiSessionOptions | undefined) {
  const defaults = readyModelDefaults(options)
  const subtasks = readySubtaskModels(options)
  return (options?.rows ?? []).flatMap((row) => {
    if (row.scope !== "session") return []
    if (row.key === SubtaskModelKey && subtasks) return subtaskModelsChange(subtasks)
    const name = `session ${row.label.toLowerCase().replace(/^session /, "")}`
    const saved = defaults.find((item) => item.key === row.key)
    if (saved) return saved.stored ? [saved.resolved.source.kind === "session" ? name : `${name} not used`] : []
    return row.changed ? [`${name} ${row.value ?? row.resolved.toLowerCase()}`] : []
  })
}

/** The model defaults this TUI can edit. An owner may list others, such as one for subtasks; their rows stay read-only. */
export function readyModelDefaults(options: TuiSessionOptions | undefined): readonly TuiSessionModelDefaultRow[] {
  const state = options?.extensions?.modelDefaults?.state
  return state?.kind === "ready" ? state.rows.filter((row) => row.key === SpawnModelKey) : []
}

export const SpawnModelKey = "session.spawnModel"

type EngineToggle = { text: string; detail?: string }

/**
 * The session's auto-switch and auto-return rows as this TUI's engine reports them, for a host whose options
 * source does not supply them (a stock opencode has none). A host's row of the same key wins: it can name the
 * rule or default behind the value.
 */
export function withEngineSessionRows(
  catalog: TuiSessionOptions | undefined,
  engine: { sessionID: string; autoSwitch: EngineToggle; autoReturn?: EngineToggle; preference?: TurnChoice; returnPreference?: TurnChoice },
): TuiSessionOptions {
  const row = (key: string, label: string, toggle: EngineToggle, preference: TurnChoice | undefined): TuiSessionOptionRow => {
    const resolved = toggle.text.replace(/^Auto-(switch|return): /, "")
    return {
      key,
      scope: "session",
      label,
      value: preference ?? null,
      resolved,
      source: { kind: "engine", label: toggle.detail ?? "" },
      summary: toggle.detail ? `${resolved} · ${toggle.detail}` : resolved,
      changed: preference !== undefined && preference !== "inherit",
      editable: true,
      choices: [
        { value: "inherit", label: "Inherit" },
        { value: "on", label: "On" },
        { value: "off", label: "Off" },
      ],
    }
  }
  const own = [
    row("session.autoSwitch", "Auto-switch", engine.autoSwitch, engine.preference),
    ...(engine.autoReturn ? [row("session.autoReturn", "Auto-return", engine.autoReturn, engine.returnPreference)] : []),
  ]
  const rows = catalog?.rows ?? []
  const missing = own.filter((item) => !rows.some((known) => known.key === item.key))
  const firstSession = rows.findIndex((item) => item.scope === "session")
  const at = firstSession === -1 ? rows.length : firstSession
  return { ...catalog, sessionID: engine.sessionID, rows: [...rows.slice(0, at), ...missing, ...rows.slice(at)] }
}

/** What a saved model default comes to, or that the saved one is not used here: the owner then resolves to another source. */
function modelDefaultFooter({ stored, resolved }: TuiSessionModelDefaultRow) {
  if (stored && resolved.source.kind !== "session")
    return `saved: ${stored.model}${stored.variant ? ` ${stored.variant}` : ""} · not used on this machine`
  return `${resolved.label} · ${resolved.source.label}`
}

export type NextTurnAgent = { name: string; title: string }
export type NextTurnRow = { footer: string; changed: boolean; agent?: NextTurnAgent }

export type AdvancedRow =
  | { kind: "prompt"; key: keyof TuiPromptOptions; title: string; footer: string; changed: boolean }
  | { kind: "session"; row: TuiSessionOptionRow; title: string; footer: string; changed: boolean }
  /** The session's next-turn override, when its owner offers one; `agent` is the override's agent, for its color. */
  | { kind: "nextTurn"; title: string; footer: string; changed: boolean; agent?: NextTurnAgent }

/**
 * The advanced options modal's rows: this prompt's priority, auto-switch and auto-return, then the session's
 * next-turn override when its owner offers one, then the session's rows from the host's options source, which a
 * stock opencode does not have. On a home prompt the host lists only rows
 * that apply to the session it will start, such as the models its subtasks and spawns run on.
 */
export function advancedRows(input: {
  options: TuiPromptOptions
  defaultPriority: DefaultPromptPriority
  session: boolean
  catalog?: TuiSessionOptions
  nextTurn?: NextTurnRow
}): AdvancedRow[] {
  const resolved = (key: string) => input.catalog?.rows.find((row) => row.key === key)
  const priority = input.options.priority ?? input.defaultPriority
  const priorityLabel = PriorityChoices.find((choice) => choice.value === priority)?.label ?? priority
  const defaults = readyModelDefaults(input.catalog)
  const subtasks = readySubtaskModels(input.catalog)
  const switchRow = (key: "autoSwitch" | "autoReturn", title: string): AdvancedRow => {
    const value = input.options[key]
    const chosen = turnChoices(input.session).find((choice) => choice.value === value)?.label ?? value ?? ""
    const following = resolved(`prompt.${key}`)?.resolved
    return {
      kind: "prompt",
      key,
      title,
      footer: value === undefined && following ? `${chosen} · ${following}` : chosen,
      changed: value !== undefined,
    }
  }
  return [
    {
      kind: "prompt",
      key: "priority",
      title: "Priority",
      footer: input.options.priority === undefined ? (resolved("prompt.priority")?.summary ?? `${priorityLabel} · default`) : priorityLabel,
      changed: priority !== input.defaultPriority,
    },
    switchRow("autoSwitch", "Auto-switch"),
    switchRow("autoReturn", "Auto-return"),
    ...(input.session && input.nextTurn
      ? [{ kind: "nextTurn" as const, title: "Next turn", ...input.nextTurn }]
      : []),
    ...(input.catalog?.rows ?? [])
      .filter((row) => row.scope === "session")
      .map((row): AdvancedRow => {
        if (row.key === SubtaskModelKey && subtasks) {
          const summary = subtaskSummary(subtasks)
          return { kind: "session", row, title: "Subtask models", footer: summary.text, changed: summary.changed }
        }
        const current = defaults.find((item) => item.key === row.key)
        return current
          ? { kind: "session", row, title: row.label, footer: modelDefaultFooter(current), changed: current.stored !== null }
          : { kind: "session", row, title: row.label, footer: row.summary, changed: row.changed }
      }),
  ]
}

// Vibeterm's own records on the session's row, which change while a turn runs and are no option. A key it adds later
// counts as one until it is named here: that costs a read too many, never a stale option.
const NoOption = new Set([
  "lastExecution", "continuationAuthority", "continuationApplied", "continuationOrder", "continuationCarry",
  "todoListVersion", "autoSwitchEpisode", "messageAliases", "worktrees",
  // Its choices come with the auto-switch status. The record itself also changes when a turn moves to another route.
  "autoSwitch",
])

/** What a session's row says about its options, to compare: anything else on it may change without a reread. */
export function savedOptionValues(metadata: Record<string, unknown> | undefined) {
  const vibeterm = isRecord(metadata?.vibeterm) ? metadata.vibeterm : {}
  return JSON.stringify(Object.keys(vibeterm).filter((key) => !NoOption.has(key)).toSorted().map((key) => [key, vibeterm[key]]))
}
