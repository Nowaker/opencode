# Emoji such as ⚠️ keep their place under tmux

## Identity

- Status: active, until OpenTUI 0.8.3 or later
- Integration branch: `dev-nowaker`
- Development branch(es): `tmux-emoji-width`
- First local commit: `6abdebf11a` (`eb8746f253` before the rebase onto `bb46d4af7d`)
- Current local commit(s): `6abdebf11a`
- Upstream base when introduced: `f5019b302d` (upstream `v1`)
- Last checked against upstream: `f5019b302d`
- Upstream: fixed in OpenTUI v0.8.3 (anomalyco/opentui#1920). Upstream `v1` is on OpenTUI 0.4.5.

## Original request

No prompt from Damian. Found while testing the marks on listed questions; [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu) assigned it on 2026-12-26 at 00:55Z:

> Damian loses characters from ordinary answers today.

## Goals

- A narrow symbol with an emoji selector (U+FE0F) shows under tmux, and the text behind it stays in place, also at a line wrap and in a table.
- The width follows what tmux draws: with `variation-selector-always-wide` off nothing changes.

## Non-goals

- An OpenTUI upgrade. It means porting our 0.4.5 patch and following the breaking changes of 0.6 to 0.9.
- `opencode --mini`, which starts its own renderer (`cli/cmd/run/runtime.lifecycle.ts`) and still loses these emoji: left out by the forks coordinator on 2026-12-26, since nobody here uses it.
- `--delay-start`, OpenTUI's own debugging flag: the renderer reads the switch 5 seconds later, when it is gone again, so these emoji still vanish there.
- ❤ without a selector: OpenTUI 0.4.5 counts two columns and tmux one, so it leaves a gap as before.

## Rationale and constraints

- OpenTUI 0.4.5 takes the width method `wcwidth` as soon as it sees tmux (`terminal.zig`), and `wcwidth` counts the selector as nothing.
- It is settled before the renderer starts because 0.4.5 texts keep the method they were made with.
- tmux is asked, not guessed by version: an escape sequence cannot read its options, and they can be off. The program is `VIBETERM_TMUX_BIN`, else the first tmux in PATH. The start goes on after 200 ms at the latest, also when the end of the killed program is reported late; without an answer everything stays as it was.
- tmux is asked before `InstantPrompt.handover()`. When the startup editor has no worker, nobody reads the keyboard between the handover and the renderer, and Bun drops what arrives.
- The switch is `OPENTUI_FORCE_UNICODE`, passed through `forwardEnvKeys` and removed from `process.env` in the same call, so no child process gets it.
- Forwarding any key makes OpenTUI read the forwarded ones alone. Locally that is the whole list it reads; over SSH only the keys our OpenTUI patch forwards, as more of them would change color and link detection.
- An opencode reached through plain ssh from a local tmux pane cannot ask that tmux and stays as it was.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `6abdebf11a` | 2026-12-25 | `tmuxWidthKeys` asks tmux, `createTuiRenderer` forwards the switch | `packages/tui/src/util/tmux-emoji-width.ts`; the renderer start in `packages/tui/src/app.tsx`, its question before `InstantPrompt.handover()` |

## Verification

- GitHub run [52062200984](https://github.com/Nowaker/opencode/actions/runs/52062200984) of `eb8746f253`, started by the forks coordinator: 10,441 tests passed, types clean, no red file that the baseline hasn't.
- Tests in a real tmux and the startup typing test green on hania-arch, and a live OpenCode under tmux drew ⚠️, ☑️ and ↩️ with the text behind them in place.
- `6abdebf11a`, after the rebase and against that base's OpenTUI patch: types clean in `packages/tui` and `packages/opencode`; both `tmux-emoji-width` files (one in a real tmux), `startup-typing-runtime`, `prompt-startup-draft`, `prompt-slash-typed-out` and both `open-questions` files, 107 pass, 0 fail.
- Review: the code and the later changes accepted by [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu) on 2026-12-26.

## Timeline

- 2026-12-25 [`ses_d54834531ffe9d0wGLrckjGqYw`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d54834531ffe9d0wGLrckjGqYw) - initial build.
- 2026-12-29 the same session - rebased onto `bb46d4af7d`, the code unchanged.

## Current maintenance notes

- Goes with OpenTUI 0.8.3 or later, together with `07ba037105` (branch `text-left-edge-hang`). Then delete `tmux-emoji-width.ts` and its unit test, and use `createCliRenderer` in `app.tsx` and the fixture again; the real tmux test should pass without them.
- When the keys forwarded over SSH change in `patches/@opentui%2Fcore@0.4.5.patch`, change `SSH_KEYS` with them.
