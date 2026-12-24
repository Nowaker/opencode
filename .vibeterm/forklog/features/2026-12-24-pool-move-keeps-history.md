# A session keeps its history when it moves between Meridian account pools

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `tier-parking` (on `09aa9a4bd2`)
- First local commit: `cc46d0c73e`
- Current local commit(s): `cc46d0c73e`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: not checked. The old rule comes from upstream.

## Original request

The Meridian coordinator `ses_fe8a27c6effe6KEx3TRNvOLgUo` moved `ses_e50750571ffe` from `anthropic/claude-opus-5-6` to `anthropic-unrestricted/claude-opus-5-6`. Meridian reported "modified-history", replayed about 755k tokens, and Claude refused the request as too long.

## Release note

- Moving a session to an unrestricted, prioritized, cybersec or restricted provider, or back, no longer rereads or compacts it.

## Rationale and constraints

- Upstream turns reasoning into text and drops provider metadata when the provider or model differs. These pools share one upstream, so the signatures and item IDs stay valid. `upstreamProvider` lists them by name.
- The model ID must still match. `anthropic2`, `openai2`, `anthropic-meridian` and `openai-meridian` stay different: they can have an upstream of their own.
- The system prompt names the provider, so its text still changes with a move.
- A session that moved between these providers on an older build, and has not compacted since, changes its history once more on this build.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `cc46d0c73e` | 2026-12-23 | Compare the model ID and the shared upstream | `upstreamProvider` in `packages/opencode/src/provider/meridian-endpoints.ts`; `differentModel` in `packages/opencode/src/session/message-v2.ts` |

## Verification

- `message-v2.test.ts`: every pool in both directions; another model, `anthropic2` and the other family stay different.
- The request bodies the Anthropic and OpenAI SDKs send for a history with reasoning, text and tools were compared once: identical for all six pools.
- On a real session of 189 messages with reasoning (m4max, 2026-12-23, same account before and after): the first turn after the move to `anthropic-unrestricted` read 517,543 tokens from cache and wrote 3,952, and Meridian logged no "modified-history".

## Timeline

- 2026-12-23 [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu) - written.

## Current maintenance notes

- The native v2 history (`packages/core/src/session/runner/to-llm-message.ts`) still compares the provider ID.
