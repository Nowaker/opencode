# A clipboard program that quits early is a failed copy

## Identity

- Workday: 2026-12-29
- Session: `ses_d447e4b30ffeFTfT1bGTN6ZwN7`
- Agent/platform: Sisyphus - ultraworker / Linux (nas)
- Repository: `~/projects/webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `fix/clipboard-program-quits-early`
- Upstream base: `f5019b302d`
- Source result commit(s): `a9a631b1b6`
- Forklog commit: this file's introducing commit

## User requests

From the forks coordinator `ses_d63d4bd4cffe1wuhnRs1HsBQAu`, after this session reported the error:

> packages/tui/src/clipboard.ts: a program that quits early counts as a failed copy, no unhandled error, and the copy through the terminal still happens. One test with a program that quits at once. No real tab needed.

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Copied TUI text matches the screen](../features/2026-12-17-tui-copy-fidelity.md) | extended | `a9a631b1b6` |

## Cause

`command` listened for errors on the child process only. A program that is gone before its text is written breaks the pipe, and only the child's stdin reports that. `xclip` does this without a display. The error went to the TUI's hidden console, and it failed tests that copied through the machine's own clipboard.

## Verification

- `test/clipboard.test.ts` runs 100 copies in a process of its own with an `xclip` that quits at once. It failed 8 of 8 times before the fix and passes since.
- Real `xclip` on the NAS without a display, 60 copies each: without the fix 19 errors at 20 characters and 14 at 3000; with it none at 20, 3000 and 200000.
- `packages/tui`: `bun run typecheck` clean; the 19 test files that mention the clipboard or copied text 213 pass, 0 fail. The whole suite was not run.

## Build and install

- Not built or installed.

## Unknowns and blocked verification

- A failed native copy still shows "Copied to clipboard", as before: the copy through the terminal has been sent by then, and no terminal says whether it took it.
