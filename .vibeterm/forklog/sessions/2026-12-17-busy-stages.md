# Show what keeps a session busy: slice 1, the live stage

## Identity

- Workday: 2026-12-17
- Session: `ses_d796085acffep5eLopLOaiGt75`, spawned by `ses_d797831efffeXjbIxgnRvQ39Nn` (mini)
- Agent/platform: Sisyphus on `anthropic/claude-opus-5-5` / darwin (mini)
- Repository: `~/projects/webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `turn-stages`
- Upstream base: `006d837c50` (`v1.19.5`)
- Source result commit(s): `806dec6687`
- Forklog commit: this file's introducing commit

## User requests

Quoted verbatim in the [feature record](../features/2026-12-17-busy-stages.md#original-request). The coordinator's scope extension asked for a plan of the full shape (span taxonomy, transport, retention, UI), then slices: live current stage first (TUI, API, stuck detector), then recent-steps history, then long-term aggregates and a dashboard, with the plan reported before slices 2 and 3.

## Goals

- Slice 1: the stage a session is in, live, in the TUI, over HTTP and in a file the stuck detector reads.

## Constraints and non-goals

- No writes to `opencode.db` per span; hot paths stay O(1).
- Sessions `ses_db3847fb5ffejnoEK26vSvBe4c` and `ses_ef8235798ffejGr4sa22eXmVNv` were not touched.
- No install or tab restart on m4max.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `opencode` | `dev-nowaker` | `d7c6684563` | `806dec6687` + this record | rebase onto origin, fast-forward, pushed to `origin` and `nowaker-github` |
| `opencode-tools` | `master` | `521d8992d` | `64cef96` | `busy-stage-evidence` landed |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Show and record what keeps a session busy](../features/2026-12-17-busy-stages.md) | new | tests and the isolated TUI run below |

## Other delivered work

- opencode-tools `64cef96`: `_lib/vibeterm-status/busy-stage.ts` reads `<state>/opencode/busy/*.json`; `computeHybridStatusEvidence` returns `busyStage`; stuck rows carry it; the title bar's `[info]` shows an "Engine stage" section. `bun test _lib/vibeterm-status/` and the attention report: 279 pass; `_lib/vibeterm-unstucker/`: 253 pass; `bun run typecheck`: 0 errors across 4 projects.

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

## Build and install

- Build command: `./.vibeterm/build.sh` in the mini's Vibeterm-managed checkout `/Volumes/projects/nowaker/opencode`, fast-forwarded to `806dec6687`. The v2 migration guard gate passed against the built v1, `opencode-ai@1.19.6` and `@opencode/cli@2.6.3`.
- Installed artifact: `1.19.5-vt-843-006d837c50` at `/Volumes/projects/nowaker/opencode-build/bin/opencode`; the previous binary was archived as `opencode.prev-1797559869`. `.vibeterm/smoke.sh` on it: `SMOKE OK`. The binary contains `OPENCODE_BUSY_STATE_DIR` and the retry-cap marker `OPENCODE_RETRY_MAX_HEADER_DELAY_MS`. An isolated `serve` on a free loopback port answered `GET /global/busy`.
- Running services: no tab, serve unit or Meridian was restarted. Running TUIs keep their old executable until restarted; rollout to m4max is the coordinator's decision.

## Commit provenance

- `806dec6687` - slice 1 source.
- Required trailer: `AI-Session-ID: ses_d796085acffep5eLopLOaiGt75`

```sh
git log --format='%H %(trailers:key=AI-Session-ID,valueonly)' -- \
  .vibeterm/forklog/sessions/2026-12-17-busy-stages.md
```

## Unknowns and blocked verification

- Slices 2 (finished-span log and a reader for the last turns, minutes or messages) and 3 (collector aggregates and a dashboard page) wait for the coordinator's answer on the plan.
- Portal does not show the stage yet; the wire shape was handed to a Portal session.
- In fork worktrees on the mini, `tree-sitter-powershell` does not install, so the bash-dependent tests fail on unchanged code too.
