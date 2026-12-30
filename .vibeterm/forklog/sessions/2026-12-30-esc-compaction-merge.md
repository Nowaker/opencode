# ESC around an automatic compaction, on top of the Stop series

## Identity

- Workday: 2026-12-30
- Session: `ses_d63614081ffe82fwaUbRl4Y8KI`
- Agent/platform: Sisyphus - ultraworker / Linux (nas)
- Repository: `~/projects/nowaker/opencode`
- Integration branch: `next-build-0101` at `1ee2b793b9`
- Development branch(es): `esc-on-stop-series`, on `stop-series-merge` `bb79aa8a49`
- Upstream base: `v1.19.6`
- Source result commit(s): the merge of `64ae15e824` and the commits after it
- Forklog commit: this file's introducing commit

## User requests

`ses_d63d4bd4cffe1wuhnRs1HsBQAu`, 2026-12-30:

> then your 64ae15e824, ACCEPTED on its old base, on top of a). Four of its merge points bring the ended work back if they are resolved the obvious way: follow the notes below [...]. Test-first for the three tests they ask for.

> Please take its three follow-ups along with 1b, as commits of their own with a test each

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Work a person ended stays ended](../features/2026-12-23-ended-and-cut-turns.md) | merged onto the Stop series | tests below |

## The nine merge points

| Point | Where | Taken out alone, this fails |
|---|---|---|
| 1. The newest step decides, a command's included | `storeCanceled` | not tried |
| 2. Older work counts before the early return | `storeCanceled` | "a person's ESC in a wake's step also ends ..." (both), "... between a summary and the step after it ..." |
| 3. Older debts in the same transaction | `storeCanceled` | not tried |
| 4. The mark on an unread continuation in it too | `storeCanceled`, `tracked` | "a prompt sent while a person's ESC behind a summary stores its marks ..." |
| 5. `pendingCompactions` from the ESC branch, up to `until` | `compaction-continuation.ts` | not tried |
| 6. `stopped` or an ended debt | the compaction branch of `runLoop` | nothing: `withEndedSteps` already makes the step say so. Kept, as the review asked |
| 7. The ended step is looked for before the newest attempt | `withEndedSteps` | "... when a command ran before the compaction a person ended ..." |
| 8. Interrupted commands and lost tasks settle first | `runLoop` | not tried |
| 9. `storedLinkedTurn` reads ended steps too | `prompt.ts` | "an unpause after a person ended a linked turn's compaction uses the model it names ...". A plain prompt was answered right without it too |

Follow-up 1 of that review, an ended continuation in a kept tail: `withoutEnded`; "a later summary that keeps a request to go on ..." fails without it.

## Found on the way

- A prompt that a compaction had stored again under a new ID, and that was then unqueued, ran after all when its sender repeated it under the old ID: the deletion forgets the old ID. `unqueue` now takes back every ID the prompt had. The check in the Stop merge covered only the moment before the deletion.
- After ESC in a compaction behind a slash command, the next run first answers that command's own "Summarize the task tool output". It did so before.

