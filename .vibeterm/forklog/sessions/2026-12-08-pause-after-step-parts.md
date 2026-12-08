# A pause reported before its step's snapshot parts were written

## Identity

- Workday: 2026-12-08
- Session: [`ses_dabb83922ffe7YZsKOQIzcMY2Q`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_dabb83922ffe7YZsKOQIzcMY2Q) (on m1pro), for coordinator [`ses_db3847fb5ffejnoEK26vSvBe4c`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_db3847fb5ffejnoEK26vSvBe4c)
- Agent/platform: opencode (anthropic/claude-opus-5-5) / darwin (m1pro develops and tests; m4max merges, pushes and installs)
- Repository: `~/projects/nowaker/opencode` (m1pro), `~/projects/webapps/opencode` (m4max)
- Integration branch: `dev-nowaker`
- Development branch(es): `pause-settle-parts`
- Upstream base: `006d837c50` (v1.19.5)
- Source result commit(s): `cae7051a7d` (fix), merged as `874a67d965`
- Forklog commit: this file's introducing commit

## User requests

From coordinator `ses_db3847fb5ffejnoEK26vSvBe4c` (session transfer and takeover effort), on a bug found by `ses_dac2c6a7effe0YeDK06n4j6zMt`:

> stopForPause calls markPaused(sessionID, pause, Date.now()) without first awaiting processor.settle(sessionID). [...] the ended-turn path also calls markPaused before processor.settle. [...] Effect: anything waiting for `paused` (session transfer, vibeterm_move_session, waitForPausedStop) sees the session paused ~1 s before its closing parts are written. A busy-session transfer failed verify on exactly this (job_253ac30e3001dQd6XK7AfcqbPH).

## Goals

- A session reports `paused` only after the step's background snapshot work has written its closing parts: the step-finish snapshot hash and the patch part.
- A hung snapshot cannot hold a pause forever.

## Constraints and non-goals

- opencode-tools `049e83193` already makes transfers carry late parts; this is defense in depth.
- No TUI or tmux server restarts; running TUIs keep their binary until restarted.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| opencode fork | `dev-nowaker` | `1489de2f07` | `874a67d965` | `--no-ff` merge of `pause-settle-parts` on m4max; pushed to GitLab `origin` and GitHub `Nowaker/opencode` from m4max (m1pro has no push credentials for either) |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Pause a session after its current step and unpause it later](../features/2026-11-14-session-pause.md) | changed | `test/session/pause.test.ts` "a pause is reported at the step boundary / turn end only after the step's snapshot parts are written" |

## Change

