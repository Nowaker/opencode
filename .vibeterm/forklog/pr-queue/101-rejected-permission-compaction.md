# Holding - a rejected permission ends the turn in a nearly full conversation

Status: FORK IMPLEMENTATION DELIVERED; HOLDING - not admitted to the ordered filing queue. No upstream branch has been cut or pushed, and no PR or issue was opened. Filing needs Damian's word.

- Target: `anomalyco/opencode:v1`. On `upstream/v1` `c618499abc` the two checks at the end of a step in `packages/opencode/src/session/processor.ts` are in the same order as on the fork before the fix. The bug was reproduced on the fork only; reproduce it on `v1` before filing. v2 was not checked.
- Fork source on `dev-nowaker`: `4ffbcfd59e` ([feature](../features/2026-12-23-rejected-permission-ends-turn.md)), `processor.ts` and one test. The test uses fork helpers (`takeoverConfig`, `typedInput`) and has to be rewritten for upstream.
- Not part of it: the stored `ended` field ([feature](../features/2026-12-23-ended-and-cut-turns.md)).
- Owner: [`ses_d63b75b4fffe55RYk6tGVpL6ds`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d63b75b4fffe55RYk6tGVpL6ds).

## Title

`fix(opencode): stop at a rejected permission when the conversation needs a compaction`

## Upstream body

<!-- BEGIN PR BODY -->
### Issue for this PR

None filed yet.

### Type of change

- [x] Bug fix
- [ ] New feature
- [ ] Refactor / code improvement
- [ ] Documentation

### What does this PR do?

Rejecting a permission ends the turn, except when that step also filled the context. The processor returned "compact" before it looked at the rejection, so the session was compacted, the automatic "Continue if you have next steps" message was added, and the model went on with the work the user had just rejected.

The rejection is now checked first. The next prompt still gets the compaction the conversation needs. `experimental.continue_loop_on_deny` and a rejection with feedback behave as before.

### How did you verify your code works?

A new test rejects a permission in a step whose token count is over the limit. Before the change the turn made three model requests; now it makes one, and the next prompt is compacted and answered.

### Checklist

- [x] I have tested my changes locally
- [x] I have not included unrelated changes in this PR

This PR is AI generated, but under direct supervision and on request of @Nowaker.
<!-- END PR BODY -->

## Before filing

Cut a branch from the live `v1`, reproduce the bug there with an upstream-style test, apply the change, and check that a slot is free and nobody has changed these lines meanwhile.
