# What ChatGPT's safety filter refused is not sent again

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `fix/chatgpt-refusal-is-final`, `fix/chatgpt-refusal-other-event`
- First local commit: `0a89647c50`
- Current local commit(s): `0a89647c50`, and "the other event of a ChatGPT refusal", the commit that adds this line
- Upstream base when introduced: `bb46d4af7d` (fork)
- Last checked against upstream: TBD

## Original request

Part of this request of 2026-12-25 in `ses_d53094934ffelXtLzkvjBJnk5j`; the gap was found by the outside review of 2026-12-30:

> errors from anthropic about cybersecurity should auto-switch a model to the relevant anthropic-cybsersec/ and repeat the request.

## Goals

- A request ChatGPT's safety filter refused (`cyber_policy`) ends the step at once. Before, it was sent up to five more times, and could then go to the replacement route.
- The error is stored as before, with `isRetryable: false`.

## Non-goals

- Claude's safety filter. Its refusal is stored as an `UnknownError` that no retry pattern matches.

## Rationale and constraints

- Vibeterm promises that a refused step gets one retry in total, and gives it itself.
- `isRetryable: false` alone is not enough: the retry patterns are also matched against the raw response, and `/429|500|.../` finds those digits in an event's `sequence_number`.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `0a89647c50` | 2026-12-29 | The code is parsed as final | `cyber_policy` in `parseStreamError`, `src/provider/error.ts` |
| `0a89647c50` | 2026-12-29 | No retry pattern is applied to such a refusal | `retryable` in `src/session/retry.ts` |
| "the other event of a ChatGPT refusal" | 2026-12-29 | The same for a refusal that comes as `response.failed` | `refusedByFilter` in `src/provider/error.ts`, used by `retryable` and `parseAPICallError` |

## Verification

- `test/session/processor-meridian.test.ts` counts the requests over HTTP for an event with `sequence_number: 500`: 2 without the change, 2 with the parser's part alone, 1 with both.
- That file, `processor-effect`, `retry`, `message-v2`, `pause-refusal` and `provider/error` in full - 240 pass, 0 fail.
- The same count for a `response.failed` event, which nobody has recorded yet (OpenAI's Codex client handles both): 2 requests before the second commit, 1 with it.
- `bun run typecheck` in `packages/opencode` - no errors.
- Manual surface: none. No request is sent to a real filter to provoke a refusal.

## Timeline

- 2026-12-29 `ses_d53094934ffelXtLzkvjBJnk5j` - built after the outside review by `ses_d3f17933affe6G8dyOmqH8wS3T`.
