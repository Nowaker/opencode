# Review and landing of the next-turn override, the composer and their carried branches

## Identity

- Workday: 2026-12-19
- Session: [`ses_d704963e6ffeyPsW2cERRgHmTq`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d704963e6ffeyPsW2cERRgHmTq)
- Agent/platform: `Sisyphus - ultraworker` (anthropic/claude-opus-5-5) / darwin (mini)
- Repository: `Nowaker/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `composer-lists-rebased`, `next-turn-admission`, `next-turn-followups`, `fix/queued-note-profile-ticket`, landed through `next-turn-land`
- Upstream base: `006d837c50` (`github/v1`)
- Source result commit(s): `5431bf25e8` (composer), `8fd2416534` (next-turn land)
- Forklog commit: this file's introducing commit

## User requests

The fork coordinator [`ses_ef8235798ffejGr4sa22eXmVNv`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_ef8235798ffejGr4sa22eXmVNv) briefed this session:

> Independently review the next-turn override (engine, TUI, Tools catalog), then land the fork branch on dev-nowaker, install it on every host, land the Tools branch, and run the demo session.

> Review be267507d3 as part of your review (same rules), and land it on dev-nowaker first, both remotes. Then bring next-turn-admission onto it: merge it in and resolve so each per-turn/advanced-row change exists once, the re-ported composer version winning.

## Goals

- One reviewed copy of the per-turn options, the advanced options modal, the one-turn profile and the next-turn override on `dev-nowaker`.
- Each host builds and installs from its own checkout at the landed tip.
- A live session shows one turn on the override, its receipt, and the next turn back on the session's model.

## Constraints and non-goals

- Heavy runs only through a host's heavy-run queue, never on m4max while it is in use; no extra disk use on mini.
- Build output is never copied between hosts.
- v2 and Portal rendering of the row are out of scope.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `Nowaker/opencode` | `dev-nowaker` | `3d96a94cf1` | `5431bf25e8` | `composer-lists-rebased` rebased (one test-setup conflict) and fast-forwarded |
| `Nowaker/opencode` | `dev-nowaker` | `60a7a326c1` | `8fd2416534` | `next-turn-land`: merge of `next-turn-admission` (`5cf359c5f7`), fixes, follow-ups, merges of `8891b92495`, `91b7565815`, `60a7a326c1`, and `50386a99ad` |
| `Nowaker/opencode-tools` | `master` | `f59d47f07` | `dd634df44` | `next-turn-options` rebased and fast-forwarded |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Next-turn override](../features/2026-12-19-next-turn-override.md) | landed; turnless-input fix `dc716c2630` | gate on `21223b747e`, demo below |
| [One-turn prompt profile](../features/2026-12-15-one-turn-prompt-profile.md) | landed; plugin type narrowed `26ea86eb47` | gate on `21223b747e` |
| [Advanced options modal](../features/2026-12-16-advanced-options-modal.md) | landed; false `options_summary` claim removed `26ea86eb47` | full TUI suite |
| [Prompt options row](../features/2026-12-15-prompt-options-row.md) | landed as `5431bf25e8` | auto-switch matrix + compaction 79 pass |
| [Prompt list editing](../features/2026-12-15-prompt-list-editing.md) | landed as `5431bf25e8` | full TUI suite |

## Other delivered work

- `26ea86eb47` also narrows the plugin's `TuiPromptOptions`; `b9b4822cbb` regenerates `packages/sdk/openapi.json`.
- `50386a99ad` (ses_d9cf14c37ffe): a queued note led by a `profile_override:` ticket keeps its INBOX badge.
- opencode-tools `509d25445`: FEATURES.md says a 503 after a `session.nextTurn` PUT can hide an applied write.

## Verification

- `bun typecheck` in packages/opencode, tui and plugin on `21223b747e` - 0 errors.
- `bun test` next-turn, httpapi-next-turn, auto-switch-v1-matrix on `21223b747e` - 26 pass, 0 fail.
- `bun test` (packages/tui, full) on `21223b747e` - 1259 pass, 1 skip, 0 fail.
- Five httpapi-session and prompt cases that failed under load pass with `--timeout 60000` on both `21223b747e` and `91b7565815`.
- After merging `60a7a326c1`: tui typecheck clean; prompt, next-turn, set-profile, prompt-delivery and textarea-listener tests 105 pass.
- Manual surface, hania-arch: demo session [`ses_d6f397315ffe26VWOu2KSAs69c`](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d6f397315ffe26VWOu2KSAs69c). A catalog PUT set `anthropic/claude-sonnet-5-5` (a repeat on the old revision got 409); prompt `msg_290c7f916001OWPcqi79eD2J6W` ran on Sonnet (`msg_290c80716001fKPpqiYBD8FKyv`) with one receipt `msg_290c800c4001ieO0XvdUXNvjDb`; prompt `msg_290c8c7cd001pS8VRuE8jrSYor` ran on Opus again (`msg_290c8d1c30018Sa4KXKHuZL5PW`).

## Build and install

- Build command: `.vibeterm/build.sh` in each host's own checkout at `8fd2416534`, through its heavy-run queue.
- Installed artifact: `1.19.5-vt-949-006d837c50` on hania-arch (`~/projects` and `~/projekty`, one inode) and mini (`/Volumes/projects/nowaker/opencode-build`); v2 guard gate passed, retry-header cap present.
- m1pro: `1.19.5-vt-951-006d837c50`, built by the collector's fork updater from `70e40b9fdf`, which contains `8fd2416534`. m2pro: the collector's build of `70e40b9fdf` died when the collector restarted (01:54Z); it was still on vt-911 when this record was written.
- Not installed by this session: mini's `/Volumes/projects/webapps/opencode-build` (nothing runs it); m4max (taken by the coordinator).
- Running services: not restarted, except hania-arch's `vibeterm-api` onto opencode-tools `dd634df44`.

## Commit provenance

- `dc716c2630`, `26ea86eb47`, `b9b4822cbb` and the merges in `next-turn-land` - this session.
- Required trailer: `AI-Session-ID: ses_d704963e6ffeyPsW2cERRgHmTq`

```sh
git log --format='%H %(trailers:key=AI-Session-ID,valueonly)' -- \
  .vibeterm/forklog/sessions/2026-12-19-next-turn-landing.md
```

## Historical evidence carried forward

- None.

## Unknowns and blocked verification

- The demo drove the catalog and the engine; the TUI row's live run is the UI owner's, [`ses_d7330b9d8ffeRL5ZlHL0O4iIuk`](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d7330b9d8ffeRL5ZlHL0O4iIuk), passed on vt-949.
- m2pro's install was still pending when this record was written.
