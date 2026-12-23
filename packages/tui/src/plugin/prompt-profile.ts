import type {
  TuiComposerApi,
  TuiComposerNextTurn,
  TuiComposerProfile,
  TuiComposerProfileRefusal,
  TuiComposerProfileRequest,
  TuiComposerProfileResult,
} from "@opencode-ai/plugin/tui"
import type { useLocal } from "../context/local"

/**
 * `api.prompt.setProfile`: every check happens before anything is set, then each field goes through the same setter
 * its picker uses, so the next prompt runs on it and model.json remembers it exactly as after a pick by key.
 */
export function createPromptProfile(
  local: ReturnType<typeof useLocal>,
  state: () => { ready: boolean; sessionID: string | null; nextTurn?: TuiComposerNextTurn },
): Required<Pick<TuiComposerApi, "profile" | "setProfile" | "setsProfile">> {
  function profile(): TuiComposerProfile {
    const model = local.model.current()
    const nextTurn = state().nextTurn
    return {
      agent: local.agent.current()?.name ?? null,
      model: model ? { providerID: model.providerID, modelID: model.modelID } : null,
      variant: local.model.variant.current() ?? null,
      ...(nextTurn ? { nextTurn } : {}),
    }
  }

  function setProfile(request: TuiComposerProfileRequest): TuiComposerProfileResult {
    const refusal = refuse(request)
    if (refusal) return { status: "refused", reason: refusal, profile: profile() }
    if (request.agent !== undefined) local.agent.set(request.agent)
    if (request.model) local.model.set({ providerID: request.model.providerID, modelID: request.model.modelID }, { recent: true })
    if (request.variant !== undefined) local.model.variant.set(request.variant ?? "default")
    return { status: "applied", profile: profile() }
  }

  function refuse(request: TuiComposerProfileRequest): TuiComposerProfileRefusal | undefined {
    if (!wellFormed(request)) return "invalid"
    const flags = state()
    if (!flags.ready) return "syncing"
    if (request.sessionID !== undefined && request.sessionID !== flags.sessionID) return "session"
    if (request.agent !== undefined && !local.agent.list().some((x) => x.name === request.agent)) return "agent"
    if (request.model && !local.model.valid(request.model)) return "model"
    if (typeof request.variant !== "string") return
    const target =
      request.model ?? (request.agent === undefined ? local.model.current() : local.model.forAgent(request.agent))
    if (!target || !local.model.variants(target).includes(request.variant)) return "variant"
  }

  return { profile, setProfile, setsProfile: true }
}

function wellFormed(request: unknown): request is TuiComposerProfileRequest {
  if (typeof request !== "object" || request === null) return false
  const value = request as Record<string, unknown>
  const model = value.model as Record<string, unknown> | null | undefined
  return (
    (value.sessionID === undefined || value.sessionID === null || typeof value.sessionID === "string") &&
    (value.agent === undefined || typeof value.agent === "string") &&
    (model === undefined ||
      (typeof model === "object" && model !== null && typeof model.providerID === "string" && typeof model.modelID === "string")) &&
    (value.variant === undefined || value.variant === null || typeof value.variant === "string")
  )
}
