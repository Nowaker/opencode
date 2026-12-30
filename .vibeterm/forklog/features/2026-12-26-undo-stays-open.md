# A message that starts no turn leaves an undo open

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `feat/undo-keeps-notices`, on `fix/stop-names-the-run`
- First local commit: `91953a8644`
- Current local commit(s): `91953a8644` to `9e5be4b236`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: not checked

## Release note

- A notice that arrives after `/undo`, such as the end of a background command, no longer takes redo away. Only the next turn makes an undo permanent.

## Goals

- A message with `noReply` leaves the revert open, is not deleted with the undone messages, and reaches the model with the next prompt, also after a restart.
- A run that begins without a prompt of its own applies the revert first, so the model never reads undone messages.
- A slash command that runs a tool or shell lines itself ends the undo before it runs: a redo would put older content over what it wrote.
- Reverting a message stored since the undo takes back only it and the ones after it. The undone turn stays undone.

## Non-goals

- A note that another program writes straight into the database is not noted on the revert and is deleted with the undone messages, as before.
- An OpenCode without this change drops the list when it writes the session row, so a later cleanup deletes the notice unread. That takes an old and a new build on one session.
- A background command from before the undone part can change files while the undo is open. A redo then overwrites them and saves them first for `opencode recover`.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `91953a8644`, `d5867bbd5e` | 2026-12-26 to 2026-12-29 | `kept` on the session's revert | `keep` and `cleanup` in `packages/opencode/src/session/revert.ts`; the start of `runLoop` and the admission in `packages/opencode/src/session/prompt.ts`; `SessionRevert` in `packages/schema/src/v1/session.ts` |
| `b14c3076e3` | 2026-12-29 | What is stored while an undo waits for commands joins `kept` | the end of `revert`, and `unrevert`, in `packages/opencode/src/session/revert.ts` |
| `9e5be4b236` | 2026-12-29 | An undo that waited for commands looks for a turn before it changes files | the second `refuse` after `stopUndone` in `packages/opencode/src/session/revert.ts` |

## Verification

- [Run 52505345045](https://github.com/Nowaker/opencode/actions/runs/52505345045): types and all undo and revert tests green, before the two fixes of the outside review.
- [Run 52508507968](https://github.com/Nowaker/opencode/actions/runs/52508507968), with both fixes: types and all undo and revert tests green, five new ones included.
- [Run 52525196113](https://github.com/Nowaker/opencode/actions/runs/52525196113), the same after the rebase onto `bb46d4af7d`: green.
- [Run 52653013399](https://github.com/Nowaker/opencode/actions/runs/52653013399), the same on the final series `11489095ed`: green.
- [Run 52664783383](https://github.com/Nowaker/opencode/actions/runs/52664783383), the same on `b4de9e7193`: green.
- `b14c3076e3`, on the build of Dec 30: [run 52671618387](https://github.com/Nowaker/opencode/actions/runs/52671618387), types and all undo and revert tests green; [run 52668740037](https://github.com/Nowaker/opencode/actions/runs/52668740037), the whole suite, nothing red beyond that build except the generated client, brought up to date in `ae0d673455`.
- `9e5be4b236`: [run 52672618074](https://github.com/Nowaker/opencode/actions/runs/52672618074), types and all undo and revert tests green; [run 52673214254](https://github.com/Nowaker/opencode/actions/runs/52673214254), the whole suite, nothing red twice beyond the build of Dec 30.
- The second outside review has not been given out yet.

## Timeline

- 2026-12-26 [`ses_d4db291bdffehWu2pACjNqDGuk`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d4db291bdffehWu2pACjNqDGuk) wrote it on the forks coordinator's decision.
- 2026-12-29 the outside review ([`ses_d3f17933affe6G8dyOmqH8wS3T`](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d3f17933affe6G8dyOmqH8wS3T)) found that a command's own work left the undo open, and that reverting a kept note brought the undone turn back. Both fixed the same day.
