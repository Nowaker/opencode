# Claude gets the steps ChatGPT made in between

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `claude-full-history` (on `e351c93275`)
- First local commit: `3128609072`
- Current local commit(s): `3128609072`, `c500d88bb8`
- Upstream base when introduced: fork only, the header is Meridian's

## Original request

The Meridian coordinator `ses_fe8a27c6effe6KEx3TRNvOLgUo` found it on 2026-12-23 while answering how Meridian treats a history made by both providers.

## Release note

- A session that comes back to Claude from ChatGPT no longer loses what ChatGPT did in between.

## Rationale and constraints

- Meridian resumes its own copy of a Claude session it knows and sends only the user side of what is new. ChatGPT's text was gone and its calls were left as a label on their results. Nothing reported an error.
- The first request to Claude behind a ChatGPT step carries `x-meridian-system-prompt-reset: 1`, which makes Meridian replay the whole history. Later requests don't carry it, as each replay costs the prompt cache.
- A ChatGPT step that only thought doesn't count: Claude is never sent another provider's reasoning, so it misses nothing.
- `anthropic-cybersec` counts as Claude here. It never switches by itself, but a person can go to ChatGPT and back.
- It follows the history, not the switch record, so it also covers a person who changes the model by hand.
- Meridian notices most of such steps itself since `c452ca78`. The header does no harm there. It still matters for a ChatGPT step in the place of Claude's own undone reply, and for older Meridians.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `3128609072` | 2026-12-25 | Full history on the first request behind a ChatGPT step | `claudeMissesStep` in `packages/opencode/src/session/auto-switch-transcript.ts`; `replayHistory` in `llm.ts` |
| `c500d88bb8` | 2026-12-26 | Only text and tool calls of a ChatGPT step count; `anthropic-cybersec` included | `claudeMissesStep` |

## Verification

- `auto-switch-v1-matrix.test.ts` (`gets the whole history again`): an automatic switch from either side, and a model changed by hand. Fake providers only. Also a ChatGPT step that only thought.
- `auto-switch-transcript.test.ts`: the rule for `anthropic-cybersec`. The test process has no list of Meridian addresses, so the header itself is not tested for that pool; a Vibeterm tab's list has its route.
- Live on 2026-12-26 against mini's Meridian (`d9b58298`) with `6ff1825276`: Claude, then ChatGPT running a command, then Claude again. Claude named the random number only that command had printed, and 13,010 of its 14,267 input tokens came from the cache. This does not show whether the header or Meridian's own fix caused the replay, as mini has both.

## Timeline

- 2026-12-25 [`ses_d63b75b4fffe55RYk6tGVpL6ds`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d63b75b4fffe55RYk6tGVpL6ds) - written.
