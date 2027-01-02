import { createComputed, createMemo, on, onCleanup } from "solid-js"
import { useSync } from "../../context/sync"
import { DialogSelect } from "../../ui/dialog-select"
import { useSDK } from "../../context/sdk"
import { useLocal } from "../../context/local"
import { useRoute } from "../../context/route"
import { useClipboard } from "../../context/clipboard"
import type { PromptInfo } from "../../component/prompt/history"
import { AutomaticInput } from "./automatic-input"
import { useToast } from "../../ui/toast"
import { TuiConfig, useTuiConfig } from "../../config"
import { shownOpenQuestions } from "../../util/open-questions"
import { errorMessage } from "../../util/error"
import type { DialogContext } from "../../ui/dialog"
import { messagePrompt, revertChoices, revertSession } from "./revert"
import { compactSides, requireMessageCut } from "./compact-cut"
import {
  messageProvenance,
  provenanceExpanded,
  provenanceExpansion,
  setProvenance,
  vibetermHead,
} from "./provenance"

export function DialogMessage(props: {
  messageID: string
  /** The tool call the menu was opened from, for what concerns that call alone. */
  partID?: string
  sessionID: string
  queued?: boolean
  sendable?: boolean
  setPrompt?: (prompt: PromptInfo) => void
  restorePrompt?: (prompt: PromptInfo) => void
}) {
  const sync = useSync()
  createComputed(on(() => props.sessionID, (id) => onCleanup(sync.session.hold(id))))
  const sdk = useSDK()
  const message = createMemo(() => sync.data.message[props.sessionID]?.find((x) => x.id === props.messageID))
  const route = useRoute()
  const clipboard = useClipboard()
  const toast = useToast()
  const tuiConfig = useTuiConfig()
  const local = useLocal()

  const revertOptions = revertChoices(TuiConfig.revertFiles(tuiConfig.revert)).map((choice) => ({
    title: choice.title,
    value: choice.value,
    description: choice.description,
    onSelect: (dialog: DialogContext) => {
      const msg = message()
      if (!msg) return
      if (msg.role === "assistant") {
        void revertSession({
          sync,
          sdk,
          toast,
          sessionID: props.sessionID,
          messageID: msg.id,
          files: choice.files,
          exact: true,
        })
        dialog.clear()
        return
      }
      const draft = messagePrompt(sync.data.part[msg.id] ?? [])
      const busy = (sync.data.session_status?.[props.sessionID]?.type ?? "idle") !== "idle"
      const done = revertSession({ sync, sdk, toast, sessionID: props.sessionID, messageID: msg.id, files: choice.files })
      // A running turn makes the server refuse the revert, so the prompt only comes back once it went through.
      if (busy) void done.then((reverted) => reverted && props.setPrompt?.(draft))
      if (!busy) props.setPrompt?.(draft)
      dialog.clear()
    },
  }))

  const compactOptions = () => {
    const sides = compactSides(sync.data.message[props.sessionID] ?? [], sync.data.part, props.messageID)
    return (["before", "after"] as const).flatMap((side) =>
      sides[side]
        ? [
            {
              title: `Compact ${side} this message`,
              value: `session.compact.${side}`,
              description: side === "before" ? "summarize what is older" : "summarize this and older",
              onSelect: (dialog: DialogContext) => {
                dialog.clear()
                const model = local.model.current()
                if (!model) {
                  toast.show({ variant: "warning", message: "Connect a provider to compact this session" })
                  return
                }
                void requireMessageCut(sdk.client)
                  .then(() =>
                    sdk.requests.send(props.sessionID, (headers) =>
                      sdk.client.session.summarize(
                        {
                          sessionID: props.sessionID,
                          modelID: model.modelID,
                          providerID: model.providerID,
                          cut: { messageID: props.messageID, side },
                        },
                        { throwOnError: true, headers },
                      ),
                    ),
                  )
                  .catch((error: unknown) =>
                    toast.show({
                      title: "Failed to compact session",
                      message: errorMessage(error),
                      variant: "error",
                    }),
                  )
              },
            },
          ]
        : [],
    )
  }

  const toolOutput = () => {
    const part = (sync.data.part[props.messageID] ?? []).find((part) => part.id === props.partID)
    if (part?.type !== "tool") return
    if (part.state.status === "completed") return part.state.output
    if (part.state.status === "error") return part.state.error
  }
  const text = () => shownOpenQuestions(AutomaticInput.copyText(sync.data.part[props.messageID] ?? []))

  const unqueueOption = {
    title: "Unqueue",
    value: "session.unqueue",
    description: "take it back before the running turn reads it",
    onSelect: async (dialog: DialogContext) => {
      const msg = message()
      const draft = msg && messagePrompt(sync.data.part[msg.id] ?? [])
      dialog.clear()
      if (!msg || !draft) return
      const result = await sdk.client.session
        .unqueue({ sessionID: props.sessionID, messageID: msg.id })
        .catch((error: unknown) => ({ error, data: undefined }))
      if (result.data) {
        props.restorePrompt?.(result.data.parts.length ? messagePrompt(result.data.parts) : draft)
        return
      }
      const error = result.error
      const started = error && typeof error === "object" && "reason" in error && error.reason === "started"
      toast.show({
        variant: started ? "warning" : "error",
        message: started
          ? "Not unqueued: the running turn has already picked it up"
          : `Not unqueued: ${error && typeof error === "object" && "message" in error ? String(error.message) : errorMessage(error)}`,
      })
    },
  }

  const sendNowOption = {
    title: "Send now",
    value: "session.sendNow",
    description: "start a turn that reads every queued note",
    onSelect: async (dialog: DialogContext) => {
      dialog.clear()
      const result = await sdk.client.session
        .sendNow({ sessionID: props.sessionID })
        .catch((error: unknown) => ({ error, data: undefined }))
      if (result.data) return
      const error = result.error
      const benign = error && typeof error === "object" && "reason" in error && error.reason !== "paused"
      toast.show({
        variant: benign ? "warning" : "error",
        message: `Not sent: ${error && typeof error === "object" && "message" in error ? String(error.message) : errorMessage(error)}`,
      })
    },
  }

  const parts = createMemo(() => sync.data.part[props.messageID] ?? [])
  // Copy takes every stored record the message carries. The toggle exists only while the section drawn
  // above the prompt has more to reveal, and it opens or closes that section alone.
  const records = createMemo(() => messageProvenance(parts()))
  const expandable = createMemo(() => {
    const head = vibetermHead(parts())
    return head && provenanceExpansion(head) ? head.id : undefined
  })
  const provenanceOptions = () => {
    const id = expandable()
    return [
      ...(id
        ? [
            {
              title: provenanceExpanded(id) ? "Collapse provenance" : "Expand provenance",
              value: "message.provenance.toggle",
              description: "the full delivery record in the Vibeterm section",
              onSelect: (dialog: DialogContext) => {
                setProvenance(id, !provenanceExpanded(id))
                dialog.clear()
              },
            },
          ]
        : []),
      ...(records().length
        ? [
            {
              title: "Copy provenance",
              value: "message.provenance.copy",
              description: "full delivery text to clipboard",
              onSelect: async (dialog: DialogContext) => {
                await clipboard.write?.(records().map((view) => view.fullText).join("\n\n"))
                dialog.clear()
              },
            },
          ]
        : []),
    ]
  }

  // Opens or closes every long automatic text in the message, for those who reach it from the keyboard.
  const automaticOptions = () => {
    const ids = AutomaticInput.collapsible(parts())
    if (ids.length === 0) return []
    const open = ids.every(AutomaticInput.expanded)
    return [
      {
        title: open ? "Collapse automatic input" : "Expand automatic input",
        value: "message.automatic.toggle",
        description: "text opencode wrote into this message",
        onSelect: (dialog: DialogContext) => {
          AutomaticInput.setExpanded(ids, !open)
          dialog.clear()
        },
      },
    ]
  }

  return (
    <DialogSelect
      title="Message Actions"
      options={[
        ...(props.sendable ? [sendNowOption] : []),
        ...(props.queued ? [unqueueOption] : [...revertOptions, ...compactOptions()]),
        ...(toolOutput()
          ? [
              {
                title: "Copy output",
                value: "message.copy.output",
                description: "this tool call's output to clipboard",
                onSelect: async (dialog: DialogContext) => {
                  await clipboard.write?.(toolOutput() ?? "")
                  dialog.clear()
                },
              },
            ]
          : []),
        ...(text().trim()
          ? [
              {
                title: "Copy",
                value: "message.copy",
                description: "message text to clipboard",
                onSelect: async (dialog: DialogContext) => {
                  await clipboard.write?.(text())
                  dialog.clear()
                },
              },
            ]
          : []),
        ...automaticOptions(),
        ...provenanceOptions(),
        {
          title: "Fork",
          value: "session.fork",
          description: "create a new session",
          onSelect: async (dialog) => {
            const { sessionID, messageID } = props
            const release = sync.session.hold(sessionID)
            const { result, prompt } = await sdk.client.session.fork({ sessionID, messageID, route: "tui:message-menu" }).then((result) => {
              const msg = sync.data.message[sessionID]?.find((item) => item.id === messageID)
              const prompt = msg?.role === "user" ? messagePrompt(sync.data.part[msg.id] ?? []) : undefined
              return { result, prompt }
            }).finally(release)
            route.navigate({
              sessionID: result.data!.id,
              type: "session",
              prompt,
            })
            dialog.clear()
          },
        },
      ]}
    />
  )
}
