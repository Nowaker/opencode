type Child = { id: string; parentID?: string; time: { created: number; updated: number } }
type Statuses = Record<string, { type: string } | undefined>

const running = (statuses: Statuses, id: string) => (statuses[id]?.type ?? "idle") !== "idle"

// The order "Subagent N of M" counts a parent's subagents in, and next/previous walk them in.
// 'created' is opencode's, oldest to newest. 'activity' puts the running ones first, oldest to newest,
// so the newest running one meets the finished ones, which follow by last activity, most recent first.
export function subagentOrder<T extends Child>(
  sessions: readonly T[],
  parentID: string,
  statuses: Statuses,
  order: "created" | "activity",
) {
  const children = sessions.filter((x) => x.parentID === parentID)
  if (order === "created") return children.toSorted((a, b) => a.time.created - b.time.created)
  return [
    ...children.filter((x) => running(statuses, x.id)).toSorted((a, b) => a.time.created - b.time.created),
    ...children.filter((x) => !running(statuses, x.id)).toSorted((a, b) => b.time.updated - a.time.updated),
  ]
}

// The subagent the first-subagent key opens. opencode opens the newest; 'activity' the newest running
// one, else the one active most recently.
export function subagentEntry<T extends Child>(
  ordered: readonly T[],
  statuses: Statuses,
  order: "created" | "activity",
) {
  if (order === "created") return ordered.at(-1)
  return ordered.findLast((x) => running(statuses, x.id)) ?? ordered[0]
}
