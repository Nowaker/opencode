# A Stop beside a paused turn leaves that turn alone

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `stop-keeps-resting-turn`, on `early-stop-counts` (`1b42d3c7d4`)
- First local commit: the commit titled "fix(session): a Stop beside a paused turn keeps the calls the pause kept"
- Current local commit(s): that one, and "fix(session): a Stop of a /compact beside a paused turn keeps that turn"
- Upstream base when introduced: `v1.19.6`
- Last checked against upstream: not checked
- Upstream: none, the pause is the fork's own

## Release note

- Two <kbd>esc</kbd> for a `!` command or a `/compact` in a paused session no longer drop the tool calls the pause kept, nor end the paused turn's background subagents.
- `POST /session/:id/abort` takes `keepsPausedTurn=true`.

## Original request

[`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu), 2026-12-31:

> "FIELD". The Stop says what it is for. Conditions: left out, everything is as today; the engine decides by what is there when the Stop arrives, so with the field set it ends a running ! command and otherwise nothing; an older engine that doesn't know the field behaves as today, and nothing may be refused because of it. Name it by its meaning, not by the TUI's state. Your two tests are the right ones. If /compact in a paused session has the same gap, same branch, a commit of its own.

## Goals

- A Stop meant for what runs beside a paused turn never ends that turn.
- A Stop without the field does what it did.

## Non-goals

- A `/compact` that has come to rest in the pause: it stays due and runs with the unpause, where an ESC stops it. The engine cannot tell whether a Stop that arrives then was meant for it or for a `!` command that is over.
- An undo (`tui-revert`) in a paused session.

## Rationale and constraints

- New with `b90f2a8ca8` (2026-12-25), so in `de8c800ac8` and in no version installed before it: until then no Stop ended a turn that rests in a pause.
- `!ls` ran for 37 ms and was over 64 ms before the Stop arrived. With nothing running, a person's Stop counted as one of the turn that rests in the pause, and `storeCanceled` settled its deferred calls. An API client may mean exactly that, so the Stop has to say which.
- The TUI sends the field with every Stop, as only the engine knows whether the turn rests by then. `SessionPrompt.cancel` honours it only while it does: the pause is in force, no unpause has taken it up, and no run is there but that of a `/compact`, or the turn's own while it saves the snapshots of its last step (`rests` in `Starting`). A subagent's turn that waits for its parent's unpause has a run, and is ended.
- Such a Stop is an abort that ends no turn, with two differences. It leaves background subagents alone. And a `/compact` it cancels does not leave the work to the next prompt, as another abort between two steps does: with that mark the unpause ran nothing.
- A compaction the paused turn was due itself (`auto`) stays due.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| the first above | 2026-12-31 | `!` commands, the field, the TUI | `keepsPausedTurn` in `AbortQuery`, `SessionAbort.CancelOptions` and `abort` (`component/prompt/index.tsx`); `keeps` in `SessionPrompt.cancel`; `SessionRunState.cancel` |
| the second above | 2026-12-31 | `/compact` | `compact` in `Starting`; `resume` and `due` in `storeCanceled` |

## Verification

See [the session record](../sessions/2026-12-31-stop-beside-paused-turn.md).

## Timeline

- 2026-12-31 [`ses_d922831f2ffe4BWvYBNEomy1aK`](../sessions/2026-12-31-stop-beside-paused-turn.md) - found in the trials of the early Stop, and fixed.

## Current maintenance notes

- Another client that shows a pause and has a Stop sends the field too, or its Stop can still drop the calls. For Portal and a voice client, vibeterm-api adds it (`vibeterm-api/abort.ts` in opencode-tools).
