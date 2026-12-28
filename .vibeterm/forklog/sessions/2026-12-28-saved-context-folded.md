# The saved context of a summary is one line until it is clicked

## Identity

- Workday: 2026-12-28
- Session: `ses_d447e4b30ffeFTfT1bGTN6ZwN7`
- Agent/platform: Sisyphus - ultraworker / Linux (nas)
- Repository: `~/projects/webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `feat/fold-saved-context`, on `copy-modes` (`1e3dccd288`), whose expanded copy it uses
- Upstream base: `f5019b302d`
- Source result commit(s): `4ef8be75d5`, `0e3197df8c`, `1ff3454553`; opencode-tools `953fc48cb` (`f10aefa52` before the count went)
- Forklog commit: this file's introducing commit

## User requests

See the [feature](../features/2026-12-28-saved-context-folded.md#original-request), relayed verbatim by the forks coordinator, [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu).

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [The saved context of a summary is one line](../features/2026-12-28-saved-context-folded.md) | added: `4ef8be75d5`, `0e3197df8c` | `saved-context.test.ts`, `saved-context.test.tsx`, `copy-modes.test.tsx`, `chat-find.test.tsx`, real tab |

## Review

The outside review of `d1f93bd33c` found, fixed in `0e3197df8c`:

- With progress notes hidden, a match in the saved context opened only the inner fold, so nothing showed.
- The count left out commits, titles and short interactions. Damian never asked for one.
- A record without its end marker was folded to the end of the text. The writer appends the finished block in one go, so there is nothing half-written to cover.
- A click on a fold find had opened set it open for good. This was in the shared fold, so tool output had it too.

The real tab then showed one more: find opened a long record but did not scroll to the match, because it looked only at rows of the chat itself.

The review of `da2ca47826` found one more, fixed in `1ff3454553`: an end marker inside the record, from a session title with a line break, cut it short. Accepted as it is: a fold closed while find is on it opens again when the note around it is closed and reopened.

Not changed: a click on a tool's cut output or command that find shows whole does not cut it again while find is on it (from reading the code). It has its own state (`Shell`, `GenericTool`, `useFoundOutput`), not the shared fold.

## Verification

- `1ff3454553`: the new test failed before it; the tests of the saved context and of copying, and the typecheck, pass.
- `0e3197df8c`: `packages/tui` 1815 pass, 1 skip, 0 fail; typecheck clean. The tests of each point failed before it. Real tab as below: a find lands on the match near the top of the 35 KB record, and a click closes the record while the find is still on it.
- `packages/tui`: the whole suite 1811 pass, 1 skip, 0 fail; typecheck clean. The three tests of the line, the setting and find failed before the change.
- Real tab from source on a throwaway tmux socket with scratch directories and Oh My OpenAgent's TUI plugin, on a real summary of 35 KB: folded at 120x40 and 60x40, open after a click, and open from the start with the setting `false`.
- opencode-tools `f10aefa52`: 71 tests pass; the entry equals the one generated from this branch's schema; setting it in Vibeterm writes `transcript.collapse_saved_context` to a scratch `tui.json`.

## Build and install

- Not built: the check ran from source.
- Installed artifact: not installed
