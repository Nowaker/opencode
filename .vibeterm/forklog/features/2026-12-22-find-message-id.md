# Find goes to a message by its ID

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `find-message-id`
- First local commit: `5941d4fd96`
- Current local commit(s): `5941d4fd96`, `6c6b481a22`, `fdd6f29d81`
- Upstream base when introduced: `f5019b302d` (upstream `v1`)
- Last checked against upstream: `f5019b302d`
- Upstream: none.

## Original request

Damian, to [`ses_d63b75b4fffe55RYk6tGVpL6ds`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d63b75b4fffe55RYk6tGVpL6ds):

> feature request: ^F in tui to allow to find msgid eg ^F msg_29d1b9880001xLN1sjyVhsLXAy and the matches it gets, besides actual text (since you mentioned  msg_29d1b9880001xLN1sjyVhsLXAy in qst tool call, it should find it too... whihc it doesn't, need a fix) that actual msgid.

## Goals

- A message ID typed into Find matches the message itself, whether or not the footer shows IDs, next to every place that mentions it.
- A message above the loaded chat is read by its ID and opens in the older preview.
- Find also searches objects and arrays inside a tool call, such as the text of a question, and shows them under the call while a match there is selected.

## Non-goals

- Finding a message of another session.

## Rationale and constraints

- Paging back to a message far above the loaded chat could take hundreds of pages, so it is read by ID. That read ends after five seconds, and one that failed says so instead of looking like a miss.
- The ID is searched outside Find's text caps, so a very long chat does not hide the message.
- A message that draws nothing, such as a step that only started, stands after the one drawn before it.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `5941d4fd96` | 2026-12-22 | the ID match, the read by ID, nested tool input | `packages/tui/src/routes/session/find-corpus.ts`, `find-history.ts`, `find-older.ts`, `find-tool-body.ts` |
| `6c6b481a22` | 2026-12-22 | Enter goes to the nearest match when all are above the screen; the ID is outside the caps | `find-jump.ts`, `find-session.ts` |
| `fdd6f29d81` | 2026-12-22 | the read ends on time; a message that draws nothing has a place | `find-older.ts`, `routes/session/index.tsx` |

## Verification

- Landing, on the cherry-picked tree: `tsgo --noEmit` in `packages/tui` and `packages/opencode` clean; chat-find with find-corpus 23 pass, find-jump with find-older 4 pass, 0 fail. The patch-ids equal the reviewed commits.
- Reviewed by oracle, accepted: [`ses_d6202ca75ffe0LhC3t3F2b0SZ5`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d6202ca75ffe0LhC3t3F2b0SZ5).
- Manual surface: not tried in a real tab before landing.

## Timeline

- 2026-12-22 [`ses_d63b75b4fffe55RYk6tGVpL6ds`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d63b75b4fffe55RYk6tGVpL6ds) - initial build.
- 2026-12-22 [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu) - reviewed and landed.

## Current maintenance notes

- Known gap: no test covers stepping with Enter to the message named by the query.
