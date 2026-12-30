import { createEffect, createMemo, createSignal, onMount } from "solid-js"
import { useLocal } from "../context/local"
import { map, pipe, sortBy, take } from "remeda"
import { DialogSelect } from "../ui/dialog-select"
import { useDialog } from "../ui/dialog"
import type { Provider } from "@opencode-ai/sdk/v2"
import { createDialogProviderOptions, DialogProvider } from "./dialog-provider"
import { DialogVariant } from "./dialog-variant"
import * as fuzzysort from "fuzzysort"
import { useConnected } from "./use-connected"
import { useSync } from "../context/sync"
import { useRoute } from "../context/route"
import { useSDK } from "../context/sdk"
import { useToast } from "../ui/toast"
import { createCybersecPreservation, cybersecTransport, startCybersecSave, type CybersecSave } from "./cybersec-preservation"
import { DialogCybersec } from "./dialog-cybersec"
import { useTuiConfig } from "../config"
import { searchedModel, searchModels } from "../util/model-search"
import { createModelLines } from "./model-line"

// `current` puts the cursor on another model than the selected one, e.g. the
// model a past turn ran on. `filter` and `cursor` bring back the dialog as it was left without moving
// the active-model marker; `cybersecSave` is a save the cybersec choice made before returning here.
export function DialogModel(props: {
  providerID?: string
  current?: { providerID: string; modelID: string }
  filter?: string
  cursor?: { providerID: string; modelID: string }
  cybersecSave?: CybersecSave
}) {
  const local = useLocal()
  const sync = useSync()
  const dialog = useDialog()
  const route = useRoute()
  const sdk = useSDK()
  const toast = useToast()
  const tuiConfig = useTuiConfig()
  const [query, setQuery] = createSignal(props.filter ?? "")
  const sessionID = createMemo(() => (route.data.type === "session" ? route.data.sessionID : undefined))
  const request = cybersecTransport(sdk)
  const cybersec = createCybersecPreservation({
    sessionID,
    request,
    onFailure: (message) => toast.show({ message, variant: "error" }),
  })
  // The third footer action needs the wider dialog; outside a session there is no such action.
  onMount(() => {
    if (!sessionID()) return
    dialog.setSize("large")
    if (props.cybersecSave) cybersec.track(props.cybersecSave)
  })

  const connected = useConnected()
  const providers = createDialogProviderOptions()
  // Without a connected provider the dialog also lists the popular ones to connect.
  createEffect(() => {
    if (!connected()) void sync.providers.load().catch(() => {})
  })

  const showExtra = createMemo(() => connected() && !props.providerID)

  const label = () => tuiConfig.model_label ?? "name"
  const key = (item: { providerID: string; modelID: string }) => `${item.providerID}/${item.modelID}`
  const favorites = createMemo(() => (connected() ? local.model.favorite() : []))
  const favoriteKeys = createMemo(() => new Set(favorites().map(key)))
  const note = (item: { providerID: string; modelID: string }) => (favoriteKeys().has(key(item)) ? "(Favorite)" : undefined)

  // Everything about the models that no key press changes, so that typing only searches them.
  const models = createMemo(() =>
    sortBy(
      sync.data.provider,
      (provider) => provider.id !== "opencode",
      (provider) => provider.name,
    ).flatMap((provider) =>
      sortModelOptions(
        Object.entries(provider.models)
          .filter(([_, info]) => info.status !== "deprecated")
          .filter(([_, info]) => (props.providerID ? info.providerID === props.providerID : true))
          .map(([modelID, info]) => modelOption(provider, modelID, info)),
        props.providerID !== undefined,
      ),
    ),
  )
  const lines = createModelLines(query, models)

  const popularProviders = createMemo(() => {
    if (connected()) return []
    return pipe(
      providers(),
      map((option) => ({
        ...option,
        category: sync.data.provider_next.all.length
          ? "Popular providers"
          : "Popular providers: not loaded, reopen to retry",
      })),
      take(6),
    )
  })

  const browsed = createMemo(() => {
    const recents = local.model.recent().filter((item) => !favoriteKeys().has(key(item)))
    const sections = showExtra() ? { favorites: favorites(), recents } : { favorites: [], recents: [] }
    const listed = new Set([...sections.favorites, ...sections.recents].map(key))

    function toOptions(items: readonly { providerID: string; modelID: string }[], category: string) {
      return items.flatMap((item) => {
        const provider = sync.data.provider.find((provider) => provider.id === item.providerID)
        const info = provider?.models[item.modelID]
        if (!provider || !info) return []
        const option = modelOption(provider, info.id, info)
        return [
          {
            ...option,
            category,
            draw: lines.draw({ model: option.model, label: label(), provider: true, end: option.footer }),
          },
        ]
      })
    }

    return [
      ...toOptions(sections.favorites, "Favorites"),
      ...toOptions(sections.recents, "Recent"),
      ...models()
        .filter((option) => !listed.has(key(option.value)))
        .map((option) => ({
          ...option,
          draw: lines.draw({ model: option.model, label: label(), note: note(option.value), end: option.footer }),
        })),
      ...popularProviders(),
    ]
  })

  // Without headings, so every line names its provider.
  const searched = createMemo(() =>
    sortModelOptions(models(), false).map((option) => ({
      ...option,
      category: undefined,
      draw: lines.draw({ model: option.model, label: label(), provider: true, note: note(option.value), end: option.footer }),
    })),
  )

  const options = createMemo(() => {
    if (!lines.words().length) return browsed()
    return [
      ...searchModels(searched(), lines.words()),
      ...fuzzysort
        .go(query().trim(), popularProviders(), { keys: ["title"] })
        .map((x) => ({ ...x.obj, category: undefined, footer: x.obj.footer ?? x.obj.category })),
    ]
  })

  const provider = createMemo(() =>
    props.providerID ? sync.data.provider.find((item) => item.id === props.providerID) : null,
  )

  const title = createMemo(() => {
    const value = provider()
    if (!value) return "Select model"
    return value.name
  })

  function modelOption(provider: Provider, modelID: string, info: Provider["models"][string]) {
    const name = info.name ?? modelID
    return {
      value: { providerID: provider.id, modelID },
      model: searchedModel({ providerID: provider.id, modelID, provider: provider.name, name }),
      title: name,
      releaseDate: info.release_date,
      category: connected() ? provider.name : undefined,
      disabled: provider.id === "opencode" && modelID.includes("-nano"),
      footer: info.cost?.input === 0 && provider.id === "opencode" ? "Free" : undefined,
      onSelect() {
        onSelect(provider.id, modelID)
      },
    }
  }

  function onSelect(providerID: string, modelID: string) {
    local.model.set({ providerID, modelID }, { recent: true, picked: true })
    const list = local.model.variant.list()
    const cur = local.model.variant.selected()
    if (cur === "default" || (cur && list.includes(cur))) {
      dialog.clear()
      return
    }
    if (list.length > 0) {
      dialog.replace(() => <DialogVariant />)
      return
    }
    dialog.clear()
  }

  return (
    <DialogSelect<ReturnType<typeof options>[number]["value"]>
      options={options()}
      actions={[
        {
          command: "model.dialog.provider",
          title: connected() ? "Connect provider" : "View all providers",
          onTrigger() {
            dialog.replace(() => <DialogProvider />)
          },
        },
        {
          command: "model.dialog.favorite",
          title: "Favorite",
          hidden: !connected(),
          onTrigger: (option) => {
            local.model.toggleFavorite(option.value as { providerID: string; modelID: string })
          },
        },
        {
          command: "model.dialog.cybersec",
          title: cybersec.view(),
          side: "right",
          hidden: !sessionID(),
          scope: "dialog",
          onTrigger(option) {
            const id = sessionID()
            if (!id) return
            const refusal = cybersec.refusal()
            if (refusal) return toast.show({ message: refusal, variant: "info", duration: 3000 })
            const value = option?.value
            const left = {
              filter: query(),
              cursor: value && typeof value === "object" && "modelID" in value ? value : undefined,
            }
            dialog.replace(() => (
              <DialogCybersec
                current={cybersec.status?.preference}
                onChoose={(preference) => {
                  // Sent once here: the dialog factory below can run more than once.
                  const save = startCybersecSave(request, id, preference)
                  dialog.replace(() => <DialogModel {...props} {...left} cybersecSave={save} />)
                }}
              />
            ))
          },
        },
      ]}
      onFilter={setQuery}
      initialFilter={props.filter}
      initialCursor={props.cursor}
      skipFilter={true}
      selectFirstMatch={true}
      keepRows={true}
      stackActions={true}
      title={title()}
      current={props.current ?? local.model.current()}
    />
  )
}

export function sortModelOptions<T extends { footer?: string; releaseDate: string | number; title: string }>(
  options: T[],
  newestFirst: boolean,
) {
  if (newestFirst) return sortBy(options, [(option) => option.releaseDate, "desc"], (option) => option.title)
  return sortBy(
    options,
    (option) => option.footer !== "Free",
    [(option) => option.releaseDate, "desc"],
    (option) => option.title,
  )
}
