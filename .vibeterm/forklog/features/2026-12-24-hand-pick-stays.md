# An agent or model picked by hand stays until a prompt is sent on it

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `hand-pick-stays`
- First local commit: `e2846c9061` (reviewed as `28a8862258`)
- Current local commit(s): `e2846c9061`, `8d1d163940`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: not checked

## Release note

- The agent, model and thinking level you pick by hand stay selected until you send a prompt, whatever a compaction, a revert or another client changes meanwhile.

## Goals

- A pick made by hand is compared as it was set, not as it resolves, so a model the server stopped listing doesn't count as one.
- A change that a pick kept out is followed once the person goes back to the old choice. A send the server refuses gives the hold back.
- A message that only repeats the last one's choice (a prompt compaction copied) and a `!command` don't move the pick while the session's row stays the same.

## Non-goals

- An unsent pick doesn't survive a tab restart. It does survive a session switch since [Default by name](./2026-12-25-default-by-name.md), which keeps one pick per session.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `e2846c9061` | 2026-12-23 | The hold, released by a send | `adopted` in `packages/tui/src/context/local.tsx`; its readers in `packages/tui/src/component/prompt/index.tsx` |
| `8d1d163940` | 2026-12-23 | The pick as set, both orders of `plan_exit`, changes that were kept out, refused sends | the same, and `plan_exit`/`plan_enter` in `packages/tui/src/routes/session/index.tsx` |

## Verification

- `packages/tui/test/routes/session/adopt-latest-selection.test.tsx`. An independent review accepted `abb00cf31b`, which was picked unchanged as `8d1d163940`.

## Timeline

- 2026-12-24 [Next version put together](../sessions/2026-12-24-pauses-picks-status-row.md) - [`ses_d68025cadffeGgP6I9MAZi391s`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d68025cadffeGgP6I9MAZi391s) wrote both commits.

## Current maintenance notes

- Known, also without this change: opening a session whose row was moved to a newer model, before any prompt there, can move it back once its history loads. The first loaded message must not count as a change when the row is known.
