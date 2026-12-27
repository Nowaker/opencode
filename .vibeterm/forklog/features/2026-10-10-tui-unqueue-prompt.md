# Unqueue a prompt waiting behind the running turn

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `revert-modes`; upstream `v1-unqueue-prompt`
- First local commit: `ddfb911883`
- Current local commit(s): `ddfb911883`, `296a2bf922`, `f1b56629d5`
- Upstream base when introduced: `907b3bc518` (upstream `dev`, contains `v1.18.34`)
- Last checked against upstream: `dfb56f76c7` (upstream `v1`, contains `v1.19.0`)
- Upstream: PR [#54437](https://github.com/anomalyco/opencode/pull/54437) (`v1-unqueue-prompt`, `d86f7b11ea`), stacked on #54436. **Needs a v2 port later.**

## Original request

Assigned by coordinator `ses_ef8235798ffejGr4sa22eXmVNv` as item 29, quoting
the user:

> another issue to tackle is reverting of a QUEUED message when ai turn is
> active. it doesn't work at all. reverting it just gets you its text into the
> prompt field, and the old one still remains queued. this is bullshit. a
> queued message should be immediately dropped from the queue, if the turn
> still hasn't reached it (or refused a revert if it was picked up in race
> conditions between user wanting to revert and opencode running the queue),
> without stopping any turns, of course. this action should probably be called
> 'unsubmit' or 'unqueue', to distinguish it from actual reverts.

## Goals

- "Unqueue" on a QUEUED prompt removes it and puts its text and attachments
  back in the composer, without aborting the running turn.
- A prompt the turn already read is refused with a notice; nothing changes.
- After a successful unqueue the prompt never runs.

## Non-goals

- No change to how prompts are queued or picked up.
- In a paused session at rest, a prompt from before the pause can't be taken back: the pause doesn't hold it, it belongs to the stopped turn.
- A prompt waiting behind a `!` shell run has no loop to withdraw it from and
  is refused as `idle`.

## Rationale and constraints

- A v1 queued prompt is a stored user message; the loop picks it up when a
  step's `filterCompactedEffect` read includes it. Revert on it hit
  `assertNotBusy` (409, ignored) while the TUI still filled the composer.
