# Paused background subagents survive engine replacement

## Identity

- Workday: 2026-12-01; re-verified 2026-12-21.
- Session: [`ses_dcb4ae0ddffet0OIm4ftX24w5u`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_dcb4ae0ddffet0OIm4ftX24w5u), assigned by [`ses_dcb840104fferLu78zC4QWuMXx`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_dcb840104fferLu78zC4QWuMXx).
- Repository: `webapps/opencode`; integration branch `dev-nowaker`; development branch `parked-subagent-resume`.
- Original upstream base: `006d837c50` (`v1.19.5`). Source landed from `45e723e1f1` as [`2ef919ec85`](https://github.com/Nowaker/opencode/commit/2ef919ec8518f579427aa4acc48e3d7dafe6181d) on both mirrors. Vibeterm worktree landed on `master` as [`ea9743bd0`](https://gitlab.com/Nowaker/opencode-tools/-/commit/ea9743bd0) and was pulled on m4max.
- Forklog commit: this file's introducing commit.

## Request

> Goal: a session paused while its background subagents are mid-turn must stop blocking engine replacement (tmux restart, vibeterm_restart_tab in pause mode), WITHOUT losing those subagents.

The original m4max restart request `trr_424ce7d3` was held by `window @37820 has a busy composer/engine`. Two OMO `task` children were stopped at step boundaries, waiting for their parent to unpause, but the old engine still reported eight active admissions. The work was already durable; the waiters and task notification were not.

## Features touched

| Feature | Outcome | Stable seams |
|---|---|---|
| [Session pause](../features/2026-11-14-session-pause.md) | Unpause in a replacement engine continues released children no longer held by a live waiter. | `SessionPrompt.release`, `waitForUnpause`, `resumeOrphan`; `SessionPause.Info.waiter`; child `session.metadata.backgroundTask` and parent `backgroundTaskResult` part marker. |
| [Cooperative owner retirement](../features/2026-10-11-owner-retirement.md) | Ordinary owner quiescence distinguishes active admissions from work only waiting for an unpause. | `OwnerQuiescence.Subject`, `park`, `status` and `acquire`; optional `parked` in the Vibeterm consumer's schema. |

The native task tool writes the launch record on background launch or promotion. Recovery can also derive it from the parent's persisted OMO task part. The replacement reports a finished child to its parent with the same task-result format and a child-message marker to recognize an already delivered result. Detached title, summary and background shell work still counts as active. Vibeterm's restart inventory already gates on `active`; transfer continues to refuse parked work. The OMO task-resume plugin uses the stored launch when `background_output` no longer recognizes a `bg_...` ID.

## Verification

- 2026-12-21, m4max, `dev-nowaker` at `da7c94d3699ae2be2786ea7fc13cffeadd84ca76`: `bun run test test/server/parked-subagent-replacement.test.ts` from `packages/opencode` passed (1 test, 15 assertions, 64.72 s). The supervised test ran two real loopback `serve` processes over one scratch database, with isolated HOME, XDG, tool and plugin stores and a local fake provider. The first engine reported `active=0, parked=5`; the plugin seal acquired and committed, then the process exited. The second engine unpaused the parent, resumed the child once and delivered one completion part; the parent answered once, both sessions settled, and a second unpause returned `changed: false`.
- Original desktop run: five focused pause/record tests passed. The broader run had 146 passes and one `owner-quiescence.test.ts` timeout at its 60-second limit, also reproduced on unchanged `dev-nowaker`; the test passed on the candidate with a temporary 600-second limit. The timeout change was not committed. The isolated engine scenario passed on the candidate before its final repeat-unpause assertion was tightened.
- `bun typecheck` in `packages/opencode` passed. Both SDK generators ran. The opencode-tools typecheck passed across four projects; owner-quiescence tests (21) and OMO task-resume plugin/load tests (5) passed in their focused runs.

## Build and installation

- The original tracked `.vibeterm/build.sh` build and mandatory v1 migration guard passed on desktop and m4max. Both installed `1.19.5-vt-745-006d837c50`; both installed binaries had the retry-header cap marker. Desktop is now retired.
- On 2026-12-21, m4max's installed `opencode --version` reported `1.19.6-vt-1014-f5019b302d`. The re-verification uses source rather than treating the version stamp as the exact tested source revision. No build or install was repeated in this pass.

## Live scope

- At the December 1 closeout check, the original parent and both children no longer had a pause, both children had finished, and `@37820` no longer held an OpenCode engine. This is not proof of how the original restart cleared, or that an old engine can seal while its children still report as active. The safe old-engine path is to let its parked children finish before normal retirement, not to force-replace it on the strength of a new binary's behavior.
- No live Vibeterm tmux restart, tab replacement, process termination or unpause was performed on the original case. Existing TUIs only pick up a new binary on their own restart. The isolated source proof exercises native background `task`; it does not replay the live OMO/tmux incident.
