# A prompt goes out once, also when the session is ahead of the clock

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `answers-ahead-of-clock` (on `6b432bee62`)
- First local commit: `c45eb6864c`
- Current local commit(s): `c45eb6864c`, `8af95999a5`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: `f5019b302d`

## Original request

The forks coordinator [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu):

> YOUR WORK, P1: one prompt goes out again and again when an answer is ahead of the clock. [...] It sits on the resubmission, which isn't in the fork: can this fix alone go onto 6b432bee62?

## Release note

- In a session whose history is ahead of this machine's clock, such as one moved from a machine whose clock runs fast, a prompt goes to the model once. It was sent and paid for again and again, or stored and never answered.

## Goals

- Everything the engine stores comes behind the session's newest row: steps, a command's step, error replies, notices, and what a compaction stores.
- Input that arrives in a session ahead of the clock is stored behind its newest row.
- A cancel covers the rows its run had read, also when they are ahead of the clock.

## Non-goals

- No stored row changes its time, so copies of the session on other machines only ever append.
- Input keeps the time at which it arrived in a session that is not ahead of the clock.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `c45eb6864c` | 2026-12-28 | What the engine stores comes behind the history | `timeAfter`, `nextTime` in `message-v2.ts`; `nextTime` in `runLoop`; `canceledUntil` in `abort.ts` |
| `8af95999a5` | 2026-12-28 | Input goes behind rows from the future | `arrivalTime`, `arrivesAfter` in `message-v2.ts` |

## Verification

- `prompt.test.ts`, tests with "ahead of the clock". The results are in the coordinator's landing record.
- Manual surface: not yet tried in a real tab.

## Timeline

- 2026-12-28 `ses_d63b75b4fffe55RYk6tGVpL6ds` - carried over from the linked resubmission: `98473782b6`, `94438a6ced`, `676771c348` and `2c290da2ed` (`ses_d695bbd88ffeBBmTT52yFUvglR`) without their parts for linked turns, and `a5aa05ebc6` from `turn-reads-once`. Evidence: the commits above.

## Current maintenance notes

- The linked resubmission changes the same lines. Where the two differ, its side is the later one.
