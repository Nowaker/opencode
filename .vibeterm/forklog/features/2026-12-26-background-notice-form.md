# Background notices that carry no marker in their text

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `notice-format`
- First local commit: `9a4ece7d89`
- Current local commit(s): `9a4ece7d89`, `67c2f98d11`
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
- A text or a mark alone proves nothing: OMO's mark has to hold one whole head, and the text has to open with it, less the `run` and `all_done` lines. OMO's `noticeMark` and Vibeterm's `backgroundNoticeMark` decide the same way. `background-notice-cases.ts` is the same file in all three repositories, a change starts in Vibeterm's `_lib/background-notice/cases.ts`, and each repository's test pins its hash.
- Vibeterm's record has to hold one whole block, and the text has to open with lines of it in their order. The block can hold more lines, about the delivery itself.
- A notice beside something a person typed or attached is not derived input: their agent and model count. The old marker still makes the whole input derived.
- A delivery with a profile ticket has `profile_override:` above its `call:`, so the check allows that line.
- This has to be installed before anything writes the new form. An OpenCode without it takes a notice's old agent and model for the session's.
- OMO's hidden recovery receipts keep their old text, which `recovery-pointer-projection.ts` matches exactly.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `9a4ece7d89` | 2026-12-26 | notices known by their metadata; one from OMO keeps the message's time as its age; the TUI's copy of Vibeterm's delivery list has the two new calls | `isDerivedInput` and `isOmoNotice` in `packages/opencode/src/session/prompt-profile.ts`, `senderOf` in `sender.ts`, `acceptedAt` in `auto-switch-admission.ts`; tests "a background notice ... never moves the session" in `test/session/prompt.test.ts` and "decides by its sender" in `test/session/summary-request.test.ts` |
| `67c2f98d11` | 2026-12-27 | a delivered notice needs its whole block; a notice beside a person's words leaves the choice to them | `isDeliveredNotice` and `isDerivedInput` in `prompt-profile.ts`; `test/session/background-notice.test.ts` |
| `4e44546e51` | 2026-12-29 | the notice for a command that a signal stopped is known too | `NOTICE_OPENING` in `packages/core/src/v1/derived-input.ts` |
| merge into the build of 2026-12-29 | 2026-12-29 | the rule moved to `packages/core`, so the TUI's prompt keeps a picked agent and model on such a notice; a background command's row reads its end from the short form | `isDerivedInput`, `isOmoNotice` and `isDeliveredNotice` in `packages/core/src/v1/derived-input.ts`; `shortExit` in `packages/tui/src/routes/session/background-ends.ts`; tests "nor does a notice that carries no marker" in `adopt-latest-selection.test.tsx` and "a notice in the short form" in `background-ends.test.ts` |

## Verification

On `67c2f98d11`, Linux, [run 52165661954](https://github.com/Nowaker/opencode/actions/runs/52165661954) of 2026-12-27:

- `bun run typecheck` - 30 of 30 tasks pass, none from the cache.
- `packages/opencode`: `test/session/prompt.test.ts` - 353 pass, 1 skip; `test/session/summary-request.test.ts` - 44 pass; `test/session/background-notice.test.ts` - 49 pass; `test/server/httpapi-session.test.ts` - 78 pass.
- `packages/core/test/util/vibeterm-head.test.ts` - 2 pass; `packages/tui/test/util/content-class.test.ts` - 1 pass.
- Manual surface: not checked yet. Nothing writes the new form until every reader is installed.

## Timeline

- 2026-12-26 `ses_d4db25453ffeQLQKp15dE0RNTM` - initial build.
- 2026-12-27 `ses_d4db25453ffeQLQKp15dE0RNTM` - the mark and the text have to belong together, the rule OMO fixed in `b10e387019`.
- 2026-12-27 `ses_d4db25453ffeQLQKp15dE0RNTM` - the outside review's two points, and one set of cases for all three repositories.

## Current maintenance notes

- `packages/tui/src/util/content-class/deliveries.ts` is a byte copy of Vibeterm's; `packages/tui/test/util/content-class.test.ts` pins its hash. Copy the file again and update the hash when Vibeterm's changes.
- Related: [a delivered prompt runs on its own or the session's profile](./2026-12-19-delivered-prompt-profile.md).
