# 18 - Decode plugin tool args through their Zod schema (v1)

Status: READY TO FILE, NOT FILED. Reproduced on stock `v1` `c618499abc` on 2026-12-19 (below). It cites the existing issue [#49279](https://github.com/anomalyco/opencode/issues/49279). Files when it is next in the queue and a slot is free ([00-open-slots](00-open-slots.md)).

- Target: `anomalyco/opencode:v1`, base `c618499abc` (`v1.19.6`). Head: `Nowaker:plugin-args-decode`, [`2e2e8968f7`](https://github.com/Nowaker/opencode/commit/2e2e8968f7), one commit, 2 files, on both fork mirrors. On 2026-12-19 it was rebased from the `v1.19.6` tag commit (`73fc1c81f6` on `f4e363c829`) onto `upstream/v1`, because the tag's release commit is not on `v1` and would have added 31 `package.json` and `bun.lock` changes to the PR.
- Fork counterpart: [`d4507d5a37`](https://gitlab.com/Nowaker/opencode/-/commit/d4507d5a37) on `dev-nowaker`.
- Evidence: [fork session record](../sessions/2026-12-19-plugin-args-decode.md).
- Issue: [#49279](https://github.com/anomalyco/opencode/issues/49279) "Plugin tool args skip Zod parsing: defaults dropped, constraints unenforced" reports exactly this bug against 1.18.31 (and earlier #20019). It was closed `not_planned` by thdxr on 2026-10-11 with the other OpenCode 1 issues ("if this is still relevant on 2.0, reopen this issue or open a new one"). An earlier fix, [#49289](https://github.com/anomalyco/opencode/pull/49289), was auto-closed for not following the PR template. Whether OpenCode 2 has the same gap has not been checked.

## Reproduction on stock v1 (2026-12-19, hania-arch)

The branch's test alone on unmodified `v1` `c618499abc`: `bun test test/tool/registry.test.ts` from `packages/opencode` gives 15 pass, 1 fail - "decodes custom tool args through the tool's Zod schema before execute" receives the raw `{ count: "42", tags: "a,b", extra: true }`. With the source change: 16 pass, 0 fail.

## Title

`fix(opencode): decode plugin tool args through their Zod schema`

## Upstream body

<!-- BEGIN PR BODY -->
### Issue for this PR

Fixes #49279 (closed with the other OpenCode 1 issues; the bug is still present on `v1`).

### Type of change

- [x] Bug fix
- [ ] New feature
- [ ] Refactor / code improvement
- [ ] Documentation

### What does this PR do?

A plugin tool declares its `args` as Zod schemas, but the call's input never goes through them. Built-in tools decode their parameters in `Tool.wrap`; plugin tools don't pass through it, so `fromPlugin` hands `execute()` the model's raw JSON. `.default()` never fills a missing field, `z.coerce` never converts, `.transform()` never runs, and input that fails the schema still reaches `execute()`.

`fromPlugin` now parses the input with the tool's own Zod args before `execute()` and passes the parsed data. A failure returns the same invalid-arguments error built-in tools return, naming each failing field, so the model can retry. Keys the schema doesn't declare are dropped, as for built-in tools. The JSON Schema the model sees is unchanged, and tools with plain JSON Schema args still get their input as is.

### How did you verify your code works?

- From `packages/opencode`, `bun test test/tool/registry.test.ts`: 16 pass, 0 fail. The new test registers a custom tool with `z.coerce.number()`, `.default()` and `.transform()`. `{ count: "42", tags: "a,b", extra: true }` reaches `execute()` as `{ count: 42, mode: "slow", tags: ["a", "b"] }`, and `{ count: "many" }` returns an invalid-arguments error naming `count`. On unmodified `v1` the test fails because `execute()` receives the raw input.
- `bun typecheck` passes.
- A compiled binary, `opencode debug agent build --tool decode` on a project with the same tool, gave the decoded output and the field-named error.

### Screenshots / recordings

Not a UI change.

### Checklist

- [x] I have tested my changes locally
- [x] I have not included unrelated changes in this PR

This PR is AI generated, but under direct supervision and on request of @Nowaker.
<!-- END PR BODY -->

Before filing: recheck upstream `v1` and a free slot, and verify the branch still merges cleanly.
