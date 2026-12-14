# Send the unchanged draft after an execution-home refusal

## Identity

- Workday: 2026-12-14 (America/Chicago).
- Session: [`ses_d8cb9d79dffehKrw4iW98Tx67X`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d8cb9d79dffehKrw4iW98Tx67X); reported by [the machine-return-safety worker](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d9d5eb938ffeZRPCq6IVCRJik2).
- Integration: `dev-nowaker`; development branch `fix/tui-send-there-revision-after-refusal`, cut from `892f0bde48`.
- Source and forklog: this record's introducing commit.

## Contract

The prompt admission effect restored the draft, then emitted `onExecutionHomeRefusal` before the composer store computation advanced `handoffRevision`. The event had the restored text, parts and generation but the previous revision. Vibeterm's Send there guard refused the unchanged draft at selection time. `202b3eb06d` deferred emission, but independent review found that queued work could remount the composer and drop the notice or edit and restore the same bytes before the snapshot was taken. `packages/tui/src/component/prompt/index.tsx` now reads the current revision synchronously and publishes the snapshot before yielding, while the originating prompt is still current. The consumer's session-route check and Send there checks for generation, revision, text, parts, mode and logical draft ID remain unchanged. No change to Move here or to prompt admission at the engine.

## Verification

- `packages/tui`: `bun test test/component/prompt-execution-home.test.tsx test/component/local-send-there-witness.test.ts` gave 11 pass / 2 fail on the base, with the event revision one behind and the real recovery controller declining Send there. The edited-draft compare-and-replace test was then added and passed on the base in isolation. Candidate: 14 pass / 0 fail across the same two files, including that control.
- The temporary cross-repository witness used the real Vibeterm recovery controller with a simulated HTTP 409 and home acceptance. Send there submitted the original once and cleared on acceptance; edited text and identical text under a different draft ID were both refused and preserved. The permanent fork test covers the native snapshot and edit-conflict contracts without taking a dependency on the Vibeterm checkout.
- LSP diagnostics were clean on the changed TypeScript files. No build, install, push, live delivery or TUI restart.
- Review follow-up on `202b3eb06d`: queued remount, queued session switch, and edit/revert to the same text and draft ID each failed before and passed after. Overlapping refusals with distinct message IDs passed both before and after as a control. The refusal and typing suites together passed 27/0; TUI-only `bun typecheck` passed and both changed TypeScript files were clean in LSP.

## Feature links

- [Machine provenance and session execution](../features/2026-10-10-machine-provenance.md).
- [Original execution-home guard](./2026-12-10-execution-home-guard.md).
