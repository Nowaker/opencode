import type { SessionV1 } from "@opencode-ai/core/v1/session"

// oh-my-openagent stores one "background task results above" reminder per wake receipt: a user text part from
// recoveryPointerText() in its parent-wake-run-notice.ts, keyed by metadata.omoParentWake. A retry burst lands as a run
// of adjacent parts in one user row. The model needs each run ID once, so a run becomes one reminder listing every
// distinct ID in order. Stored rows are never changed; this shapes only the copy sent to the model.
const RUN_ID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"
const POINTER = new RegExp(
  "^(<system-reminder>\\n\\[BACKGROUND TASK RESULTS ABOVE\\]\\n(?:[^<>\\n]+\\n)*)" +
    `<resume-run-id>(${RUN_ID})</resume-run-id>\\n` +
    "(</system-reminder>(?:\\n<!-- OMO_INTERNAL_(?:INITIATOR|NOREPLY) -->)*)$",
)
const RECEIPT_KEY = /^[0-9a-f]{64}$/

type Pointer = { readonly head: string; readonly runID: string; readonly tail: string }

function pointer(part: SessionV1.Part): Pointer | undefined {
  if (part.type !== "text" || part.ignored) return undefined
  const key: unknown = part.metadata?.omoParentWake
  if (typeof key !== "string" || !RECEIPT_KEY.test(key)) return undefined
  const match = POINTER.exec(part.text)
  return match ? { head: match[1], runID: match[2], tail: match[3] } : undefined
}

function mergeRuns(parts: SessionV1.Part[]): SessionV1.Part[] {
  const merged: SessionV1.Part[] = []
  let run: { readonly part: SessionV1.Part; readonly first: Pointer; readonly runIDs: string[]; size: number } | undefined
  const close = () => {
    if (!run) return
    const { part, first, runIDs, size } = run
    merged.push(size === 1 || part.type !== "text" ? part : {
      ...part,
      text: first.head + runIDs.map((id) => `<resume-run-id>${id}</resume-run-id>\n`).join("") + first.tail,
    })
    run = undefined
  }
  for (const part of parts) {
    const next = pointer(part)
    if (next && run && next.head === run.first.head && next.tail === run.first.tail) {
      if (!run.runIDs.includes(next.runID)) run.runIDs.push(next.runID)
      run.size++
      continue
    }
    close()
    if (next) run = { part, first: next, runIDs: [next.runID], size: 1 }
    else merged.push(part)
  }
  close()
  return merged.length === parts.length ? parts : merged
}

export function project(messages: SessionV1.WithParts[]): SessionV1.WithParts[] {
  return messages.map((message) => {
    if (message.info.role !== "user") return message
    const parts = mergeRuns(message.parts)
    return parts === message.parts ? message : { ...message, parts }
  })
}

export * as RecoveryPointerProjection from "./recovery-pointer-projection"
