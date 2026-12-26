# Background notices that carry no marker in their text

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `notice-format`
- First local commit: `9a4ece7d89`
- Current local commit(s): `9a4ece7d89`
- Upstream base when introduced: `f5019b302d` (upstream `v1`)
- Last checked against upstream: `f5019b302d`
- Upstream: none.

## Original request

Damian, answering `qst_2b13c172e001EkjAA2LRxowKXj`:

> while at it, we should look at those ugly finished bg shell notices we made omo send. it's many <!-- --> comments like this, [SOME OTHER NOTES LIKE THIS] and a lot of nested html. is this necessary? can we make it more human readable and less token heavy at the same time?
>
> come up with something nice, maybe vt meta which is a nice yaml, and output can be on the bottom?
>
> implement; open questions are just details to tune on the go.

## Goals

- OpenCode tells a notice about finished background work from a prompt also when its text has no `<!-- OMO_INTERNAL_INITIATOR -->`: a short `[vibeterm_metadata]` head with the output below it.
- The agent and model a notice is stamped with never become the session's choice, in the old form, the new one, or both in one message.
- A compaction may still shorten such a notice, and never a person's text that quotes one.

## Non-goals

- Writing the notices. OMO (`packages/utils/src/background-notice.ts` in its fork) and Vibeterm (`_lib/background-notice`) do.

## Rationale and constraints

- The old marker stays recognized for good: stored notices and open tabs have it.
- A notice is known by its part's metadata, because a person can paste one: `metadata.backgroundNotice` from OMO, or Vibeterm's provenance record bound to the text. `status:` right after `call:` tells the new form from older notices with the same call.
- A text or a mark alone proves nothing: OMO's mark has to hold one whole head, and the text has to open with it, less the `run` and `all_done` lines. OMO's `noticeMark` and Vibeterm's `backgroundNoticeMark` decide the same way; change all three together.
- A delivery with a profile ticket has `profile_override:` above its `call:`, so the check allows that line.
- This has to be installed before anything writes the new form. An OpenCode without it takes a notice's old agent and model for the session's.
- OMO's hidden recovery receipts keep their old text, which `recovery-pointer-projection.ts` matches exactly.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `9a4ece7d89` | 2026-12-26 | notices known by their metadata; one from OMO keeps the message's time as its age; the TUI's copy of Vibeterm's delivery list has the two new calls | `isDerivedInput` and `isOmoNotice` in `packages/opencode/src/session/prompt-profile.ts`, `senderOf` in `sender.ts`, `acceptedAt` in `auto-switch-admission.ts`; tests "a background notice ... never moves the session" in `test/session/prompt.test.ts` and "decides by its sender" in `test/session/summary-request.test.ts` |

## Verification

TBD - the tests and type checks have not run yet.

## Timeline

- 2026-12-26 `ses_d4db25453ffeQLQKp15dE0RNTM` - initial build.
- 2026-12-27 `ses_d4db25453ffeQLQKp15dE0RNTM` - the mark and the text have to belong together, the rule OMO fixed in `b10e387019`.

## Current maintenance notes

- `packages/tui/src/util/content-class/deliveries.ts` is a byte copy of Vibeterm's; `packages/tui/test/util/content-class.test.ts` pins its hash. Copy the file again and update the hash when Vibeterm's changes.
- Related: [a delivered prompt runs on its own or the session's profile](./2026-12-19-delivered-prompt-profile.md).
