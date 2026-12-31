# ESC during an automatic compaction ends the work

## Identity

- Workday: 2026-12-23
- Session: [`ses_d63614081ffe82fwaUbRl4Y8KI`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63614081ffe82fwaUbRl4Y8KI)
- Agent/platform: `Sisyphus` on `anthropic/claude-opus-5-6` / darwin (mini; built and tested on m4max)
- Repository: `webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `esc-compaction`, `esc-ends-older-work`
- Upstream base: `f5019b302d`
- Source result commit(s): `1b9a01046c`, `2dd2b0ff32`, `c3263191c2`
- Forklog commit: this file's introducing commit

## User requests

From the fork coordinator [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu), after a finding of `ses_d696b412cffeV0bHMa497ubl9G`:

> after a person's ESC the next request holds the summary and the person's prompt, without the continuation text. Check the same for a stop by vibeterm_abort_turn (it sends endsTurn), for the background task results that wait at that moment, and for a compaction that was already retrying with a smaller request in your new code.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `webapps/opencode` | `esc-compaction` | `87e4caa472` | `1b9a01046c` | one fix commit |
| `webapps/opencode` | `esc-compaction` | `305553414e` | `2dd2b0ff32` | fix after a review rejected `305553414e` |
| `webapps/opencode` | `esc-ends-older-work` | `2dd2b0ff32` | `c3263191c2` | the review's follow-up 3 |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Work a person ended stays ended](../features/2026-12-23-ended-and-cut-turns.md) | extended | tests in the feature |

## Verification

- A smaller request (`fit-summary-request`) canceled by ESC: tried in a scratch merge of both branches with a temporary test. The next prompt got the summary and no continuation.
- Background results that wait at an ESC are answered at the next turn, without the ended work.

## Build and install

- Not built or installed by this session.

## Commit provenance

- `1b9a01046c` - work a person ended stays ended after a canceled compaction
- `2dd2b0ff32` - it does not go on before its step says so
- `c3263191c2` - ESC in a wake's step also ends older work that was waiting
- Required trailer: `AI-Session-ID: ses_d63614081ffe82fwaUbRl4Y8KI`

## Unknowns and blocked verification

- Not tried in a real tab, nor with `vibeterm_abort_turn`, whose `endsTurn` had not landed in opencode-tools.
