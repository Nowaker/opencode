import { Effect } from "effect"
import type { InstanceContext } from "@/project/instance-context"

// Bumped when a writer starts and never reset: a shared capture that a writer started during is taken again.
const generations = new Map<string, number>()

export function snapshotWorktree(instance: InstanceContext | undefined) {
  return instance?.project.vcs === "git" ? instance.worktree : undefined
}

function enter(worktree: string) {
  generations.set(worktree, (generations.get(worktree) ?? 0) + 1)
}

export const snapshotWriters = {
  current(worktree: string) {
    return { generation: generations.get(worktree) ?? 0 }
  },

  hold<A, E, R>(worktree: string | undefined, work: Effect.Effect<A, E, R>) {
    if (worktree === undefined) return work
    return Effect.andThen(Effect.sync(() => enter(worktree)), work)
  },

  async runPromise<A>(worktree: string, work: () => PromiseLike<A>) {
    enter(worktree)
    return await work()
  },
}
