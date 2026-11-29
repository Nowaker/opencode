# Duplicate check before a typed prompt is sent

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `duplicate-prompt-guard`
- First local commit: `d6ecebc869`
- Current local commit(s): `d6ecebc869`, `d3cde38aec`; merge `0992e986f8`
- Upstream base when introduced: `d0dff70955` (`origin/dev-nowaker`)
- Last checked against upstream: `d0dff70955`

## Original request

The user wants exact repeat prompts avoided across Portal, the Vibeterm API and the TUI, with a local confirmation in the TUI. Coordinated by [`ses_ddac4c32cffehZdABI5iDl5aqA`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_ddac4c32cffehZdABI5iDl5aqA); reviewed and landed by [`ses_ef8235798ffejGr4sa22eXmVNv`](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_ef8235798ffejGr4sa22eXmVNv).

## Goals

- A TUI plugin registers one synchronous guard (`check`, `claim`, `release`) for the prompts a person sends from the standard composer.
- A duplicate is not sent. The person sees a confirmation dialog focused on Cancel, and **Send Anyway** retries once under the same message ID with `allowDuplicate: true`.
- A guard that cannot answer blocks the send and offers no **Send Anyway**.
- A claim is released only for a prompt that is certainly not stored.

## Non-goals

- No duplicate store and no matching rules in the fork. Identity and storage are the plugin's.
- Shell, server slash commands, `api.prompt.submit`, `api.prompt.deliver` and the CLI startup prompt are not guarded.
- Native v2 sources are not changed.
- Vibeterm's HTTP-side rejection of duplicates stays off until both Portal hot slots run the matching Portal build.

## Rationale and constraints

- `check` is read-only and runs before the typing observer's `beforeSubmit`, so a cancelled duplicate records no submit intent.
- `claim` runs after `beforeSubmit`, immediately before `admission.submit`, with no await between them, so nothing the guard allowed is left unsent.
- The stock `DialogConfirm` focuses Confirm, so an Enter still held from the submit could confirm. The dialog therefore opens on Cancel (`initial: "cancel"`).
- `release(rejected)` follows only a server refusal with a 404 lookup, or an archive refusal. An unknown outcome, a gateway error or a partly saved message (`Admission.partial`) keeps the claim. An archive refusal that the person unarchives is claimed again before the resend.
- The first prompt of a new session keeps the session already created: the retry carries its `sessionID`, so `session.create` does not run twice.
- A delayed extmark sync used to replace an unchanged `prompt.parts` array, bumping the draft revision, so a plugin's `replace()` then `submit()` aborted on revision drift and sent nothing. This reproduced on `d0dff70955` without the guard; the sync now replaces the array only when order or length changed.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `d6ecebc869` | 2026-11-28 | Admission guard API and composer wiring | `TuiComposerApi.registerAdmissionGuard`, `TuiComposerAdmissionGuard` in `packages/plugin/src/tui-prompt.ts`; `askAdmissionGuard`/`refuseAdmission`/`showDuplicate` and `PromptSubmission.retry`/`unguarded` in `packages/tui/src/component/prompt/index.tsx`; `Admission.claim`/`partial` in `packages/tui/src/prompt/admission.tsx`; `DialogConfirm` `initial`/`confirmLabel` |
| `d3cde38aec` | 2026-11-28 | Keep the draft revision on a no-op extmark sync | `syncExtmarksWithPromptParts` in `packages/tui/src/component/prompt/index.tsx` |

## Verification

- hania-arch, shared test lock, MemoryMax 6G: on `d0dff70955` a real TUI sends a duplicate without a dialog, and a programmatic `replace()`+`submit()` aborts on revision drift with no stored user row. On `d3cde38aec` the real duplicate flow passes 46 assertions (exact user/provider rows, no replay or duplicate turns), both plugin prompts are stored, and the focused suites pass 10 + 13 + 23.
- hania `bun turbo typecheck --concurrency=2 --continue` exits 2 identically on base and candidate (CLI 11 and TUI 15 pre-existing host diagnostics, normalized hash `9f6cf455...` for both).
- desktop, canonical unmodified `.husky/pre-push` in a gated unit at `d3cde38aec`: `bun turbo typecheck` 30/30 tasks successful, exit 0; both remotes pushed with the hook enabled. Reviewed by ses_ef8235798ffejGr4sa22eXmVNv.

## Timeline

- 2026-11-28 `ses_ddaadee4effep5nImyE0POOSNT` - initial build.
- 2026-11-29 `ses_ddac4c32cffehZdABI5iDl5aqA` - extmark revision fix and QA; merged into `dev-nowaker` as `0992e986f8`.

## Current maintenance notes

- Every guarded send goes through `submitInner`; a new send path must decide explicitly whether it passes `unguarded`.
