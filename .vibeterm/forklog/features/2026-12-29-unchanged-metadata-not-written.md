# A session update that leaves the metadata as it is doesn't write it

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `restart-pause-joined`; for `de6ce2aee6` not stated
- First local commit: `de6ce2aee6`
- Current local commit(s): `de6ce2aee6`, `1f695e3f1f`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: `f5019b302d`

## Original request

From the fork coordinator `ses_d63d4bd4cffe1wuhnRs1HsBQAu`, 2026-12-29:

> setCybersecPreservation writes the same way, but that is live already and not worse with this build; please take it into your series as a small commit of its own.

## Goals

- No session update by OpenCode looks like a stranger's metadata write to Vibeterm's continuation journal, which would then never apply a waiting claim.

## Rationale and constraints

- The journal's trigger `_vt_continuation_trace_metadata` fires when the metadata column is written and `time_updated` stays. The projector of `session.updated` wrote every column each time, so `setTitle`, `setModel` and `setAgentModel` set it off, and so did the second of the two writes in `setMetadata`, `updateAutoSwitch` and `updateNextTurn`.
- `setCybersecPreservation`, which the request named, did not: both of its writes move the time.
- Retiring or finishing a moved prompt ID does change the metadata, but left the time alone. In a session with a waiting claim the journal took that write for a stranger's. Every write of moved prompt IDs now has a new time. Found by `ses_d62dc5dbcffe4NT1yWubfKxJjy`.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `de6ce2aee6` | 2026-12-28 | Moved prompt IDs are always written with a new time, also when they are retired or finished | `publishPromptMoves` in `packages/opencode/src/session/session.ts` |
| `1f695e3f1f` | 2026-12-29 | The projector leaves the column out when its value is the stored one | the `SessionV1.Event.Updated` projector in `packages/core/src/session/projector.ts` |

## Verification

- `test/session/session-patch-lock-order.test.ts` puts a trigger like the journal's on the table and calls seven update functions. Six set it off before the change, none after.
- Not reproduced: a real claim lost this way.
- `de6ce2aee6`: "the session keeps only the 50 newest moved prompt IDs" in `test/session/prompt.test.ts` also checks that the time moves. The commit states no result.

## Timeline

- 2026-12-28 [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu) - moved prompt IDs (`de6ce2aee6`).
- 2026-12-29 [`ses_d62dc5dbcffe4NT1yWubfKxJjy`](https://portal.vibeterm.nas.ts.nowaker.net/session/ses_d62dc5dbcffe4NT1yWubfKxJjy) - written.
