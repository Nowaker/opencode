import type { TuiPromptOptions } from "@opencode-ai/plugin/tui"
import { createMemo, type Accessor } from "solid-js"
import { DialogSelect } from "../ui/dialog-select"
import { PriorityChoices, turnChoices, type DefaultPromptPriority } from "./prompt/prompt-options"

type Choice = { [K in keyof TuiPromptOptions]-?: { key: K; value: TuiPromptOptions[K] } }[keyof TuiPromptOptions]

// The keyboard way to the prompt's "Priority and auto-switch" control. It stays open, so several
// choices can be made in one visit; escape closes it.
export function DialogPromptOptions(props: {
  options: Accessor<TuiPromptOptions>
  defaultPriority: Accessor<DefaultPromptPriority>
  session: boolean
  onChoose: (choice: Choice) => void
}) {
  const items = createMemo(() => {
    const current = props.options()
    const mark = (chosen: boolean, label: string) => `${chosen ? "✓" : " "} ${label}`
    const switches = (key: "autoSwitch" | "autoReturn", category: string) =>
      turnChoices(props.session).map((choice) => ({
        value: { key, value: choice.value } as Choice,
        title: mark((current[key] === "inherit" && !props.session ? undefined : current[key]) === choice.value, choice.label),
        category,
      }))
    return [
      ...PriorityChoices.map((choice) => ({
        value: { key: "priority", value: choice.value } as Choice,
        title: mark((current.priority ?? props.defaultPriority()) === choice.value, choice.label),
        category: "Priority",
      })),
      ...switches("autoSwitch", "Auto-switch for this prompt"),
      ...switches("autoReturn", "Auto-return for this prompt"),
    ]
  })
  return (
    <DialogSelect<Choice>
      title="This prompt's priority and auto-switch"
      options={items()}
      onSelect={(option) => props.onChoose(option.value)}
    />
  )
}
