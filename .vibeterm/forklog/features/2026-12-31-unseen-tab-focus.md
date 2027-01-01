# A tab opened in the background knows that nobody sees it

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `unseen-tab-focus`
- First local commit: `81b89a843e`
- Current local commit(s): `81b89a843e`, `b64f145406`, on `14e0bfb7b7`
- Upstream base when introduced: `v1.19.6`
- Last checked against upstream: not checked
- Upstream: none

## Release note

- A tab opened in the background uses about 11% less CPU while it works, as much as a tab you left. It draws at full speed as soon as you open it.
- With `attention.enabled`, such a tab now also sends its notifications, as every hidden tab does.

## Original request

[`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu), 2026-12-30:

> tell such a tab once at its start that it's hidden, test-first, on Thursday's last SHA (about 22:50Z), measured with your rig before and after. Make sure that it is told again when somebody opens it, and that a tab opened in front is never told so by mistake.

## Goals

- A tab that no terminal shows when its TUI starts draws like one that was left.
- Opening it gives the full frame rate back: an ordinary tab, a warm spare that is moved into place, a start in a hidden pane that is swapped in, a second terminal, a terminal that attaches later.
- A tab in front is never told that it is hidden.

## Non-goals

- A tab first opened with the keyboard in the sidebar gets no focus report and keeps the slow spinner until the chat is clicked. A tab that was opened before does the same today.
- Hiding Vibeterm.app or covering it changes nothing here.

## Rationale and constraints

- tmux reports focus only when it changes, so a tab opened behind others heard nothing and [the slower animation of hidden tabs](./2026-11-11-unfocused-redraw-throttle.md) never applied to it.
- The TUI asks tmux once, when its app is up. One answer has to say all of: `focus-events` is on, no terminal shows the window, and tmux has read the renderer's request for focus reports (`1004` in `pane_private_modes`). Only then is the opening certain to be reported.
- Everything else counts as in view: no answer, another multiplexer, or a tmux before 3.8, which does not have `pane_private_modes`.
- A focus report that arrived before the answer stands.
- The state is set through a method of the renderer. A focus-out written into its input could land in the middle of a prompt being pasted into the tab.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `81b89a843e` | 2026-12-31 | a tab no terminal shows takes the state of a focus-out at its start | `util/tmux-unseen.ts`, its call after `createTuiAttention` in `app.tsx`, `assumeUnfocused` in `patches/@opentui%2Fcore@0.4.5.patch` |
| `b64f145406` | 2026-12-31 | the emoji width tests no longer depend on a fast machine, and their runtime test no longer skips itself in a full run | `answerMs` of `tmuxWidthKeys` |

## Verification

See [the session record](../sessions/2026-12-31-unseen-tab-focus.md).

## Timeline

- 2026-12-31 [`ses_d46542e44ffeupIX245lKbx60B`](../sessions/2026-12-31-unseen-tab-focus.md) - introduced and measured.

## Current maintenance notes

- An `@opentui/core` bump must carry `assumeUnfocused` forward together with `unfocusedFps` and `terminalFocused`.
- `test/util/tmux-unseen-runtime.test.ts` runs every way a tab is opened against a real tmux. It skips itself under a tmux before 3.8.
