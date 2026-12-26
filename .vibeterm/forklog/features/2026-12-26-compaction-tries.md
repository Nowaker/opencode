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
- A person's prompt ends the tries when the turn can go on without the summary, as it ended the smaller requests before. A pause ends them always: a first try is the step at hand and may finish, a later one is stopped. The failed summary is then removed, so the request waits like one the pause came before.
- After the last try: without a refused step the turn goes on and compacting waits for growth (`compactAgainAt`), now for every reason but a fault, also in the next run. Whether the next step still fits is left to the provider, whose limit can differ from the configured one. If it refuses the step, that compaction gets its own tries, and then the session is paused (`client: "compaction"`). The request stays without a finish, so an unpause takes it up again.
- A failed summary no longer publishes `session.error` or sets the session idle by itself (`halt` in `processor.ts`). The compaction does so once, after its last try.
- `experimental.compaction.settled` tells plugins about the end. Vibeterm's compaction retention plugin answers it with a system question.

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
