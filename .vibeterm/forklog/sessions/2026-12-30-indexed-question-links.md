# Indexed OpenCode question references

## Identity

- Workday: 2026-12-30 (continued after midnight)
- Session: [`ses_d34c1e4f4ffe3uADc51FWJf2EJ`](https://portal.vibeterm.nas.ts.nowaker.net/session/ses_d34c1e4f4ffe3uADc51FWJf2EJ)
- Repository: OpenCode fork
- Integration branch: `dev-nowaker`
- Development branch: `indexed-question-links`
- Upstream base: `f5019b302d`
- Source result: `ac129e505d` before the clipboard follow-up; final commit TBD.

## User request

> in the OpenCode chat, qst_x#2 is drawn and clickable as ONE reference (also in a status row, a tool result and a notice, wherever qst_ ids are links today), and the click passes the number on to Vibeterm.

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [A numbered question reference is one click target](../features/2026-12-30-indexed-question-links.md) | Implemented on the desktop worktree | Cell scanner and rendered session route tests; byte-for-byte comparison with the canonical parser |

## Verification

- Initial focused checks: three expected failures before implementation; then 31 passes across the scanner, parser, and rendered route suites. Plugin and TUI package typechecks passed.
- Clipboard follow-up: the rendered route test copied only the bare ID before the fix, failing against the full indexed reference.
- After the follow-up, desktop `packages/tui` typecheck and `git diff --check` passed. The full TUI suite reported 2,489 passed, 1 skipped, 0 failed across 259 files.

## Build and install

- No build, installation, or live service testing was performed by this session. Changes and forklog records were handed to the parent for integration.
