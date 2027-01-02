# The text given with --prompt goes out once, where it was meant to

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `startup-prompt-sent`, `startup-prompt-rest`
- First local commit: `8bbd660777`
- Current local commit(s): `8bbd660777` to `ed794d2a3f`, nine commits on `9d54ab71f0`, `504f587694`, `1fd7ca5eff`
- Upstream base when introduced: `v1.19.6`
- Last checked against upstream: not checked
- Upstream: none

## Release note

- `opencode --prompt "..."` sends its text once, as soon as OpenCode can take it, and never by itself again: not after Ctrl+N and the up arrow, and not after Restart on the crash screen.
- With `--session`, `--continue` or `--fork`, the text now goes into the session that opens. If it cannot go out there, it waits in a prompt for your Enter.
- A prompt sent right after the start is no longer missing from the up arrow.

## Original request

None from a person. [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu), 2026-12-30:

> a tab started with --prompt can keep its prompt in the box unsent. packages/tui/src/routes/home.tsx sets sent = true BEFORE it calls r.submit(), so it tries once

## Goals

- `--prompt` is sent once the prompt takes it: not locked, with an agent, and also with its autocomplete open.
- It is never sent by itself once the person edited it, another prompt was sent, or its screen was left.
- It goes into the session the TUI was started on, never into a new one instead.
- Text that cannot go out is put into a prompt, unsent, with a message.

## Non-goals

- Vibeterm's tabs for existing sessions do not pass `--prompt`; they deliver text in their own way.
- What is typed after an ordinary Enter, before its new session exists, still goes along with it.

## Rationale and constraints

- The prompt turns a submit down without a word while it is locked or has no agent. The home screen had counted the text as sent before it asked.
- What became of the text is kept in `run()`, outside the screens. They come and go, and Restart after a crash builds all of them anew.
- An Enter pressed while a prompt goes out counts for the text at that moment. A flag alone let through whatever was typed after it, or nothing at all.
- The prompt history is read after the start. What was sent meanwhile is kept, and the file is written anew only when the read returned something.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `8bbd660777` | 2026-12-30 | sent once the prompt takes it, instead of being tried once | the effect in `routes/home.tsx` that calls `r.submit` |
| `2bc556cd24` | 2026-12-30 | meant for an existing session, it no longer goes into a new one | `bind` in `routes/home.tsx` |
| `bec46cf1d6` | 2026-12-30 | sent in the session that `--session`, `--continue` or `--fork` opens | `waitsForSession` in `routes/session/index.tsx`, `openStartupSession` in `app.tsx` |
| `f71190c592` | 2026-12-30 | `startup-title.test.ts` waits up to 120 s for a loaded machine | `waitForOutput` in that test |
| `7135052677`, `ed794d2a3f` | 2026-12-30 | the history keeps what was sent before it was read, and an empty read does not replace the file | `onMount` in `prompt/history.tsx` |
| `460c119544` | 2026-12-30 | an Enter during a send counts for the text it was pressed on | `enteredMeanwhile` in `component/prompt/index.tsx` |
| `8e18357204`, `14c5fe791d` | 2026-12-30 | not sent again after a crash or once its screen was left; text that cannot go out is kept | `context/startup-prompt.tsx`, `keepStartupPrompt` and `leaveStartupPrompt` in `routes/session/index.tsx` |
| `504f587694` | 2026-12-30 | The text goes out with Windows line endings too, and with `--continue` and no session to continue also when the sessions load late | `offer` in `packages/tui/src/routes/home.tsx` |
| `1fd7ca5eff` | 2027-01-01 | A text put back waits for another key before Enter sends it; the reason a session could not be opened stays readable; no empty session is left behind; the history file is replaced in one step | `heldEnter` and `created` in `packages/tui/src/component/prompt/index.tsx`, `sayStartupUnsent` in `packages/tui/src/routes/session/index.tsx`, `packages/tui/src/prompt/history.tsx` |

## Verification

See [the session record](../sessions/2026-12-30-start-prompt-goes-out.md).

## Timeline

- 2026-12-30 [`ses_d68025cadffeGgP6I9MAZi391s`](../sessions/2026-12-30-start-prompt-goes-out.md) - introduced, with three rounds of an outside review.
- 2027-01-01 [`ses_d68025cadffeGgP6I9MAZi391s`](../sessions/2027-01-01-start-prompt-leftovers.md) - branch `startup-prompt-rest`: what a review of the first version left open.

## Current maintenance notes

- An upstream change to the home screen's `--prompt` handling conflicts here. `test/routes/home-startup-prompt.test.tsx` and `packages/opencode/test/cli/tui/startup-title.test.ts` tell what must hold.
