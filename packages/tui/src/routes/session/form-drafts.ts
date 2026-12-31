import type { FormValue } from "@opencode/client"

export type FormDraft = {
  tab: number
  answers: Record<string, FormValue | undefined>
  custom: Record<string, string | undefined>
  externalReady: Record<string, boolean>
  selected: number
  editing: boolean
  error: string
}

// Holds in-progress answers per form across FormPrompt remounts, since the
// session route is keyed by sessionID and unmounts on tab switch. Mirrors
// component/prompt/draft-stash.ts: a draft is consumed on take.
export const drafts = new Map<string, { readonly state: FormDraft; readonly edited: boolean }>()

/** Whether a form that is out of view holds something the person entered. */
export const hasFormDrafts = () => [...drafts.values()].some((draft) => draft.edited)
