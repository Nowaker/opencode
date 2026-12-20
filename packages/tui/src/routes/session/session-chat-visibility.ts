import { createEffect, createSignal, untrack } from "solid-js"
import { createChatVisibilitySaveController } from "./chat-visibility-save"
import { readChatVisibilitySettings } from "./chat-visibility-settings"
import type { ChatVisibilityReadResult } from "./chat-visibility-settings"
import type { TranscriptFilter } from "./transcript-filter"
import { createTranscriptVisibility } from "./transcript-visibility"
import type { VisibilityFields } from "./transcript-visibility"

type ReadFields = Extract<ChatVisibilityReadResult, { status: "ok" }>["fields"]

function savedValues(fields: ReadFields): VisibilityFields {
  return {
    ...Object.fromEntries(Object.entries(fields).flatMap(([field, leaf]) =>
      typeof leaf?.value === "boolean" ? [[field, leaf.value] as const] : [],
    )),
    thinking: fields.thinking?.value,
    tools_mode: fields.tools_mode?.value,
  }
}

export function createSessionChatVisibility(options: {
  readonly sessionId: () => string | undefined
  readonly baseline: () => TranscriptFilter.Selection
  readonly legacyThinking: () => string | undefined
}) {
  const model = createTranscriptVisibility()
  const handles = new Map<string, ReturnType<typeof model.session>>()
  const inFlight = new Map<string, Promise<ChatVisibilityReadResult>>()
  const [reads, setReads] = createSignal<ReadonlyMap<string, ChatVisibilityReadResult>>(new Map())
  const read = (id: string) => reads().get(id)

  function session(id: string) {
    const cached = handles.get(id)
    if (cached) return cached
    const handle = model.session(id, options.baseline, options.legacyThinking)
    handles.set(id, handle)
    return handle
  }

  function refresh(id: string): Promise<ChatVisibilityReadResult> {
    const pending = inFlight.get(id)
    if (pending) return pending
    const next = readChatVisibilitySettings(id)
      .catch((): ChatVisibilityReadResult => ({ status: "unavailable", reason: "process_error" }))
      .then((result) => {
        if (inFlight.get(id) !== next) return result
        inFlight.delete(id)
        if (result.status === "ok") session(id).setSaved(savedValues(result.fields))
        setReads((all) => new Map(all).set(id, result))
        return result
      })
    inFlight.set(id, next)
    return next
  }

  createEffect(() => {
    const id = options.sessionId()
    if (id && !untrack(() => read(id))) void refresh(id)
  })

  const save = createChatVisibilitySaveController({
    sessionId: () => options.sessionId() ?? "",
    read: () => reads().get(options.sessionId() ?? ""),
    changes: () => {
      const id = options.sessionId()
      return id ? session(id).snapshot().fields : {}
    },
    snapshot: () => {
      const id = options.sessionId()
      const snapshot = id ? session(id).snapshot() : undefined
      return {
        fields: snapshot?.fields ?? {},
        acknowledge: (fields) => snapshot?.acknowledge(savedValues(fields)),
      }
    },
    refresh,
    // The controller starts its post-save refresh in a microtask. Do not reuse a pre-save read.
    onConfirmed: (request) => void inFlight.delete(request.sessionId),
  })

  return { session, save, read }
}
