# Unconfirmed prompts in the transcript and a truthful provenance expander

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `tui-prompt-provenance`
- First local commit: `e78840ce94` (signed at integration; worker original `c40dbbf5f2`)
- Current local commit(s): `e78840ce94`..`cfbd80114b` (13 commits)
- Upstream base when introduced: `dev-nowaker` at the time, on upstream `v1` (v1.19.5 line)
- Last checked against upstream: `af97b9dab7` (dev-nowaker), upstream `v1` merge-base of that tip

## Original request

TBD - no surviving prompt found. The worker session [`ses_dc91d9bb2ffe0WuMgoTSCnaK5C`](https://portal.vibeterm.m1pro.ts.nowaker.net/session/ses_dc91d9bb2ffe0WuMgoTSCnaK5C) is titled "[opencode TUI] Submitting row and truthful provenance expander"; its desktop-era prompt was not recovered after the desktop loss.

## Goals

- A submitted prompt is visible in the transcript at once, as a preview, until its stored message and text part arrive; it never disappears without a row being drawn.
- After the server accepted the POST, a missed live event is recovered by bounded exact reads (at most 24), never by resending the prompt.
- A session deleted between reads retires its pending previews; an exhausted readback stays visible, releases the composer seal, and can never be resent or restored.
- Readback tells apart a row that is visible, one in known hidden (paged-out) history, and one stored but not yet placed; only the first two clear the preview.
- The provenance expander, inline and in Message Actions, is offered only when expanding reveals detail; Copy provenance stays independent.

## Non-goals

- No change to the server's prompt admission, history cache, or public schema.
- No resend of an accepted prompt under any outcome.

## Rationale and constraints

- Upstream drops the composer text on submit and shows nothing until the stored message streams back, so a missed SSE event (reconnect without replay) looked like a lost prompt.
- Readback must not resurrect rows a newer stream update removed, and must not re-mark live paging changes (`25dd20ae5e`) or replace the typed execution-home refusal (`ee4073c017`) and history retry (`e3c99d4451`).

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `e78840ce94` | 2026-12-02 | Expand provenance only with visible detail | `packages/tui/src/routes/session/provenance.tsx` |
| `5ebb5cc142` | 2026-12-02 | Show unconfirmed prompts in the transcript | `packages/tui/src/prompt/admission.tsx`, `routes/session/index.tsx` |
| `db230942c5`, `90c552c071` | 2026-12-13 | Shared expansion predicate in Message Actions; reconcile accepted prompts by exact readback without replaying the POST | `dialog-message.tsx`, `context/sync.tsx` |
| `f62d0b11df` | 2026-12-13 | Readback mutation tracking split from hydration's applied-delta marker | `context/sync.tsx` |
| `e154444afd`, `e9a6f9ce12` | 2026-12-13 | Bounded accepted readback, deleted-session retirement, unplaced-preview preservation | `admission.tsx` (`readback`, `confirm`) |
| `e53e4e1c6d`, `f055d2575c`, `e1c7c28c51` | 2026-12-02..13 | User docs | `packages/web/src/content/docs/tui.mdx` |
| `2384e37ea6`, `540226b11a`, `cfbd80114b` | 2026-12-03..13 | Deterministic tests (gated SDK timers, real SSE reconnect, fake-timer exhaustion) | `packages/tui/test/fixture/prompt-submission.ts`, `test/prompt/admission.test.ts` |

## Verification

- Worker-reported, hania-arch, exact `7acab117f9` (tree of `cfbd80114b` minus the last test commit): 8 named TUI files 80 pass / 0 fail; filtered typecheck of `@opencode-ai/tui`, `opencode`, `@opencode-ai/cli` exit 0.
- Worker-reported, hania-arch, exact `a242c86025` (same tree as `cfbd80114b`): `test/prompt/admission.test.ts` 16/0, `test/component/prompt-preview.test.tsx` 15/0, tui typecheck exit 0.
- Independent review (oracle `ses_d92719a27ffecX1IOe6zCo8fP4`, four rounds): ACCEPT on `a242c86025`.
- Manual surface: not exercised; not built or installed at integration.

## Timeline

- 2026-12-02 `ses_dc91d9bb2ffe0WuMgoTSCnaK5C` - initial build on desktop; first review lost with desktop.
- 2026-12-13 [`ses_ef8235798ffejGr4sa22eXmVNv`](../sessions/2026-12-13-fork-coordinator-takeover-integrations.md) - three fix-forward review rounds after the takeover, integrated into `dev-nowaker`.
- 2026-12-14 [`ses_d883f096effe4iXcrVTCtGFo2k`](../sessions/2026-12-14-tui-ui-batch.md) - re-verified in a real TUI from source: slow, failed, mid-turn and new-session submits all show the SUBMITTING preview at the transcript bottom. No change.

## Current maintenance notes

- An upstream bump must re-check `context/sync.tsx`'s live-update and hidden-history paths and `prompt/admission.tsx`'s readback chain against upstream's sync and SDK reconnect behavior.

### Upstream integration checklist

- Locate each stable seam in the new upstream tree.
- Classify the customization as preserved, conflicted, superseded, or removed.
- Run the eight named TUI test files and the tui typecheck.
- Link a new timeline row to the current session record.
- Update `Last checked against upstream`.
