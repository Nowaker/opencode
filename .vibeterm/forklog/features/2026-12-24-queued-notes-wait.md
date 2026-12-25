# A note that lands in a turn's last step waits for the next turn

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `queued-note-waits` (on `e351c93275`)
- First local commit: `a42a48aa36`
- Current local commit(s): `a42a48aa36`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: not checked

## Original request

From the request for a list of background work above the prompt, Damian: "it has toggles on the right for whether it will start a turn, or be a no wake queue." The coordinator `ses_d63d4bd4cffe1wuhnRs1HsBQAu` extended it to every note: "The sender is already told that no turn starts, so today's extra answer is the fault."

## Release note

- A message sent without starting a turn (`noReply`, Vibeterm's `wake: never` and `wake: later`) is no longer answered on its own when it arrives while a turn writes its last answer. The next turn reads it.

## Goals

- When a turn ends and everything stored since the prompt it answered is a note, the run ends.
- A note stored during tool calls is still read at the next step, a prompt that arrives with notes answers all of them once, and "send now" still answers waiting notes.

## Non-goals

- `queued_prompts: "turn_end"` still answers what it held once the turn ends, as documented.

## Rationale and constraints

- The rule reads the `noReply` mark on the stored message, so notes from before that mark are still answered.
- It applies only after the run has finished a step: a run that begins with waiting notes was started to answer them.
- What must be answered has to be stored as a waking message. opencode-tools `queued-note-waits` changes the two places that counted on the extra answer (a child's report to a parent that is just finishing, and a `wake: later` that comes due while the session is busy), and has to be deployed first.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `a42a48aa36` | 2026-12-24 | A run ends when only notes are left | `leavesNotes` in `turnAt`, `packages/opencode/src/session/prompt.ts` |

## Verification

- `packages/opencode/test/session/prompt.test.ts`, the tests about notes: 11 pass; the new one for a turn's last step fails without the change.
- The TUI from source in a scratch tab with a fake provider: with three queued results landing during the last answer, one turn instead of two (together with the section above the prompt, branch `running-section`). A real `wake: later` note sent in the same moment stays unread, and its wake starts one turn.

## Timeline

- 2026-12-24 `ses_d55739a80ffewHRDJjj1csKK4G` - written.

## Current maintenance notes

- `ce0d9b6894` only stands in for `5502c974b0` of `linked-resubmission`. Drop it once that branch is merged.
