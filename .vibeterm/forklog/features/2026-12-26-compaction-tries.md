# A failed compaction is tried again, then for the older part only

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `compaction-retry`
- First local commit: `TBD`
- Current local commit(s): `TBD`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: not checked. Upstream ends the turn when its compaction fails.

## Original request

Damian, passed on by the fork coordinator [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu):

> we have 'compact from here' already; if compaction fails due to context size, we should auto-retry once again (currently weirdly the system moves on and performs a turn, and then cmopacts again - it's not good), and if it fails again, then, we perform 'compact from here', using our new (in developemnt? already built? in your backlog?) subtask side compaction by jumping more backwards than from where it is failing now. two attempts (back, then even more back) if it fails. it's a perma fail, system question about error, ask ai for help configurable for this error type, and our meridian coordinator configured for us here.

## Release note

- A compaction that fails is tried again at once instead of after another step. If it fails again, only the older half of the conversation is compacted, then only the oldest quarter. What is newer stays word for word.
- When nothing helps and the model has already refused the conversation as too large, the session is paused and keeps its prompts. Before, the prompt got an error and had to be sent again.

## Rationale and constraints

- The tries are: the whole again, the older half, the oldest quarter. For a refusal for size, the up to three smaller requests of `SummaryRequest.summarize` belong to one try, and no later try starts with a larger request than the last one refused.
- Where to cut (`SummaryRequest.cutBack`): by the bytes the summarizer would read, counted from the oldest message. The last place with at most half, or a quarter, of them before it. Without such a place, the first one there is. Never between an input and the first step that answers it, which keeps a prompt with its answer and a command with its result. A step is one message, so a cut never goes into one. A try is left out when it would send what an earlier one sent.
- The size is the summarizer's, not the step's, because that is the request that failed. A tail that is still large is compacted again right after, from a shorter history.
- A cut goes through the existing `tail_start_id`, as "compact from here" does, with its note for the model. With a cut, a refused prompt is not asked a second time: it is in the kept part, and a continuation goes behind it.
- All tries write one summary message. A failed try leaves nothing in the conversation, and a kill between two tries reads like a kill during a summary.
- `SessionRetry.isFault`: the network, the provider, a login or an account. The processor has already waited and tried again by then. It ends the tries, is not announced to plugins, and leaves the turn to what it did before. The wait for these faults is built in `carry-on`.
- A person's prompt ends the tries when the turn can go on without the summary, as it ended the smaller requests before. A pause ends them always: a first try is the step at hand and may finish, a later one is stopped. The failed summary is then removed, so the request waits like one the pause came before. Its background snapshots lose their right to publish first (`discardSnapshots` in `processor.ts`): waiting for them could hold the pause for good, and one that failed on the removed message would fail the next tool.
- Canceled work that is still owed comes back with the person's prompt also when a refused machine step before it is compacted. Its continuation was left out there, because the refused prompt is asked again. That was so before, but a compaction that failed kept the debt, and a second try now makes more of them work. Plugins are not asked about it (`experimental.compaction.autocontinue`), as about other canceled work.
- An unpause with a chosen agent or model changes the waiting request and also the prompt its turn goes on with (`resumedInputs` in `prompt.ts`): when the compaction fails after the unpause, that prompt is answered, and before it kept the old agent.
- After the last try: without a refused step the turn goes on and compacting waits for growth (`compactAgainAt`), now for every reason but a fault, also in the next run. Whether the next step still fits is left to the provider, whose limit can differ from the configured one. If it refuses the step, that compaction gets its own tries, and then the session is paused (`client: "compaction"`). The request stays without a finish, so an unpause takes it up again.
- The finish of a summary is what makes the history start at it, so it is stored in the transaction that stores the kept part and the continuation (`Boundary.finish` in `compaction-continuation.ts`; the processor only reports it as `finished`). A summary without a finish is read by neither the model nor the summarizer (`withoutFailedCompactions`), whatever text a killed or stopped engine left in it. It is not deleted, because another run can still be storing it. A request is shown to the model only with its finished summary. A summary without any text is a failed try, as is one that broke off inside its text without a reason. A text left open by a stream that did give a reason is completed by plugins like any other. Before, a kill in between left a finished summary without its kept part, and the model no longer saw that part. With a cut that would be half the conversation.
- A refused prompt that a cut keeps is answered also when a plugin declines the continuation, as its replay without a cut is.
- When the last try has failed, a pause or a prompt that comes at that moment no longer changes the outcome: no try is left to end. A pause does not cut off the first request of the first try, as it cuts off no step, but it ends every later part of that summary. In a later try it also ends the plugins' preparation.
- The memory of a failed compaction covers every reason but a fault. Trying again at every wake would send each request again, and nothing is stuck: growth, `/compact`, an unpause and a refused step all start a new one.
- A failed summary no longer publishes `session.error` or sets the session idle by itself (`halt` in `processor.ts`). The compaction does so once, after its last try.
- A finished summary ends the turn for its own request, whatever reason the provider gave (`endsTurn` in `prompt.ts`). A second compaction of the same run therefore writes no continuation of its own, unless one that nothing has read is older than its request and gets summarized.
- `experimental.compaction.settled` tells plugins about the end, also when a cancel comes while a finished summary is being stored. Nothing waits for them. Vibeterm's compaction retention plugin answers it with a system question.

## Known limits

- A `/compact` that cut into a running turn, and whose engine is killed while it summarizes, is summarized by the next run without going on with that turn. This is older than the tries.
- A "compact from here" sent while the session is paused for want of room runs only behind the waiting request, so it does not help. The pause says what does.
- The tokens and cost of a summary that a pause removed are no longer in the session's totals, as with any removed message.
- `experimental.compaction.settled` calls can overlap: a plugin that takes long over a failure can still be at it when the next success is announced. `failedAt` tells which failure is meant.
- An image in the kept part is sent again. If it is what the provider refused, the next compaction covers it.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `TBD` | 2026-12-26 | see the release note | `tries`, `attempt` and `halt` in `compaction.ts`; `cutBack` in `summary-request.ts`; `isFault` in `retry.ts`; the branch after `compaction.process` and `failedCompaction` in `prompt.ts`; `experimental.compaction.settled` in `packages/plugin/src/index.ts` |

## Verification

- TBD

## Timeline

- 2026-12-26 [`ses_d4ef3007bffeDj0KQvPMJ0lQ5a`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d4ef3007bffeDj0KQvPMJ0lQ5a) - initial build.

## Current maintenance notes

- A compaction beside a running turn can use the same tries: `tries` needs only `attempt`, and `cutBack` only messages. It has to send its requests through `SummaryRequest.summarize` first.
