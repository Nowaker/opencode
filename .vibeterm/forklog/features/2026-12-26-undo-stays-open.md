# A message that starts no turn leaves an undo open

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `feat/undo-keeps-notices`, on `fix/stop-names-the-run`; `background-on-0101`
- First local commit: `91953a8644`
- Current local commit(s): `91953a8644` to `9e5be4b236`, and `bba10fd061`, `be91b1bf79` on `background-on-0101`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: not checked

## Release note

- A notice that arrives after `/undo`, such as the end of a background command, no longer takes redo away. Only the next turn makes an undo permanent.
- While a slash command runs a tool or shell lines, undo and redo change no file and name the command. A command that comes in during an undo begins after it.

## Goals

- A message with `noReply` leaves the revert open, is not deleted with the undone messages, and reaches the model with the next prompt, also after a restart.
- A run that begins without a prompt of its own applies the revert first, so the model never reads undone messages.
- A slash command that runs a tool or shell lines itself ends the undo before it runs: a redo would put older content over what it wrote. While it works, undo and redo change no file and say why. "Revert messages" stays possible, because its redo touches no file.
- One undo or redo of a session at a time. A slash command that comes in meanwhile begins after it, and so does a second undo.
- An undo that waited for a background command changes no file once a prompt came in, also one that a pause holds.
- Reverting a message stored since the undo takes back only it and the ones after it. The undone turn stays undone.

## Non-goals

- A note that another program writes straight into the database is not noted on the revert and is deleted with the undone messages, as before.
- An OpenCode without this change drops the list when it writes the session row, so a later cleanup deletes the notice unread. That takes an old and a new build on one session.
- Another OpenCode on the same session knows nothing of the command that works in this one. An undo it makes meanwhile ends when the command is done, but a redo it makes before that can write over the command's files.
- A fork of a session with an open undo copies the undone messages as live ones, as before. It matters more now that a notice no longer ends the undo. Follow-up.
- A slash command's tool that never ends keeps undo and redo from changing files until OpenCode restarts, also after its caller went away, and OpenCode counts as busy that long. Follow-up: a way to end such a tool.
- A prompt or a `!` command that arrives while an undo is putting files back finds no undo to end. A redo can then write over what it changed.
- The web app doesn't know `kept`: its redo can pick a kept notice, and it hides such notices. Follow-up, if anyone uses that app with this fork.
- A background command from before the undone part can change files while the undo is open. A redo then overwrites them and saves them first for `opencode recover`.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `91953a8644`, `d5867bbd5e` | 2026-12-26 to 2026-12-29 | `kept` on the session's revert | `keep` and `cleanup` in `packages/opencode/src/session/revert.ts`; the start of `runLoop` and the admission in `packages/opencode/src/session/prompt.ts`; `SessionRevert` in `packages/schema/src/v1/session.ts` |
| `b14c3076e3` | 2026-12-29 | What is stored while an undo waits for commands joins `kept` | the end of `revert`, and `unrevert`, in `packages/opencode/src/session/revert.ts` |
| `9e5be4b236` | 2026-12-29 | An undo that waited for commands looks for a turn before it changes files | the second `refuse` after `stopUndone` in `packages/opencode/src/session/revert.ts` |
| `bba10fd061` | 2026-12-30 | A slash command's work and an undo or redo take turns; a repeated note finds the copy a compaction made; `kept` is read and written in one transaction | `packages/opencode/src/session/file-work.ts`; `commandWork`, `endUndo` and `retryMoved` in `packages/opencode/src/session/prompt.ts`; `updateRevert` and `settle` in `packages/opencode/src/session/revert.ts` |
| `be91b1bf79` | 2026-12-30 | An undo takes the publication lease before the write lock; a command counts until its work is over, also when its caller went away | `inTransaction` in `packages/opencode/src/session/revert.ts`; `command` in `packages/opencode/src/session/file-work.ts` |

## Verification

- [Run 52505345045](https://github.com/Nowaker/opencode/actions/runs/52505345045): types and all undo and revert tests green, before the two fixes of the outside review.
- [Run 52508507968](https://github.com/Nowaker/opencode/actions/runs/52508507968), with both fixes: types and all undo and revert tests green, five new ones included.
- [Run 52525196113](https://github.com/Nowaker/opencode/actions/runs/52525196113), the same after the rebase onto `bb46d4af7d`: green.
- [Run 52653013399](https://github.com/Nowaker/opencode/actions/runs/52653013399), the same on the final series `11489095ed`: green.
- [Run 52664783383](https://github.com/Nowaker/opencode/actions/runs/52664783383), the same on `b4de9e7193`: green.
- `b14c3076e3`, on the build of Dec 30: [run 52671618387](https://github.com/Nowaker/opencode/actions/runs/52671618387), types and all undo and revert tests green; [run 52668740037](https://github.com/Nowaker/opencode/actions/runs/52668740037), the whole suite, nothing red beyond that build except the generated client, brought up to date in `ae0d673455`.
- `9e5be4b236`: [run 52672618074](https://github.com/Nowaker/opencode/actions/runs/52672618074), types and all undo and revert tests green; [run 52673214254](https://github.com/Nowaker/opencode/actions/runs/52673214254), the whole suite, nothing red twice beyond the build of Dec 30.
- `bba10fd061`: nine new cases, red on `1edfbc16fa`, pass, with every other undo, redo and background case of `prompt.test.ts` (28 and 72). [Run 52713048297](https://github.com/Nowaker/opencode/actions/runs/52713048297), types and all undo and revert tests: green. [Run 52713796919](https://github.com/Nowaker/opencode/actions/runs/52713796919), the two long session files: `prompt.test.ts` green in full; in `parked-child-resubmission.test.ts` one test red that is also red on `1ee2b793b9` alone on a slower machine.
- `be91b1bf79`: four more cases, red on `bba10fd061`, pass. [Run 52716609419](https://github.com/Nowaker/opencode/actions/runs/52716609419), types and all undo and revert tests: green.
- A real OpenCode (`afc3fc4217`) in a real tab on Dec 30, before `bba10fd061`: an undo ended a moved command that kept writing, put the file back, and stayed open beside a quiet notice; the redo brought the file back.

## Timeline

- 2026-12-26 [`ses_d4db291bdffehWu2pACjNqDGuk`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d4db291bdffehWu2pACjNqDGuk) wrote it on the forks coordinator's decision.
- 2026-12-29 the outside review ([`ses_d3f17933affe6G8dyOmqH8wS3T`](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d3f17933affe6G8dyOmqH8wS3T)) found that a command's own work left the undo open, and that reverting a kept note brought the undone turn back. Both fixed the same day.
- 2026-12-30 the second outside review ([`ses_d3a0adb81ffeHTKcNzq6lvIRc6`](https://portal.vibeterm.nas.ts.nowaker.net/session/ses_d3a0adb81ffeHTKcNzq6lvIRc6)) found an endless loop on a repeated note, a redo that wrote over a slash command's work when the undo came during the command, and an undo that went on after the one it built on had ended. Fixed the same day in `bba10fd061`. Its look at that fix found that an undo and a view being attached could wait for each other, and that a command whose caller went away no longer counted. Fixed in `be91b1bf79`, which it cleared.
