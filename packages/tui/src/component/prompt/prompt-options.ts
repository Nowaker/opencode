import type { TuiPromptOptions, TuiSessionModelDefaultRow, TuiSessionOptionRow, TuiSessionOptions } from "@opencode-ai/plugin/tui"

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

/** Whether these options ask for anything a plain prompt does not. */
export function hasPromptChoice(options: TuiPromptOptions, defaultPriority: DefaultPromptPriority) {
  return (options.priority ?? defaultPriority) !== defaultPriority ||
    options.autoSwitch !== undefined || options.autoReturn !== undefined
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
  const defaults = input.catalog?.extensions?.modelDefaults?.state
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
        const current = defaults?.kind === "ready" ? defaults.rows.find((item) => item.key === row.key) : undefined
        return current
          ? { kind: "session", row, title: row.label, footer: modelDefaultFooter(current), changed: current.stored !== null }
          : { kind: "session", row, title: row.label, footer: row.summary, changed: row.changed }
      }),
  ]
}
