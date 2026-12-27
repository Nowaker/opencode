# A session leaves a provider that is running low before a turn

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `feat/auto-switch-early-move` (on `e351c93275`)
- First local commit: `132e193c0d`
- Current local commit(s): `132e193c0d`, `2ea49fc60c`, and the commit that adds this file
- Upstream base when introduced: fork only, the automatic switch is ours

## Original request

> whatever you are offering has to be achievable by settings knobs on `[coordinator]` match. "run out when completely dry", "run when low", and possibly others, is a strategy, and default strategy can be one, and project or session or title match can override it to something else. session is stronger than title. title is stronger than project. project is stronger than directory below project.

## Release note

- With the strategy "When low", a session moves to the other provider before its own runs out, at the start of a turn and only when its prompt cache is gone anyway. It comes back once its own side has room again.
- Choosing "Auto-switch when" and then setting Auto-switch back to Inherit works at once.

## Rationale and constraints

- Vibeterm decides, the engine acts: `readAutoSwitchEarlyMove` in the policy module (`VIBETERM_AUTO_SWITCH_POLICY_MODULE`) answers for one session and one move. A module without it changes nothing.
- The side a session left early still takes work, so nothing on the other side may park it or end its turn: a refusal, a request too large, a compaction, a missing model or agent all send it home in the same turn. The exception is a step that already did something, which cannot run twice.
- The policy is asked again right before the first request there. If it no longer agrees, the session is as it was before, without an episode.
- A cache counts as gone only behind a summary that was made, before the first request ever, or when Meridian's expiry says so. A failed compaction is no proof.
- One run switches at most once each way. `returnedAt` on the episode lets the policy keep a session at home for a while (`switchWhen.stayHomeFor` in Vibeterm).
- The status wire keeps its fields: Vibeterm and Portal refuse a status with one they do not know. The prompt line reads "low" from the stored episode instead.
- Choosing a model in the picker marks the prompt (`vibetermModelPicked` on its text part), since choosing the one a session already has shows nowhere else. Such a session never leaves early.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `132e193c0d` | 2026-12-26 | Early leave and return | `earlyMove`, `EarlyPolicy` in `packages/opencode/src/session/auto-switch.ts`; `alternateFor`, `goHome` in `prompt.ts` |
| `2ea49fc60c` | 2026-12-27 | Low instead of spent; the status is read again after a host option was written | `movedEarly` in `packages/tui/src/component/prompt/auto-switch.ts`, `chooseSessionOption` in `prompt/index.tsx` |
| this commit | 2026-12-27 | Every way home, the second question, proof of a cold cache, one switch each way, the picker's mark | `goHome`, `earlyFacts`, `beforeEarly` in `prompt.ts`; `returned` in `auto-switch.ts`; `takePicked` in `packages/tui/src/context/local.tsx` |

## Verification

- `auto-switch-v1-matrix.test.ts`, each case for both providers: early leave and return, a refusal, a request too large, a history that outgrows the other side, a missing model and agent, a policy that changes its mind, a made and a failed summary. All but the two summary cases fail on `2ea49fc60c`; that a failed summary counted as proof there could not be reproduced, so those only guard it. The seven auto-switch files, 152 pass and 0 fail, and the types of `opencode` and `tui`, on GitHub: https://github.com/Nowaker/opencode/actions/runs/52112188889
- Not tried against a real provider.

## Timeline

- 2026-12-26 [`ses_d4b714b1cffeSeSjHxXuOKHhQg`](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d4b714b1cffeSeSjHxXuOKHhQg) - written.
- 2026-12-27 [`ses_d4b714b1cffeSeSjHxXuOKHhQg`](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d4b714b1cffeSeSjHxXuOKHhQg) - what the outside review found.
