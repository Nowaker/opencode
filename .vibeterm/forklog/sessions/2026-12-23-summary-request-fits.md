# Summary requests that fit the model

## Identity

- Workday: 2026-12-23
- Session: [`ses_d63614081ffe82fwaUbRl4Y8KI`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63614081ffe82fwaUbRl4Y8KI)
- Agent/platform: `Sisyphus` on `anthropic/claude-opus-5-6` / darwin (mini; built and tested on m4max)
- Repository: `webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `fit-summary-request`
- Upstream base: `f5019b302d`
- Source result commit(s): `d90e338280`, `dfe46e8a47`, `ed0014a2fd`, `72d50ae850`
- Forklog commit: this file's introducing commit

## User requests

- See the feature.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `webapps/opencode` | `fit-summary-request` | `87e4caa472` | `72d50ae850` | four fix commits. Rewritten once after a review rejected `8e2788e63e`: without the cherry-pick of `acfbf40fda`, which stays with its own branch |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [A very long session can be compacted](../features/2026-12-23-summary-request-fits.md) | new | tests and sizes in the feature |

## Build and install

- Not built or installed by this session.

## Commit provenance

- `d90e338280` - a very long session can be compacted
- `dfe46e8a47` - tell the summarizer when more of the conversation follows
- `ed0014a2fd` - shorten only what a known machine wrote; the other review points
- `72d50ae850` - remember only compactions that failed for their size; follow-ups of the second review
- Required trailer: `AI-Session-ID: ses_d63614081ffe82fwaUbRl4Y8KI`

## Unknowns and blocked verification

- No session above Claude's real limit was compacted with this yet.
