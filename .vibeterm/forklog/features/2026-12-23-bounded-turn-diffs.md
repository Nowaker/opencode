# A turn's stored diff holds the lines around each change

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `bounded-stored-diffs`, `bounded-diffs-followups`, `review-panel-gap`
- First local commit: `011457a5b2`
- Current local commit(s): `011457a5b2`, `d4191436be`, `884825175a`, `a26fce4187`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: TBD

## Original request

From the disk coordinator `ses_e1bd6e6cbffe`, relayed by the fork coordinator [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu):

> What I'm asking for: store less from now on, for example normal context lines once a file is over some size. The size and approach are yours. [...] Not asking for: removing stored diffs.

## Goals

- The diff stored on a user message, and copied into its `message.updated` event, grows with the change and not with the file.
- One message's patches take at most 1 MiB as stored, that is, counted in JSON.
- Computing them never blocks the process for seconds, and never happens while a write transaction is open.

## Non-goals

- No stored row is removed or rewritten.
- `message.updated` still copies the diffs into the event table.

## Rationale and constraints

- `Snapshot.diffFull` also feeds the revert path (`session_diff` storage and the `session.diff` event), so that is bounded too.
- Above the bound a file keeps its name, status and counts with an empty patch. Later, smaller patches that still fit are kept.
- The web app's `completePatchContents` takes a single leading hunk for the whole file when the header has a tab after the file name. `diffFull` writes that tab only for added and deleted files.
- Expanding hidden lines in the web app's turn view needs whole files, so it no longer works for modified files. The git and branch views read `/vcs/diff` and are unchanged.
- jsdiff runs on the main thread and its time grows with the square of the changed lines: 1,000 rewritten lines took 0.3 s, 5,000 took 15 s and 10,000 took 44 s. So a modified file with more than 500 changed lines (`maxLineDiff`) is diffed by git, in a process the diff timeout can stop. Below that, and for whole added or deleted files, jsdiff stays: 200,000 added lines took 143 ms.
- A file whose changed lines alone would pass the bound is skipped before its contents are read.
- Known limit: git and jsdiff can pair up the lines of a large rewrite differently. If a turn with such a file is summarized again after an update, its row is written once more. The same goes for a file whose name git used to quote.
- A path that became a symlink, or the reverse, stays with jsdiff however long the file is: git gives two diffs for it, which one patch cannot hold, and with one line on one side jsdiff needs 0.2 s for 300,000 lines.
- Known limit: a name that really begins and ends with a double quote and has a backslash in between is read as one git quoted.
- Known limit: when a message stored in the old form is over the bound, a file whose new patch is left out counts as unchanged if its counts are the same.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `011457a5b2` | 2026-12-23 | 3 context lines, 1 MiB per result, old rows left alone, web readers | `maxPatchBytes` and `patch` in `diffFull`, `packages/opencode/src/snapshot/index.ts`; `sameChanges` in `packages/opencode/src/session/summary.ts`; `selectionText` and `omitted` in `packages/session-ui/src/components/session-diff.ts` |
| `d4191436be` | 2026-12-23 | large rewrites diffed by git, bound counted in stored JSON, no patch parsing in the write transaction, names git would quote | `maxLineDiff`, `patchBytes` and `gitHunks` in `packages/opencode/src/snapshot/index.ts`; `summarize` in `packages/opencode/src/session/summary.ts` |
| `884825175a` | 2026-12-23 | web app: no "too large" while loading, a note for a left-out patch in the session turn, no dead expand toggle | `loading` in `session-review-file-preview-v2.tsx`, `expandable` in `session-review-v2.tsx` |
| `a26fce4187` | 2026-12-23 | web app: the review panel says how many lines lie between two changes, as the timeline does | `hunkSeparators` in `session-review-file-preview-v2.tsx` |
| `77be46038a`, `fa3c48aa7a` | 2026-12-30 | a file named with double quotes keeps them; a patch over the bound is refused before it is turned into JSON | `unquoteGitPath` in `packages/opencode/src/session/summary.ts` and `packages/app/src/context/file/path.ts`; `patch` in `packages/opencode/src/snapshot/index.ts` |
| the commit that adds this row | 2026-12-30 | a long file that became a symlink, or the reverse, shows its patch (`test/snapshot` 164 pass on the NAS) | `typeChanged` in `diffFull`, `packages/opencode/src/snapshot/index.ts`; "diffFull patches a path with thousands of lines that became ..." in `snapshot.test.ts` |

## Verification

- One-line change in a 2.8 MB file on a scratch database: message row 2,856,345 bytes before, 1,055 after; `message.updated` events 2,857,204 before, 1,914 after.
- `snapshot.test.ts`, `summary-events.test.ts` and `session-diff.test.ts` have new cases that failed before the change.
- Follow-ups: the cases for stored JSON size and quoted names failed before the change. A 4,000-line rewrite gives a patch that applies cleanly, before and after.
- In a headless browser on mini, with the diffs served from a fixture: old and new patches show the right lines and line numbers in the timeline and in the review panel, and a left-out one says "Diff too large to render". The panel's "71 unmodified lines" is missing without `a26fce4187` and there with it.

## Timeline

- 2026-12-23 [`ses_d63614081ffe82fwaUbRl4Y8KI`](../sessions/2026-12-23-bounded-turn-diffs.md) - introduced.

## Current maintenance notes

- Known second copy, measured 2026-12-23 and not changed: `message.updated` is a durable event, so the `event` table stores the message's patches again. One turn with a one-line change in a 2.8 MB file wrote 2,857,204 bytes of these events before this change and 1,914 after.
  - Why it can't just be dropped from the event: the projector (`MessageUpdated` in `packages/core/src/session/projector.ts`) writes the message row from the event, so patches missing there would be missing from the row, and from any copy built by replaying events.
  - Stopping it would take writing the patches to the row separately, in the same transaction, and a decision whether replayed copies may lack them. This comes from reading the code; it was not tried.
  - The fork coordinator reports that mini prunes these events after 3 days, so it was left as it is.
- On an upstream bump, check that `diffFull` still has the bound and that no new reader rebuilds a file from the patch.
