---
ai_authors:
  - session: ses_d32ea59a7ffe0Q2qs7TFMBqEjp
    model: openai/gpt-6.2-sol
    variant: medium
    agent: Hephaestus - Deep Agent
    machine: desktop
    tool: opencode (Vibeterm)
    role: review follow-up and verification
  - session: ses_d3298a095ffemERryvPxWOgBL8
    model: openai/gpt-6.2-sol
    variant: high
    agent: Sisyphus-Junior
    machine: desktop
    tool: opencode (Vibeterm)
    role: forklog and release note
    date: 2026-12-31
  - session: ses_d32997640ffeR3TR3sJZjsnBKO
    model: openai/gpt-6.2-sol
    variant: low
    agent: Sisyphus-Junior
    machine: desktop
    tool: opencode (Vibeterm)
    role: exact-base child waiter evidence
---

# An unpause survives an engine that dies before the run begins

This forklog entry covers the follow-up in the `crash-safe-unpause` worktree. It does not record an integration or deployment.

## Original request

> D no changes for after-first-write or archived plain unpause; document old OpenCode reads a live lift as a pause in forklog and release note, including safe downgrade behavior.

## Contract

When an unpause needs to start or resume work, the engine keeps the pause on disk until the resumed work makes its first durable write. A compatible engine treats the live lift as unpaused. If the engine dies before the first write, the retained pause lets an explicit unpause try again. Behavior after the first write and plain unpause of an archived session are unchanged.

A Stop also ends a lift of the same pause that came in while it waited for the write lock; a Stop never does nothing without saying so.

## Mixed versions and downgrade

Older OpenCode reads the retained pause as an ordinary pause even while the newer engine's lift is live. Don't unpause it from the old engine while the new engine still owns the run. To downgrade, quiesce and stop the newer engine before starting the older one against the same session store. If the pause is still there, explicitly unpause it on the older engine to recover the held work. That engine's own unpause is not protected against another crash before the first write.

Unchanged limit: another engine can clear a child's ordinary inherited pause while a live engine is waiting to resume that child. If the waiting engine dies before taking up the work, no engine adopts it automatically. A child waiting directly on a failed step is instead marked due and stays paused for its waiter.

## Release note

- If OpenCode dies after unpause but before the resumed work first writes to disk, unpause the session again to continue. This change doesn't affect work that has already made its first write or plain unpause of archived sessions.
- Older OpenCode shows a session as paused even while a newer engine is resuming it. When downgrading, stop the newer engine before starting the older one, then explicitly unpause any session still held. If the older engine itself crashes during unpause before the first write, the wake can still be lost.