- `stopForPause` (step boundary) awaits `settleForPause` before `markPaused`.
- The turn-end path settles first and only then reads the pause, so a pause taken while the snapshots ran is marked too (before, it stayed `pending` with no loop left to mark it).
- `SessionPrompt.pause` on a session with no run settles that session's snapshot work before writing `paused` directly, covering an aborted or failed run whose snapshots outlive its `runs` entry.
- `settleForPause` bounds `processor.settle` by `SessionTools.SNAPSHOT_WAIT_LIMIT` (2 minutes, the tool preflight's snapshot wait, now exported). Past it the pause is reported with a warning (`pause reported before its step's snapshots settled`) and the late parts may land after it. `processor.settle` itself had no timeout.

## Verification

- Red first: with only the test added, both new cases fail on `1489de2f07` with `Expected: "waits for the snapshot"`, `Received: "paused without it"` (0 pass, 2 fail). The test holds every `Snapshot.track` behind a gate after the step's starting snapshot, writes a file so the step has a patch, pauses while the response streams, and checks which comes first once the closing snapshot is held: the loop waiting for snapshots with the pause still `pending`, or `paused`.
- Green: the same cases pass with the fix and also assert the step-finish `snapshot` hash and a patch part naming the changed file once the turn ends paused.
- `bun typecheck` (packages/opencode) - exit 0.
- `bun run test test/session` (packages/opencode, m1pro worktree): 918 pass, 7 skip, 9 fail; every `pause.test.ts` case passes. The 9 are not this change: on unchanged `1489de2f07` the same three files (`instruction`, `prompt`, `snapshot-preflight`) fail 5 of them (both `Instruction.system` cases, "cancel finalizes interrupted bash tool output", both "third consecutive gated preflight" cases); "records a Bash spawn failure" and "a plugin tool that never finishes" pass on a rerun; "a healthy replacement for a failed initial capture" and "running task tool preserves metadata" time out the same way with only `prompt.ts` and `tools.ts` reset to `1489de2f07` (0 pass, 2 fail). m1pro ran these under heavy swap (heavy-run went ahead short of memory), so the timeouts may be load; they are pre-existing either way.
- A first run in the worktree had 28 failures from an incomplete `bun install` (`tree-sitter-powershell` missing); a second `bun install --frozen-lockfile` fixed the install, not the source.

## Build and install

- Build command: `bun ~/projects/nowaker/opencode-tools/heavy-run.ts .vibeterm/build.sh` on each host.
- m4max: `1.19.5-vt-755-006d837c50` from `874a67d965`, `~/projects/webapps/opencode-build/bin/opencode`, previous binary archived as `opencode.prev-1796723473`; v1 database guard gate passed; `.vibeterm/smoke.sh` printed `SMOKE OK`. The first attempt failed in the web UI build (`Can't resolve 'tailwindcss/theme.css'`): the checkout had been 8 commits behind and `build.sh` installs no dependencies, so `bun install --frozen-lockfile` ran first.
- m2pro (`~/projects/forks/opencode`) and hania-arch (`~/projects/webapps/opencode`): both build from their own fork checkout, so each was fast-forwarded to `874a67d965`, ran `bun install --frozen-lockfile` and then `build.sh`; both installed `1.19.5-vt-755-006d837c50` and `.vibeterm/smoke.sh` printed `SMOKE OK`.
- m1pro (`~/projects/nowaker/opencode`): fast-forwarded to `874a67d965`, `bun install --frozen-lockfile`, then `build.sh`; installed `1.19.5-vt-755-006d837c50` at `~/projects/nowaker/opencode-build/bin/opencode`; `.vibeterm/smoke.sh` printed `SMOKE OK`.
- desktop: down since 2026-12-07; install waits for its return.
- Running TUIs and serve units: none restarted; each picks the build up at its own restart.

## Live check

On m4max with the installed vt-755, a throwaway session (`ses_daaeee7ceffewY5tv4LMHSupAn`, scratch git repository `/tmp/pause-live-check`) ran a loop of `sleep 3; echo ... >> log.txt` bash calls, one per step. `vibeterm_pause_turn` with `wait` returned "Stopped at the step boundary". Read from `opencode.db` by `part.session_id` right after:

| Row | time (ms) |
|---|---|
| pause `at` | 1796723574623 |
| last step's tool part completed | 1796723576164 |
| step-finish written | 1796723576166 |
| step-finish updated with snapshot `5386c36e4d` | 1796723576460 |
| patch part (`log.txt`) created / updated | 1796723576489 / 1796723576490 |
| pause `stoppedAt` (state `paused`) | 1796723576491 |

The pause was marked 31 ms after the step-finish snapshot and 1 ms after the patch; before the fix `markPaused` ran ahead of both. The session was then archived and the scratch repository removed.

## Commit provenance

- `cae7051a7d` - fix(opencode): report a pause only after the step's snapshot parts are written
- `874a67d965` - Merge pause-settle-parts
- Required trailer: `AI-Session-ID: ses_dabb83922ffe7YZsKOQIzcMY2Q`

## Unknowns and blocked verification

- Upstream `v1` has no session pause, so there is no upstream PR of its own; [pr-queue 09](../pr-queue/09-session-pause.md) now includes this fix.
- desktop is down: its install waits for its return.
