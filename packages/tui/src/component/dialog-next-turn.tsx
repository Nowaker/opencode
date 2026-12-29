import { createMemo, createSignal, type Accessor } from "solid-js"
import { useLocal } from "../context/local"
import { useSync } from "../context/sync"
import { useTheme } from "../context/theme"
import { useTuiConfig } from "../config"
import { DialogSelect, type DialogSelectRef } from "../ui/dialog-select"
import { useSessionDialog } from "../ui/session-dialog"
import { useToast } from "../ui/toast"
import { Locale } from "../util/locale"
import { parse } from "../util/model"
import { searchedModel, searchModels, type SearchedModel } from "../util/model-search"
import { createModelLines } from "./model-line"
import { hasProfile, type NextTurnProfile, type NextTurnState } from "./prompt/next-turn"

type Field = "agent" | "model" | "variant" | "clear"

type Props = {
  state: Accessor<NextTurnState | undefined>
  /** Sets or clears the override through the session's owner; nothing runs until a turn uses it. */
  write: (profile: NextTurnProfile | null) => Promise<unknown>
  /** One step back to the advanced options, as they were when this screen was opened from them. */
  onBack: () => void
  /** The override was cleared here, so there is nothing left to choose. */
  onCleared: () => void
  cursor?: Field
  /** The search this screen opens with, when a step back returns to it. */
  filter?: string
}

const SESSION = ""

