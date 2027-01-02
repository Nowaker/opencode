# A prompt says how long it waited

## Identity

- Workday: 2026-12-28
- Session: `ses_d447e4b30ffeFTfT1bGTN6ZwN7`
- Agent/platform: Sisyphus - ultraworker / Linux (nas)
- Repository: `~/projects/webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `feat/chat-entry-times`, on `6b432bee62`
- Upstream base: `f5019b302d`
- Source result commit(s): `aa38d3f5bd`, `64b91f1540`
- Forklog commit: this file's introducing commit

## User requests

Damian, 2026-12-15 (`msg_2776b53ee001vL81Y3l3YRyXVG`), relayed by the forks coordinator, [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu), with the instruction to keep only what later work doesn't already show:

> add: read mid-turn [TIMESTAMP HERE] - so it's clear how long it waited

> and screen all entries that end up in tui chat log - for missing properties like time submitted, how long it ran (if it applies), etc. - and add where missing. all of these elements that we add on top of opencode defualts should be tui.conf configurable, like all the other ones we added.

## Findings

`371b6449b6` with its audit (`bb2ae71e2f`) was never merged. Checked against `6b432bee62`:

| Entry | Today | Added |
|---|---|---|
| Prompt, also QUEUED, PAUSED or INBOX; notices and deliveries | time sent (`footer.time`: `user`) | - |
| Prompt a step has read | when it was read, for a read inside a turn and for a turn's start | how long it waited (`footer.duration`: `user`), from 10 seconds up |
| Prompt on its way (SUBMITTING, ACCEPTED, UNCONFIRMED) | badge only | time sent |
| Used next-turn override | no time | time |
| Answer, reasoning, tool call, failed turn | time and run time | - |
| Compaction | start in the divider, run time in the summary's footer | - |
| Permission and question prompts | the asking tool call shows its start and a stopwatch | - |
| Approved action | none stored | - |
| Refused prompt | time, on `fix/refused-prompt-in-chat` | - |

- The old commit had five switches of its own under `entry_details`. The existing `footer` keys cover all of it, so there is no new one. Damian's `footer` is `"all"` throughout, so all of it shows for him.
- Ten seconds, because a turn takes a few seconds to start and every ordinary prompt would carry a wait otherwise.
- `64b91f1540` (docs, 2026-12-28): `tui.mdx` and the setting's description say that the wait ends when a turn or step takes the prompt, not when the model read it.
- Limit: the wait is the difference between two stored times. Where two machines wrote them and their clocks differ by more than 10 seconds, a prompt can show a wait it did not have. Accepted by the coordinator, since ours are synchronized.

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Choose every message footer detail the same way](../features/2026-10-07-tui-footer-elements.md) | extended: `aa38d3f5bd` | `queued-prompt-order.test.tsx`, `prompt-preview.test.tsx`, `next-turn.test.tsx`, real tab |

## Verification

- `aa38d3f5bd`: `packages/tui` 1760 pass, 1 skip, 0 fail; typecheck clean. The three new tests failed before it.
- Real tab from source on a throwaway tmux socket with scratch directories and Oh My OpenAgent's TUI plugin, at 120x40 and 60x40: a stored prompt whose time was set 95 seconds back shows `turn started 9:15 AM after 1m 35s`, one sent there shows `SUBMITTING 9:15 AM` and then no wait.

## Build and install

- Not built: the check ran from source.
- Installed artifact: not installed
