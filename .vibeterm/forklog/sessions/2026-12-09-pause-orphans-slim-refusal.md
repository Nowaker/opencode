# Paused copies on m4max: orphaned inherited pauses, slim refusal

## Identity

- Workday: 2026-12-09
- Session: [`ses_da68dd812ffehONKsx2weCsnSp`](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_da68dd812ffehONKsx2weCsnSp), spawned by coordinator [`ses_db3847fb5ffejnoEK26vSvBe4c`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_db3847fb5ffejnoEK26vSvBe4c)
- Agent/platform: `Sisyphus` / `linux` (hania-arch)
- Repository: `~/projects/webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `fix/pause-orphans-slim-refusal`
- Upstream base: `006d837c50` (upstream `v1`, `v1.19.5`)
- Source result commit(s): `f4ee781369`, `e1590604d9`
- Forklog commit: this file's introducing commit

## User requests

> m4max has 220 sessions whose `session.metadata.pause.state` is still `paused`. [...] Answer with evidence: 1. Which code writes these pauses [...] and which code should resume them when the account is routable again? 2. Group the 220 by pause reason and incident. [...] 3. Fix any resume bug at its cause, with tests beside the existing ones. 4. Slim the pause record to what resume and the UI read [...]; readers must tolerate old fat records.

## Goals

- Explain every paused row on m4max and fix any resume defect at its cause.
- Shrink the refusal park's stored record without breaking readers of older ones.

## Constraints and non-goals

- No session was unpaused, woken or prompted; that decision goes to Damian through the coordinator.
- Read-only, indexed queries on m4max's 76 GB `opencode.db`.
- The 303 held fork-storm forwards on `ses_dcaa4c5c6ffe1TIzwyaULwALU3` belong to [`ses_dad282262ffeY3U1aUlnaL3O9I`](https://portal.vibeterm.m1pro.ts.nowaker.net/session/ses_dad282262ffeY3U1aUlnaL3O9I), whose opencode-tools `dd96222` (2026-12-08) makes the home of a paused session refuse an auto-forward instead of holding it.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `opencode` | `dev-nowaker` | `a900808f04` | this forklog commit | fast-forward of `fix/pause-orphans-slim-refusal` |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Pause a session after its current step](../features/2026-11-14-session-pause.md) | changed: `f4ee781369` | new test in `pause.test.ts` |
| [Park no-routable-account refusals](../features/2026-11-16-park-no-routable-account.md) | changed: `e1590604d9` | `pause-refusal.test.ts` |

## Findings

- Of the 220 rows, 71 are `no_routable_account` parks (21 own, 50 inherited) and 149 are deliberate holds (`vibeterm_pause_turn`, Portal, a Meridian restart, QA). 133 carry `pause.root`.
- Every own park names another machine in `lastExecution` (desktop 14, m1pro 6, hania-arch 1). `meridian-exhausted` resumes only parks homed on its own machine, and m4max's session sync is `push-linked` with no peer, so its copies were never refreshed. At their homes all 6 m1pro parks and the hania-arch park read `pause = null`; desktop was offline (5 days) and could not be checked. hania-arch's session sync has been off since 2026-12-07.
- 14 subagents held a pause inherited from two roots that were no longer paused (for example 11 children of `ses_e0fd2eef1ffeJJw6w3qkmqtTEb`, paused since 2026-11-18). `release()` returned before looking at descendants when the root held no pause, so nothing could clear them: fixed by `f4ee781369`. 53 more inherit from roots archived while paused.
- `pause.error` totalled 94 KB (about 4.8 KB per park; `api_error.data.responseBody` alone about 2 KB); `pause.held` totalled 1.48 MB, 1.47 MB of it the 303 forwards above.

## Verification

- `bun test test/session/pause-refusal.test.ts test/session/pause.test.ts` (packages/opencode) - 66 pass, 2 fail. The two failures (`transfer home blocks new queued input before admission`, `... during prompt preparation`) also fail on `a900808f04` in the main checkout under the same load.
- A first run reported 12 more failures, all of which also failed with the change stashed: the worktree's `bun install` had failed on `tree-sitter-powershell`; a re-run of the install fixed them.
- `bun run typecheck` in `packages/opencode` and `packages/schema` - exit 0.

## Build and install

- Build command: not run.
- Installed artifact: not installed; desktop and m4max pick it up at their next fork build.
- Running services: not applicable.

## Commit provenance

- `f4ee781369` - root unpause releases orphaned inherited pauses.
- `e1590604d9` - refusal park keeps a summary of the provider error.
- Required trailer: `AI-Session-ID: ses_da68dd812ffehONKsx2weCsnSp`

```sh
git log --format='%H %(trailers:key=AI-Session-ID,valueonly)' -- \
  .vibeterm/forklog/sessions/2026-12-09-pause-orphans-slim-refusal.md
```

## Unknowns and blocked verification

- Desktop's own copies of its 14 parks and 62 inherited holds: desktop offline.
- How the two roots lost their pause without their children: neither has a pause or unpause notice on m4max, so the clear arrived by copy; the moment cannot be reconstructed without desktop.
