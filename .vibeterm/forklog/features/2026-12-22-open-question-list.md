# Open questions at the end of an answer are drawn as a list

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `question-list`
- First local commit: `b5722aae1b`
- Current local commit(s): `b5722aae1b`, `e62ce538fc`, `7720058ab8`, `4170bd8ca0`
- Upstream base when introduced: `f5019b302d` (upstream `v1`)
- Last checked against upstream: `f5019b302d`
- Upstream: none. The block is written by Vibeterm.

## Original request

Damian, answering `qst_29d314a79001Rf3mmlUiPxt4S1`:

> maybe we could introduce some automation here - the final ai answer gets them injected automatically at the end, as a simple list, and it's how the ai will see in the subsequent prompt as its own answer:
> [...]
> while the user sees it as:
>
> Questions:
> 1. qst_123456 Repeating open questions
> 2. qst_bcdbcd Answers after compaction
> 3. qst_djjddd Something something (subagent: ses_123456)
> 4. qdt_122333 ddddcd (ses_444222)  <- for questions that are exposed in another question, i think such an option exists, ignore otherwise
>
> with qstids and sesids clickable in tui in portal to open the qst.

And on `qst_29d4b3b2b001G4UCytwGnb5bMQ`:

> maybe we list NEW questions only, since last time listed.

## Goals

- A `<!-- vibeterm-questions:begin -->` ... `<!-- vibeterm-questions:end -->` block that ends an assistant text is drawn as a numbered "Questions:" list with full, clickable IDs.
- Copy, export and Find use the list, not the markers.

## Non-goals

- Writing the block, or deciding which questions are new. The spawn plugin in opencode-tools does both.
- Hiding the block from the model: it stays in history as part of the answer.

## Rationale and constraints

- `/global/health` reports `openQuestionList: 1`. The plugin writes the block only for an engine that reports it, so an older TUI never shows raw markers.
- The parser reads from the end of the text, so an earlier or quoted block cannot spoil the real one, and long runs of newlines stay cheap. A block that is malformed or not at the end stays as written.
- Nothing proves who wrote a block: a model can write a well-formed one, which gives it no more authority than typing the list.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `b5722aae1b` | 2026-12-22 | the list, its copy, export and Find text, the health field and the SDK types | `packages/tui/src/util/open-questions.ts`; `TextPart` in `routes/session/index.tsx`; `assistantBodySources` (`find-projection.ts`); `openQuestionList` in `/global/health` |
| `e62ce538fc` | 2026-12-22 | parse from the last block with the Tools line rules; titles localize times | `splitOpenQuestions` |
| `7720058ab8` | 2026-12-22 | test that Message Actions copies the list | `text()` in `dialog-message.tsx` |
| `4170bd8ca0` | 2026-12-22 | a title ending with the begin marker does not hide the list; the opening marker is the last one that starts its line, as in the Tools parser | `splitOpenQuestions` |

## Verification

- Landing, on the tree with the queued-prompt order: `tsgo --noEmit` in `packages/tui` clean; both open-questions files 8 pass, automatic-input-view and chat-find 16 pass, message-actions 9 pass, 0 fail.
- Reviewed twice by oracle, accepted: [`ses_d6208a07cffeqIdqL7iMryANG5`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d6208a07cffeqIdqL7iMryANG5).
- Manual surface: not tried in a real tab before landing.

## Timeline

- 2026-12-22 [`ses_d63b75b4fffe55RYk6tGVpL6ds`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d63b75b4fffe55RYk6tGVpL6ds) - initial build.
- 2026-12-22 [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu) - reviewed and landed.

## Current maintenance notes

- `open-questions.ts` must accept the same blocks as opencode-tools `_lib/vibeterm-questions/open-list.ts`. Change both together.
- Keep both calls in `text()`: `shownOpenQuestions(AutomaticInput.copyText(...))`.
- `packages/sdk/openapi.json` lacks `openQuestionList`, as it already lacked `messageCut`.
