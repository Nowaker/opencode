import { useSDK } from "../context/sdk"
import { useSync } from "../context/sync"
import { useTuiConfig } from "../config"
import { useDialog } from "../ui/dialog"
import { useToast } from "../ui/toast"
import { errorMessage } from "../util/error"
import { label, parse } from "../util/model"
import { ModelSelect, type ModelChoice } from "./model-select"
import type { SessionTitle } from "./prompt/session-title"

/**
 * What a model picked for a new session's title applies to. A pick is for this one title; "Make default" saves it as
 * the title agent's model instead, which names every later session too.
 */
export function DialogSessionTitleModel(props: { state: SessionTitle }) {
  const sdk = useSDK()
  const sync = useSync()
  const dialog = useDialog()
  const toast = useToast()
  const tuiConfig = useTuiConfig()

  function onlyThis(model: ModelChoice | undefined) {
    props.state.choose(model)
    dialog.clear()
  }

  async function makeDefault(model: ModelChoice) {
    dialog.clear()
    // Saving the config reloads the engine, which would end every turn it is running, subagents' too.
    if (Object.values(sync.data.session_status).some((status) => status.type !== "idle"))
      return toast.show({
        message: "A session is still working in this tab. Make it the default when it is done.",
        variant: "warning",
      })
    const saved = await sdk.client.global.config
      .update({ config: { agent: { title: { model: `${model.providerID}/${model.modelID}` } } } })
      .catch((error: unknown) => ({ error }))
    if (saved.error)
      return toast.show({
        title: "Default title model not saved",
        message: errorMessage(saved.error),
        variant: "error",
      })
    props.state.choose(undefined)
    const name = label(sync.data.provider, model.providerID, model.modelID, tuiConfig.model_label)
    toast.show({ message: `${name} now writes session titles`, variant: "success", duration: 3000 })
  }

  return (
    <ModelSelect
      title="Model for this title"
      own={{ title: "Default", model: props.state.configured() }}
      current={props.state.chosen()}
      onSelect={onlyThis}
      actions={[
        {
          command: "model.dialog.title_default",
          title: "Make default",
          disabled: (option) => !option?.value,
          onTrigger: (option) => {
            if (option.value) void makeDefault(parse(option.value))
          },
        },
      ]}
    />
  )
}
