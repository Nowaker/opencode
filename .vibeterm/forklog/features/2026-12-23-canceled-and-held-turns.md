# Canceled, held and interrupted turns keep their prompts in order

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `canceled-work-followups`
- First local commit: `b820008dee`
- Current local commit(s): `b820008dee`, `ccaf43c9c1`, `877f22e3da`, `27f853c39d`, `22e1c8a023`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: not checked

## Original request

Reviews of [the compaction takeover](./2026-12-22-compaction-prompt-takeover.md) found prompts that a cancel, a pause or a killed process could still lose or reorder.

## Goals

- Work canceled between two steps stays canceled until a person's next prompt.
- A prompt queued behind interrupted work stays behind it when OpenCode is killed and started again, also when it is killed while writing a compaction summary.
- A prompt held by a pause while an ended turn saves its snapshots is answered after the unpause.
- A cancel marks only the compactions requested before it.

## Non-goals

- Telling a person's cancel from an API abort on the message itself. That is a separate change, still in review.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `b820008dee` | 2026-12-23 | Work canceled between two steps waits for a person | `run-state.ts`, `prompt.ts` |
| `ccaf43c9c1` | 2026-12-23 | A prompt stays behind the work it takes up through a restart | `prompt.ts`, `compaction-continuation.ts` |
| `877f22e3da` | 2026-12-23 | A prompt held while an ended turn saves its snapshots is answered | `run.drained` in `prompt.ts` |
| `27f853c39d` | 2026-12-23 | A prompt stays out of a summary a killed process cut off | `behind` in `prompt.ts` |
| `22e1c8a023` | 2026-12-23 | Only compactions requested before a cancel are marked | `abort.ts`, `prompt.ts` |

## Verification

- Each change has a test in `prompt.test.ts` or `pause.test.ts` that failed before it, as reported by the author; independently reviewed by reading.

## Timeline

- 2026-12-23 [`ses_d63b75b4fffe55RYk6tGVpL6ds`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d63b75b4fffe55RYk6tGVpL6ds) - written; landed by the fork coordinator.

## Current maintenance notes

- Known gaps: a process killed between a finished summary and its continuation still hides queued prompts, and one killed during an ordinary automatic compaction still summarizes the waiting prompt.
