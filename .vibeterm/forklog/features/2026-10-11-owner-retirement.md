# Cooperative owner retirement

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch: `owner-quiescence`
- First local commit: `bd2840ad04`
- Current source commits: `bd2840ad04`, `6deb4c2570`, `0cc042bb1c`, `2ef919ec85`, `1f95584c73`, `b8dea9bc0d`
- Upstream base and last checked: `dfb56f76c7637d5d34167bba405fe23f916f37e9`

## Original request

> restart when no active turns except yours, and after idlepark feature being implemeenetd on desktop introduces idle parkign without status loss for red trinagle status sessions. (ask to be notified)

## Goals and constraints

- Let Vibeterm prove an engine idle before retirement without interrupting work.
- Preserve accepted native composer text, parts and caret before process exit.
- Keep committed engine admission and composer input closed during disposal.
- No model/provider changes, shared-server consolidation or forced active cuts.

## Stable seams

| Commit | Behavior | Seam |
|---|---|---|
| `bd2840ad04` | Process-wide admission through preparation, native promises, detached work and cleanup; irreversible owner commitment | `packages/opencode/src/owner/quiescence.ts`, plugin `ownerQuiescence`, `/global/quiescence` |
| `6deb4c2570` | Native composer seal, visible rejection of new input, exact-original-seal cooperative exit | `packages/plugin/src/tui-prompt.ts`, `api.lifecycle.retire`, `packages/tui/src/context/composer-seal.tsx` |
| `0cc042bb1c` | Read-only composer busy evidence for foreground parking without suppressing input | `api.prompt.snapshot().busy`, `packages/tui/src/plugin/prompt-control.ts` |
| `1fd7d0c7bd` | Seal over an open dialog without closing it; `replace()` restores a draft's mode; `syncing` reported before `dialog`/`shell` | `api.prompt.sealsOverDialog`, `api.prompt.replacesMode`, `packages/tui/src/plugin/prompt-control.ts` |
| `2ef919ec85` | Count a subagent waiting for unpause as `parked` rather than `active`; ordinary seal is allowed with parked work and no active work | `OwnerQuiescence.Subject`, `park`, `status`, `acquire`; `/global/quiescence` |
| `1f95584c73` | A file plugin that its `package.json` names counts as "not OMO", and a refused idle proof says why | `idleIdentity` in `packages/opencode/src/plugin/index.ts`; `packages/opencode/src/owner/omo-idle.ts` |
| `b8dea9bc0d` | The reason of a busy owner calls what OMO holds "1 OMO operation" instead of "1 OMO start in progress". OMO holds one for deliveries and recoveries too, and for a monitor as long as it runs | `names.reservations` in `packages/opencode/src/owner/omo-idle.ts` |

The engine seal counts reservations, not unique sessions. Promise admissions
remain owned until underlying settlement even after fiber interruption. A
temporary seal defers plugin events; release starts them with reserved admission.
Commitment discards deferred starts and cannot be undone by release or disposal.
Explicit shutdown cleanup remains available without reopening ordinary work.

The optional plugin-only `ownerQuiescence.acquireOmoIdle()` uses the same lease for automatic retirement that must also prove no OMO work is pending. It requires a positive synchronous OMO reporter for every live native plugin scope, counts outstanding detached reservations and actual native Bash work, and blocks new detached starts until release or retirement. The optional `status().omoIdle` proof names that exact owner and lease generation; it is absent for ordinary leases, unknown coverage, and after commit. Stock `/global/quiescence` and ordinary acquire retain their existing behavior.

The composer refuses busy work. An open dialog is sealed over and left open: the
seal blocks every input that could act in it and never runs its `onClose`, so
nothing the dialog was doing is committed. While sealed, input is visibly
paused; new keys and pastes are rejected rather than buffered. Its captured draft
is detached from mutable state. Retirement requires the original seal object,
commits it synchronously, and initiates the existing renderer/worker exit chain.
An accepted retirement response is not proof of OS process death.

## Verification

- Parent focused engine/HTTP/LSP/instance/plugin/shutdown run: 10 tests passed.
- Parent composer-seal/component run: 15 tests passed, 67 assertions.
- OpenCode, TUI, plugin, core and SDK package typechecks passed.
- Both required SDK/client generators ran; broad pre-push typecheck passed all
  30 tasks after normal dependency installation repaired missing package links.
- Real source ordinary and warm TUI retirement/recovery passed. The tooling's
  full live-owner scheduler passed 20 assertions, including exact successor
  draft consumption and no submitted model turn.
- The outside-instance LSP test failure reproduced on untouched `fef2eadc85`
  under the same project-scoped scratch topology; it is not an introduced fix.

## Timeline

- 2026-10-11 [`ses_ee0ceb1aaffeh6u0RxoARcBsk1`](../sessions/2026-10-11-owner-retirement.md):
  source implementation, independent safety review, isolated acceptance and
  fast-forward integration; host install evidence is in the session record.
- 2026-11-30 [Foreground idle parking](../sessions/2026-11-30-foreground-idle-parking.md): expose both busy sources without taking a seal; the old retirement behavior remains unchanged.
- 2026-12-01 [Retire through an open dialog and shell mode](../sessions/2026-12-01-retire-through-dialog.md): seal over an open dialog, restore shell-mode drafts, report `syncing` first; vt-743 on both hosts.
- 2026-12-01 [Paused background subagents survive engine replacement](../sessions/2026-12-01-parked-subagent-resume.md): seal with `active=0` even when `parked>0`; a replacement resumes the durable child work on unpause.
- 2026-12-12 [Strict OMO owner idle proof](../sessions/2026-12-12-omo-owner-idle-proof.md): require complete OMO admission coverage under the same native lease for opt-in automatic retirement.
- 2026-12-26 [File plugins named by their package](../sessions/2026-12-26-omo-idle-named-plugins.md): `1f95584c73`.
- 2026-12-29 [`ses_d5e55efceffef1l36Z15xNi4ay`](https://portal.vibeterm.nas.ts.nowaker.net/session/ses_d5e55efceffef1l36Z15xNi4ay): `b8dea9bc0d`. The fixture `owner-omo-idle.ts` expects the new wording; the commit states no result.

## Maintenance

- Preserve both promise settlement and detached-fiber reservation boundaries.
- Regenerate SDK v2 from the server API instead of hand-editing generated files.
- Recheck exact seal identity, async composer completion and disposal on TUI bumps.
- Vibeterm's durable authorization, producer fence and server replacement live
  in the separate `opencode-tools` repository, not in this primitive.
