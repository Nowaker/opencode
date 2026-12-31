# An agent or model picked by hand stays until a prompt is sent on it

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `hand-pick-stays`
- First local commit: `e2846c9061` (reviewed as `28a8862258`)
- Current local commit(s): `e2846c9061`, `8d1d163940`, `75d9f1c4c5`, `dfccf297ab`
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
| `75d9f1c4c5` | 2026-12-30 | The pick survives the first prompt another client sends into an empty session, and two refused sends in a row | `packages/tui/src/context/local.tsx`, `packages/tui/src/component/prompt/index.tsx` |
| `dfccf297ab` | 2026-12-30 | The notice that a chosen agent or model is not available ends once the text or the pick changes | `packages/tui/src/component/prompt/index.tsx` |

## Verification

- `packages/tui/test/routes/session/adopt-latest-selection.test.tsx`. An independent review accepted `abb00cf31b`, which was picked unchanged as `8d1d163940`.

## Timeline

- 2026-12-24 [Next version put together](../sessions/2026-12-24-pauses-picks-status-row.md) - [`ses_d68025cadffeGgP6I9MAZi391s`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d68025cadffeGgP6I9MAZi391s) wrote both commits.
- 2026-12-25 [`ses_d68025cadffeGgP6I9MAZi391s`](../sessions/2026-12-25-enter-means-the-command.md) - branch `open-keeps-bump`, which fixed what the first note below used to describe; landed as `d207422aa0` to `a4557800b1`. `gone-agent-follows-bump` builds on it; tested, not landed.
- 2026-12-30 [`ses_d68025cadffeGgP6I9MAZi391s`](../sessions/2026-12-30-first-prompt-picks-and-records.md) - branch `first-prompt-pick`, for the version after vt-1398.

## Current maintenance notes

- The first message loaded after the row must not count as a change when the row is known: it would undo a model bump made since the last prompt (`d207422aa0`).
- Known limits: several queued prompts on different models, copied by a compaction, can move the pick when nothing was picked by hand; tabbing through all agents before the history of a session has loaded can count as a hand pick.
