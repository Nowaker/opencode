import { createHash, randomUUID } from "node:crypto"
import type {
  TuiComposerApi,
  TuiComposerDeliverRefusal,
  TuiComposerDeliverRequest,
  TuiComposerDeliverResult,
  TuiComposerDraft,
  TuiComposerGuard,
  TuiComposerResult,
  TuiComposerSealResult,
  TuiComposerSnapshot,
  TuiPromptRef,
} from "@opencode-ai/plugin/tui"
import type { ComposerSeal } from "../context/composer-seal"
import { copyPromptParts } from "../prompt/undo"
import { Identifier } from "@opencode-ai/core/id/id"

/**
 * The shown session's composer is replaced by a permission or question prompt. A delivery still goes through: the
 * server stores it and the turn waiting on that prompt reads it once the person answered, so the prompt is neither
 * answered nor dismissed. `disabled` is what would disable the composer itself, such as a revert being applied.
 */
export type PromptHeld = { disabled: boolean }
type State = { dialog: boolean; ready: boolean; sessionID: string | null; held?: PromptHeld }
type Content = Pick<TuiComposerSnapshot, "generation" | "sha256" | "partsSha256">
/** Sends a delivery past the composer; see `TuiComposerApi.deliver`. Absent, every delivery is `unmounted`. */
export type PromptSend = (
  request: Required<Omit<TuiComposerDeliverRequest, "metadata">> & Pick<TuiComposerDeliverRequest, "metadata">,
) => TuiComposerDeliverResult

