# Session titles from the prompt when the title answer is only markup

## Identity

- Workday: 2026-12-11
- Session: `ses_d99b50652ffeiAcyZrjP0tdem4`, spawned from Portal session `ses_d9a9d719fffeOrF1ANFTNgbdj9`
- Agent/platform: `Sisyphus` (anthropic/claude-opus-5-5) / `darwin` (the-destroyer-sawyer)
- Repository: `~/projects/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `title-markup-fallback`
- Upstream base: `006d837c50` (upstream `v1`, `v1.19.5`)
- Source result commit(s): `c52657c024`
- Forklog commit: this file's introducing commit

## User requests

> lets do that recommendation, have it fall back to the first line of your prompt

The recommendation: `SessionTitle.clean` skips lines that are only markup, and when the title model's answer has no usable line, the session is named from the first line of the user's prompt instead of keeping the `New session - <date>` placeholder.

## Goals

- Markup-only lines (`<invoke_tool>`, `<reasoning_effort>5</reasoning_effort>`, `<parameter name="path">report.md</parameter>`, several tags) are never a title; titles that mention a tag among other words stay.
- An unusable answer names the session from the first usable line of the first prompt, after a leading Vibeterm delivery head; a prompt without one still sets no title.
- The three sessions already named with markup renamed through a supported path.

## Constraints and non-goals

- A failed title request is unchanged: the stream error becomes a defect (`Effect.orDie`), the caller's `Effect.ignore` does not catch defects (shown by a scratch run: `Effect.fail(...).pipe(Effect.orDie, Effect.ignore)` exits `Die`), the forked title fiber ends and no title is set.
- Portal (`~/projects/portal`) is unchanged; `opencode.db` was read with `sqlite3 -readonly` and `bun:sqlite` `{ readonly: true }` only, renames went through `vibeterm_rename_session`.
- The existing Vibeterm head reader was reused, not rewritten: `splitVibetermHead` and `LEADING_BLOCK` moved verbatim from `packages/tui/src/util/vibeterm-provenance.ts` to `packages/core/src/util/vibeterm-head.ts`, and the TUI imports them from there.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `~/projects/opencode` | `dev-nowaker` (GitHub and `gitlab.com:vibeterm/opencode`) | `e0ba7a38fe` | `c52657c024` | fast-forward |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Generated session titles: no leading label, no markup, the prompt as fallback](../features/2026-12-11-session-title-labels.md) | extended: `c52657c024` | `title.test.ts`, `prompt-title.test.ts` |
| [Expandable delivery provenance on user messages](../features/2026-10-19-delivery-provenance-view.md) | `splitVibetermHead` moved to core, behavior unchanged | `packages/core/test/util/vibeterm-head.test.ts`, TUI provenance tests |

## Other delivered work

- Renamed three sessions on this Mac to `SessionTitle.clean(<stored title>, <first prompt>)`, computed from `opencode.db` with the committed code: `ses_d99cf785effeLUiCxxrT5Z9UzE` `<invoke_tool>` to "Review this report and give me the full summary of recommendations in an easy to read bullet poin..."; `ses_f11bf69c8ffeLW12ve0AGK8xnU` `<function_calls>` to "# /debugging Command" (its first prompt is a slash command's template); `ses_dd206b5d2ffeOii4GggueKt9fV` `<reasoning_effort>5</reasoning_effort>` to "what do the [vtss] sessions mean". The first and third prompts start with a `[vibeterm_metadata]` head, which was skipped.

## Verification

- `bun run test test/session/title.test.ts test/session/prompt-title.test.ts test/session/title-generation.test.ts test/session/meridian-purpose.test.ts` (packages/opencode) - 76 pass, 0 fail.
- With `title.ts` and `prompt.ts` stashed back to `e0ba7a38fe`, `prompt-title.test.ts` - 4 pass, 2 fail: `Received: "<invoke_tool>"` and `Received: "<invoke_tool name="read">"`, expected `"Review the report in report.md"`.
- `bun test test/util/vibeterm-head.test.ts` (packages/core) - 1 pass; `bun run test test/util/vibeterm-provenance.test.ts test/routes/session/prompt-delivery.test.ts test/routes/session/provenance.test.tsx` (packages/tui) - 17 and 21 pass, 0 fail.
- `bun typecheck` in packages/core, packages/tui, packages/opencode - exit 0; `bun turbo typecheck --concurrency=2` (the pre-push hook's command, run by hand because the worktree has no `.husky/_`) - 30 of 30 tasks.
- `test/session/prompt.test.ts` - 113 pass, 2 fail, the same two kinds as on `eaed4302fd4`: `cancel finalizes interrupted bash tool output through normal truncation` and a loop test timing out at 30 s (this run `loop stops provider overflow instead of auto-compacting when disabled`).

## Build and install

- Build command: `NPM_CONFIG_REGISTRY=https://registry.npmjs.org/ bun install --frozen-lockfile --ignore-scripts && npm_config_registry=https://registry.npmjs.org/ BUN_CONFIG_REGISTRY=https://registry.npmjs.org/ .vibeterm/build.sh` in the primary checkout at `c52657c024`.
- Installed artifact: `1.19.5-vt-788-006d837c50`, `~/projects/opencode-build/bin/opencode`; previous binary (vt-787) archived as `opencode.prev-1797013207`. Retry-header cap applied for the build and reversed; v2 migration guard gate passed at 2026-12-11T18:19:52Z.
- `.vibeterm/smoke.sh ~/projects/opencode-build/bin/opencode` - `SMOKE OK`. The installed binary contains the markup element regex (`grep -a -c -F '[^<]*<\/\1\s*>'` = 1; the archived vt-787 binary = 0).
- Running services: none restarted; open tabs keep their binary until they restart.

## Commit provenance

- `c52657c024` - name a session from its prompt when the title answer is markup.
- Required trailer: `AI-Session-ID: ses_d99b50652ffeiAcyZrjP0tdem4`
