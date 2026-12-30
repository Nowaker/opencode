# A click folds what find opened, everywhere in the chat

## Identity

- Workday: 2026-12-29
- Session: `ses_d447e4b30ffeFTfT1bGTN6ZwN7`
- Agent/platform: Sisyphus - ultraworker / Linux (nas)
- Repository: `~/projects/webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `fix/click-folds-found-output`
- Upstream base: `f5019b302d`; cut from `bb46d4af7d`
- Source result commit(s): `d00d23ef8a`
- Forklog commit: this file's introducing commit

## User requests

A follow-up of [the folded saved context](./2026-12-28-saved-context-folded.md), approved by the forks coordinator `ses_d63d4bd4cffe1wuhnRs1HsBQAu` for the time after copy modes: a click cuts a tool's output or command again that find shows whole.

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [The saved context of a summary is one line](../features/2026-12-28-saved-context-folded.md) | extended | `d00d23ef8a` |

## Cause

`Shell`, `GenericTool` and `useFoundOutput` each kept whether they were expanded and added "or find is on it" beside it, so a click only changed the first half. A written file, a thought and the details of an error did the same.

## Verification

- `find-fold.test.tsx`: eight tests, one per part. All eight failed before the change, at the click that should fold.
- `packages/tui`: `bun run typecheck` clean; the whole suite 2218 pass, 1 skip, 1 fail. The failure was in the new test file: it pressed Prev on the first of two matches, and find goes round to the last one only once it has read the whole chat, which it does again after a fold. 4 of 46 runs lost the press that way. The test goes forward now, and so does the one in `saved-context.test.tsx`; it then passed 48 of 48. The whole suite was not run again after that change to the tests.
- Real tab from source on a throwaway tmux socket with Oh My OpenAgent's TUI plugin, at 120x50 and 60x56: find opens a cut output and a cut command, a click cuts each again, the next match opens the output, closing find folds it.

## Build and install

- Not built: the check ran from source.

## Unknowns and blocked verification

- Prev on the first match right after a fold can do nothing for about 0.1 s, for the reason above. It is not new and was left alone.