/** All checks and mutations run synchronously on the owning TUI thread. */
export function createPromptControl(
  read: () => TuiPromptRef | undefined,
  state: () => State,
  composerSeal?: ComposerSeal,
  send?: PromptSend,
  /** Calls back as the TUI closes, while the composer is still there. */
  onClose?: (close: () => void) => void,
): TuiComposerApi {
  let active: TuiPromptRef | undefined
  let generation = randomUUID()
  const replacements = new Map<string, { key: string; receipt: TuiComposerResult }>()
  const submissions = new Map<string, { key: string; receipt: TuiComposerResult }>()
  const deliveries = new Map<string, { receipt: TuiComposerDeliverResult & { status: "submitted" }; metadata: string }>()

  function observe() {
    const ref = read()
    if (active !== ref) {
      active = ref
      generation = randomUUID()
      replacements.clear()
    }
    const current = ref?.current
    const handoff = ref?.handoff
    const flags = state()
    // A dialog or shell mode is reported only once nothing else stands in the way, so neither hides syncing.
    const reason: TuiComposerSnapshot["reason"] = !ref ? "unmounted" : !handoff ? "unsupported"
      : composerSeal?.sealed() ? "disabled"
      : !handoff.visible ? "hidden" : handoff.disabled ? "disabled"
      : !flags.ready || !handoff.ready ? "syncing"
      : flags.dialog ? "dialog"
      : current?.mode === "shell" ? "shell" : "ready"
    return { ref, current, handoff, flags, reason }
  }

  // What the composer held as the TUI closed. Plugins shut down after it is gone, and may still want to save its text.
  let last: TuiComposerDraft | undefined
  onClose?.(() => {
    const held = draft()
    last = { ...held, parts: copyPromptParts(held.parts), caret: held.caret && structuredClone(held.caret) }
  })

  function draft(): TuiComposerDraft {
    const { ref, current, handoff, flags, reason } = observe()
    if (!ref && last) return { ...last, ready: false, reason }
    return {
      generation, revision: handoff?.revision ?? 0, ready: reason === "ready", reason, sessionID: flags.sessionID,
      mode: current?.mode ?? "normal", input: current?.input ?? "", parts: current?.parts ?? [],
      ...(current?.draftID === undefined ? {} : { draftID: current.draftID }),
      ...(current?.promptOptions === undefined ? {} : { promptOptions: structuredClone(current.promptOptions) }),
      ...(current?.title === undefined ? {} : { title: current.title }),
      ...(current?.titleModel === undefined ? {} : { titleModel: { ...current.titleModel } }),
      caret: handoff?.caret?.() ?? null,
    }
  }

  function snapshot(): TuiComposerSnapshot {
    const { ref, current, handoff, flags, reason } = observe()
    const busy = handoff?.busy
    return {
      generation, revision: handoff?.revision ?? 0, ready: reason === "ready", reason,
      focused: ref?.focused ?? false, visible: handoff?.visible ?? false,
      disabled: reason === "disabled" || (handoff?.disabled ?? true), dialog: flags.dialog, sessionID: flags.sessionID,
      sha256: createHash("sha256").update(current?.input ?? "").digest("hex"),
      partsSha256: createHash("sha256").update(JSON.stringify(current?.parts ?? [])).digest("hex"),
      inputBytes: Buffer.byteLength(current?.input ?? ""), parts: current?.parts.length ?? 0,
      mode: current?.mode ?? "normal",
      ...(handoff?.presetPromptOptions ? { acceptsPromptOptions: true } : {}),
      ...(handoff?.acceptsTitle ? { acceptsTitle: true } : {}),
      ...(composerSeal && typeof busy === "boolean" ? { busy: busy || composerSeal.busy() } : {}),
    }
  }

  // The revision advances when our own write settles, so only content can say
  // whether the composer still holds what the caller described.
  function matches(request: Content, current: TuiComposerSnapshot) {
    return request.generation === current.generation && request.sha256 === current.sha256
      && request.partsSha256 === current.partsSha256
  }

  function key(request: TuiComposerGuard) {
    return JSON.stringify([request.generation, request.sha256, request.partsSha256, request.correlationId])
  }

  function seal(): TuiComposerSealResult {
    const { ref, handoff } = observe()
    if (!ref) return { status: "refused", reason: "unmounted" }
    if (!composerSeal || handoff?.busy === undefined) return { status: "refused", reason: "unsupported" }
    if (composerSeal.sealed()) return { status: "refused", reason: "sealed" }
    /* An open dialog is left open, not closed: the seal blocks every key, paste and click that could act in it,
       and closing it would run its onClose, which may commit what it was doing. */
    if (handoff.busy || composerSeal.busy()) return { status: "refused", reason: "busy" }
    const held = composerSeal.acquire()
    const captured = draft()
    return {
      status: "sealed",
      seal: held,
      draft: { ...captured, parts: copyPromptParts(captured.parts), caret: captured.caret && structuredClone(captured.caret) },
    }
  }

  /* Gated on what decides whether the composer could submit at all, minus what only stands between a person and
     the composer: an open dialog, shell mode, focus and a permission or question prompt in its place (`PromptHeld`)
     are not reasons to refuse, since nothing is typed. */
  function deliver(request: TuiComposerDeliverRequest): TuiComposerDeliverResult {
    const ids = { messageID: request.messageID ?? Identifier.ascending("message"), partID: request.partID ?? Identifier.ascending("part") }
    if (!ids.messageID.startsWith("msg_") || !ids.partID.startsWith("prt_")) return { status: "not-ready", reason: "invalid" }
    if (request.metadata !== undefined && !isJsonObject(request.metadata)) return { status: "not-ready", reason: "invalid" }
    const metadata = request.metadata === undefined ? "" : canonicalJson(request.metadata)
    const earlier = deliveries.get(ids.messageID)
    if (earlier)
      return earlier.receipt.partID === ids.partID && earlier.metadata === metadata
        ? earlier.receipt
        : { status: "not-ready", reason: "invalid" }
    const { ref, handoff, flags } = observe()
    const refuse = (reason: TuiComposerDeliverRefusal): TuiComposerDeliverResult => ({ status: "not-ready", reason })
    const gate = ref ? handoff : flags.held && { visible: true, disabled: flags.held.disabled }
    if (!gate || !send) return refuse("unmounted")
    if (composerSeal?.sealed()) return refuse("disabled")
    if (!gate.visible) return refuse("hidden")
    if (gate.disabled) return refuse("disabled")
    if (!flags.ready) return refuse("syncing")
    if (flags.sessionID !== request.sessionID) return refuse("session")
    const result = send({
      sessionID: request.sessionID,
      text: request.text,
      ...ids,
      ...(request.metadata === undefined ? {} : { metadata: structuredClone(request.metadata) }),
    })
    if (result.status === "submitted") {
      deliveries.set(ids.messageID, { receipt: result, metadata })
      const oldest = deliveries.keys().next()
      if (deliveries.size > 256 && !oldest.done) deliveries.delete(oldest.value)
    }
    return result
  }

  return {
    seal,
    snapshot,
    read: draft,
    deliver,
    deliveryMetadata: true,
    sealsOverDialog: true,
    replacesMode: true,
    replace(request) {
      const current = snapshot()
      const parts = request.promptParts ?? []
      const requestKey = JSON.stringify([
        key(request),
        createHash("sha256").update(request.text).digest("hex"),
        createHash("sha256").update(JSON.stringify(parts)).digest("hex"),
        request.caret ?? null,
        request.draftID ?? null,
        request.mode ?? "normal",
        request.promptOptions === undefined ? null : canonicalJson(request.promptOptions),
        request.title ?? null,
        request.titleModel ? canonicalJson(request.titleModel) : null,
      ])
      const replacement = replacements.get(request.correlationId)
      if (replacement) {
        return replacement.key === requestKey && matches(replacement.receipt.snapshot, current)
          ? replacement.receipt : { status: "conflict", snapshot: current }
      }
      if (!matches(request, current)) return { status: "conflict", snapshot: current }
      if (!current.ready || !active) return { status: "not-ready", snapshot: current }
      if (request.promptOptions !== undefined && !current.acceptsPromptOptions) return { status: "not-ready", snapshot: current }
      active.set({
        input: request.text,
        parts: structuredClone(parts),
        // A guard spread from a snapshot carries its `mode`; only a change of mode is written.
        ...(request.mode === undefined || request.mode === current.mode ? {} : { mode: request.mode }),
        ...(request.draftID === undefined ? {} : { draftID: request.draftID }),
        ...(current.acceptsTitle && request.title !== undefined ? { title: request.title } : {}),
        ...(current.acceptsTitle && request.titleModel ? { titleModel: { ...request.titleModel } } : {}),
      })
      if (request.caret) active.handoff?.place?.(request.caret)
      const accepted = snapshot()
      const exact = active?.current.input === request.text
        && JSON.stringify(active.current.parts) === JSON.stringify(parts)
        && accepted.generation === current.generation && accepted.mode === (request.mode ?? "normal")
        && (request.draftID === undefined || active.current.draftID === request.draftID)
      const receipt: TuiComposerResult = { status: exact ? "accepted" : "mismatch", snapshot: accepted }
      if (exact && active) {
        const options = request.promptOptions && structuredClone(request.promptOptions)
        const draftID = active.current.draftID
        let available = options !== undefined
        active.handoff?.presetPromptOptions?.(() => {
          if (!available) return undefined
          available = false
          const latest = snapshot()
          return latest.sessionID === accepted.sessionID && latest.mode === accepted.mode &&
            latest.revision === accepted.revision && active?.current.draftID === draftID && matches(accepted, latest)
            ? options : undefined
        })
      }
      replacements.set(request.correlationId, { key: requestKey, receipt })
      return receipt
    },
    submit(request) {
      const requestKey = key(request)
      const submission = submissions.get(request.correlationId)
      if (submission?.key === requestKey) return submission.receipt
      const current = snapshot()
      if (submission) return { status: "conflict", snapshot: current }
      if (!matches(request, current)) return { status: "conflict", snapshot: current }
      // A completion popup is the person's to pick from, but it does not change what the caller asks to send.
      const popup = current.reason === "syncing" && state().ready && active?.handoff?.popup === true &&
        !current.dialog && current.mode === "normal"
      if ((!current.ready && !popup) || !active?.handoff?.submit) return { status: "not-ready", snapshot: current }
      const receipt: TuiComposerResult = { status: "submitted", snapshot: current }
      submissions.set(request.correlationId, { key: requestKey, receipt })
      const sent = active.handoff.submit({ input: active.current.input, parts: active.current.parts.length }, request.typed === true)
      if (sent !== false) return receipt
      submissions.delete(request.correlationId)
      return { status: "not-ready", snapshot: current }
    },
  }
}

// Strings, finite numbers, booleans, null, arrays and objects whose prototype is Object's or null, with no cycles.
function isJsonObject(value: unknown): value is Record<string, unknown> {
  const seen = new Set<object>()
  const json = (item: unknown): boolean => {
    if (item === null || typeof item === "string" || typeof item === "boolean") return true
    if (typeof item === "number") return Number.isFinite(item)
    if (typeof item !== "object" || seen.has(item)) return false
    seen.add(item)
    const plain = Array.isArray(item) ? item.every(json) : isPlain(item) && Object.values(item).every(json)
    seen.delete(item)
    return plain
  }
  return isPlain(value) && json(value)
}

function isPlain(value: unknown): value is object {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

// JSON with object keys sorted, so two deliveries of the same metadata compare equal whatever their key order.
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`
  if (value !== null && typeof value === "object")
    return `{${Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
      .join(",")}}`
  return JSON.stringify(value)
}
