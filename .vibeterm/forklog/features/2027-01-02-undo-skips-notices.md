# Undo goes to the last prompt, not to a notice behind it

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch: `fix/undo-skips-notices`, written on `6fcdde15ce` and rebased onto `after-saturday` `a92b84f02d`, where undo and redo had been rebuilt
- First local commit: `1b90fc3881`
- Upstream: none, needs the user's word

## Release note

- `/undo` takes back your last prompt at the first try, also when background results came in after it. The notices go and come back with the prompt before them. Before, it took back the newest notice and put that text into the prompt box.
- An undone prompt that another session, a schedule or Portal sent comes back into the prompt box as its text alone, without the block that says who sent it. What you then edit and send is your own prompt.

## Original request

Assigned by the forks coordinator (`ses_d63d4bd4cffe1wuhnRs1HsBQAu`, 2027-01-02 12:35Z), after `ses_d62dc5dbcffe4NT1yWubfKxJjy` had found it while trying OMO's Stop fix:

> /undo, /undo-files and their keys go to the last message a PERSON sent, taking back everything after it, notices included. Decide that by the message's own record (synthetic, the notice metadata), never by its text. A prompt that another session or a schedule sent with wake=now isn't typed by a person either, but it did start the turn: treat it as an undo step of its own, so that one undo never takes back more than one turn that somebody asked for. If a session has only notices before the cut, say so instead of doing nothing. /redo steps the same way.

And on 2027-01-02 15:05Z:

> ANOTHER SESSION'S PROMPT PUT BACK INTO THE BOX: without the [vibeterm_metadata] block, only the text that session wrote. Same branch, own commit. What goes out after an edit is then the person's own prompt.

## Rationale and constraints

- The old rule, the last message with the role `user`, is from `96bdeb3c7b` (2025-10-31, "OpenTUI is here"). `23cc677108` and `7c38ab5dd3` rewrote the line and kept the rule. Neither says that a notice was meant to be a step.
- A step is what somebody asked for. That is a person's message, whether or not it started a turn, and a prompt of another session, a schedule or an app that asked for one. The server's `noReply` says whether a turn was asked for. On a row without that mark the delivery's `wake` field does.
- A notice is never a step, also when it started a turn. The word that a watched session finished has the same `call:` as a prompt from a session; its `job_id` tells them apart.
- What nothing proves to be a machine's counts as a person's. The worst case is then one undo too many to press, never two prompts gone at once. This holds for OMO's notices from before it marked them, and for a delivery whose stored record no longer fits its text.
- It differs from `nobodyTyped` in `sender.ts`, which asks who typed a message. A scheduled prompt was typed by nobody and is still a step.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `1b90fc3881` | 2027-01-02 | undo and redo step over notices | `isUndoStep` in `packages/tui/src/routes/session/undo-step.ts`; its two callers, `undo` and `session.redo`, in `routes/session/index.tsx`; `deliveryOf` and `answeredByAI` in `transcript-classifier.ts` |
| `fc5c80db75` | 2027-01-02 | the prompt box gets a delivery's text without its block, after an undo, and also after a revert or a fork from a message's menu and an unqueue. The fork list shows such a prompt by its text too. Only a block whose stored record still fits the text is left out; one that a person pasted stays | `sentText` in `packages/tui/src/routes/session/revert.ts`, used by `messagePrompt` |

## Verification

- `undo-notices.test.tsx`, the real TUI against a fake server: all 9 cases fail with the old rule and pass with the new one, with and without the bounded history. `undo-step.test.ts` covers the rule for each kind of message. The cases for the prompt box in `revert.test.ts` failed before `fc5c80db75`.
- The whole `packages/tui` suite on the rebased branch: 2859 pass, 1 skipped, 0 fail. All packages pass the typecheck of the pre-push hook.
- In a real tab on the desktop (2027-01-02), a Linux build of `fc5c80db75` (`1.19.6-vt-2698`) with OMO `88213d694a`, whose notices carry their mark, and a scripted model, each case once stopped with Esc and once with the abort behind Portal's Stop:
  - A background result was stored after the Stop. One `/undo` key put the person's prompt back into the box, `/redo` brought everything back, and a second undo reached the prompt again. No turn started in the 60 s after it, and the result came back once after the next message.
  - A prompt of another session started a turn, and a quiet message came after it. Two undos and two redos each moved by one prompt: the other session's, then the person's. Undone once more, the box held only that session's text; edited and sent, it was stored without a block and got its turn.
- The same two cases passed before the rebase on `c7e834f9b0` with OMO `8e9d46d9ca`, which still wrote its results in the older form.

## Current maintenance notes

- A new machine delivery that asks for work has to be added to `REQUESTS` in `undo-step.ts`. Otherwise undo passes over its turn.
- Portal's undo is a history of its own (`message-history.ts`) with Vibeterm's `humanPromptKind` as the rule. It passes over notices already, but also over prompts of other sessions and schedules, so there one undo can take back such a turn together with the person's before it. Not changed here.
