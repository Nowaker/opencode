# Listed questions show what became of them

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `question-marks`
- First local commit: `59607255d6` (`d5202f08dd` before the rebase onto `3220680687`)
- Current local commit(s): `59607255d6`, `88a8d8715e`
- Upstream base when introduced: `f5019b302d` (upstream `v1`)
- Last checked against upstream: `f5019b302d`
- Upstream: none. The states come from Vibeterm.

## Original request

No prompt asks for the marks by themselves. Damian's request for the list is in [2026-12-22-open-question-list](2026-12-22-open-question-list.md). He was told on `qst_29d4b3b2b001G4UCytwGnb5bMQ`:

> when you answer a question, only what you see on screen is marked as answered.

## Goals

- A question listed under an old answer shows, without a new message, that it was answered, denied, dismissed or withdrawn: the line is dimmed with the word behind it, and the plugin's mark in front.
- Each question of a request that asked several is marked by itself.
- Without a plugin source the list looks as it did before.

## Non-goals

- Changing the stored text, copies, exports or what the model reads.
- Reading the states. The route plugin in opencode-tools does that; the fork has no timer and no file, database or tmux access for it.

## Rationale and constraints

- Nothing the TUI already receives says it all: an answer arrives as a message only in the session that asked, and a withdrawal not at all. Hence `api.questions`.
- The numbering, mark and word are texts of their own beside the line. Find indexes the line only, so a mark cannot shift a highlight. A match can no longer run over two lines of the list, and the word is not found.
- `mark` is untrusted: one line, no escape, control or direction characters, at most six columns. The word stays, so the state never depends on the emoji alone.
- A narrow symbol with the emoji selector (`↩️`, `☑️`, `✏️`, `⚠️`) keeps it and shows in colour since [emoji keep their place under tmux](2026-12-25-tmux-emoji-width.md). Where that has no effect, because tmux did not answer at the start or `TERM` is not tmux's own, such a mark vanishes; the line and its word stay in place (tried in a real tmux, 2026-12-29).
- States belong to the source that sent them and go with it. They outlive a change of the lists on screen.

Known gaps, both because the plugin runs no timer in a hidden tab or when every listed question is settled:

- Back on a tab with the keyboard in another pane, questions withdrawn or answered for another session meanwhile keep their old look until the chat gets focus or a message arrives.
- A question opened again after every listed one was settled keeps its mark until focus, a message or a change of session.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `59607255d6` | 2026-12-25 | `api.questions`, the marks and one Find entry per list line | `TuiQuestionsSource` in `packages/plugin/src/tui.ts`; `createQuestionMarks` (`routes/session/question-marks.ts`); `TextPart` in `routes/session/index.tsx`; `splitOpenQuestions`, `cleanQuestionMark`; `assistantBodySources` (`find-projection.ts`) |

## Verification

- GitHub run [52063270841](https://github.com/Nowaker/opencode/actions/runs/52063270841) of `d5202f08dd`, started by the forks coordinator: 10,445 tests passed, types clean, no red file that the baseline hasn't.
- `6e15be4897`, the same patch on the slash command fix's version before the last: types clean in `packages/tui`, `packages/plugin` and `packages/opencode`; `open-questions` (both files), `find-projection`, `saved-context`, plugin `runtime` and `plugin-lifecycle` tests, 38 pass, 0 fail.
- Both halves live in a scratch OpenCode with the real route plugin: answered, drafted, denied and withdrawn showed 4.8 to 8.4 s after the change, at a load of 40 to 60.
- CPU of the idle tab with an open list on screen, per 60 s: 360 and 310 ms before, 400 and 350 ms after.

## Timeline

- 2026-12-25 [`ses_d54834531ffe9d0wGLrckjGqYw`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d54834531ffe9d0wGLrckjGqYw) - initial build.
- 2026-12-29 the same session - rebased onto `3220680687` and the slash command fix.
- 2026-12-29 the same session - marks keep their emoji selector, on top of the emoji fix (`88a8d8715e`).

## Current maintenance notes

- The capture of the test renderer cuts a row's text one short behind an emoji with a variation selector (`☑️`), while its cells are right. Compare cells there (`backgroundCells` in `test/fixture/apply-revert.ts`).
- The other half is `opencode-vibeterm-route-plugin/question-marks.ts` in opencode-tools. Either half works without the other.
