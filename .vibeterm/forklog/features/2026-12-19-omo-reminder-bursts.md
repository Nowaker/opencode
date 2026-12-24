# A burst of OMO background-task reminders reaches the model once

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `TBD`; cherry-picked from `d75d91b0cb`
- First local commit: `81079bfde6`
- Current local commit(s): `81079bfde6`
- Upstream base when introduced: `006d837c50` (upstream `v1`, `v1.19.5`)
- Last checked against upstream: TBD
- Upstream: none. The reminder is oh-my-openagent's.

## Original request

TBD - the prompt was not looked up for this record. Reconstructed goal: retried OMO wakes stop filling the model's context with copies of one reminder.

## Goals

- Adjacent "background task results above" reminders in one user message reach the model as one reminder that lists each run ID once, in order.

## Non-goals

- Stored messages are not changed, and compaction still summarizes every reminder as stored.
- Reminders separated by other input, or in different messages, stay as they are.
- OMO still stores one reminder per wake.

## Rationale and constraints

- OMO stores one reminder per wake receipt, so a burst of retries puts many identical ones side by side in one message. The commit counted 647 of them in 46 messages for 18 run IDs in the Setup & Doctor session.
- Only a text part with a 64-character `metadata.omoParentWake` key and OMO's exact reminder text is merged, and only with neighbours whose text differs in nothing but the run ID. Anything else is sent as written.
- The merge runs after the check for requests changed by a plugin. That check still sees plugin edits alone, so the merge does not stop an automatic switch. The preferred and the alternate model get the same request.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `81079bfde6` | 2026-12-19 | Merge adjacent reminders in the copy sent to the model | `RecoveryPointerProjection.project` in `packages/opencode/src/session/recovery-pointer-projection.ts`; `requestMessages` in `runLoop`, `packages/opencode/src/session/prompt.ts` |

## Verification

The commit states no test results. The tests it adds, in `packages/opencode/test/session`:

- `recovery-pointer-projection.test.ts`: merging, what is left alone, and the input left unmodified.
- `recovery-pointer-auto-switch.test.ts`: the refused request and the alternate carry the same single reminder, the stored parts are unchanged, and a request a plugin rewrote still blocks the switch.
- `compaction.test.ts`: the summary gets every stored reminder.

## Timeline

- 2026-12-19 [`ses_d7dc9286affekIV2iBMxHhprZ9`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d7dc9286affekIV2iBMxHhprZ9) - introduced, as a subagent of `ses_db3847fb5ffejnoEK26vSvBe4c`.

## Current maintenance notes

- The pattern copies the text of `recoveryPointerText()` in OMO's `parent-wake-run-notice.ts`. When OMO rewords it, merging stops without an error and the copies are sent again. Check it on every OMO bump.
