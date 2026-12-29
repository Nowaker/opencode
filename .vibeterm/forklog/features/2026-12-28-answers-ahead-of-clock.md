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
- Input keeps the time at which it arrived, unless another row came in or lay ahead of it by the time it is stored. Then it goes behind that row, with a right clock too.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `c45eb6864c` | 2026-12-28 | What the engine stores comes behind the history | `timeAfter`, `nextTime` in `message-v2.ts`; `nextTime` in `runLoop`; `canceledUntil` in `abort.ts` |
| `8af95999a5` | 2026-12-28 | Input goes behind rows from the future | `arrivalTime`, `arrivesAfter` in `message-v2.ts` |
| the commit that adds this row | 2026-12-28 | A Stop covers what was stored ahead of the clock before it, a `/compact` sent during a step included, and nothing sent after it, also when the run had read nothing yet. Input from the newest row's own millisecond goes behind it | `noteStored`, `markCanceled` in `abort.ts`; `updateMessage` in `session.ts`; `arrivesAfter` |

## Verification

- On the NAS at `ef2c508be2`: type check clean; `prompt` 362, `compaction` 86, `pause` 143, `message-v2` 96, `auto-switch-v1-matrix` 45 and seven smaller files pass. The eight tests with "ahead of the clock" fail on the source of `6b432bee62`; the one for a cancel only because `canceledUntil` is missing there, so it proves nothing about the old behavior.
- `prompt.test.ts`, "a prompt is answered once when the clock passes the rows ahead of it while the prompt is prepared": found by the outside review of `ef2c508be2`.
- Real tab from source at `ef2c508be2`, throwaway tmux server, OMO loaded, fake model: rows moved five minutes ahead, the session opened again, one prompt. One request and one stored answer, with only the newest answer ahead and with every row ahead. The source of `6b432bee62` sent the same prompt eight times in the first case, where the fake model stopped answering.

## Timeline

- 2026-12-28 `ses_d63b75b4fffe55RYk6tGVpL6ds` - carried over from the linked resubmission: `98473782b6`, `94438a6ced`, `676771c348` and `2c290da2ed` (`ses_d695bbd88ffeBBmTT52yFUvglR`) without their parts for linked turns, and `a5aa05ebc6` from `turn-reads-once`. Evidence: the commits above.

- 2026-12-28 `ses_d63b75b4fffe55RYk6tGVpL6ds` - the two gaps a Stop had ahead of the clock, on `clock-followups` (on the linked resubmission `3f6d5ed283`). The millisecond was reported by `ses_d696b412cffeV0bHMa497ubl9G`.

## Current maintenance notes

- `noteStored` keeps a session's newest time in memory only while that is ahead of the clock, so a Stop never waits for the database. Rows another process stored are not in it: before the run's first read the clock alone then decides, as before.

- The linked resubmission changes the same lines. Where the two differ, its side is the later one.
