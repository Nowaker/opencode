# A tab opened in the background knows that nobody sees it

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `unseen-tab-focus-2`; `unseen-tab-focus` holds the first version and is not merged
- First local commit: `5b1f7f3f09`
- Current local commit(s): `5b1f7f3f09`, `2976467e8d`, on `03e522eab3`
- Upstream base when introduced: `v1.19.6`
- Last checked against upstream: not checked
- Upstream: none

## Release note

- A tab opened in the background uses about 11% less CPU while it works, as much as a tab you left. It draws at full speed as soon as you open it.
- With `attention.enabled`, such a tab now also sends its notifications, as every hidden tab does.

## Original request

[`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu), 2026-12-30:

> tell such a tab once at its start that it's hidden, test-first, on Thursday's last SHA (about 22:50Z), measured with your rig before and after. Make sure that it is told again when somebody opens it, and that a tab opened in front is never told so by mistake.

The same session, 2027-01-01, after an outside reader found that a tab can be opened without its chat getting the focus:

> a tab opened for the first time should not be worse than before. No regular question to tmux, that would eat the saving. Instead: as long as the state comes only from the question at the start, ANY sign of life from the terminal ends it: a key, a mouse event, a paste, a resize, a focus report.

## Goals

- A tab that no terminal shows when its TUI starts draws like one that was left.
- Opening it gives the full frame rate back: an ordinary tab, a warm spare that is moved into place, a start in a hidden pane that is swapped in, a second terminal, a terminal that attaches later.
- A tab in front is never told that it is hidden.
- Without a focus report, any key, mouse event, paste or resize gives the full frame rate back too.

## Non-goals

- A tab first opened with the keyboard in another of its panes gets no focus report and keeps the slow spinner until the first input or resize reaches the chat. A tab that was opened before keeps it until the chat is clicked. In the shared attachment mode selecting a tab gives its chat the focus, from the sidebar too; in the independent mode the sidebar lies outside the tab and can keep the keyboard.
- Hiding Vibeterm.app or covering it changes nothing here.

## Rationale and constraints

- tmux reports focus only when it changes, so a tab opened behind others heard nothing and [the slower animation of hidden tabs](./2026-11-11-unfocused-redraw-throttle.md) never applied to it.
- The TUI asks tmux once, when its app is up. One answer has to say all of: `focus-events` is on, no terminal shows the window, and tmux has read the renderer's request for focus reports (`1004` in `pane_private_modes`). Only then is the opening certain to be reported.
- Everything else counts as in view: no answer, another multiplexer, or a tmux before 3.8, which does not have `pane_private_modes`.
- A focus report that arrived before the answer stands, and one that comes later ends the assumption for good.
- tmux resizes a hidden window only once it is opened, so a resize of the terminal is a sign that somebody sees the tab. Programs, however, type and paste into hidden tabs and add panes to them. One second after an input or resize first ended the assumption, tmux is therefore asked once more; never again after that, nor after a real focus report. From the second such input on, a hidden tab draws like one in view until it is opened and left.
- An answer from tmux can be overtaken: the tab is opened without the focus and gets input while the answer is on its way. The renderer counts input and resizes, and an answer is dropped when the count moved since the question.
- The state is set through a method of the renderer. A focus-out written into its input could land in the middle of a prompt being pasted into the tab.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `5b1f7f3f09` | 2027-01-02 | a tab no terminal shows takes the state of a focus-out at its start, until a focus report, an input or a resize | `util/tmux-unseen.ts`, its call after `createTuiAttention` in `app.tsx`, `assumeUnfocused`, `noteActivity`, `activity` and `focusReported` in `patches/@opentui%2Fcore@0.4.5.patch` |
| `2976467e8d` | 2027-01-02 | the emoji width tests no longer depend on a fast machine, and their runtime test no longer skips itself in a full run | `answerMs` of `tmuxWidthKeys` |

## Verification

Tests: [2027-01-02](../sessions/2027-01-02-unseen-tab-focus.md). CPU, measured with the first version: [2026-12-31](../sessions/2026-12-31-unseen-tab-focus.md).

## Timeline

- 2026-12-31 [`ses_d46542e44ffeupIX245lKbx60B`](../sessions/2026-12-31-unseen-tab-focus.md) - first version, built and measured, not merged.
- 2027-01-02 [`ses_d46542e44ffeupIX245lKbx60B`](../sessions/2027-01-02-unseen-tab-focus.md) - replayed on `03e522eab3`; input and resize end the state too.

## Current maintenance notes

- An `@opentui/core` bump must carry `assumeUnfocused`, `focusReported`, `activity` and the two calls of `noteActivity` forward together with `unfocusedFps` and `terminalFocused`.
- `test/util/tmux-unseen-runtime.test.ts` runs every way a tab is opened against a real tmux. It skips itself under a tmux before 3.8.
