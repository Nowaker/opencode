import path from "node:path"

export type Target = {
  readonly modulePath: string
  readonly sessionId: string
  readonly directory: string
}

export type Save = (state: {
  readonly text: string
  readonly caret: number
  readonly selection?: { readonly start: number; readonly end: number }
  readonly draftId?: string
}) => void

export function open(target: Target | undefined): Save | undefined {
  if (!target || !path.isAbsolute(target.modulePath)) return
  try {
    // This optional external module must load synchronously: the input owner
    // starts reading as soon as this returns, including in the compiled worker.
    const module: {
      readonly createInstantDraftCheckpoint?: (input: Omit<Target, "modulePath">) => { save: Save } | undefined
    } = require(target.modulePath)
    const sink = module.createInstantDraftCheckpoint?.({ sessionId: target.sessionId, directory: target.directory })
    if (sink) return (state) => sink.save(state)
  } catch (error) {
    if (!(error instanceof Error)) throw error
    return
  }
}
