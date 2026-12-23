# A turn that grew too large is summarized with its tools

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `overflow-keeps-tools` (on `95df0e9307`)
- First local commit: `06be22d96e`
- Current local commit(s): `06be22d96e`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: not checked. The old behavior comes from upstream.

## Original request

Review of [the retry in a new step](./2026-12-23-retry-after-tool-ran.md): an overflow compaction summarizes only what came before the last prompt, so the turn's finished tools vanish. The forks coordinator `ses_d63d4bd4cffe1wuhnRs1HsBQAu` made it a P1 and approved the approach before it was built.

## Release note

- When a turn outgrows the model after its tools have run, the AI goes on from what they did instead of starting your prompt over.

## Rationale and constraints

- `overflow` marks a compaction the provider forced by refusing a step. Its prompt is asked again, with media replaced by a placeholder, only while nothing would be lost by that: no tool of a later step may have run (`mayHaveRun`), and all input that came in since waits for a turn of its own (`profileDeferred`).
- Otherwise there is no replay: everything is summarized, the usual tail stays, and the ordinary continuation follows. The takeover rule for prompts around a compaction applies unchanged.
- The prompt is the one the refused step answered, not the last user message.
- The prompt is not repeated behind the summary then. It is in the summary request in full, or in the tail.
- It does not loop: the tail counts embedded media by their size, so a large image cannot stay in it.
- The text about large media attachments is written only when the summarized part has media. The plugin hook `experimental.compaction.autocontinue` still gets `overflow` for both.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `06be22d96e` | 2026-12-23 | Replay only while nothing is lost by it | `overflow` branch of `processCompaction` and `hasMedia` in `packages/opencode/src/session/compaction.ts`; `tooLarge` in `compaction-continuation.ts` |

## Verification

- `prompt.test.ts` (`grew too large`): a command runs, the next step is refused with 413. The command runs once, its result and the whole prompt are in the summary request, and the turn goes on. Also a large image, a prompt read mid-turn, a prompt for another model that takes over, a notice and a background result behind the prompt. `compaction.test.ts`: the text with and without media.
- Before the change these failed: tools, large image, other model and notice. The mid-turn prompt already worked. The background result failed in an earlier form of this change.
- Taking out a rule makes a test for it fail.
- On m4max: `prompt` and `compaction` 350 pass, `pause` with `compaction` 167; `bun typecheck` clean. Not tried against a real provider.

## Timeline

- 2026-12-23 [`ses_d63b75b4fffe55RYk6tGVpL6ds`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d63b75b4fffe55RYk6tGVpL6ds) - written.
