# 18 - Decode plugin tool args through their Zod schema (v1)

Status: PREPARED, NOT FILED; filing is the fork coordinator's call. On 2026-12-19 a GitHub search found no open Nowaker PRs on `anomalyco/opencode` (#63062 closed 2026-12-10), so slots are free, though [00-open-slots](00-open-slots.md) still lists the 2026-12-01 state. This entry follows 17.

- Target: `anomalyco/opencode:v1`, upstream base `f4e363c829` (`v1.19.6`); merges cleanly onto `v1` tip `c618499abc`. Head: `Nowaker:plugin-args-decode`, [`73fc1c81f6`](https://github.com/Nowaker/opencode/commit/73fc1c81f6).
- Fork counterpart: [`d4507d5a37`](https://gitlab.com/Nowaker/opencode/-/commit/d4507d5a37) on `dev-nowaker`.
- Evidence: [fork session record](../sessions/2026-12-19-plugin-args-decode.md).

## Title

`fix(opencode): decode plugin tool args through their Zod schema`

## Upstream body

<!-- BEGIN PR BODY -->
### What does this change?

Plugin tools never get their `args` schema applied. `fromPlugin` in `packages/opencode/src/tool/registry.ts` builds `z.object(def.args)` for the JSON Schema and a `parameters` guard, but plugin tools do not go through `Tool.wrap`, so nothing decodes the call's input, and `def.execute()` receives the model's raw JSON. As a result `z.coerce`, `.default()` and `.transform()` in a plugin's args never apply (a `z.coerce.number()` field arrives as the string `"42"`, a defaulted field arrives as `undefined`), and input that fails the schema still reaches `execute()`.

`fromPlugin` now parses the call's input with the tool's own Zod args before `execute()` and passes the parsed data. A parse failure returns the same `Tool.InvalidArgumentsError` built-in tools return for bad parameters, naming each failing field, so the model can rewrite the call. Undeclared keys are stripped, as the Effect Schema decode does for built-in tools. The JSON Schema offered to the model is unchanged, and tools with legacy JSON Schema args still receive their input as is.

### How was it verified?

- New `test/tool/registry.test.ts` case: a custom tool with `z.coerce.number()`, `.default()` and `.transform()` receives `{ count: 42, mode: "slow", tags: ["a", "b"] }` for `{ count: "42", tags: "a,b", extra: true }`, and `{ count: "many" }` yields `Tool.InvalidArgumentsError` naming `count`. It fails on unmodified `v1.19.6` (execute receives the raw input) and passes with the fix.
- On macOS, `bun test test/tool/registry.test.ts`: 16 pass, 0 fail. `bun typecheck` in `packages/opencode` exited 0.

This PR is AI generated, but under direct supervision and on request of @Nowaker.
<!-- END PR BODY -->

Before filing: recheck upstream v1 and the available slot, then verify the branch against the current base.
