# Only a button unpauses, and a cut-off status message opens whole

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `prompt-status-messages` (on `aabb980420`)
- First local commit: `8d860d222a` (reviewed as `a267ba1298`)
- Current local commit(s): `8d860d222a`, `ca7a9b5979`, `b94bfa238c`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: not checked

## Original request

Damian, relayed verbatim by [`ses_d6467fdc0ffeY32nimoecUgT9m`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d6467fdc0ffeY32nimoecUgT9m):

> i found your session paused:
>
> ```
> paused · /unpause · Vibeterm paused this session to restart its tab; it is unpaused once the new opencode process is up.327.1K (33%) · $314.04  ctrl+p commands
> ```
>
> new feature: if the message below the prompt is truncated, click on it opens that message in a modal window for easy read and copy.
>
> also, this was unexpected. i clicked on that message, and it unpaused you.
> i'd expect /unpause command to unpause you, not clicking on the message.
>
> the /unpause part of that bar, maybe that, but it doesn't look like a button. make it look like a button, so it's expected.

## Release note

- Only the **/unpause** button below the prompt unpauses with the mouse. The rest of the line doesn't.
- Click a message below the prompt that is cut off with `…` to read and copy all of it.

## Goals

- The row reads `paused`, a `/unpause` button, then `N deferred, /discard · <reason>`. The button and `paused` stay whole, and the message gives way first, down to its ellipsis.
- Whether a message fits is decided by the cells the row has, so it follows a resize. A message shown whole takes no clicks and has no ellipsis; one cut off underlines under the pointer.
- The same component shows the pause reason, a retry error, the prompt delivery notices, the startup notices and "approved action running".

## Non-goals

- `/discard` has no button and no click. It drops work, and a button beside `/unpause` would need a confirmation for something rarely wanted.
- What pausing, unpausing and discarding do is unchanged. No setting was added.

## Rationale and constraints

- An unconfirmed prompt was sent again by a click on its message. That is the same trap, so it has a **Resend** button now.
- The retry line was cut at 80 characters but opened only above 120. It keeps its countdown and `esc interrupt` whole now.
- `StatusMessage` asks for its cells with `flexBasis`, never `width`: OpenTUI's `width` setter turns `flexShrink` off, and the text then overruns the row.
- `StatusMessage` reads its props in its own memos, never in the click handler. Solid makes a new memo at each read of a conditional prop, and one made in an event handler has no owner: it outlived the row and threw "Stale read from <Show>". `title` is still read there, so pass a literal.
- `StatusMessage` has no `minWidth` or percentage `maxWidth` of its own. Yoga leaves an item unshrunk at its own minimum, and resolves the percentage against a stale width once the retry countdown grows. Its row holds the minimum.
- The gap before the usage is the left padding of the right-hand side, so no state of the left side can touch it.
- The notice that a session lives on another machine took several rows and showed its transfer command. It is one cut-off row now: the toast shows the command, and the dialog keeps it.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `a267ba1298` | 2026-12-23 | The button, the shared message and its dialog, the Resend button, the gap | `StatusMessage`, `StatusButton` in `packages/tui/src/component/prompt/status-message.tsx`; the status row in `packages/tui/src/component/prompt/index.tsx`; `truncate`, `stringWidth` in `packages/tui/src/util/tool-input.ts` |
| `ca7a9b5979` | 2026-12-24 | A click no longer crashes the TUI once the clicked row changes, and an open dialog keeps its text | `message`, `standsIn`, `opens` in `StatusMessage` |
| `b94bfa238c` | 2026-12-28 | Times in a message and its dialog are on the viewer's clock; copies give them as written | `localizeText` and `record` in `StatusMessage` |

- `packages/tui/src/ui/dialog-document.tsx` and `packages/tui/test/fixture/prompt-app.ts` are byte for byte those of `mcp-stack` at `1d3d184156`, whose MCP dialogs use the same reading dialog.

## Verification

- `prompt-paused.test.tsx` and `prompt-status-message.test.tsx` in `packages/tui`: 10 of 10 pass; with the prompt file of `aabb980420` all 10 fail, and the five clicks of the first case send five unpauses instead of one.
- The source TUI in a throwaway tmux socket with scratch directories, a fake provider and real mouse bytes, at 240, 200, 160, 100 and 70 columns, dark and light: 21 of 21 checks each. It found the retry line overlapping `esc interrupt` once the countdown ran, which the first tests had missed.
- Only tested in the rig, not in a real tab: the Resend button and the "not sent" notice. The startup notices and "approved action running" use the component but were not seen cut off.
- On mini, before the tests of `prompt-execution-home.test.tsx` were adapted: typecheck 30 of 30 packages; the whole `packages/tui` suite 1722 pass, 1 skip, 5 fail. Four were that file, which read the transfer command off the wrapped status row: 14 of 14 pass since, in three runs. The fifth is `prompt-startup-draft.test.ts`, where a different case fails now and then with the old prompt file too (2 of 3 runs). The whole suite was not run again.

## Timeline

- 2026-12-28 [`ses_d447e4b30ffeFTfT1bGTN6ZwN7`](../sessions/2026-12-28-paused-footer-other-project.md) - `b94bfa238c`.
- 2026-12-24 [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](../sessions/2026-12-24-pauses-picks-status-row.md) - `ca7a9b5979`, after an independent review.
- 2026-12-23 [`ses_d5b131486ffeyEx1m2VCU5V2Gn`](../sessions/2026-12-23-status-row-messages.md) - written.

## Current maintenance notes

- `feat/background-compaction-ui` changes the `flexShrink` of the box with `esc interrupt`. Keep this side, `admissionShown() ? 1 : 0`: it covers the busy case of the other and the retry line too.
- The two "Retry Error" dialogs in `packages/tui/src/routes/session/index.tsx` still use `DialogAlert`, without scrolling or Copy.
- While a pause waits for the step, `pausing…` and `esc interrupt` still take two rows.
