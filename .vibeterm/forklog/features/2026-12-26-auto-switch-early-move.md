# A session leaves a provider that is running low before a turn

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `feat/auto-switch-early-move` (on `e351c93275`)
- First local commit: `132e193c0d`
- Current local commit(s): `132e193c0d`, `2ea49fc60c`, `3150d701ab`, `d306de38fe`, `7bce2f139b`, `eb0deb4976`
- Upstream base when introduced: fork only, the automatic switch is ours

## Original request

> whatever you are offering has to be achievable by settings knobs on `[coordinator]` match. "run out when completely dry", "run when low", and possibly others, is a strategy, and default strategy can be one, and project or session or title match can override it to something else. session is stronger than title. title is stronger than project. project is stronger than directory below project.

## Release note

- With the strategy "When low", a session moves to the other provider before its own runs out, at the start of a turn and only when its prompt cache is gone anyway. It comes back once its own side has room again.
- Choosing "Auto-switch when" and then setting Auto-switch back to Inherit works at once.

## Rationale and constraints

- Vibeterm decides, the engine acts: `readAutoSwitchEarlyMove` in the policy module (`VIBETERM_AUTO_SWITCH_POLICY_MODULE`) answers for one session and one move. A module without it changes nothing.
- The side a session left early still takes work, so nothing on the other side may park it or end its turn: a refusal, a request too large, a compaction, a missing model or agent, a provider that stays down through its retries all send it home in the same turn. The exception is a step that already did something, which cannot run twice.
- The policy is asked again right before the first request there, and only then is the move recorded, while every answer it goes by still holds. If it no longer agrees, or the engine stopped before, the session is as it was, without an episode, and whoever goes on asks again. A stop or crash after the move was recorded and before the first byte came back leaves the session moved, the same state as a stop right after that byte, and every way home still applies.
- A cache counts as gone only behind a summary that was made, before the first request ever, or when Meridian's expiry says so. A failed compaction is no proof.
- The policy is asked only while the strategy it names is `low`, and the time of the last request is worked out only for that question.
- One run switches at most once each way, early moves and forced ones counted together: a session that came home from an early move, its own run's or an older one's, is not sent back to that side in that run, on whatever route the policy offers there and even if nothing was sent there before it came home; if its own side refuses too, it waits. The same holds for a move that never got out because the other side could not take it, such as a history over its limit. Two things leave the way open, since nothing spoke against the other side: a return the policy asked for, and a departure withdrawn before its first request because the policy, a pick or a figure changed. A later run may switch. Without an early move the forced switch behaves as before. `returnedAt` on the episode lets the policy keep a session at home for a while (`switchWhen.stayHomeFor` in Vibeterm).
- The status wire keeps its fields: Vibeterm and Portal refuse a status with one they do not know. The prompt line reads "low" from the stored episode instead.
- Choosing a model in the picker marks the prompt (`vibetermModelPicked` on its text part), since choosing the one a session already has shows nowhere else. Such a session never leaves early.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `132e193c0d` | 2026-12-26 | Early leave and return | `earlyMove`, `EarlyPolicy` in `packages/opencode/src/session/auto-switch.ts`; `alternateFor`, `goHome` in `prompt.ts` |
| `2ea49fc60c` | 2026-12-27 | Low instead of spent; the status is read again after a host option was written | `movedEarly` in `packages/tui/src/component/prompt/auto-switch.ts`, `chooseSessionOption` in `prompt/index.tsx` |
| `3150d701ab` | 2026-12-27 | Every way home, the second question, proof of a cold cache, one switch each way, the picker's mark | `goHome`, `earlyFacts` in `prompt.ts`; `returned` in `auto-switch.ts`; `takePicked` in `packages/tui/src/context/local.tsx` |
| `d306de38fe` | 2026-12-27 | The move is recorded at its first request, one count per run, a provider that is down sends the session home, no question without the strategy | `leaving` in `prompt.ts`; `elsewhere` and `unavailable` in `processor.ts`; `when` in `auto-switch.ts` |
| `7bce2f139b` | 2026-12-27 | No way back to the side a run came home from, by side instead of by route | `earlySide`, `wasThereEarly`, `backThere` in `prompt.ts` |
| `eb0deb4976` | 2026-12-27 | Nor to one that could not take an early move | `withdrawn`, `goHome` in `prompt.ts` |

## Verification

- `auto-switch-v1-matrix.test.ts`, each case for both providers: early leave and return, a refusal, a request too large, a history that outgrows the other side, a missing model and agent, a policy that changes its mind, a made and a failed summary. All but the two summary cases fail on `2ea49fc60c`; that a failed summary counted as proof there could not be reproduced, so those only guard it. The seven auto-switch files, 152 pass and 0 fail, and the types of `opencode` and `tui`, on GitHub: https://github.com/Nowaker/opencode/actions/runs/52112188889
- The second round, each case for both providers: a run stopped before its first request there, an answer that ran out while the next one was given, no question without the strategy, a provider that stays down (and one that broke off mid-answer, which ends the turn as before), a session refused on both sides in one run and switched again in a later one. All ten fail on `3150d701ab` (https://github.com/Nowaker/opencode/actions/runs/52126896016, https://github.com/Nowaker/opencode/actions/runs/52127708812). The seven auto-switch files, 162 pass and 0 fail, and the types of `opencode` and `tui`: https://github.com/Nowaker/opencode/actions/runs/52126887370; the matrix file and types again after its last test changed: https://github.com/Nowaker/opencode/actions/runs/52127700012
- The third round, both providers: a run away early that is refused there and then at home too waits, although the policy offers a second model there; one that goes home before anything was sent there, because that model or agent is gone, does not go back there either. All six fail on `d306de38fe` (https://github.com/Nowaker/opencode/actions/runs/52149109826). The seven auto-switch files, 162 pass and 0 fail, and the types of `opencode` and `tui`: https://github.com/Nowaker/opencode/actions/runs/52149102987
- The last rest, both providers: a session whose early target cannot take its history waits when home refuses too, although a second model there could take it (fails on `7bce2f139b`); one whose departure was withdrawn may still be switched (passes there as well, and fails once withdrawn departures count too): https://github.com/Nowaker/opencode/actions/runs/52150852440. The seven auto-switch files, 166 pass and 0 fail, and the types of `opencode` and `tui`: https://github.com/Nowaker/opencode/actions/runs/52150844900
- `caf7d34ce1` (2026-12-28), test only: the two summary cases look for the answer under the prompt's new ID, since a summary stores the prompts that wait behind it anew.
- Not tried against a real provider.

## Timeline

- 2026-12-26 [`ses_d4b714b1cffeSeSjHxXuOKHhQg`](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d4b714b1cffeSeSjHxXuOKHhQg) - written.
- 2026-12-27 [`ses_d4b714b1cffeSeSjHxXuOKHhQg`](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d4b714b1cffeSeSjHxXuOKHhQg) - what the outside review found, and then what its second and third round did.
