# A prompt sent around a compaction takes the interrupted work over

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `compaction-prompt-takeover` (tip `427bc611ba`)
- First local commit: `4fcfd5ecd6`
- Current local commit(s): `4fcfd5ecd6`, `bddbda3053`, `6213c03930`, `58a30765d8`, `ca175397e6`, `b39c5b7436`, `06e9f06c66`, `58719af0bb`, `7aadea7a75`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: `f5019b302d`

## Original request

The user decided that a prompt sent on another model during an automatic compaction takes over, with the continuation still inserted first on the chosen model, because, as quoted in `qst_29d617f12001cyJbNFIknMqkbd`:

> a prompt right after it reorients the ai

On whether a prompt on the same model gets the continuation too, the user chose "Insert it there too" in that question and commented:

> it has to be like different i think since rhat also gets us agent change.

## Goals

- A person's prompt sent during a compaction is read right after the summary, behind the continuation of the interrupted work, on that prompt's agent, model and variant.
- Work a person canceled waits for a person. Their next prompt brings its continuation back once; notices, schedules and other sessions' prompts get turns of their own without it.
- No prompt is lost, answered twice or sent again after it was answered.

## Non-goals

- Which queued prompts a running turn reads: see the `queued-prompt-match` branch.

## Rationale and constraints

- Before, a prompt on another profile waited for one more turn on the old one, which received only "Continue if you have next steps".
- The continuation, the moved prompts and the kept tail are written in one transaction, so neither a pause nor a cancel sees half of it.
- What a turn has read is bounded by its steps, not by message times. A summary stores a machine input again under a new ID while an earlier step still names the old one.
- An approved action's receipt and a command stay where they are stored: they are found by their own message ID.
- Optional message fields are left out when unset. The store refuses `promptOptions: undefined`, and the turn ends with an error.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `4fcfd5ecd6`, `6213c03930` | 2026-12-22 | The next prompt goes out with the continuation, on its own profile | `settleContinuation` in `packages/opencode/src/session/compaction-continuation.ts` |
| `bddbda3053`, `58a30765d8`, `ca175397e6` | 2026-12-22 | Canceled work stays owed across machine turns, commands and repeated cancels | `owedContinuation`; `withoutSettledCompactions` in `message-v2.ts` |
| `b39c5b7436`, `06e9f06c66` | 2026-12-22 | A turn's inputs are found from its steps | `readByTurn` in `packages/opencode/src/session/prompt.ts` |
| `58719af0bb` | 2026-12-22 | An ordinary prompt can take over a stored continuation | the restamp in `prompt.ts` |
| `7aadea7a75` | 2026-12-22 | A pending continuation opens a turn of its own | `active` in `projectTurnHistory` |

## Verification

- Reported by `ses_d63b75b4fffe55RYk6tGVpL6ds` on `427bc611ba`, with the test server fix applied: `prompt.test.ts` 189 pass, 0 fail; compaction, message-v2, pause and approved-action tests 223 pass; typecheck clean.
- Reported by the last review, `ses_d623a250fffefk3W7llFzXX5RQ`, on the same commit: 62 focused tests pass, including every sequence that failed in earlier rounds.
- Manual surface: not yet tried in a real tab.

## Timeline

- 2026-12-22 `ses_d63b75b4fffe55RYk6tGVpL6ds` - initial build and review rounds. The first version is `9167959e3f` by `ses_d74063915ffec5Z4wI3gFRN8HR`. Evidence: the commits above.
- 2026-12-22 `ses_d63d4bd4cffe1wuhnRs1HsBQAu` - landed on `dev-nowaker`, same patch-ids as the branch.

## Current maintenance notes

- Known gap: a pause between the takeover's own compaction request and its summary puts the continuation after the prompt. The prompt then reaches the model as old history. The last review describes a fix.
- Known gap: a wake whose step failed is not tried again while canceled work is owed.
