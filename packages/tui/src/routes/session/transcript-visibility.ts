import { createSignal } from "solid-js"
import type { ToolPart } from "@opencode-ai/sdk/v2"
import { TranscriptFilter } from "./transcript-filter"

export type ThinkingMode = "stream" | "header" | "compact"
export type ToolsMode = "all" | "important" | "compact"
type NamedGroup = "tools" | "file_actions"
type FieldValues = Record<
  | Exclude<TranscriptFilter.Kind, "thinking">
  | `${NamedGroup}.other`
  | `tools.only.${string}`
  | `file_actions.only.${TranscriptFilter.FileAction}`,
  boolean
> & { thinking: ThinkingMode; tools_mode: ToolsMode }

export type VisibilityFields = Readonly<Partial<FieldValues>>
type Field = keyof FieldValues
type State = {
  readonly genericOutputOverride?: boolean
  readonly saved: VisibilityFields
  readonly temporary: VisibilityFields
  readonly edits: ReadonlyMap<string, symbol>
}
const empty: State = { saved: {}, temporary: {}, edits: new Map() }

// Create once per TUI load, above the session route. Only the caller reads legacy or saved settings.
export function createTranscriptVisibility() {
  const [sessions, setSessions] = createSignal<ReadonlyMap<string, State>>(new Map())

  function session(
    id: string,
    baseline: () => TranscriptFilter.Selection,
    legacyThinking: () => string | undefined,
  ) {
    const state = () => sessions().get(id) ?? empty
    function update(change: (current: State) => State) {
      setSessions((all) => new Map(all).set(id, change(all.get(id) ?? empty)))
    }
    const fields = (): VisibilityFields => ({ ...state().saved, ...state().temporary })
    const thinkingMode = (): ThinkingMode =>
      fields().thinking ?? (!baseline().thinking.shown ? "compact" : legacyThinking() === "show" ? "stream" : "header")
    const toolsMode = (): ToolsMode => fields().tools_mode ?? "all"

    function selection(): TranscriptFilter.Selection {
      const current = fields()
      const result = { ...baseline() }
      for (const { key } of TranscriptFilter.Kinds) {
        const base = result[key]
        if (key === "thinking") {
          result[key] = { ...base, shown: thinkingMode() !== "compact" }
          continue
        }
        if (key !== "tools" && key !== "file_actions") {
          result[key] = { ...base, shown: current[key] ?? base.shown }
          continue
        }
        const prefix = `${key}.only.`
        const named = Object.entries(current).flatMap(([field, value]) =>
          field.startsWith(prefix) && typeof value === "boolean" ? [[field.slice(prefix.length), value]] : [],
        )
        result[key] = {
          shown: current[key] ?? base.shown,
          other: current[`${key}.other`] ?? base.other,
          only: Object.setPrototypeOf({ ...base.only, ...Object.fromEntries(named) }, null),
        }
      }
      return result
    }

    function patch(changes: VisibilityFields) {
      update((current) => {
        const edits = new Map(current.edits)
        for (const field of Object.keys(changes)) edits.set(field, Symbol())
        return { ...current, temporary: { ...current.temporary, ...changes }, edits }
      })
    }

    function toggleName(target:
      | { readonly kind: "tools"; readonly name: string }
      | { readonly kind: "file_actions"; readonly name: TranscriptFilter.FileAction },
    ) {
      const group = selection()[target.kind]
      const shown = Object.hasOwn(group.only, target.name) ? group.only[target.name] : group.other
      patch({ [`${target.kind}.only.${target.name}`]: !shown })
    }

    function snapshot() {
      const captured = state()
      return {
        fields: captured.temporary,
        acknowledge(saved: VisibilityFields) {
          update((current) => {
            const temporary = { ...current.temporary }
            const edits = new Map(current.edits)
            for (const [field, stamp] of captured.edits) {
              if (edits.get(field) !== stamp) continue
              Reflect.deleteProperty(temporary, field)
              edits.delete(field)
            }
            return { ...current, saved, temporary, edits }
          })
        },
      }
    }

    return {
      selection,
      thinkingMode,
      toolsMode,
      genericOutputOverride: () => state().genericOutputOverride,
      setGenericOutputOverride(value: boolean) {
        update((current) => ({ ...current, genericOutputOverride: value }))
      },
      // Eligibility never overrides explicit category policies. The route owns safety exceptions.
      toolEligible(part: ToolPart) {
        const mode = toolsMode()
        return mode === "all" || (mode === "important" && TranscriptFilter.importantTool(part.tool))
      },
      patch,
      toggleName,
      toggleOther(target:
        | { readonly kind: "tools"; readonly pin: readonly string[] }
        | { readonly kind: "file_actions"; readonly pin: readonly TranscriptFilter.FileAction[] },
      ) {
        const group = selection()[target.kind]
        const pins = target.pin.flatMap((name) =>
          Object.hasOwn(group.only, name) ? [] : [[`${target.kind}.only.${name}`, group.other]],
        )
        patch({ ...Object.fromEntries(pins), [`${target.kind}.other`]: !group.other })
      },
      toggleKind(kind: Exclude<TranscriptFilter.Kind, "thinking">) {
        patch({ [kind]: !selection()[kind].shown })
      },
      reset(field: Field) {
        update((current) => {
          const temporary = { ...current.temporary }
          const edits = new Map(current.edits)
          delete temporary[field]
          edits.delete(field)
          return { ...current, temporary, edits }
        })
      },
      setSaved(saved: VisibilityFields) {
        update((current) => ({ ...current, saved }))
      },
      snapshot,
    }
  }

  return { session }
}
