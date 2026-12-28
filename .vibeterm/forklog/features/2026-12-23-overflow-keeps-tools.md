# A turn that grew too large is summarized with its tools

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `overflow-keeps-tools` (on `95df0e9307`), `overflow-followups`, `retry-followups`, `final-step-after-compact` (on `e351c93275`), `overflow-gives-up` (on that)
- First local commit: `06be22d96e`
- Current local commit(s): `06be22d96e`, `a1fc93f3ee`, `76df968721`, `eda08fe09d`, `5935962fb2`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: not checked. The old behavior comes from upstream.

## Original request

Review of [the retry in a new step](./2026-12-23-retry-after-tool-ran.md): an overflow compaction summarizes only what came before the last prompt, so the turn's finished tools vanish. The forks coordinator `ses_d63d4bd4cffe1wuhnRs1HsBQAu` made it a P1 and approved the approach before it was built.

## Release note

- When a turn outgrows the model after its tools have run, the AI goes on from what they did instead of starting your prompt over.
- After an automatic compaction, a turn keeps the answer format, the system text and the one-turn model its prompt asked for.
- After a structured answer, your next prompt on another model is answered.
- A prompt that still does not fit after two compactions ends with an error that says what to do. Before, the session kept compacting, and each round cost a summary.
- A subagent you compact while it writes its last step still hands its answer to its parent. Before, the parent was told that it had stopped before it was finished.

## Rationale and constraints

- `overflow` marks a compaction the provider forced by refusing a step. The prompt that step answered is asked again, with media replaced by a placeholder, when none of its own steps (`parentID`) may have run a tool (`mayHaveRun`). Everything else is summarized, so a background result behind it or the turn before it is not lost.
- A prompt that is asked again gets no kept tail. The tail reaches from its start up to the compaction, and with it the prompt was sent twice, once with the image it had been refused for.
- Otherwise there is no replay: everything is summarized, the usual tail stays, and the ordinary continuation follows. The takeover rule for prompts around a compaction applies unchanged.
- That prompt is not always the last user message: a prompt for another model or a notice can stand behind it.
- The prompt is not repeated behind the summary then. It is in the summary request in full, or in the tail.
- The tail counts embedded media by their size, so a large image cannot stay in it and be refused again.
- What a compaction cannot remove (system prompt, tools, a wrong limit) is refused every time. So a third refusal without an answered step since the first ends the prompt (`overflows` in `runLoop`). Each prompt has a count of its own, under its new ID when a compaction asks it again or moves it: one that came in meanwhile was never compacted, and two that never fit would otherwise take turns forever. A continuation counts on from the prompt refused last. An answered step, or a prompt that is given up, clears all counts. They live in the run: a restart starts them again, and so does an unpause, except of a subagent paused through its parent, whose run waits and keeps them.
- The text about large media attachments is written only when media are most of the summarized part, by the length of their data; one behind a link counts as large. The plugin hook `experimental.compaction.autocontinue` still gets `overflow` for both.
- The continuation after any automatic compaction carries `promptOptions`, `format` and `system` of the interrupted prompt (`asked`), unless another prompt takes the work over or the turn was already finished. A one-turn prompt also keeps its own agent and model; every other one goes on on the session's chosen profile.
- A step with a structured answer has `finish: "tool-calls"`, but its turn is over (`endsTurn`).
- When the summary fails too, the error says that the work of the turn's tools is kept.
- A summary as the last message of a subagent is an error for its parent while the turn was still open. It happens when a plugin turns the continuation off.
- A `/compact` asked for during the last step runs behind it. The run then returns that step instead of the summary (`turnResult`), also when the summary failed. It does not when a prompt or a background result stands between the two: that one is unanswered, and the step belongs to the prompt before it.
- The task tool names the same step on the result it delivers. Another engine that takes the subagent up again compares that ID to see that the parent has the result.
- A step with an error is finished business, so `asked` takes nothing from its prompt.
- `Session.updateMessage` turns a stored `format` back into an instance of its class, which the event schema demands. Without that, storing such a prompt again failed and ended the turn.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `06be22d96e` | 2026-12-23 | Replay only while nothing is lost by it | `overflow` branch of `processCompaction` and `hasMedia` in `packages/opencode/src/session/compaction.ts`; `tooLarge` in `compaction-continuation.ts` |
| `a1fc93f3ee` | 2026-12-23 | Own steps decide, no tail for a repeated prompt, the continuation carries format, system text and one-turn model | `own`, `asked` in `compaction.ts`; `Asked`, `writeContinuation` in `compaction-continuation.ts`; `userOf` in `prompt.ts`; `decodeFormat` in `session.ts` |
| `76df968721` | 2026-12-23 | Structured answers end their turn; the gaps the reviews found | `endsTurn` in `prompt.ts`; `mostlyMedia` in `compaction.ts`; `outcome` in `background-task.ts` |
| `eda08fe09d` | 2026-12-26 | The step in front of a summary is the turn's answer; nothing is taken from a failed prompt | `turnResult` and the `asked` argument in `prompt.ts`; `reported` in `packages/opencode/src/tool/task.ts` |
| `5935962fb2` | 2026-12-26 | Two compactions without an answered step between them are the limit | `overflows` and `tooLarge` in `prompt.ts` |
| the commit that adds this row | 2026-12-28 | The limit counts for each prompt, not for the run; found by the outside review | `overflows` in `prompt.ts`; `onReplayed` in `compaction-continuation.ts` |

## Verification

- `prompt.test.ts` (`grew too large`): a command runs, the next step is refused with 413. The command runs once, its result and the whole prompt are in the summary request, and the turn goes on. Also a large image, a prompt read mid-turn, a prompt for another model that takes over, a notice and a background result behind the prompt. `compaction.test.ts`: the text with and without media.
- Before the first commit these failed: tools, large image, other model and notice. The mid-turn prompt already worked. The background result failed in an earlier form of this change.
- Second commit: a prompt that waited behind another one's tools and is refused on its first step, an image refused with an earlier turn in the tail, and a one-turn prompt with system text, with and without a format, after an ordinary compaction and after a refusal. All failed before.
- Taking out a rule makes a test for it fail.
- `eda08fe09d`, on m4max: `prompt` 346 pass, `task` 24, the subagent tests of `pause` 31. The new tests fail without the change: an answer in front of a summary that succeeds or fails, a background result that was not read, the ID on the delivered result, and a background turn behind a failed prompt.
- `5935962fb2`: a turn refused every time, with and without a tool before it, ends after two compactions, and the next prompt is answered; before, it went on for as long as the test server refused. A turn with an answered step between its compactions may have three.
- The picture sent during another prompt's second compaction is refused once, compacted and answered. Two prompts that never fit, on one model or two, end after five refusals and four summaries: both callers get the error, and both prompts are in the last request. Traced on the NAS; with one count for the run's last prompt (`78dd3e063a`) they took turns for as long as the test server refused.
- On m4max, second commit: `prompt` and `compaction` 356 pass and one failed, the test that downloads from npm and is fixed on `prompt-tests-without-npm`; `pause` and `processor-effect` 113, `message-v2` and `auto-switch-v1-matrix` 96, structured output 23; `bun typecheck` clean. Not tried against a real provider.

## Timeline

- 2026-12-23 [`ses_d63b75b4fffe55RYk6tGVpL6ds`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d63b75b4fffe55RYk6tGVpL6ds) - written; the answer in front of a summary added on 2026-12-26.
