# A very long session can be compacted

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `fit-summary-request`
- First local commit: `d90e338280`
- Current local commit(s): `d90e338280`, `dfe46e8a47`, `ed0014a2fd`, `72d50ae850`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: not checked. Upstream sends the whole conversation too.

## Original request

From the fork coordinator [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu), about `ses_d67c4b9c2ffe56fz3ZmDDtUPO6`, whose summary Claude refused five times on 2026-12-23:

> The summary request is sized before it is sent and always fits the model that writes it: shorten or leave out old tool output first, never a person's prompts, and say in the summary what was left out. If it still doesn't fit, summarize in parts. After a refusal for size, the next try is a smaller request, never the same one. [...] The start of an automatic compaction also takes the size of the summary request into account, not only the last step's count.

## Release note

- A very long session can be compacted. Before, its summary could be refused at every try.
- A session is compacted before its history gets too large to summarize, also after switching between Claude accounts or models.

## Rationale and constraints

- The limit is `usable()` for the model that writes the summary, at 2 bytes a token for Claude and 3 for others (`density`; Claude goes by the package or the model's name). A provider switch has its own numbers, because a wrong guess there costs a turn. A guess that is too high costs one refused request.
- Shortening stops as soon as the request fits. Order: tool results, tool inputs, reasoning, messages from agents and tools, each from the oldest on. What a person or the assistant wrote is never shortened, only split across parts.
- Who wrote a user text is decided per text by `senderOf` (`sender.ts`), from the provenance bound to it and the TUI's list of Vibeterm deliveries. Answers, Portal prompts, voice and forwarded questions are a person's. Everything unknown stays whole: a sender not on the list, a prompt or a note from a shell, a text its record no longer fits, a quoted OMO notice. So do a session's own assignment and notices that repeat a person's words. `isMachineInput` answers another question, whose profile counts, and is not used here.
- A shortened message from an agent names its sender and the ID it is stored under, and shows the start of its body instead of the metadata block.
- More than 20 requests are not sent. The error says so.
- Parts: each one updates the summary of those before it. A part that is not the last leaves no finish and no text on the summary message, so a kill in between leaves the compaction still to be done. Plugins complete only the last text, because Vibeterm's ledger is attached once.
- A smaller request is scaled by the token counts in the refusal, or halved without them. Below 4,000 bytes of conversation there is none: size was not the problem.
- A person's prompt, also one that Vibeterm delivers, stops the smaller requests only when the compaction was automatic and the turn can go on without it. The caller says that it cannot (`needed`), as after a refused step. The summary message then says that it was put off, and no abort is announced.
- A failed compaction is read back from the stored messages at the start of a run (`failedCompaction`), so a wake does not send every request again. Only one refused for its size or put off for a person's message counts (`PUT_OFF`). Any other failure, such as an outage, lasts one run. A run that an unpause starts tries once more, as before.
- The second trigger measures the request before anything is shortened, and needs a quarter of the limit to be new since the last summary, or since a failed try. A session switched to another provider is left out, as it would be paused for it.
- Meridian drops the oldest messages when it has to send a conversation again and Claude refuses it. That kept the token count of the session above at about 380,000 while its history grew to 4.9 MB. Its owner has the numbers.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `d90e338280` | 2026-12-23 | sized, split and repeated summary requests, second trigger, "part 2 of 3" beside the spinner | `packages/opencode/src/session/summary-request.ts`; `requestLimit`, `outgrown` and `summarized` in `compaction.ts`; `draft` and `overflow` in `processor.ts`; `summaryDecision` in `prompt.ts` |
| `dfe46e8a47` | 2026-12-23 | a part says that the rest follows | `MORE_FOLLOWS` in `summary-request.ts` |
| `ed0014a2fd` | 2026-12-23 | only known machines' texts are shortened; put-off, failed and too long compactions | `packages/opencode/src/session/sender.ts`; `isPersonsInput` in `compaction-continuation.ts`; `needed` in `compaction.ts`; `dropped` in `processor.ts`; `failedCompaction` in `prompt.ts` |
| `72d50ae850` | 2026-12-23 | only failures for size are remembered; OMO's marker counts only at a notice's end; delivery list updated | `failedCompaction` in `prompt.ts`; `KEPT_WHOLE`, `NEEDS_SENDER` and `OMO_NOTICE` in `sender.ts` |
| `85f6d7ae58` | 2026-12-30 | a failed compaction counts for the model it ran on, not for the one its request names | `failedCompaction` and the check behind `readFailure` in `prompt.ts`; "a compaction that failed counts for the model it ran on ..." fails without it |

## Verification

- The session above, from a copy of its stored messages: 4.9 MB become one request of 1.69 MB. The second trigger would have fired at 22:48Z on 2026-12-22, 16 hours before the first refusal. Measuring takes 8 ms on the first step of a run and 0.2 ms on later ones (mini, 6,459 parts).
- `summary-request.test.ts` (12), `compaction.test.ts` (7 new) and `prompt.test.ts` (3 new). The new cases failed before, except the one that a large summary does not start the next compaction and the one for ESC, which was written afterwards and found a fault.
- After `ed0014a2fd`: `compaction`, `prompt`, `summary-request`, `processor-effect`, `auto-switch-v1-matrix`, `auto-switch-budget` and `pause` on m4max, 600 pass and 2 skipped. The new cases for a needed compaction, a put-off one and a stored failure fail with their line turned off.
- After `72d50ae850`: the same seven files on m4max, 608 pass and 2 skipped. The case for a failure with another reason fails with the old `failedCompaction`.
- At `ed0014a2fd`, `senderOf` over the user texts of m4max's 300 newest sessions: all 376 bound answers and 255 Portal prompts are a person's, and no shortened text shows a metadata block.
- Claude Haiku 5.5 through Meridian, with its limit set to 32,000 tokens and a pasted log of 92 KB holding one word to remember in each third: three requests, one finished summary with all three words, and the spinner's stage named the parts. The first run read "1 of 2", then "2 of 3": the count is an estimate, as the summary of the parts before takes room too. A session above Claude's real limit was not tried.

## Timeline

- 2026-12-23 [`ses_d63614081ffe82fwaUbRl4Y8KI`](../sessions/2026-12-23-summary-request-fits.md) - introduced.

## Current maintenance notes

- `packages/tui/src/util/content-class/deliveries.ts` is a byte copy of opencode-tools' list, pinned by a hash in `content-class.test.ts`. A sender missing there is never shortened. Before adding one that can repeat a person's words, put it into `KEPT_WHOLE`.
- The compaction that runs beside a turn builds its own request. It has to go through `SummaryRequest.summarize` too when it lands.
- `segments` replaces upstream's `serialize`. On a bump, carry a change of that function over.
