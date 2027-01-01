# Stored session events stop repeating the excluded todo texts

## Identity

- Workday: 2026-12-23
- Session: [`ses_d63614081ffe82fwaUbRl4Y8KI`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63614081ffe82fwaUbRl4Y8KI)
- Agent/platform: `Sisyphus` on `anthropic/claude-opus-5-6` / darwin (mini)
- Repository: `webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `omit-event-keys`
- Upstream base: `f5019b302d`
- Source result commit(s): `b2c932fe8f`, landed as `da7535de53`
- Forklog commit: this file's introducing commit

## User requests

The fork coordinator `ses_d63d4bd4cffe1wuhnRs1HsBQAu`, after a proposal with numbers:

> yes, build it as you propose, steps 1 to 3, in the fork on 5b04f34737. P2. Packing stays off.

## Goals

- Store less per session update without losing an exclusion.

## Constraints and non-goals

- One list only. Stored events are not rewritten.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `webapps/opencode` | `omit-event-keys` | `5b04f34737` | `b2c932fe8f` | one fix commit |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Stored session events count the excluded todo texts](../features/2026-12-23-counted-todo-exclusions.md) | new | tests and sizes in the feature |

## Verification

- See the feature.

## Build and install

- Not built or installed by this session.

## Commit provenance

- `da7535de53` (`b2c932fe8f` before landing) - count a session's excluded todo texts in its stored events
- Required trailer: `AI-Session-ID: ses_d63614081ffe82fwaUbRl4Y8KI`

## Unknowns and blocked verification

- The saving on a live machine is an estimate until a build with this change runs there.
