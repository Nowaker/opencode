# Show what keeps a session busy: the live stage, its history, blocking attribution and long-term aggregates

## Identity

- Workday: 2026-12-17
- Session: `ses_d796085acffep5eLopLOaiGt75`, spawned by `ses_d797831efffeXjbIxgnRvQ39Nn` (mini)
- Agent/platform: Sisyphus on `anthropic/claude-opus-5-5` / darwin (mini)
- Repository: `~/projects/webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `turn-stages`
- Upstream base: `006d837c50` (`v1.19.5`)
- Source result commit(s): `806dec6687`, `36e200a8e3`, `b3eddebf90`, `1f483f87e2`, `94ca5be96d`, `6ff29dcc2d`
- Forklog commit(s): `9fffff6f2e` (slice 1) and this update

## User requests

Quoted verbatim in the [feature record](../features/2026-12-17-busy-stages.md#original-request). The coordinator's scope extension asked for a plan of the full shape (span taxonomy, transport, retention, UI), then slices: live current stage first (TUI, API, stuck detector), then recent-steps history, then long-term aggregates and a dashboard, with the plan reported before slices 2 and 3.

## Goals

- Slice 1: the stage a session is in, live, in the TUI, over HTTP and in a file the stuck detector reads.
- Slice 2: a log of finished work per process and a reader for a session's last turns, minutes or messages.
- Slice 2b: name the sub-stages of prompt building and request prep, and which plugin made each HTTP call.
- Blocking attribution, asked by the coordinator on 2026-12-18 02:54Z: "Time each synchronous SQLite statement … record it as a `sqlite.query` span … Have the loop-lag sampler record each blocked interval over a threshold as `loop.blocked` … Show the culprit in `vibeterm-busy now` and the TUI stage line".
- Slice 3: long-term aggregates in the collector and a dashboard page.

## Constraints and non-goals

- No writes to `opencode.db` per span; hot paths stay O(1).
- Sessions `ses_db3847fb5ffejnoEK26vSvBe4c` and `ses_ef8235798ffejGr4sa22eXmVNv` were not touched.
- No install or tab restart on m4max.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `opencode` | `dev-nowaker` | `d7c6684563` | `806dec6687` + `9fffff6f2e` | slice 1; pushed to `origin` and `nowaker-github` |
| `opencode` | `dev-nowaker` | `9fffff6f2e` | `36e200a8e3`, `b3eddebf90`, `1f483f87e2` | slices 2, 2b, blocking; each landed from `turn-stages`, pushed to both remotes, `ls-remote` tips equal |
| `opencode-tools` | `master` | `521d8992d` | `64cef96`, `b2a5aee`, `8924e04`, `aac1da7`, `ce34cf7`, `6082699`, `2c6dc93`, `bcb6739`, `4932a11` | one worktree per change, landed with `vibeterm_worktree_land` |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Show and record what keeps a session busy](../features/2026-12-17-busy-stages.md) | new, then extended | tests, the isolated TUI run and the live readings below |
| [Plugin and config package installs skip npm's audit](../features/2026-12-17-npm-install-no-audit.md) | new (`94ca5be96d`) | red test fixed; timings below |
| [Session maintenance](../features/session-maintenance.md) | changed (`6ff29dcc2d`) | red test fixed; timings below |

## Other delivered work

- opencode-tools `64cef96`: `_lib/vibeterm-status/busy-stage.ts` reads `<state>/opencode/busy/*.json`; `computeHybridStatusEvidence` returns `busyStage`; stuck rows carry it; the title bar's `[info]` shows an "Engine stage" section. `bun test _lib/vibeterm-status/` and the attention report: 279 pass; `_lib/vibeterm-unstucker/`: 253 pass; `bun run typecheck`: 0 errors across 4 projects.

- opencode-tools `ce34cf7`: `vibeterm-busy now` prints `blocked Xs by … (ended Ns ago)` per process; `[info]` "blocked by" row; vibeterm-api carries `stage.blocked`. 950 tests pass; typecheck 0 errors. Mini vibeterm-api restarted (pid 77503 → 58745).
- opencode-tools `6082699`: collector step `busy logs` reads every log by inode cursor, at most 4 MB a tick, and keeps ten-minute and hourly buckets with a powers-of-two duration histogram, plus whole rows only for spans of 100 ms or more or failed ones. On the mini's 2.6 h of logs, 166,488 spans became 8,041 rows and 2,532 buckets (1.7 MB) at about 40 ms per tick. The live collector (pid 91709, later 50707) had counted 183,304 spans within minutes.
- opencode-tools `2c6dc93`, `bcb6739`, `4932a11`: dashboard stage 20 "Busy" (`GET /api/busy`, page `#/busy`); client built; dashboard restarted 67925 → 84569 through `vibeterm-services ensure`. The page itself was built by background task `ses_d784e4a37ffeUSY8L2jPqv6yGW` and checked in a separate signed-in instance against a copy of the collector store.
- opencode-tools `e192666`: fixed the red `prompt-window-boundary.test.ts`, broken by `7d2f8f885`; FYI sent to `ses_ece665e85ffelkAECvyddQtMdF`.
- opencode-tools `e0038c9`: fixed the red dashboard `system-views.test.tsx` Status sort, broken by `010d6150b`; FYI sent to `ses_dad21cf42ffel1NLYpKC8z9aTP`.

## Verification

- `packages/opencode`: `bun run test test/busy/busy.test.ts` 6 pass; `bun run test test/session/prompt.test.ts -t "busy stage"` 3 pass, three runs in a row. They prove the published stage of a normal turn (`session.turn > session.step > llm.request > llm.wait`, also as a published `session.status` event), a tool turn waiting for permission (`... > llm.request > tool.run > permission.wait`) and a compaction (`... > session.step > compaction.run > llm.request > llm.wait`).
- Regression comparison against `d7c6684563` with this change stashed. `prompt.test.ts`: base 111 pass / 13 fail, candidate 114 pass / 13 fail; one differing failure on each side; the candidate's passes 3/3 alone. `pause.test.ts` and `async-snapshot.test.ts`: the same tree-sitter-powershell bash failures on both sides. Focused suites (`live-events-processor`, `compaction`, `message-v2`, `messages-pagination`, `retry`, `run-state`, `plugin/trigger`, `httpapi-global`, `httpapi-compression`, `httpapi-public-openapi`, `test/snapshot`): 367 pass, 0 fail.
- Two defects were found by those runs and fixed before landing: process-level work reported to the status listener as session `""` (`SessionID.make` threw from the timer), and a `retry` status republished on a stage change (the pause suite counts retry events).
- `bun typecheck` in `packages/opencode` and `packages/tui`: clean. `packages/tui`: `test/prompt/stage.test.ts` 4 pass, `test/component/prompt-footer.test.tsx` 7 pass.
- Manual surface: an isolated TUI run from source (scratch XDG dirs, throwaway tmux socket `tsqa`), with a plugin holding `experimental.chat.messages.transform` for 6 s and a fake OpenAI-compatible model holding its first byte for 8 s. The spinner line, captured each second:
  - `⠼ …k experimental.chat.messages.transform · slow-plugin.ts 1s  esc interrupt`
  - `⠇ …ep 1 › request fake/slow-model › waiting for first byte 5s  esc interrupt`
  - `⠸ step 1 › request fake/slow-model › writing 1s  esc interrupt`
  The state file `busy/<pid>-1.json` listed the open spans. Vibeterm's reader against it printed `in plugin.hook experimental.chat.messages.transform · slow-plugin.ts for 3s (session.turn > session.step 1 · fake/slow-model)`, then `in llm.wait for 3s (...)`.

- Blocking attribution: `packages/opencode` `test/busy` 9 pass twice (a 3 s recursive SQLite count under `history.page` is recorded as `sqlite.query with n · 1 rows` under it, and the late state writer blames the block on it and puts it on a waiting session's `stage.blocked`); `packages/core` `database-write-hold.test.ts` 7 pass; focused session suites 169 pass, one `compaction.test.ts` timeout at load 16-20 that passes 2/2 alone. Typecheck clean in core, opencode, tui and schema.
- First live reading on the mini (vt-847, 2026-12-17 23:13): blocks of 1-10 s blamed on `http.request GET /session/:ses`, `GET /experimental/console` and `GET /config`; no statement crossed 100 ms. In the last hour before 00:14 the store holds 54 blocks totalling 5m 36s; the longest was blamed on `prompt.tools`.

- Red tests assigned by the coordinator (2026-12-18, still this workday): `94ca5be96d` turns npm's audit off for Arborist installs (plugin client's first call 75.9 s → 7.7 s at load 23; `server-url.test.ts` 2/2 at its 30 s limit) and moves core's test TMPDIR out of the repository (5 `npm-config` tests green). `6ff29dcc2d` serializes in-process maintenance install with migration (concurrent init of one path 5.4 s → 63 ms; bisect: red since `1eccd8068e`). Core suite 1277 pass, 0 fail; 7 opencode database-contention files 80 pass; typecheck clean in core and opencode.

## Build and install

- Build command: `./.vibeterm/build.sh` in the mini's Vibeterm-managed checkout `/Volumes/projects/nowaker/opencode`, fast-forwarded to `806dec6687`. The v2 migration guard gate passed against the built v1, `opencode-ai@1.19.6` and `@opencode/cli@2.6.3`.
- Installed artifact: `1.19.5-vt-843-006d837c50` at `/Volumes/projects/nowaker/opencode-build/bin/opencode`; the previous binary was archived as `opencode.prev-1797559869`. `.vibeterm/smoke.sh` on it: `SMOKE OK`. The binary contains `OPENCODE_BUSY_STATE_DIR` and the retry-cap marker `OPENCODE_RETRY_MAX_HEADER_DELAY_MS`. An isolated `serve` on a free loopback port answered `GET /global/busy`.
- Later installs from the same checkout: vt-845 (`36e200a8e3`), vt-846 (`b3eddebf90`), vt-847 (`1f483f87e2`); the guard gate passed and `smoke.sh` printed `SMOKE OK` each time. The coordinator installed vt-846 and then vt-849 (which contains `1f483f87e2`) on m4max. vt-854 (`94ca5be96d`) and vt-855 (`6ff29dcc2d`) on the mini, guard gate passed and `SMOKE OK` each.
- Running services: no tab, serve unit or Meridian was restarted. Running TUIs keep their old executable until restarted; rollout to m4max is the coordinator's decision.

## Commit provenance

- `806dec6687` - slice 1 source.
- `36e200a8e3`, `b3eddebf90`, `1f483f87e2` - slices 2, 2b and blocking attribution.
- `94ca5be96d`, `6ff29dcc2d` - red-test fixes: npm audit off, in-process database init serialized.
- Required trailer: `AI-Session-ID: ses_d796085acffep5eLopLOaiGt75`

```sh
git log --format='%H %(trailers:key=AI-Session-ID,valueonly)' -- \
  .vibeterm/forklog/sessions/2026-12-17-busy-stages.md
```

## Unknowns and blocked verification

- Portal's stage display is with [`ses_d790f58dcffe51EpvwTLLbXP68`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d790f58dcffe51EpvwTLLbXP68).
- A block still in progress cannot be named; until it ends, readers show the process as not updating.
- In fork worktrees on the mini, `tree-sitter-powershell` does not install, so the bash-dependent tests fail on unchanged code too.
