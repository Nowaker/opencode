# A tab opened in the background knows that nobody sees it, replayed

## Identity

- Workday: 2027-01-02
- Session: `ses_d46542e44ffeupIX245lKbx60B`
- Agent/platform: Sisyphus - ultraworker / macOS (m2pro), tested on Linux (desktop)
- Repository: `~/projects/webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `unseen-tab-focus-2`, on `03e522eab3`
- Upstream base: `v1.19.6`
- Source result commit(s): `5b1f7f3f09`, `2976467e8d`
- Forklog commit: this file's introducing commit

## User requests

`ses_d63d4bd4cffe1wuhnRs1HsBQAu`, 2027-01-01:

> replay the three commits on 03e522eab3, make the patch file from a really patched package instead of merging its text, check that every method of both versions is in it, run the type check and the TUI tests once on Linux, and push it under a new branch name.

> as long as the state comes only from the question at the start, ANY sign of life from the terminal ends it: a key, a mouse event, a paste, a resize, a focus report. Please check whether selecting the window in Vibeterm (click in the sidebar, next tab, notification) really leaves the chat without the focus in everyday use

After an outside reader looked at that:

> Give the renderer a counter of activity, remember it when a question starts, and throw the answer away if a key, mouse event, paste or resize moved it, or a real focus report came. The same for the second question. [...] One retry per renderer, none after a real focus report or after the renderer is gone.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| opencode | `unseen-tab-focus-2` | `03e522eab3` | this commit | the three commits of `unseen-tab-focus` replayed by cherry-pick, the fix extended |

- `patches/@opentui%2Fcore@0.4.5.patch`: the npm package, patched with the file of `03e522eab3`, edited, and compared again. The same way gives the old file back byte for byte. Against `03e522eab3` the patch only adds lines, and every name added by it or by `0a4cc87054` is still there.

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [A tab opened in the background knows that nobody sees it](../features/2026-12-31-unseen-tab-focus.md) | extended | `packages/tui/test/util/tmux-unseen-runtime.test.ts` |

## Verification

- `bun run test` in `packages/tui` on the desktop, tmux 3.8a - 2,605 pass, 1 skip, 0 fail. That run was one type annotation in `tmux-unseen.test.ts` before `5b1f7f3f09`.
- At `996de35e65`, whose code is this commit's: `bun run typecheck` clean, and the four test files of this change 43 pass.
- Without the activity count exactly the five tests of an overtaken answer fail. Without the retry limit exactly the test of two questions fails. Without the end by input exactly the four tests of that and the one of the second question failed, in the version before the count.
- Does selecting a tab leave the chat without focus? Not in the shared attachment mode. On mini, m4max, desktop and m2pro, all in that mode, each waiting OpenCode tab had its chat as the active pane. In a throwaway tmux the chat got the focus when its tab was selected from a focused sidebar. The tab bar and the tab shortcuts select the same way, read in the source; a notification was not tried.

## Build and install

- Build command: not run.
- Installed artifact: not installed.

## Unknowns and blocked verification

- The CPU figures come from the first version on `14e0bfb7b7`; this one was not measured.
- The new tests ran on Linux only.
