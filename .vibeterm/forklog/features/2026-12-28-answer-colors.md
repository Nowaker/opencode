# Colors in answers

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `answer-colors` (on `6b432bee62`)
- First local commit: `9bbc336e54`
- Current local commit(s): `9bbc336e54`, `6482cf7994`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: `f5019b302d`

## Original request

> you have no way to return a color here, right? vtps into opencode & omo fork coordinator for support of arbitrary tui colors, it should figure out what syntax should be advertised for it (in system prompt, i guess?) so it is markdown-ish. P3 priority.

`msg_29be4a79d001Z4qkat3yCwvvEP`, 2026-12-22. The coordinator approved the syntax on 2026-12-28.

## Release note

- The AI can color words in an answer: `[failed](color:red)`, with red, green, yellow, blue, purple, gray or `#rrggbb`.

## Rationale and constraints

- A markdown link, because everything that does not know it still shows the word: an older opencode as `failed (color:red)`, Portal and other markdown programs as the word. `[failed]{.red}` and HTML show their markup there.
- `syntax.answer_colors`, off by default. Off, the word is plain and the address stays hidden, so an answer written with colors reads well either way.
- Names take the theme color nearest to that hue, checked for a contrast of 3:1 with the background, else a fixed shade. A `#rrggbb` below 3:1 is drawn as plain text. An address that starts with `color:` and is no color stays an ordinary link with its address, on or off; Portal draws the plain word there.
- The model learns the syntax from Vibeterm's system prompt, not from opencode. That line goes in last, after Portal draws the colors, together with another change of the system prompt, since each change rewrites every session's prompt cache.
- Reasoning, `opencode run` and `--mini` do not draw the colors.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `9bbc336e54` | 2026-12-28 | `syntax.answer_colors` | `linkColor`, `_colorLinkHighlights` and the `link` case of `renderInlineToken` in `patches/@opentui%2Fcore@0.4.5.patch`; `answerColor` in `packages/tui/src/theme/answer-color.ts` |
| `6482cf7994` | 2026-12-29 | An address that starts with `color:` and is no color stays a link with its address, also with the setting off. It had lost both | `packages/tui/src/theme/answer-color.ts` |

## Verification

- `packages/tui`: `test/util/answer-color.test.ts` checks the five hues in every built-in theme, dark and light; `test/routes/session/answer-colors.test.tsx` runs the whole app on text, a heading, a list and a table, with copying and Find. With the Find, copy, `test/ui` and `test/util` tests 537 pass. `bun typecheck` clean.
- Manual surface, from source on the NAS in a throwaway tmux at 120 and 60 columns, on and off, and in the solarized theme.
- 2026-12-29, merged with `dev-nowaker` `3220680687`: `linkColor` now sits in `SpeechText`, so a summary's saved context has the colors too; contrast is measured by the `contrast` that landed meanwhile. A colored word inside a `key: value` line keeps its color, with a test in `yaml-text.test.tsx`.

## Timeline

- 2026-12-28 [`ses_d43c188a8ffenV6GHXnJLYDvMh`](https://portal.vibeterm.nas.ts.nowaker.net/session/ses_d43c188a8ffenV6GHXnJLYDvMh) - introduce.

## Current maintenance notes

- An opentui bump has to keep `linkColor` in `index.bun.js`, `index.node.js` and `renderables/Markdown.d.ts`.
