# A step says when Meridian left history out, and a compaction follows

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `omitted-history-next` (on `decc1c0296`), `omitted-history-on-esc` (on the ESC merge)
- First local commit: `78dd713806` (first written as `beb24a8267`)
- Current local commit(s): `78dd713806`, `aaf4c62a76`, `54f696cecd`, `5e00280824`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: not applicable, upstream has no Meridian

## Original request

TBD - the wording is in the messages of the fork coordinator [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu) to [`ses_d63614081ffe82fwaUbRl4Y8KI`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63614081ffe82fwaUbRl4Y8KI). In short: store what Meridian left out on the step, show one quiet line in the TUI, and make a compaction due at the next step boundary, not again directly after one.

## Release note

- When Meridian has to leave old messages out of a request, the step says how many the model did not get, and the session is compacted at the next step.

## Rationale and constraints

- Contract with Meridian: header `x-meridian-history-omitted: messages=2460;of=2770;tokens=1890000`, and for a Claude stream the comment `: meridian-history-omitted ...` directly before `message_start`. The comment wins, because a later try may leave out more. Unknown keys are skipped. Absent means that nothing is known to be left out. `/v1/chat/completions` and `/v1/responses` send only the header.
- The signal counts only from an answer that succeeded, for the attempt that is running, before its message starts, and with fewer messages left out than were sent.
- `historyOmitted` on the assistant message is set anew for each request and never sent to the model.
- No compaction follows when the first counted step on the same provider and model behind the newest summary was cut too: the conversation did not fit even then. After a failed compaction the conversation has to grow by a quarter of the limit first, as for the size trigger.
- What was left out for another provider or model does not count. A session switched to another provider is left out, as for the size trigger.
- A summary whose own request was cut is not accepted: it counts as refused for its size, up to three smaller requests follow, and after that the conversation stays as it is. OpenCode sends each part as one message, so current Meridian should never cut one.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `78dd713806` | 2026-12-23 | stored, shown and followed by a compaction | `parseOmitted`, `OMITTED_HEADER` and `Observer.omitted` in `packages/opencode/src/provider/meridian-timing.ts`; `historyOmitted` in `packages/schema/src/v1/session.ts`; `lostHistory` and `omittedDecision` in `prompt.ts`; `AssistantMessage` in `packages/tui/src/routes/session/index.tsx` |
| `5e00280824` | 2026-12-30 | OpenAPI snapshot | `packages/sdk/openapi.json` |
| `aaf4c62a76` | 2026-12-30 | after a rejection: which signal, summary and route count | `parseOmitted`, `comments` in `meridian-timing.ts`; `observeMeridian` in `processor.ts`; `lostHistory` in `prompt.ts` |
| `54f696cecd` | 2026-12-30 | after a rejection: a summary made from a cut conversation is refused | `send` in `packages/opencode/src/session/compaction.ts` |
| `596e26c2e9` | 2026-12-30 | after the review: the unused text of a cut summary goes, and the error names Meridian instead of media | the `too-large` branch in `packages/opencode/src/session/compaction.ts`; "never replaces a conversation ..." fails without it |

## Verification

- Before the rebase onto `decc1c0296`, on m4max: `processor-meridian.test.ts` 54 pass, and the trigger cases in `prompt.test.ts` pass.
- After the rebase, on mini at `9ab4d780f8`: `meridian-timing`, `processor-meridian`, `processor-effect`, `prompt`, `compaction`, `summary-request` and `pause` 621 pass, 2 skipped; the TUI's `test/routes/session` 437 pass. `bun typecheck` clean in `packages/opencode` and `packages/tui`.
- A second run of the SDK generators changes nothing.
- Against the Meridian that runs on nas (`8461cc30`), 2026-12-30, with Claude Haiku and a limit of 1,000,000 tokens in OpenCode's config, so that only Meridian saw the real 200,000: of 101 messages it left out 25, the first note among them. The step stored `{messages: 25, of: 101, tokens: 49656}`, the next prompt compacted the session once from the whole conversation, and the model then answered what only that first note said. A throwaway test did this with the real loop; it is not in the repository.
- On nas at `953beed261`: typecheck of all packages clean, the whole `prompt` 537 pass and 1 skipped, `compaction` 91 and 1 skipped, and 14 more Meridian and compaction files; 0 fail. `compaction` 91 pass at `596e26c2e9`.
- On nas, on the ESC merge: `meridian-timing` and `processor-meridian` 74 pass, `compaction` 91, the three cases in `prompt`, the TUI's `history-omitted` 1. The cases for another provider, for a kept older summary and for a cut summary each fail without their rule.

## Timeline

- 2026-12-23 [`ses_d63614081ffe82fwaUbRl4Y8KI`](../sessions/2026-12-23-omitted-history.md) - introduced; on 2026-12-30 moved onto the ESC merge, with the two fixes after the review and the trial.

## Current maintenance notes

- After a change of the field, regenerate the SDK types and `packages/sdk/openapi.json`; do not edit them.
