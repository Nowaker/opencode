# Duplicate check before a typed prompt is sent

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `duplicate-prompt-guard`
- First local commit: TBD (not yet committed)
- Current local commit(s): TBD
- Upstream base when introduced: `d0dff70955` (`origin/dev-nowaker`)
- Last checked against upstream: `d0dff70955`

## Original request

TBD - the request reached this worker as a delegated task from [`ses_ddac4c32cffehZdABI5iDl5aqA`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_ddac4c32cffehZdABI5iDl5aqA): the user wants exact repeat prompts avoided across Portal, the Vibeterm API and the TUI, with a local confirmation in the TUI.

## Goals

- A TUI plugin registers one synchronous guard (`check`, `claim`, `release`) for the prompts a person sends from the standard composer.
- A duplicate is not sent. The person sees a confirmation dialog focused on Cancel, and **Send Anyway** retries once under the same message ID with `allowDuplicate: true`.
- A guard that cannot answer blocks the send and offers no **Send Anyway**.
- A claim is released only for a prompt that is certainly not stored.

## Non-goals

- No duplicate store and no matching rules in the fork. Identity and storage are the plugin's.
- Shell, server slash commands, `api.prompt.submit`, `api.prompt.deliver` and the CLI startup prompt are not guarded.
- Native v2 sources are not changed.

## Rationale and constraints

- `check` is read-only and runs before the typing observer's `beforeSubmit`, so a cancelled duplicate records no submit intent.
- `claim` runs after `beforeSubmit`, immediately before `admission.submit`, with no await between them, so nothing the guard allowed is left unsent.
- The stock `DialogConfirm` focuses Confirm, so an Enter still held from the submit could confirm. The dialog therefore opens on Cancel (`initial: "cancel"`).
- `release(rejected)` follows only a server refusal with a 404 lookup, or an archive refusal. An unknown outcome, a gateway error or a partly saved message (`Admission.partial`) keeps the claim. An archive refusal that the person unarchives is claimed again before the resend.
- The first prompt of a new session keeps the session already created: the retry carries its `sessionID`, so `session.create` does not run twice.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| TBD | 2026-11-28 | Admission guard API and composer wiring | `TuiComposerApi.registerAdmissionGuard`, `TuiComposerAdmissionGuard` in `packages/plugin/src/tui-prompt.ts`; `askAdmissionGuard`/`refuseAdmission`/`showDuplicate` and `PromptSubmission.retry`/`unguarded` in `packages/tui/src/component/prompt/index.tsx`; `Admission.claim`/`partial` in `packages/tui/src/prompt/admission.tsx`; `DialogConfirm` `initial`/`confirmLabel` |

## Verification

- `bun typecheck` in `packages/tui` and `packages/plugin` - clean.
- `bun test test/component/prompt-typing.test.tsx` (baseline before the change) - 13 pass.
- `bun test test/component/prompt-admission-guard.test.tsx` - 9 pass, 1 fail. "shell, server commands and plugin submits are not guarded" times out waiting for the `api.prompt.submit` send while the test's guard and typing observer are registered. A scratch test of `api.prompt.submit` without them sends. Cause not yet found. Further runs paused under the m4max test freeze.

## Timeline

- 2026-11-28 `ses_ddaadee4effep5nImyE0POOSNT` - initial build (uncommitted).

## Current maintenance notes

- Every guarded send goes through `submitInner`; a new send path must decide explicitly whether it passes `unguarded`.
