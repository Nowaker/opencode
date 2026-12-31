# ESC counts while a turn is still on its way

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `early-stop-counts`, on `de8c800ac8`
- First local commit: the commit titled "fix(tui): an ESC right after an unpause or a ! command stops its turn"
- Current local commit(s): the same
- Upstream base when introduced: `v1.19.6`
- Last checked against upstream: not checked
- Upstream: none

## Release note

- Two <kbd>esc</kbd> right after `/unpause`, a `!` command or a `/` command stop its turn. Before, they were lost while the prompt still showed an idle session, and the turn ran on. The line below the prompt says "aborting…" from the second press on.
- An <kbd>esc</kbd> no longer takes back a later one: each started 5 seconds after which the count went to 0, also when a newer first press had come by then.

## Original request

[`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu), 2026-12-30:

> STOP PRESSED TOO EARLY (right after an unpause, or right after ! COMMAND): yes, please build it, for the version after Saturday, on a branch of its own by Fri Jan 8 18:00Z. A stop pressed while the turn is on its way must count, once, and must not stop a turn that starts later.

## Goals

- An ESC counts from the moment the prompt sent what starts the turn.
- The Stop goes out once.
- It never ends a turn that starts later.

## Non-goals

- An ordinary prompt: it goes out through `prompt/admission.tsx`, and was not part of the request.
- A request that another client sent.
- A new session's first command: the prompt that sent it is gone once the session opens.

## Rationale and constraints

- The engine counts a Stop from the moment the request that starts a run reaches it (`starting` in `session/prompt.ts`). The prompt did not: `session.interrupt` and `abort()` do nothing while the session shows as idle, and it does until the engine's first busy status arrives.
- The Stop is kept until that status, because one sent at once could overtake the request it is meant for.
- An unpause is answered before the busy status comes, by about 0.2 s in a real OpenCode. Its Stop goes out with the answer, or at once when the answer is there already, if it says that the session was paused. The engine has the unpause by then. An unpause that was answered and never shows a busy status takes a new ESC for 3 seconds; a Stop that is already kept does not wait for them.
- The answer to a `!` or `/` command comes when it is over, so nothing goes out with that one.
- One Stop ends all that is on its way in the session, so it also forgets the session's other requests.
- A Stop in a paused session says that it is not meant for the paused turn: see [a Stop beside a paused turn](./2026-12-31-stop-beside-paused-turn.md). Until then a `!` command there kept none, because the command can be over when the Stop arrives.
- "aborting…" stays until the turn has shown and ended, or for 3 seconds after the Stop went out when it never shows. An idle session cleared it at once before, and with it the message of a Stop that failed.
- When the prompt is gone, or shows another session, a Stop still goes out and a failure is still told, but the 15 s warning is not started.
- A request is forgotten at the first busy status. It can still be open after its turn ended, and an ESC in between would have hit the next turn.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| the commit that adds this file | 2026-12-30 | see the release note | `createEarlyStop` in `packages/tui/src/component/prompt/early-stop.ts`; `createPressWindow` there; their uses in `abort`, `sendAbort`, `pauseAction`, `sendRun` and `session.interrupt` in `component/prompt/index.tsx` |

## Verification

See [the session record](../sessions/2026-12-30-early-stop.md).

## Timeline

- 2026-12-30 [`ses_d922831f2ffe4BWvYBNEomy1aK`](../sessions/2026-12-30-early-stop.md) - found in the trials of `9d5eb6ba8c`, and fixed.

## Current maintenance notes

- Which subagents an ESC ends depends on the tool that started them, and this change does not touch that. Those of OpenCode's own `task` tool are jobs of the engine, and every Stop ends them (`cancelBackgroundJobs` in `session/run-state.ts`). Those of Oh My OpenAgent's `task` tool, which replaces it in a Vibeterm tab, are sessions it prompts itself. The engine has no job for them, so they run on.
- A new way for the prompt to start a turn goes through `earlyStop.sent`, or an early ESC is lost there.
