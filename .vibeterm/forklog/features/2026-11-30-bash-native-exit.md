# Foreground Bash finishes on native shell exit

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `bash-inherited-stdout`
- First local commit: `192fb35c46` (amended through review)
- Current local commit(s): `4d19f1f8bc`; merge `42e4134fc9`
- Upstream base when introduced: `006d837c50` (v1.19.5)
- Last checked against upstream: `006d837c50` (v1.19.5)

## Original request

TBD - no surviving prompt found. Routed by coordinator `ses_ef8235798ffejGr4sa22eXmVNv` to `ses_dd0960be7ffekBImy4Z9WAd86i` after a foreground Bash tool call hung on desktop when a background grandchild kept the shell's stdout open.

## Goals

- A foreground Bash call completes once the shell itself exits, even while a descendant still holds inherited stdout/stderr.
- Output that is cut off (abort, registry cancellation, scope disposal, forced cutoff) is reported as `truncated`; a clean drain is not.
- Cancelling a started foreground Bash call retains its valid post-hook output, including the saved-output path when truncated. Other tools retain their own 250 ms abort fallback.

## Non-goals

- Signalling or reaping processes that escaped the owned process group.
- Changing background job, promotion-cap or user-handoff semantics.

## Rationale and constraints

- The spawner exposed exit only after stdio closed, so any descendant holding a pipe kept the tool call open indefinitely.
- Native exit and native close are separate receipts. Foreground Bash drains for a bounded window after exit; kill escalation still observes close. After `SIGKILL` the spawner waits at most one second, then closes only its own read ends without fabricating a close receipt.
- Timeout promotion and native exit are one ordering: exit vetoes a later reservation, an earlier reservation makes exit wait for the registry result.
- Capture records abandonment on forced cutoff, tap destruction and scope disposal; ShellTool snapshots bytes, preview, cutoff and reader completion together, and treats a registry `cancelled` receipt as settled, not exited.
- Opt-in covers foreground use of the Bash tool, including configured zsh/PowerShell (`shell.ts`).

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `4d19f1f8bc` | 2026-11-30 | Native exit vs close receipts, bounded post-SIGKILL wait, cutoff marker, settled receipt snapshot | `packages/core/src/cross-spawn-spawner.ts` (`wasOutputCut`, exit/close receipts), `packages/opencode/src/tool/shell.ts` |
| `42e4134fc9` | 2026-12-01 | Merge into `dev-nowaker` | - |
| `cc5181fc1f` | 2026-12-11 | Preserve the exact foreground Bash result across cancellation and provider retry | `SessionProcessor` cleanup, `SessionTools` result staging, native spawn in `ShellTool` |

## Verification

- Core spawner/process/job 59/0 and OpenCode shell/background/drain/promotion/snapshot/settlement 60/0 (`npm_config_offline=true`), both typechecks clean. Reported by `ses_dd0960be7ffekBImy4Z9WAd86i`.
- Regressions red before their fix: `forceKillAfter kills the inherited stdout holder before returning with native exit enabled`, `explicit kill closes inherited stdout even while a setsid holder lives`, `preserves late stdout and enforces the cap when Bash exits during timeout promotion`, `reports incomplete output when abort forces a Bash stdout cutoff`, `reports incomplete Bash stdout when the registry cancels before cleanup`, `closes unread stdout and stderr on scope exit after native exit`.
- Five review rounds by `ses_dd0463034ffeHOdo9YiGhnIUtK`; ACCEPT at `4d19f1f8bc` with capped reruns (Core 5/5, OpenCode 6/6, registry-cancel and disposal overlay probes).
- Bash 3.2 compatibility of the handoff fixture checked by inspection only; no macOS run.

## Timeline

| Workday | Session | Event |
|---|---|---|
| 2026-11-30 | `ses_dd0960be7ffekBImy4Z9WAd86i` | Reproduction, fix and four reworks |
| 2026-11-30 | `ses_ef8235798ffejGr4sa22eXmVNv` | Review routing, merge `42e4134fc9` |
| 2026-12-11 | [Bash cancellation follow-up](../sessions/2026-12-11-pause-child-fence.md#follow-up-retain-foreground-bash-output-on-cancellation) | Reproduced the TERM-to-KILL race and verified saved output, independent abort settlement and retry ownership |

## Current maintenance notes

- On an upstream bump, re-check the spawner's exit/close split and ShellTool's settlement snapshot; both are fork-only.
