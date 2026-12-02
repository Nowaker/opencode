# Retire through an open dialog and shell mode

## Identity

- Workday: 2026-12-01
- Session: `ses_dcb24663fffeslBMyzZHnyN8AW`
- Agent/platform: `Sisyphus (anthropic/claude-opus-5-5)` / `darwin`
- Repository: `vibeterm/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `retire-through-dialog`
- Upstream base: `006d837c50` (`v1.19.5`)
- Source result commit(s): `1fd7d0c7bd`
- Forklog commit: this file's introducing commit

## User requests

> an open TUI dialog or a composer in shell mode must no longer hold a Vibeterm tmux restart (or any engine retirement), and nothing the user typed may be lost.

## Goals

- `seal()` succeeds with a dialog open, leaving the dialog open and never running its `onClose`.
- `replace()` restores a draft in shell mode.
- The snapshot reason reports `syncing` before `dialog` and `shell`.

## Constraints and non-goals

- Focus stays out of the decision.
- The m4max main checkout held another session's uncommitted retry work; all work was in a worktree.
- The Vibeterm side (route plugin, restart inventory) lives in opencode-tools `c112684`.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `vibeterm/opencode` | `dev-nowaker` | `6853c37461` | `1fd7d0c7bd` | land feature commit, then this record |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Cooperative owner retirement](../features/2026-10-11-owner-retirement.md) | extended: seal over a dialog, `replace()` mode | `packages/tui` tests, real-TUI retirement e2e |

## Verification

- `bun test test/prompt-seal.test.ts test/prompt-control.test.ts test/component/prompt-seal.test.tsx` (packages/tui) - 54 pass.
- `bun test` (packages/tui) - 1115 pass, 0 fail.
- `bun typecheck` (packages/tui, packages/plugin) - clean.
- opencode-tools `RETIREMENT_TEST_OPENCODE_SOURCE=/Volumes/projects/webapps/opencode bun test opencode-vibeterm-route-plugin/retirement.e2e.test.ts` - 2 pass: shell-mode text under an open command palette was sealed (palette stayed open, Escape blocked), retired, and came back in shell mode after relaunch.

## Build and install

- Build command: `~/projekty/webapps/opencode-build/build.sh` on m4max and on desktop (desktop's own checkout, pulled to `1fd7d0c7bd`).
- Installed artifact: `1.19.5-vt-743-006d837c50` on both hosts; v2 migration guard gate passed; the binary carries `sealsOverDialog`.
