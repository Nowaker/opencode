# A switched turn goes on after its own tool calls

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `switch-own-steps` (after `claude-full-history`)
- First local commit: `d8d2b8518d`
- Current local commit(s): `d8d2b8518d`
- Upstream base when introduced: fork only, the automatic switch is ours

## Original request

The review of [long sessions can switch](./2026-12-23-switch-long-sessions.md) found that a switched turn stopped at its first tool call and waited for a person. The forks coordinator `ses_d63d4bd4cffe1wuhnRs1HsBQAu` made it a P1 and holds both back until a live test.

## Release note

- After an automatic switch, a session works on with its tools on the other provider instead of pausing at the first one.

## Rationale and constraints

- Away, the session got a portable history without any reasoning, and the turn was then refused because its own reasoning was missing. That was caution. By their docs, Claude drops thinking it can't use and wants its own steps back complete, and GPT takes calls without reasoning when no item IDs are sent.
- Away and at home a session now sends the same form: its ordinary history without the reasoning of the respective other provider. The separate converter is gone.
- `cannotCross` keeps only the checks for what can't be sent: hosted tools, unsupported media, structured answers, unfinished calls. It runs before anything is sent.
- A finished summary and cleared or truncated results cross, so a compacted session can switch.
- `/global/health` reports `session.auto-switch.continues-after-tool-call.v1`. Vibeterm also searches the compiled binary for that name, so it must not appear in a build without this commit.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `d8d2b8518d` | 2026-12-25 | One form of history, capability flag | `cannotCross` and `withoutForeignReasoning` in `packages/opencode/src/session/auto-switch-transcript.ts`; `requestMessages` in `runAttempt` in `prompt.ts`; `groups/global.ts` and `handlers/global.ts` |

## Verification

- `auto-switch-transcript.test.ts`: the request each provider gets, with parallel calls, a failed call, a cleared result and a summary.
- `auto-switch-v1-matrix.test.ts`, each for a Claude and a GPT session: several tool calls away, coming home in the middle of a turn, an image, a compacted session.
- On the old code the tests for tool calls away and for a compacted session fail. Fake providers only; no real provider has been tried yet.

## Timeline

- 2026-12-25 [`ses_d63b75b4fffe55RYk6tGVpL6ds`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d63b75b4fffe55RYk6tGVpL6ds) - written.

## Current maintenance notes

- Open: GPT may refuse encrypted reasoning after a move to another account (`invalid_encrypted_content`). Such a step is not retried without it.
