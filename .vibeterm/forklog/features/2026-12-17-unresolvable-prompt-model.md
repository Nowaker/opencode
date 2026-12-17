# A prompt whose model cannot resolve fails visibly instead of wedging the session

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `skip-unresolvable-prompt`
- First local commit: `b6bcbdd251e`
- Current local commit(s): `b6bcbdd251e`
- Upstream base when introduced: `006d837c50` (upstream `v1`, `v1.19.5`)
- Last checked against upstream: `c618499abc6` (upstream `v1`, `v1.19.6`): `SessionPrompt.run` still dies on `ProviderModelNotFoundError` there.

## Original request

Mark chose (`qst_2851dfb420019lfUwIKiSd5H5e`) to fix the opencode-tools `AI_TODO.md` entry "Forks: a fallback prompt on an unserved model wedges a v1 session" from the-destroyer-sawyer; brief from `ses_d7aec4ad7ffewsxVnmbgwzG3cz`:

> once a queued user prompt names a model that cannot resolve, `runLoop` keeps picking it as the oldest pending batch (`session/prompt.ts` `projectTurnHistory`), and `provider.getModel` dies with `ProviderModelNotFoundError` on every later prompt, also after a restart. [...] That prompt should fail visibly (an error the session shows) or be skipped, so the queue moves on to later prompts.

## Goals

- A prompt whose provider/model pair does not resolve gets an assistant answer carrying the error (`finish: "error"`, `Model not found: <provider>/<model>.` with suggestions), and the session error event as before.
- Later prompts run; a lone such prompt ends the turn instead of failing the loop; a restart finds the prompt answered.

## Non-goals

- Picking another model for the prompt. The prompt names its model; running it elsewhere would be a silent route change.
- Other `getModel` failures (and `getModel` for subtasks, commands, compaction) still die as before.

## Rationale and constraints

- `runLoop` called `getModel`, which publishes the error and then `Effect.die`s before any assistant row exists. `projectTurnHistory` then takes that prompt as the oldest pending one and, via `sameProfile`, cuts off every later prompt with another model or agent, so every later prompt, and every restart, reached the same `getModel` and died.
- Incidents on the-destroyer-sawyer: OMO's model-fallback queued "continue" on `openai-meridian/claude-opus-5-5` (`ses_d80fdc086ffe3A9AXXNmFJSRbJ`, 2026-12-16, no turn from 14:55Z to 19:04Z) and on `anthropic-meridian/claude-opus-5-5` (`ses_d7bcf94deffeb6AA0HMFwzjvDM`, 2026-12-17). Both were recovered by trimming the queue by hand (opencode-tools `revert-session.ts --fix-current`). The OMO side (choosing a provider that does not serve the model) is fixed in the OMO fork, `fix(model-fallback): only fall back to a provider that serves the model`.
- An errored last step is not an active turn in `projectTurnHistory` (`!last?.error`), and `turnAt` counts it finished when it answers the newest prompt, so the loop either answers the next prompt or stops; it cannot spin on the same prompt.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `b6bcbdd251e` | 2026-12-17 | `runLoop` answers a prompt whose route does not resolve with an errored assistant row and goes round again | the `provider.getModel(...).pipe(Effect.exit)` block before `tasks.pop()` in `SessionPrompt.run`; `modelNotFound` in `packages/opencode/src/session/prompt.ts` |

## Verification

- `bun test test/session/prompt.test.ts -t "unresolvable model"` (packages/opencode): on `0976097edf3` both new tests failed with `Model not found: test/unserved-model. Did you mean: test-model?` thrown from `SessionPrompt.run`; at `b6bcbdd251e` 2 pass.
- `bun typecheck` (packages/opencode) - exit 0.
- `bun test test/session/` - 1086 pass, 7 skip, 10 fail; the 3 that fail alone (`snapshot-preflight` third gated preflight, `auto-switch-inheritance` fenced parent, `approved-action` route-specific park) fail identically on `0976097edf3`; the other 7 hit 5 s timeouts under load and pass alone.

## Timeline

- 2026-12-17 [`ses_d7ab898f4ffePaJiSZtAMGo9GC`](../sessions/2026-12-17-unresolvable-prompt-model.md) - initial build.

## Current maintenance notes

- On an upstream bump, check that `SessionPrompt.run` still resolves the turn's model in one place before `tasks.pop()`; if upstream starts answering this failure itself, drop this change for theirs.
