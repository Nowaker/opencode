# A prompt behind a killed step, a `!` command or a fast clock gets its answer

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `turn-reads-once` (on `c3d5302847`, linked resubmission), `compact-answers-waiting` on top of it
- First local commit: `002d87c805`
- Current local commit(s): `002d87c805`, `f971049c78`, `d63ff6882b`, `a5aa05ebc6`, `4a99586fcb`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: `f5019b302d`

## Original request

The forks coordinator [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu), after findings by `ses_d61397930ffeCRDTK1d1Eim3W8`:

> For each one its own commit: first the test that fails, then the smallest fix, no new time rules for ordinary sessions. A new prompt must reach the model exactly once, whatever the clock says.

## Release note

- A prompt sent to a session whose history is ahead of this machine's clock gets its answer. It was stored and never answered, with no error.
- A prompt for another model after a `!` command goes straight to its model. The command's model used to get a request about the command's output first.
- With `queued_prompts: "turn_end"`, a prompt whose engine was killed before anything came back goes to its own model again, not to that of the newest waiting prompt.
- A prompt an engine never read before it was killed is answered after a `/compact`. It used to be summarized and left without an answer.

## Goals

- A step a killed engine left empty holds other waiting prompts back at turn end, so its own prompt goes out again alone.
- The reply of a `!` command opens no turn. A turn cut before the command still goes on first.
- Input that arrives in a session ahead of the clock is stored behind its newest row.
- A `/compact` at rest leaves input nothing has read behind the summary, where it is answered.

## Non-goals

- Input keeps the time at which it arrived in a session that is not ahead of the clock.
- A prompt that waits before a subagent `/command` is still read together with the command's result (findings 3 and 4 of the reporter).

## Rationale and constraints

- The reply of a `!` command has no `finish`, like a killed step. `time.completed` cannot tell them apart: a killed command has none, and the clean-up of a model step can set it without a finish. A model step starts with a step-start; the command's reply has its shell call and none.
- The newest row is read inside the admission transaction. Another prompt can come in while files and `chat.message` hooks are worked through.
- Storing a waiting prompt again behind a command, with a new ID, was rejected: Unqueue in an open dialog, an exact retry and a dispatched shadow delivery look for the old ID.
- Findings 3 and 4 were dropped on 2026-12-26 with the coordinator's agreement. m4max's database, 31,801 sessions with replicas from other machines, had 18 subagent commands in 6 sessions, and none had an unread prompt waiting in front of it.
- A fix for them that keeps the IDs: the command's follow-up text names the newest input the turn had read when the command started, and every place that works out "read up to here" from a step's parent uses that when the parent is a command or its follow-up: `projectTurnHistory`, `holdForTurnEnd`, `unreadAfter`, `promptWaits`, `readByTurn`, `MessageV2.answered` and the TUI's delivery badges. No row moves. The seven readers have to agree, and an older engine ignores the field.
- The repeat of a prompt behind a step from the future was fixed by `98473782b6`; `002d87c805` only holds it.
- At rest, a `/compact` starts no turn on a note alone (`noReply`), nor on a row from before that mark, which may be a note, nor on what waited when a person stopped the session (`ended`, or a step's cancel error). A prompt sent after such a stop and never read is summarized too: the mark has no time to tell the two apart.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `002d87c805` | 2026-12-26 | Test: a step ahead of the clock does not repeat a prompt | `prompt.test.ts`, "ahead of the clock" |
| `f971049c78` | 2026-12-26 | A `!` command's reply does not count as a step whose turn goes on | `isShellReply`, `turnGoesOn` in `packages/opencode/src/session/prompt.ts` |
| `d63ff6882b` | 2026-12-26 | A step without a finish holds waiting prompts back at turn end | `holdForTurnEnd` in `prompt.ts` |
| `a5aa05ebc6` | 2026-12-26 | Input goes behind rows from the future; a shell reply does not end before it starts | `arrivalTime`, `arrivesAfter` in `message-v2.ts`; `shellImpl` in `prompt.ts` |
| `4a99586fcb` | 2026-12-26 | A `/compact` at rest leaves unread input behind the summary | `profileDeferred` in the compaction step of `runLoop` in `prompt.ts` |

## Verification

- On m4max with `bun test --timeout 60000` in `packages/opencode`, on `55e8981a99` (`a5aa05ebc6` only wraps a comment line): compaction 87, pause 143, message-v2 98, approved-action 10, next-turn 7, parked-child-resubmission 207 pass, 0 fail.
- `prompt.test.ts`, 358 tests, three whole runs on a busy machine: one clean, two with one failure each, in different tests ("cancel stores the unrelated abort before the foreground Bash result", "/compact after a rejected permission starts no turn on a note"). Each passes 6 of 6 alone, on this branch and on the source of `c3d5302847`.
- The check for a `!` command, the look behind it, the time read at admission and the clamp of the reply's end were each taken out to see their tests fail.
- The reporter's probes on `55e8981a99`, with real `opencode serve` processes from this source, a scratch home and a fake provider: `clock.ts` and `clock2.ts` one request in each of 10 cases; `b.ts "killed before"` sends P1 to model B again.
- `4a99586fcb` on m4max: `prompt` 362, `compaction` 87, `pause` 143 pass, 0 fail. The checks for a note, an ended step and a canceled step were each taken out to see a test fail.
- Manual surface: not yet tried in a real tab.

## Timeline

- 2026-12-26 `ses_d63b75b4fffe55RYk6tGVpL6ds` - initial build, one review. Evidence: the commits above.

## Current maintenance notes

- `4a99586fcb` and `ee49305228` (branch `compact-keeps-unread-prompt`) fixed the same thing. The merge with the linked resubmission keeps one copy, with the rule of the later one: only `noReply: false` proves a prompt.
- `isShellReply` relies on the processor writing a step-start for every model step and on `shellImpl` writing none.
