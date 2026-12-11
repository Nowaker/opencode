# Refuse v1 turns away from the session's execution home

## Identity

- Workday: 2026-12-10 (America/Chicago).
- Session: [`ses_d9d37d7e5ffeYw0M6HO3TeS2SY`](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d9d37d7e5ffeYw0M6HO3TeS2SY), working for [the sub-coordinator](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d9d5eb938ffeZRPCq6IVCRJik2).
- Integration: `dev-nowaker`; development branch `execution-home-guard`, based on `9c0f8a4230` (upstream v1 base `006d837c50`, release `1.19.5`), merged over `1bb2412d6a` as `68e522f1e5` without rewriting either line.
- Source: `f14672180c` (engine, HTTP and generated SDK), `ee4073c017` (TUI and plugin hook), `037f804617` (generated OpenAPI snapshot, including previously stale schemas). Forklog: this record's introducing commit.

## Contract

> The refusal error must be typed and structured: a stable code, the home machine (machine id plus display name), and the session id, carried both to the TUI and on the HTTP refusal.

The v1 engine refuses a new execution when a valid, bound home identifies a different machine. It checks duplicate authority fields from raw SQLite JSON before using parsed metadata. Valid `transferHome` wins over `transferReplica`, then bound `lastExecution`; pending-transfer rules remain intact. Legacy, malformed and wrong-session execution records do not establish home. Without local machine identity, ordinary execution stamps cannot prove a mismatch; explicit transfer records still fence off execution. This prevents divergent history, not deliberate session copies.

The check covers direct and async prompts, exact-ID retries, command and shell, neutral runner and step boundaries, send-now, unpause and orphan recovery, and approved-action receipts and claims. Checks that accompany message, part and pause/revert admission run under the existing write transaction. External provider, plugin and shell work do not hold that lock. A change of authority noticed after a durable admission does not turn into a definitive no-write refusal.

Before admission, HTTP `409` carries `{ code: "execution-home-elsewhere", sessionId, machineId, machine, hostname, message }`, with nullable `machine` and `hostname`, or `{ code: "ambiguous-session-authority", sessionId, message }` without a routing target. If home changes after admission, synchronous calls return a non-definitive `500`; a durably acknowledged `prompt_async` reports the later failure through a session event.

V1 TUI keyboard origin distinguishes presentation, not permission. A definitive refusal restores the editable draft and tells the person how to move the session. `api.prompt.onExecutionHomeRefusal(listener)` publishes after restoration with `refusal`, `messageID`, `kind`, original outbound `parts`, editable `draft`, a composer CAS `snapshot`, and `restored`. Newer composer input survives, and the engine hook never sends or moves the session. Vibeterm's two actions are a separate plugin delivery.

## Verification

- Before the fix: six storage assertion failures, eleven engine-entry refusals missing, and a transfer during `chat.message` preparation cleared the armed revert before refusing input; the old in-process HTTP path returned 204 on a foreign `lastExecution` or duplicate authority and generic 400 for a foreign transfer.
- Candidate `037f804617`: final systemd/`heavy-run.ts` gate `opencode-home-final.service`, MemoryMax 4 GB, exit 0. `packages/tui` typecheck and 45 tests passed; 63 engine storage, write-batch and OpenAPI tests passed; five in-process HTTP tests passed, including post-commit authority change and the one transient expected-pause timeout from the preceding larger run. Package typechecks passed in `opencode`, `tui`, `sdk/js`, `plugin` and `client`; legacy SDK, public OpenAPI snapshot and v2 client generator ran, with no changes to the separate v2 client output.
- Controlled base `9c0f8a4230` and candidate before merge: exact deferred-unpause case 1/1 on both; full isolated approved-action suite 10/10 on both, including unstamped and explicit-transfer cases. The earlier broader run's approved-action failures polled process-global quiescence after receipt admission or turn progress; the shared runner state was not a foreign-home refusal. The protected-history control also passed in both isolated suites. The original runner timeout was not independently reproduced.
- Subprocess `test/server/prompt-admission.test.ts` remains a follow-up: both untouched base and candidate timed out after 60 seconds on the same two unmodified cases (throwing `chat.message` hook and no-reply acknowledgement). The source-child fixture can fail at its initial `POST /session`, before the home guard is exercised. Five other source-child cases timed out in the larger candidate run and were not individually paired. No tests or deadlines were skipped, weakened or deleted to hide these results.

## Feature links

- [Machine provenance and session execution](../features/2026-10-10-machine-provenance.md).
- [TUI prompt admission and retained drafts](../features/2026-10-07-tui-prompt-admission.md).

## Remaining scope

OMO's Ralph idle continuation, parent result notice, task recovery and automatic retry enter through SDK prompt admission and required no OMO changes. Native `v2-nowaker` at `168e0306340` had no matching machine authority reader; its native prompt admission is in `packages/core/src/session/session.ts:203–251` and `packages/core/src/session/inbox.ts:197–265`, and startup recovery is in `packages/core/src/session/execution/restart.ts`. No v2 protection is claimed. Rollout is gated by the tracked `.vibeterm/build.sh` on hania-arch, m2pro and m1pro only; desktop and m4max remain coordinator-owned. No live session was used for a transfer or fence test.