// The next-turn override's own screen, opened from its row in the advanced options: each part (agent, model,
// variant) is set or left to the session's choice, and Clear drops the whole override. Every choice is saved
// through the owner at once and comes back here, so the screen always shows what the owner holds. Escape steps
// back one screen: from a part's choices to here, on that part, and from here to the advanced options.
export function DialogNextTurn(props: Props) {
  const local = useLocal()
  const sync = useSync()
  const dialog = useSessionDialog()
  const toast = useToast()
  const { theme } = useTheme()
  const pending = createMemo(() => props.state()?.pending ?? {})
  let list: DialogSelectRef<Field> | undefined
  const reopen = (cursor: Field, filter = "") =>
    dialog.replace(() => <DialogNextTurn {...props} cursor={cursor} filter={filter} />, undefined, props.onBack)
  const backTo = (cursor: Field) => {
    const filter = list?.filter
    return () => reopen(cursor, filter)
  }

  // Saves a choice made in the open dialog. The owner can take a while; whoever left that dialog or its session
  // meanwhile stays where they went, and the save goes on.
  function write(profile: NextTurnProfile | null, then: { saved: () => void; failed?: () => void }) {
    const from = dialog.stack.at(-1)
    const go = (next?: () => void) => dialog.stack.at(-1) === from && next?.()
    void props.write(profile).then(
      () => go(then.saved),
      (error: unknown) => {
        toast.show({ message: error instanceof Error ? error.message : String(error), variant: "error", duration: 5000 })
        go(then.failed)
      },
    )
  }
  const save = (profile: NextTurnProfile, cursor: Field) =>
    write(hasProfile(profile) ? profile : null, { saved: () => reopen(cursor), failed: () => reopen(cursor) })
  const without = <K extends keyof NextTurnProfile>(key: K, value: NextTurnProfile[K] | undefined): NextTurnProfile => {
    const { [key]: _, ...rest } = pending()
    return value === undefined ? rest : { ...rest, [key]: value }
  }

  // The variants offered are the chosen model's, or the session's current model's while the model is the session's.
  const variantModel = createMemo(() => pending().model ?? local.model.current())
  const variants = (model: NextTurnProfile["model"]) => {
    if (!model) return []
    const info = sync.data.provider.find((item) => item.id === model.providerID)?.models[model.modelID]
    return Object.keys(info?.variants ?? {})
  }

  function pickAgent() {
    const agents = local.agent.list()
    dialog.replace(() => (
      <DialogSelect<string>
        title="Next turn: agent"
        current={pending().agent ?? SESSION}
        options={[
          { title: "Session's agent", value: SESSION, description: Locale.titlecase(local.agent.current()?.name ?? "") },
          ...agents.map((agent) => ({
            title: Locale.titlecase(agent.name),
            value: agent.name,
            titleView: <span style={{ fg: local.agent.color(agent.name) }}>{Locale.titlecase(agent.name)}</span>,
          })),
        ]}
        onSelect={(option) => save(without("agent", option.value || undefined), "agent")}
      />
    ), undefined, backTo("agent"))
  }

  function pickModel() {
    dialog.replace(() => (
      <ModelSelect
        // Read from the owner's state: `pending` ends with the screen this picker replaces.
        current={props.state()?.pending?.model}
        onSelect={(model) => {
          // A variant the new model does not have would make the turn fail, so it goes with the old model.
          const next = without("model", model)
          const keep = next.variant === undefined || variants(model ?? local.model.current()).includes(next.variant)
          const { variant: _, ...withoutVariant } = next
          save(keep ? next : withoutVariant, "model")
        }}
      />
    ), undefined, backTo("model"))
  }

  function pickVariant() {
    dialog.replace(() => (
      <DialogSelect<string>
        title="Next turn: variant"
        current={pending().variant ?? SESSION}
        options={[
          { title: "Not set", value: SESSION },
          ...variants(variantModel()).map((variant) => ({ title: variant, value: variant })),
        ]}
        onSelect={(option) => save(without("variant", option.value || undefined), "variant")}
      />
    ), undefined, backTo("variant"))
  }

  const options = createMemo(() => {
    const value = pending()
    const agent = value.agent
    return [
      {
        title: "Agent",
        value: "agent" as Field,
        footer: agent ? (
          <span style={{ fg: local.agent.color(agent) }}>{Locale.titlecase(agent)}</span>
        ) : (
          "Session's agent"
        ),
      },
      {
        title: "Model",
        value: "model" as Field,
        footer: value.model ? `${value.model.providerID}/${value.model.modelID}` : "Session's model",
      },
      ...(variants(variantModel()).length > 0 || value.variant
        ? [{ title: "Variant", value: "variant" as Field, footer: value.variant ?? "Not set" }]
        : []),
      ...(hasProfile(value)
        ? [{ title: "Clear", value: "clear" as Field, footer: <span style={{ fg: theme.textMuted }}>Use the session's choice</span> }]
        : []),
    ]
  })

  return (
    <DialogSelect<Field>
      title="Next turn"
      ref={(ref) => (list = ref)}
      initialCursor={props.cursor}
      initialFilter={props.filter}
      options={options()}
      onSelect={(option) => {
        if (option.value === "agent") return pickAgent()
        if (option.value === "model") return pickModel()
        if (option.value === "variant") return pickVariant()
        write(null, { saved: props.onCleared })
      }}
    />
  )
}

type ModelChoice = NonNullable<NextTurnProfile["model"]>

/** Every model the server lists, after the session's own choice, which is `undefined`. */
function ModelSelect(props: { current?: ModelChoice; onSelect: (model: ModelChoice | undefined) => void }) {
  const local = useLocal()
  const sync = useSync()
  const tuiConfig = useTuiConfig()
  const [query, setQuery] = createSignal("")
  const label = () => tuiConfig.model_label ?? "name"
  const key = (model: ModelChoice) => `${model.providerID}/${model.modelID}`

  // Everything about the models that no key press changes, so that typing only searches them.
  const models = createMemo(() =>
    sync.data.provider.flatMap((provider) =>
      Object.values(provider.models).map((info) => {
        const choice = { providerID: provider.id, modelID: info.id }
        const name = info.name ?? info.id
        return {
          title: name,
          value: key(choice),
          category: provider.name,
          model: searchedModel({ ...choice, provider: provider.name, name }),
        }
      }),
    ),
  )
  const lines = createModelLines(query, models)
  const session = createMemo(() => {
    const title = "Session's model"
    const model = searchedModel({ providerID: "", modelID: "", provider: "", name: title })
    const current = local.model.current()
    const end = current && searchedModel({ ...current, provider: "", name: "" })
    return { title, value: SESSION, model, draw: lines.draw({ model, label: "name", end }) }
  })
  const end = (model: SearchedModel) => (label() === "id" ? undefined : model)
  const browsed = createMemo(() => [
    session(),
    ...models().map((option) => ({
      ...option,
      draw: lines.draw({ model: option.model, label: label(), end: end(option.model) }),
    })),
  ])
  // Without headings, so every line names its provider.
  const searched = createMemo(() => [
    session(),
    ...models().map((option) => ({
      ...option,
      category: undefined,
      draw: lines.draw({ model: option.model, label: label(), provider: true, end: end(option.model) }),
    })),
  ])

  return (
    <DialogSelect<string>
      title="Next turn: model"
      current={props.current ? key(props.current) : SESSION}
      options={lines.words().length ? searchModels(searched(), lines.words()) : browsed()}
      onFilter={setQuery}
      skipFilter={true}
      selectFirstMatch={true}
      keepRows={true}
      onSelect={(option) => props.onSelect(option.value ? parse(option.value) : undefined)}
    />
  )
}
