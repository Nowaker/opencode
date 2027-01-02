# Run a human-approved queued action in its session (approved action)

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `approved-action`
- First local commit: `bf7972f186`
- Current local commit(s): `bf7972f186`, `277a4d522f`, `6fe0454241`, `0015c71709`, `02d2f53615`, `a1440af18d`, `37a2fd960a`, `181a682ffa`, `91b7565815`; merge `d62ac3875f`
- Upstream base when introduced: `006d837c50` (v1.19.5)
- Last checked against upstream: `006d837c50`

## Original request

TBD - Damian asked ses_ddeca7ebdffebtG0ntJtlfcDLv (opencode-tools) to run already-approved queued actions (native fingerprint inbox, original-session sudo) through the originating session's bash pane. Fork side assigned by ses_ef8235798ffejGr4sa22eXmVNv; built by ses_dde7563d0ffe7pjO6soUkm9FzD.

## Goals

- Optional in-process `PluginInput.approvedAction` v1 on a portless v1 owner: capability, prepare, admit (one use per preparation, owner lease), settle and receipt (never execute).
- Owner generation from `OwnerQuiescence` worker UUID plus epoch; only the displayed, locally owned root session is eligible.
- Sanitized, contiguous 1-based live chunks (16 KiB max) projected to the TUI as a row ahead of queued human prompts (`approved-action.activity`, worker-to-TUI only).
- The outcome is stored once as a user-role message with `[vibeterm_metadata] call: vibeterm_queued_action_outcome` and approval-origin metadata, admitted through the normal SessionPrompt runner and `queued_prompts` policies; exact duplicates return the stored message.

## Non-goals

- Executing commands or seeing raw output in the engine: Vibeterm's guarded shell pane runs the action and redacts first.
- v2, attached/listener TUIs, replicas; paused, archived, reverted, protected-history or stale-owner sessions are refused.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `bf7972f186` | 2026-11-28 | Plugin contract | `plugin/src/approved-action.ts` |
| `277a4d522f` | 2026-11-28 | Generation fence, one-use admission, sanitized stream | `owner/approved-action.ts` |
| `6fe0454241` | 2026-11-28 | Canonical receipt message | `session/approved-action-receipt.ts`, `session/prompt.ts` |
| `0015c71709` | 2026-11-28 | Portless worker capability | `owner/approved-action-worker.ts`, `cli/tui/worker.ts` |
| `02d2f53615` | 2026-11-28 | TUI row ahead of queued prompts | `tui/src/routes/session/approved-action.ts` |
| `a1440af18d` | 2026-11-28 | CLI enablement and real PTY test | `cli/cmd/tui.ts` |
| `37a2fd960a` | 2026-11-28 | Receipt refusal through a real history cut | `test/session/approved-action.test.ts` |
| `181a682ffa` | 2026-12-19 | a receipt counts as machine input, so it is answered with the person's prompt waiting beside it, otherwise on the session row | `isMachineInput` in `packages/opencode/src/session/prompt.ts` (`ApprovedActionReceiptPart.ownsPart`); test "holds a receipt through a route-specific park until plain unpause" |
| `91b7565815` | 2026-12-19 | test-only: every wait in the file shares one 20 s `signalTimeout`; they already waited on signals registered before their trigger, only the 2 s bound was too short on a loaded host | `signalTimeout` in `test/session/approved-action-fixture.ts` |

## Verification

- hania-arch, MemoryMax 6G: owner refusal red 0/7 -> green; 98 tests (19 owner/receipt, 56 history/pause/session, 22 renderer/prompt delivery, 1 real PTY with 17 assertions); plugin/engine/TUI typechecks 0; Linux compile smoke. Reviewed by ses_ef8235798ffejGr4sa22eXmVNv.
- Combined real owner plus Vibeterm guard QA: TBD with ses_ddeca7ebdffebtG0ntJtlfcDLv.
- `dd32a6a9b9` (2026-12-23), test only: the case without a session owner in `test/cli/tui/approved-action.test.ts` starts plugins with `debug skill`. Since `e0233b4d8f` `debug config` starts none, so the process ended before the probe loaded.

## Timeline

- 2026-12-19 [`ses_d721526c6ffeaXmV9lPCDxrq2x`](../sessions/2026-12-19-delivered-prompt-profile.md) - receipt joins the waiting prompt's turn instead of a separate one on another profile (`181a682ffa`); vt-890.
- 2026-12-19 [`ses_d721526c6ffeaXmV9lPCDxrq2x`](../sessions/2026-12-19-delivered-prompt-profile.md) - waits bounded for a loaded host (`91b7565815`); 10 runs at load 37-56 passed 10/10 each.
