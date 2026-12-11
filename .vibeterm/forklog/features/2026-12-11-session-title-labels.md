# Generated session titles never start with a label

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `title-label-cleanup`
- First local commit: `e45de5ba816`
- Current local commit(s): `e45de5ba816`
- Upstream base when introduced: `006d837c50` (upstream `v1`, `v1.19.5`)
- Last checked against upstream: `006d837c50`

## Original request

Mark, relayed from Portal session `ses_d9a9d719fffeOrF1ANFTNgbdj9`:

> We should never have a session named title like that. Title can be in the name if it relates, just dont have it start like Title

## Goals

- A generated session title never starts with a label such as `Title:`, `**Title:**`, `**Title: ...**`, `Session title:`, `Conversation title:`, `Generate Thread Title:` or `Generating a title:`; bold and quotes left around the real title go with it.
- "title" stays when it is part of the name ("Title bar layout fix", "Fix page title rendering").
- A label-only or empty answer is not saved; the session keeps its default title.

## Non-goals

- Changing the title prompt or model choice.
- Model narration that carries no label ("Generating a title for the MR review request.") stays as generated.

## Rationale and constraints

- `SessionPrompt.ensureTitle` took the first non-empty line of the title model's answer verbatim. On this Mac 15 of 2,282 top-level sessions (11 of 856 since 2026-11-01) were saved with a label, all on `anthropic/claude-opus-5-5` sessions whose title model was the newest claude-haiku picked by `getSmallModel`.
- A label is a line-leading run of at most three words ending in the word "title", then a colon, with optional bold around it. The three-word bound keeps a real name with a later "title:" intact; no stored title on this Mac matched the rule without being a label.
- A quoted segment followed by narration after a label is left as is: taking only the quoted part would cut real titles such as `"npm ci" fails on CI`.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `e45de5ba816` | 2026-12-11 | One cleanup for title model output; `ensureTitle` saves only its result | `SessionTitle.clean` in `packages/opencode/src/session/title.ts`; its call in `SessionPrompt.ensureTitle` |

## Verification

- `bun run test test/session/title.test.ts test/session/prompt-title.test.ts test/session/title-generation.test.ts test/session/meridian-purpose.test.ts` (packages/opencode) - 47 pass, 0 fail.
- With `ensureTitle` reverted to a plain trim, the new `prompt-title.test.ts` case failed with `Received: "**Title:** "Repair the cache""`, so it checks the real prompt path.
- `bun typecheck` (packages/opencode) - exit 0.

## Timeline

- 2026-12-11 [`ses_d9a924d9bffea1T38amS7HeZHb`](../sessions/2026-12-11-session-title-labels.md) - initial build.

## Current maintenance notes

- `ensureTitle` is the only title generator on v1. The v2 runner has no title step yet (`packages/core/src/session/runner/llm.ts`, "Update title" checklist item); when it gets one, it must use `SessionTitle.clean` (or a core copy of it) too.
- `TestLLMServer.title(value)` sets the fixture's reply to title requests; the default stays `E2E Title`.
