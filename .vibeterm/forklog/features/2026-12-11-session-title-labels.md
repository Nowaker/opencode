# Generated session titles: no leading label, no markup, the prompt as fallback

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `title-label-cleanup`, `title-markup-fallback`
- First local commit: `e45de5ba816`
- Current local commit(s): `e45de5ba816`, `c52657c024`
- Upstream base when introduced: `006d837c50` (upstream `v1`, `v1.19.5`)
- Last checked against upstream: `006d837c50`

## Original request

Mark, relayed from Portal session `ses_d9a9d719fffeOrF1ANFTNgbdj9`:

> We should never have a session named title like that. Title can be in the name if it relates, just dont have it start like Title

Then, about a session titled `<invoke_tool>`:

> lets do that recommendation, have it fall back to the first line of your prompt

## Goals

- A generated session title never starts with a label such as `Title:`, `**Title:**`, `**Title: ...**`, `Session title:`, `Conversation title:`, `Generate Thread Title:` or `Generating a title:`; bold and quotes left around the real title go with it.
- "title" stays when it is part of the name ("Title bar layout fix", "Fix page title rendering").
- A line that is only markup (`<invoke_tool>`, `</invoke_tool>`, `<invoke_tool name="read">`, `<reasoning_effort>5</reasoning_effort>`, `<parameter name="path">report.md</parameter>`, several tags) is never a title; a title that mentions a tag among other words ("HTML <title> tag audit", "Fix <Button> focus ring") stays unchanged.
- When the model's answer has no usable line (empty, label-only, only markup), the session is named from the first usable line of the user's first prompt, after its Vibeterm delivery head. When the prompt has none either (attachments only), the session keeps its default title.

## Non-goals

- Changing the title prompt or model choice.
- Model narration that carries no label ("Generating a title for the MR review request.") stays as generated.
- A failed title request (provider error after the call's 2 retries) still sets no title; the fallback covers only an unusable answer.

## Rationale and constraints

- `SessionPrompt.ensureTitle` took the first non-empty line of the title model's answer verbatim. On this Mac 15 of 2,282 top-level sessions (11 of 856 since 2026-11-01) were saved with a label, all on `anthropic/claude-opus-5-5` sessions whose title model was the newest claude-haiku picked by `getSmallModel`.
- A label is a line-leading run of at most three words ending in the word "title", then a colon, with optional bold around it. The three-word bound keeps a real name with a later "title:" intact; no stored title on this Mac matched the rule without being a label.
- A quoted segment followed by narration after a label is left as is: taking only the quoted part would cut real titles such as `"npm ci" fails on CI`.
- The title agent has no tools, so a model sometimes writes a tool call or a setting as text: `<invoke_tool>` (ses_d99cf785effeLUiCxxrT5Z9UzE, 2026-12-11), `<function_calls>` (ses_f11bf69c8ffeLW12ve0AGK8xnU), `<reasoning_effort>5</reasoning_effort>` (ses_dd206b5d2ffeOii4GggueKt9fV). A line is markup only when nothing with a letter or digit is left after removing every element with plain text inside (`<a ...>text</a>`, repeated for nesting) and then every remaining tag (`<name ...>`, `</name>`, `<name/>`). An answer that is one element around a real title (`<title>Repair the cache</title>`) therefore also counts as markup and falls back to the prompt.
- Skipping alone is not enough: `ensureTitle` runs only while the session has exactly one real user message, so a skipped answer would keep `New session - <date>` for good, and Portal shows such a session as "Pending: <prompt>".
- The prompt used is what the title model was sent: non-synthetic, non-ignored text parts of the first real user message, or its subtask prompts when it has only subtasks. A Vibeterm delivery starts with `[vibeterm_metadata]` blocks and a `---` rule, read by `splitVibetermHead`, which moved from the TUI to `packages/core/src/util/vibeterm-head.ts` so both use one reader. The chosen line goes through the same label and wrapper stripping, has its whitespace collapsed and is cut at 100 characters.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `e45de5ba816` | 2026-12-11 | One cleanup for title model output; `ensureTitle` saves only its result | `SessionTitle.clean` in `packages/opencode/src/session/title.ts`; its call in `SessionPrompt.ensureTitle` |
| `c52657c024` | 2026-12-11 | Markup-only lines skipped; the prompt's first usable line names the session when the answer has none; `splitVibetermHead` shared from core | `SessionTitle.clean(answer, prompt)`; `prompt` in `SessionPrompt.ensureTitle`; `splitVibetermHead`/`LEADING_BLOCK` in `packages/core/src/util/vibeterm-head.ts` |

## Verification

- `bun run test test/session/title.test.ts test/session/prompt-title.test.ts test/session/title-generation.test.ts test/session/meridian-purpose.test.ts` (packages/opencode) - 47 pass, 0 fail at `e45de5ba816`; 76 pass, 0 fail at `c52657c024`.
- With `ensureTitle` reverted to a plain trim, the `prompt-title.test.ts` label case failed with `Received: "**Title:** "Repair the cache""`, so it checks the real prompt path.
- With `title.ts` and `prompt.ts` set back to `e0ba7a38fe`, both markup cases in `prompt-title.test.ts` failed (`Received: "<invoke_tool>"` and `Received: "<invoke_tool name="read">"`, 4 pass / 2 fail); with them restored, all pass.
- `bun typecheck` in packages/core, packages/tui and packages/opencode - exit 0.

## Timeline

- 2026-12-11 [`ses_d9a924d9bffea1T38amS7HeZHb`](../sessions/2026-12-11-session-title-labels.md) - initial build.
- 2026-12-11 [`ses_d99b50652ffeiAcyZrjP0tdem4`](../sessions/2026-12-11-session-title-markup.md) - markup-only answers skipped, prompt fallback.

## Current maintenance notes

- `ensureTitle` is the only title generator on v1. The v2 runner has no title step yet (`packages/core/src/session/runner/llm.ts`, "Update title" checklist item); when it gets one, it must use `SessionTitle.clean` (or a core copy of it) too, with the prompt fallback.
- `TestLLMServer.title(value)` sets the fixture's reply to title requests; the default stays `E2E Title`.
- A title request that fails (`Effect.orDie` on the stream) is a defect, which the caller's `Effect.ignore` does not catch; the forked title fiber ends and no title is set. That path is unchanged.
