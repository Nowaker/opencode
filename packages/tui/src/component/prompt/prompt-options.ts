import type { TuiPromptOptions } from "@opencode-ai/plugin/tui"

// One prompt's own priority, auto-switch and auto-return, behind the prompt's collapsed
// "Priority and auto-switch" row. The vocabulary is Vibeterm's per-prompt options
// (opencode-tools `_lib/prompt-options/wire.ts`), sent as the prompt's `promptOptions`: the engine
// applies `autoSwitch` and `autoReturn` to that turn only, and stores `priority` without acting on it.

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

/** Each choice that differs from its default, as the collapsed row names it: `P0 · auto-switch off`. */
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