- `runs` in `SessionPrompt` keeps per running loop the prompts read (`seen`)
  and withdrawn. `pickUp` filters and records in one synchronous step after
  the read; `unqueue` checks and withdraws in another, so a prompt is read or
  withdrawn, never both. A prompt a reply already answered is refused
  (`idle`) by `MessageV2.answered`, the TUI badge rule: an assistant message
  answers it or a newer user message. A prompt compacted out of the history
  counts as answered, so compacted-away history is never deleted. A prompt
  older than the running turn is not refused for its age: a turn can hold one
  back unread (another profile's cohort, a pinned input).
- The history read in `unqueue` yields, so it checks the run captured
  before the read and reads again if another run took over. Withdrawals are
  kept per session across runs (`withdrawals`), so a deletion committing
  after its run ended stays hidden from the next run's read.
- A compaction step hands the summarizer the stored history, wider than its
  projection, so it marks every prompt in it as read (`pickUp(run, history)`)
  before yielding; unqueue then refuses those as `started`.
- A summary counts as answering every prompt stored before it, though its
  parent is the compaction marker: compaction re-stores held prompts after
  the summary, so anything older than a summary was summarized.
- A prompt that the session's pause holds (`metadata.pause.held`) can be taken back without a run. The pause stays without it, also after the last one: whoever paused the session ends the pause. The run's `seen`, the session's home and whether its history is protected are checked in the transaction that deletes the prompt.
- A pause that this or another living engine is lifting holds nothing that can be taken back this way: the ordinary path with the run decides. Before the run exists the answer is `idle`, before it has read the prompt it is removed, and afterwards the answer is `started`. No pause stays behind in any of them. If the engine that lifted it is gone, the prompt can be taken back, and the repeated unpause ends the pause.
- The fork restores into the composer with item 22's `mergeFailedPrompt`
  (above typed text, `--` separator). Upstream lacks it, so PR #54437 stashes
  the typed text instead.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `ddfb911883` | 2026-10-10 | Unqueue route, loop pickup guard, `PromptNotQueuedError`, TUI "Unqueue" action and composer restore, docs | `SessionPrompt.unqueue`, `runs`/`tracked`/`pickUp` in `packages/opencode/src/session/prompt.ts`; `POST /session/:id/message/:messageID/unqueue` (`session.unqueue`); `PromptNotQueuedError` in `httpapi/errors.ts`; `DialogMessage` `queued`/`restorePrompt`; generated `session.unqueue` |
| `296a2bf922` | 2026-12-17 | Unqueue accepts a prompt held unread behind a turn that started after it; "already read" follows the TUI badge rule instead of the run's start time | `MessageV2.answered` in `packages/opencode/src/session/message-v2.ts`; `SessionPrompt.unqueue` |
| `f1b56629d5` | 2026-12-26 | A prompt that a pause holds can be taken back at rest | `unhold` and `unqueue` in `prompt.ts`; `queued` in `packages/tui/src/routes/session/index.tsx` |

## Verification

Session [`ses_ed759a0b4ffeCubC9xxc8hYgHY`](../sessions/2026-10-10-revert-unqueue.md):

- `bun test test/session/prompt.test.ts -t unqueue` (packages/opencode) -
  4 pass: removed before pickup and never sent; refused `started` after
  pickup and answered once; refused `idle`; the race over 24 rounds (unqueue
  0-46 ms after releasing the turn), three runs 17/7, 10/14, 12/12 removed vs
  refused, every round consistent.
- `bun test test/server/httpapi-session.test.ts -t unqueue` - 404 unknown,
  409 `PromptNotQueuedError` `idle`.
- Real PTY (throwaway tmux socket, fake provider streaming 24 s): QUEUED
  prompt, "Unqueue" as the first action, prompt gone from the database and
  back above "new draft" with the `--` separator, turn streamed on to
  completion, provider log shows no request carrying it.

## Timeline

- 2026-10-10 [`ses_ed759a0b4ffeCubC9xxc8hYgHY`](../sessions/2026-10-10-revert-unqueue.md) -
  initial build, upstream PR #54437, installed on desktop and m4max.
  Evidence: `ddfb911883`.
- 2026-10-11 [`ses_ed5f9f826ffeno6fI51rL96d5Q`](../sessions/2026-10-11-upstream-v1-19.md) -
  rebased unchanged onto upstream `v1` `dfb56f76c7` (`v1.19.0`).
  Evidence: patch-identical in `git range-diff`; that session's gates.
- 2026-10-12 [`ses_ece4671adffe4Y4d8Yv35NSjXh`](../sessions/2026-10-12-v1-v2-patch-rig.md) -
  rig run: `v1-unqueue-prompt` applies on `v1.19.0`; v2 superseded: the Queued prompts dialog on `github/dev` has "undo" (`queued_prompt.undo`), which cancels the prompt and returns it to the prompt box. See the [matrix](../README.md#tui-patches-on-v1-and-v2).

- 2026-12-17 [`ses_ef8235798ffejGr4sa22eXmVNv`](../sessions/2026-12-17-unqueue-held-prompt.md) -
  unqueue of a QUEUED prompt held behind another profile's turn was refused
  as "not queued behind a running turn"; fixed by `MessageV2.answered`.
  Evidence: `296a2bf922`.
- 2026-12-26 `ses_d61397930ffeCRDTK1d1Eim3W8` for coordinator `ses_d6467fdc0ffeY32nimoecUgT9m` - prompts held by a pause. On m4max: `test/session/pause.test.ts` 181 pass, `test/session/prompt.test.ts -t unqueue` 5 pass, the TUI's `automatic-input-view.test.tsx` 9 pass, the route over HTTP. Not run: type check, larger suites, a real TUI. Evidence: `f1b56629d5`.
- 2026-12-27 [`ses_d4c0733a9ffeX8w47sxaISMSgF`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d4c0733a9ffeX8w47sxaISMSgF) - the generated client (`10c7115b03`). [The suite on GitHub](https://github.com/Nowaker/opencode/actions/runs/52054895566), with the types of the unpause merged in: 10,483 pass and nothing is red beyond the baseline but the type check, for a read-only list in `automatic-input-view.test.tsx`. The commit that adds this line fixes that. It has not been checked yet.

## Current maintenance notes

- `pickUp` must stay on the loop's message read in `runLoop`, and `tracked`
  around `runLoop` in `loop`; an upstream bump that moves the read moves the
  guard with it.
- Regenerate the SDK after touching the route.

### Upstream integration checklist

- Locate each stable seam in the new upstream tree.
- Classify the customization as preserved, conflicted, superseded, or removed.
- Reverse any deliberate uncommitted patch before merging, then reapply its
  canonical patch afterward.
- Regenerate derived clients or schemas instead of editing generated files.
- Run the feature's focused tests and affected package typechecks.
- Build through the host's canonical installer and verify the installed binary.
- Confirm protected services kept the same PID and start timestamp.
- Link a new timeline row to the current session record.
- Update `Last checked against upstream`.
