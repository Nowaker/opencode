import { createComputed, createMemo, on, onCleanup, onMount } from "solid-js"
import { useSync } from "../../context/sync"
import { DialogSelect, type DialogSelectOption } from "../../ui/dialog-select"
import type { TextPart } from "@opencode-ai/sdk/v2"
import { Locale } from "../../util/locale"
import { useTuiConfig } from "../../config"
import { DialogMessage } from "./dialog-message"
import { useDialog } from "../../ui/dialog"
import type { PromptInfo } from "../../component/prompt/history"
import { resubmissionDetails } from "./resubmitted-message"

export function DialogTimeline(props: {
  sessionID: string
  onMove: (messageID: string) => void
  onOriginal: (messageID: string) => void
  setPrompt?: (prompt: PromptInfo) => void
}) {
  const sync = useSync()
  createComputed(on(() => props.sessionID, (id) => onCleanup(sync.session.hold(id))))
  const dialog = useDialog()
  const tuiConfig = useTuiConfig()

  onMount(() => {
    dialog.setSize("large")
  })

  const options = createMemo((): DialogSelectOption<string>[] => {
    const messages = sync.data.message[props.sessionID] ?? []
    const result = [] as DialogSelectOption<string>[]
    for (const message of messages) {
      if (message.role !== "user") continue
      const original = message.resubmittedFrom
      if (original) {
        result.push({
          title: ["resubmitted", ...resubmissionDetails(message, tuiConfig.datetime_format)].join(" · "),
          footer: "Jump to original",
          value: message.id,
          onSelect: (dialog) => {
            dialog.clear()
            props.onOriginal(original)
          },
        })
        continue
      }
      const part = (sync.data.part[message.id] ?? []).find(
        (x) => x.type === "text" && !x.synthetic && !x.ignored,
      ) as TextPart
      if (!part) continue
      result.push({
        title: part.text.replace(/\n/g, " "),
        value: message.id,
        footer: Locale.time(message.time.created, tuiConfig.datetime_format),
        onSelect: (dialog) => {
          dialog.replace(() => (
            <DialogMessage messageID={message.id} sessionID={props.sessionID} setPrompt={props.setPrompt} />
          ))
        },
      })
    }
    result.reverse()
    return result
  })

  return <DialogSelect onMove={(option) => props.onMove(option.value)} title="Timeline" options={options()} />
}
