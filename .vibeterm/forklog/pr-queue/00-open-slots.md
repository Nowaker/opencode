# Open author PR slots and nudges

The daily PR drain keeps this file current. At most three Nowaker PRs are open on `anomalyco/opencode` at once; a new entry is filed only when one of them closes. Entry files keep their own filing records; this file holds the live slot list and every nudge.

## Open slots (checked 2026-12-19T20:42Z)

| PR | Entry | Head (base `v1`) | Filed | Checks (2026-12-19T20:45Z) |
|---|---|---|---|---|
| [#73621](https://github.com/anomalyco/opencode/pull/73621) wait for another process's `index.lock` | [03](03-snapshot-lock.md) | `snapshot-lock-upstream` `c2b9c9553c` | 2026-12-19T20:41:15Z | 3/3 green |
| [#73622](https://github.com/anomalyco/opencode/pull/73622) keep a fast command's output | [10](10-shell-late-output.md) | `keep-late-output` `7f1c045d29` | 2026-12-19T20:41:33Z | 3/3 green |
| [#73623](https://github.com/anomalyco/opencode/pull/73623) textual attachments as text | [15](15-textual-attachments.md) | `textual-attachments-upstream` `199a44640e` | 2026-12-19T20:41:36Z | 3/3 green |

Filed by [`ses_d7046bb4effeSIdgY28SGOMxWs`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d7046bb4effeSIdgY28SGOMxWs) for the fork coordinator, with `GITHUB_TOKEN_CLASSIC_PUBLIC_REPO`. 03 and 10 were cut from older `v1` bases; both were merged onto `v1` `c618499abc` (`v1.19.6`) on hania-arch and their documented tests and typechecks rerun there with the same counts as their entries. 15 was already on `c618499abc`.

## Upstream rules that gate filing (read 2026-12-19 from upstream `dev`)

- `triage-pr-standards`: a `fix`/`chore`/`test` PR needs `#N` in its "Issue for this PR" section, or gets `needs:issue`; `feat`/`docs`/`refactor` are exempt. Every PR needs the template's sections (Issue, Type of change with one box checked, What does this PR do, How did you verify, Checklist).
- `triage-compliance-close`: a PR still labelled `needs:compliance` 72 hours after its compliance comment is closed.
- `triage-close-prs`: daily at 22:00 UTC, the cleanup bot closes a PR older than one month with fewer than 2 positive reactions (thumbs-up, heart, celebration, rocket). The bot invites a comment and says a maintainer may reopen. #73621, #73622 and #73623 reach one month on 2027-01-19 and are closed by the first run after that unless they have 2 positive reactions or are merged.
- GitHub enforces a per-author open-PR limit on this repository: `gh pr reopen 63897` on 2026-12-19 failed with "You've reached this repository's open pull request limit" while #73621-#73623 were open, so a closed PR can only come back when a slot is free.
- Maintainer policy since 2026-10-11 (thdxr on [#49279](https://github.com/anomalyco/opencode/issues/49279)): "OpenCode 2.0 is now out and development is focused on V2, so we're closing issues filed against OpenCode 1." Fixes into `v1` still merge: 23 PRs landed on `v1` after that date, almost all by the team or bots, plus our [#54936](https://github.com/anomalyco/opencode/pull/54936) on 2026-10-27. A new `v1` bug issue risks the same closure, so each issue draft below says whether v2 has the same bug where that is known.
- `triage-slop`: a maintainer-applied `slop` label closes the PR and clears its title and body.

## Queue state (2026-12-19, upstream `v1` `c618499abc`, `dev` `a1616e79c4`)

| Entry | State on GitHub | Applies to its target | Disposition |
|---|---|---|---|
| [01](01-ignored-notes.md) v2 ignored notes | never filed | can't be rebased: upstream deleted `packages/session-ui` and moved synthetic admission to `session/synthetic.ts` | needs a new port (core against `synthetic.ts`, web display in Rune Web); handed to the v2 coordinator |
| [02](02-metadata-merge.md) v2 metadata merge | never filed | ported onto `dev` `120cbfc0e3` as `d1b7fa7bc0` 2026-12-20; tests, typechecks and race red/green pass | waits for upstream design acceptance (a feature needs an approved feature request first) |
| [03](03-snapshot-lock.md) snapshot index lock | **filed #73621** | clean | open |
| [04](04-doom-loop.md) doom-loop provider-executed | never filed | clean | reproduced on stock `v1` 2026-12-19; PR body in the template with `Fixes #ISSUE`; open the drafted issue first |
| [05](05-file-metadata.md) file tool metadata | never filed | head `c22174c762` not on GitHub | blocked on [qst_1a57627a7001EnfvHzCtQOQwQ2](https://portal.vibeterm.desktop.ts.nowaker.net/question/qst_1a57627a7001EnfvHzCtQOQwQ2) |
| [06](06-snapshot-unborn.md) nested unborn repositories | #63897 closed unmerged 2026-12-14 by the automated cleanup | clean | Nowaker asked for a reopen 2026-12-16; an author reopen on 2026-12-19 was refused by the open-PR limit; reopen when a slot frees |
| [07](07-stored-diff-caps.md) stored diff caps | never filed | clean | reproduced on stock `v1` 2026-12-19; PR body in the template with `Fixes #ISSUE`; open the drafted issue first |
| [08](08-send-now.md), [09](09-session-pause.md), [11](11-follow-latest-selection.md) | never filed | no upstream branch | port first |
| [10](10-shell-late-output.md) shell late output | **filed #73622** | clean | open |
| [12](12-atomic-prompt-admission.md) atomic prompt admission | never filed | clean | reproduced on stock `v1` 2026-12-19; PR body in the template with `Fixes #ISSUE`; open the drafted issue first; rerun the whole test file on a quiet machine |
| [13](13-cold-submit.md) cold submit (v2) | never filed | rebased onto `dev` `c3a0e3dea1` as `4e04986612` 2026-12-20; red on stock `dev`, green with the fix | PR body in the template with `Fixes #ISSUE`; open the drafted issue first |
| [14](14-prompt-keyboard-selection.md) prompt keyboard selection | never filed | clean | reproduced on stock `v1` 2026-12-19; PR body in the template with `Fixes #ISSUE`; open the drafted issue first |
| [15](15-textual-attachments.md) textual attachments | **filed #73623** | clean | open |
| [16](16-automatic-title-race.md) rename during title generation | never filed | clean | reproduced on stock `v1` 2026-12-19; PR body in the template with `Fixes #ISSUE`; open the drafted issue first |
| [17](17-snapshot-diff-deadline.md) snapshot diff deadline | never filed | clean | reproduced on stock `v1` 2026-12-19; PR body in the template with `Fixes #ISSUE`; open the drafted issue first |
| [18](18-plugin-args-decode.md) plugin tool args decode | never filed | clean (rebased onto `v1` as `2e2e8968f7`) | reproduced on stock `v1` 2026-12-19; cites existing [#49279](https://github.com/anomalyco/opencode/issues/49279); **ready to file as-is** |
| [19](19-shared-location-services.md) location services started twice | never filed | clean (cut from `v1` `c618499abc`) | added and reproduced on stock `v1` 2026-12-22; PR body in the template with `Fixes #ISSUE`; open the drafted issue first, after the fork fix has had a clean day live |
| 90-99 | never filed | not checked | holding records, not admitted to the queue |

Next to file when a slot frees, in queue order: 04, 07, 12, 13 (v2, base `dev`), 14, 16, 17, 19 each need their drafted issue opened first (the draft is in the entry); 18 can be filed directly. 06 (#63897) can be reopened instead of filing a new PR. Issues are opened only when an entry is next and a slot is free, so the issue and PR land together.

None of the applying entries is already in upstream `v1`: each head still adds changes (`git cherry` and `git merge-tree` against `c618499abc`). The two earlier PRs without entries, #63062 (`snapshot-gc-repair` `c67b4f3a07`) and #63063 (`serverurl-honest` `c333ffb3cc`), were closed unmerged on 2026-12-10 by the same cleanup and still merge cleanly onto `v1`; nobody asked for a reopen.

## History

On 2026-12-01 the coordinator, authenticated as Nowaker, found #63062 and #63063 still quiet a week after their Nov 24 nudges (open, mergeable, 3/3 checks green, no reviews) and posted one weekly nudge on each (logged below); #63897 was not yet due. A public API read at 07:56:09Z confirmed both new comments by Nowaker, all three PRs open, non-draft and unmerged on `v1` base `acc8c26da4` with unchanged heads, comment counts of 3, 3 and 2, and no review comments. The coordinator reported both comment times as 07:01:42Z; the API's `created_at` values are 07:01:44Z and 07:01:46Z, which this file uses. The cap stays full, so nothing was filed or reopened.

On 2026-11-28 the coordinator found #63897 still quiet (head `d8087e0352`, base `v1` `acc8c26da4`, 3/3 checks green, no reviews) a week after its first nudge and posted its second weekly nudge (logged below); #63062 and #63063 were unchanged and quiet, not yet due. A public API read at 09:07:52Z confirmed the new comment by Nowaker, all three PRs open, non-draft and unmerged on `v1` base `acc8c26da4` with unchanged heads, comment counts of 2 each and no review comments. The coordinator reported the comment time as 07:08:32Z; the API's `created_at` is 07:08:31Z, which this file uses. The cap stays full, so nothing was filed or reopened.

The Nov 24 drain read these at 06:53:28Z as Nowaker, reconciling the complete author search with each PR's readback and timeline: exactly three open author PRs, all non-draft and unmerged on `v1` base `acc8c26da40f918e1ce222cb03c3342242c3ed6a` with unchanged heads, 3/3 checks successful each, no classic status contexts, and no reviews, review comments or maintainer activity; the only references were this repository's own forklog. #63062 and #63063 had a full quiet week after their Nov 17 nudges and their check rollups showed 3/3 passed, so each got one weekly nudge (logged below). #63897 was not due. A public API read at 06:56:33Z confirmed both new comments by Nowaker at the logged times, the same heads and base, and comment counts of 2, 2 and 1. The Nov 22 and Nov 23 drains found all three quiet with none due. The Nov 21 drain had found the Nov 17 nudge still the last comment on each of #63062 and #63063. The Nov 17 forklog mention of #63897 was this repository's own record, not contact with upstream. The cap is full, so nothing new was filed, and no other PR was pinged, updated or reopened. Next in line: [entry 10, shell late output](10-shell-late-output.md).

Freed slot: [#54578](https://github.com/anomalyco/opencode/pull/54578) closed unmerged before 2026-11-14; [#63897](https://github.com/anomalyco/opencode/pull/63897) took its place.

## Nudge log

- 2026-11-17T06:11:42Z - [#63062 comment](https://github.com/anomalyco/opencode/pull/63062#issuecomment-6940337063), by the [coordinator](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_ef8235798ffejGr4sa22eXmVNv): friendly ping after a quiet week, CI green.
- 2026-11-17T06:11:43Z - [#63063 comment](https://github.com/anomalyco/opencode/pull/63063#issuecomment-6940337305), same coordinator and wording.
- 2026-11-21T06:54:58Z - [#63897 comment](https://github.com/anomalyco/opencode/pull/63897#issuecomment-7058912122), by the same coordinator: first weekly nudge, one week after filing with no maintainer activity, CI green.
- 2026-11-24T06:54:34Z - [#63062 comment](https://github.com/anomalyco/opencode/pull/63062#issuecomment-7124414702), by the same coordinator: second weekly nudge after a further quiet week, CI 3/3 green.
- 2026-11-24T06:54:50Z - [#63063 comment](https://github.com/anomalyco/opencode/pull/63063#issuecomment-7124419194), same coordinator and reason.
- 2026-11-28T07:08:31Z - [#63897 comment](https://github.com/anomalyco/opencode/pull/63897#issuecomment-7235742744), by the same coordinator: second weekly nudge after a further quiet week, CI 3/3 green.
- 2026-12-01T07:01:44Z - [#63062 comment](https://github.com/anomalyco/opencode/pull/63062#issuecomment-7303560691), by the same coordinator: third weekly nudge after a further quiet week, CI 3/3 green.
- 2026-12-01T07:01:46Z - [#63063 comment](https://github.com/anomalyco/opencode/pull/63063#issuecomment-7303561518), same coordinator and reason.

Comment times and authors were read back from the public GitHub API.
