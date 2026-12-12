# ChatGPT refusal pauses in the v1 owner

- Work session: [`ses_d9f09f0d6ffeWwd0p5CbT4HA4u`](https://portal.vibeterm.m1pro.ts.nowaker.net/session/ses_d9f09f0d6ffeWwd0p5CbT4HA4u). Coordination: [`ses_db3847fb5ffejnoEK26vSvBe4c`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_db3847fb5ffejnoEK26vSvBe4c).
- Feature ref: `chatgpt-manual-qa`, based on `dev-nowaker` at `0b738a48962a19dc12a90ee7eac1103e7dfe7e08`. The runtime commits are `39b7310ae9`, `7efea74fd8`, `aadc2f1c09`, `2fea901425`, `e62e9a9316`, and `d2a9edf1ca`; the earlier validated worktree had a different base. No install or rollout is part of this change.

## Behavior

- A verified, request-bound ChatGPT refusal can park the v1 step using the owner's existing durable pause. The managed alias needs the exact Responses endpoint and the outer proxy's matching witness. A pause-only 503 cannot authorize a provider switch; the release has no automatic resume.
- The provider chooses the source transport from its private, materialized options. Public inspection keeps the secret reference. The fetch wrapper still checks the actual wire endpoint and the provider's own custom-fetch precedence is unchanged.
- On an exact opted-in Responses request, a reserved refusal marker on 429 or 503 can deny retry before generic overflow normalization. Without valid attestation it cannot authorize a pause or switch. The durable error is a manual-retry error, not an ordinary retryable API failure. Genuine unmarked overflow and generic overload keep their existing behavior.
- Integration keeps the current owner's route-selection and exact retry-input bindings. The ChatGPT pause reason keeps its recognizable prefix; the existing Claude explanation and recovery path are unchanged.

## Isolated evidence

- On the previous pre-fix candidate, the secret-backed alias POST arrived without opt-in or request ID. The malformed marked 503 produced a durable automatic overflow compaction record. Both regressions were reproduced with fixture-only credentials or transport; unrelated routes and ordinary errors are controls.
- Integration tests: `packages/opencode/test/provider/secret-auth.test.ts`, `packages/opencode/test/provider/meridian-routing.test.ts`, `packages/opencode/test/session/processor-meridian.test.ts`, and the Tools joint fixture `_lib/meridian-exhausted/step.chatgpt.e2e.test.ts`. The exact commit and run result determine qualification; this log does not authorize deployment.
