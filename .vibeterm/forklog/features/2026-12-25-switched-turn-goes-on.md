# A switched turn goes on after its own tool calls

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `switch-own-steps` (after `claude-full-history`)
- First local commit: `35bebbc3db`
- Current local commit(s): `35bebbc3db`, `3c9f018351`
- Upstream base when introduced: fork only, the automatic switch is ours

## Original request

The review of [long sessions can switch](./2026-12-23-switch-long-sessions.md) found that a switched turn stopped at its first tool call and waited for a person. The forks coordinator `ses_d63d4bd4cffe1wuhnRs1HsBQAu` made it a P1 and holds both back until a live test.

## Release note

- After an automatic switch, a session works on with its tools on the other provider instead of pausing at the first one.
- Claude sessions without a set effort can switch too.

## Rationale and constraints

- Away, the session got a portable history without any reasoning, and the turn was then refused because its own reasoning was missing. That was caution. By their docs, Claude drops thinking it can't use and wants its own steps back complete, and GPT takes calls without reasoning when no item IDs are sent.
- Away and at home a session now sends the same form: its ordinary history without the reasoning of the respective other provider. The separate converter is gone.
- `cannotCross` keeps only the checks for what can't be sent: hosted tools, unsupported media, structured answers, unfinished calls. It runs before anything is sent.
- A finished summary and cleared or truncated results cross, so a compacted session can switch.
- `/global/health` reports `session.auto-switch.continues-after-tool-call.v1`. Vibeterm also searches the compiled binary for that name, so it must not appear in a build without this commit.
- A Claude session without an effort (none or `default`) counts as medium when the policy picks a target and when Meridian is asked about Claude. Opus 5.5 and 5.6, Sonnet 5.6 and Haiku 5.5 default to it; Fable and Sonnet 5.5 default to high, which is accepted. The session's own setting and requests stay without one.
- For ChatGPT that isn't possible yet. OpenCode names no effort for GPT-6 then, and Meridian attaches its proof of refusal only to a request that names one.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `35bebbc3db` | 2026-12-25 | One form of history, capability flag | `cannotCross` and `withoutForeignReasoning` in `packages/opencode/src/session/auto-switch-transcript.ts`; `requestMessages` in `runAttempt` in `prompt.ts`; `groups/global.ts` and `handlers/global.ts` |
| `3c9f018351` | 2026-12-25 | Claude without an effort | `requestEffort` and `probe` in `packages/opencode/src/provider/meridian-routing.ts`; `eligiblePair` and the policy's `source` in `auto-switch.ts` |

## Verification

- `auto-switch-transcript.test.ts`: the request each provider gets, with parallel calls, a failed call, a cleared result and a summary.
- `auto-switch-v1-matrix.test.ts`, each for a Claude and a GPT session: several tool calls away, coming home in the middle of a turn, an image, a compacted session.
- On the old code the tests for tool calls away and for a compacted session fail. Fake providers only; no real provider has been tried yet.
- On m4max, 2026-12-26, on `d2ac3edef6`: `auto-switch-v1-matrix` and `pause` 214 pass, `prompt` and `compaction` 428, `message-v2` and `processor-effect` 116, `processor-meridian` and `auto-switch-transcript` 82, `auto-switch-inheritance` and `llm` 41, `auto-switch-budget` and `auto-switch-authorize` 21, `prompt-admission` 12; `bun typecheck` clean. The `/global/health` schema written by hand equals the generated one.

## Timeline

- 2026-12-25 [`ses_d63b75b4fffe55RYk6tGVpL6ds`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d63b75b4fffe55RYk6tGVpL6ds) - written.

## Current maintenance notes

- Open: GPT may refuse encrypted reasoning after a move to another account (`invalid_encrypted_content`). Such a step is not retried without it.
