import { createComputed, createMemo, on, onCleanup, onMount } from "solid-js"
import { useSync } from "../../context/sync"
import { DialogSelect, type DialogSelectOption } from "../../ui/dialog-select"
import { Locale } from "../../util/locale"
import { useTuiConfig } from "../../config"
import { useSDK } from "../../context/sdk"
import { useRoute } from "../../context/route"
import { useDialog, type DialogContext } from "../../ui/dialog"
import { holdsPrompt, messagePrompt } from "./revert"

export function DialogForkFromTimeline(props: { sessionID: string; onMove: (messageID?: string) => void }) {
  const sync = useSync()
  createComputed(on(() => props.sessionID, (id) => onCleanup(sync.session.hold(id))))
  const dialog = useDialog()
  const tuiConfig = useTuiConfig()
  const sdk = useSDK()
  const route = useRoute()

  onMount(() => {
    dialog.setSize("large")
  })

  const options = createMemo((): DialogSelectOption<string | undefined>[] => {
    const messages = sync.data.message[props.sessionID] ?? []
    const fullSession = {
      title: "Full session",
      value: undefined,
      onSelect: async (dialog: DialogContext) => {
        const forked = await sdk.client.session.fork({ sessionID: props.sessionID, route: "tui:fork-dialog" })
        route.navigate({
          sessionID: forked.data!.id,
          type: "session",
        })
        dialog.clear()
      },
    } satisfies DialogSelectOption<string | undefined>
    const result = [] as DialogSelectOption<string | undefined>[]
    for (const message of messages) {
      if (message.role !== "user") continue
      const parts = sync.data.part[message.id] ?? []
      if (!holdsPrompt(parts)) continue
      result.push({
        title: messagePrompt(parts).input.replace(/\n/g, " "),
        value: message.id,
        footer: Locale.time(message.time.created, tuiConfig.datetime_format),
        onSelect: async (dialog) => {
          const sessionID = props.sessionID
          const release = sync.session.hold(sessionID)
          const { forked, prompt } = await sdk.client.session.fork({
            sessionID,
            messageID: message.id,
            route: "tui:fork-dialog",
          }).then((forked) => ({ forked, prompt: messagePrompt(sync.data.part[message.id] ?? []) })).finally(release)
          route.navigate({
            sessionID: forked.data!.id,
            type: "session",
            prompt,
          })
          dialog.clear()
        },
      })
    }
    return [fullSession, ...result.reverse()]
  })

  return <DialogSelect onMove={(option) => props.onMove(option.value)} title="Fork session" options={options()} />
}
