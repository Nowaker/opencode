# ESC counts while a turn is still on its way

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `early-stop-counts`, on `de8c800ac8`
- First local commit: the commit titled "fix(tui): an ESC right after an unpause or a ! command stops its turn"
- Current local commit(s): that one, and "fix(session): an early Stop ends the requests it was meant for", "fix(tui): an early ESC stops a /compact too" and "fix(session): a prompt stopped before its first step says so" on `stop-keeps-resting-turn`
- Upstream base when introduced: `v1.19.6`
- Last checked against upstream: not checked
- Upstream: none

## Release note

- Two <kbd>esc</kbd> right after `/unpause`, a `!` command or a `/` command stop its turn. Before, they were lost while the prompt still showed an idle session, and the turn ran on. The line below the prompt says "aborting…" from the second press on.
- An <kbd>esc</kbd> no longer takes back a later one: each started 5 seconds after which the count went to 0, also when a newer first press had come by then.
- A prompt stopped after it was stored and before its first step gets a stopped answer. Before, nothing said that a person had stopped it, and it read as one that no engine ever took up.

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
- The first version kept the Stop in the prompt until its turn showed. An outside review found that it could still end the wrong thing: with two requests on their way the first one used it up and the second ran, and a kept Stop could hit another turn. A Stop now belongs to the requests it was meant for.
- The TUI names each such request in the header `x-opencode-request-id`, and the Stop goes out at once with the names of those still open. The engine cancels a named one that is there, and remembers the others for a minute, so that each ends as it starts (`request-stop.ts`).
- With `onlyRequests` the session showed as idle, so a turn that nobody named goes on.
- An unpause, or a command that lifts the pause, has by then taken up the paused turn. It is canceled as a whole right after the pause has ended, or the next prompt would run its kept calls.
- An answered unpause stays open until its turn shows, or for 3 seconds.
- A Stop in a paused session says that it is not meant for the paused turn: see [a Stop beside a paused turn](./2026-12-31-stop-beside-paused-turn.md). Until then a `!` command there kept none, because the command can be over when the Stop arrives.
- "aborting…" stays while the session runs or a request is open, and for 15 seconds at most.
- The stopped answer (`storeStopped`) is the row the first step would have stored: aborted, `ended: "cancel"`, dated like its prompt, so that it never answers one that came in since. It is stored in the same write as the other marks of the Stop, only for a Stop that ends the turn, and only when no run has stored a step for the prompt (`Run.stepped`). A subagent's prompt gets none, because its caller hears of the Stop itself, nor does one a pause holds.
- The `!` parts of a command's template still run when it was stopped before it came. Only its turn does not start.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| the commit that adds this file | 2026-12-30 | see the release note | `createOpenRequests` in `packages/tui/src/component/prompt/open-requests.ts`, as `sdk.requests`; `createPressWindow` in `early-stop.ts`; their uses in `abort`, `pauseAction`, `sendRun` and `session.interrupt` in `component/prompt/index.tsx`; `session/request-stop.ts`, `cancelRequests` and `endTakenUp` in `packages/opencode` |
| "fix(session): a prompt stopped before its first step says so" | 2027-01-02 | the stopped answer | `storeStopped`, `unstepped` in `storeCanceled` and `Run.stepped` in `session/prompt.ts` |

## Verification

See [the session record](../sessions/2026-12-30-early-stop.md).

## Timeline

- 2026-12-30 [`ses_d922831f2ffe4BWvYBNEomy1aK`](../sessions/2026-12-30-early-stop.md) - found in the trials of `9d5eb6ba8c`, and fixed.

## Current maintenance notes

- Which subagents an ESC ends depends on the tool that started them, and this change does not touch that. Those of OpenCode's own `task` tool are jobs of the engine, and every Stop ends them (`cancelBackgroundJobs` in `session/run-state.ts`). Those of Oh My OpenAgent's `task` tool, which replaces it in a Vibeterm tab, are sessions it prompts itself. The engine has no job for them, so they run on.
- A new way for the prompt to start a turn goes through `sdk.requests.send`, or an early ESC is lost there.
