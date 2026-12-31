import { createMemo, createSignal } from "solid-js"
import { useSync } from "../context/sync"
import { useTuiConfig } from "../config"
import { DialogSelect, type DialogSelectAction } from "../ui/dialog-select"
import { parse } from "../util/model"
import { searchedModel, searchModels, type SearchedModel } from "../util/model-search"
import { createModelLines } from "./model-line"

export type ModelChoice = { providerID: string; modelID: string }

const OWN = ""

/** Every model the server lists, after the one used when none is picked, which is `undefined`. */
export function ModelSelect(props: {
  title: string
  /** The first row: what it is called, and the model it stands for now. */
  own: { title: string; model: ModelChoice | undefined }
  current?: ModelChoice
  onSelect: (model: ModelChoice | undefined) => void
  actions?: DialogSelectAction<string>[]
}) {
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
  const own = createMemo(() => {
    const title = props.own.title
    const model = searchedModel({ providerID: "", modelID: "", provider: "", name: title })
    const end = props.own.model && searchedModel({ ...props.own.model, provider: "", name: "" })
    return { title, value: OWN, model, draw: lines.draw({ model, label: "name", end }) }
  })
  const end = (model: SearchedModel) => (label() === "id" ? undefined : model)
  const browsed = createMemo(() => [
    own(),
    ...models().map((option) => ({
      ...option,
      draw: lines.draw({ model: option.model, label: label(), end: end(option.model) }),
    })),
  ])
  // Without headings, so every line names its provider.
  const searched = createMemo(() => [
    own(),
    ...models().map((option) => ({
      ...option,
      category: undefined,
      draw: lines.draw({ model: option.model, label: label(), provider: true, end: end(option.model) }),
    })),
  ])

  return (
    <DialogSelect<string>
      title={props.title}
      current={props.current ? key(props.current) : OWN}
      options={lines.words().length ? searchModels(searched(), lines.words()) : browsed()}
      onFilter={setQuery}
      skipFilter={true}
      selectFirstMatch={true}
      keepRows={true}
      stackActions={true}
      actions={props.actions}
      onSelect={(option) => props.onSelect(option.value ? parse(option.value) : undefined)}
    />
  )
}
