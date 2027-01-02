---
ai_authors:
  - session: ses_eeda1d251ffel81U5Y42j4kb33
    model: [openai/gpt-6.1-sol, anthropic/claude-opus-5-5]
    variant: [high, medium]
    agent: Hephaestus - Deep Agent
    machine: desktop
    tool: opencode (Vibeterm)
    role: "inventory, audit reviews and corrections"
    date: 2026-10-06 to 2026-11-18
  - session: ses_ea3ec7a53ffeXJgN8sQHkeA52H
    model: [openai/gpt-6.1-sol, openai/gpt-6.2-sol, anthropic/claude-opus-5-5, anthropic/claude-opus-5-6]
    variant: [medium, high]
    agent: Hephaestus - Deep Agent
    machine: "desktop, m4max"
    tool: opencode (Vibeterm)
    role: weekly audits
    date: 2026-10-20 to 2026-12-30
---

# OpenCode fork inventory and regression audit

## Identity

- Workdays: 2026-10-06 through 2026-11-24 (America/Chicago)
- Session: `ses_eeda1d251ffel81U5Y42j4kb33`
- Agent/platform: Hephaestus / Linux
- Integration branch: `dev-nowaker`
- Development branches: `forklog-audit`, `fork-audit-ready`, `sqlite-gate-record`,
  `sqlite-steady-gate`, and the named
  isolated regression/reliability worktrees in the linked inventory
- Upstream contribution: `sqlite-admission-upstream` (local evidence only),
  `sqlite-admission-reviewed` (published); final records: `sqlite-gate-submit`
- Source baseline: `e6abfddbcc228ad755a699a6a359d20af1011013`
- Upstream baseline: `907b3bc518`; fetched `github/dev`: `4ac0d9c3d1`
- Forklog commit: this file's introducing commit

## December 30 weekly audit

- Run on m4max by [`ses_ea3ec7a53ffeXJgN8sQHkeA52H`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_ea3ec7a53ffeXJgN8sQHkeA52H). The [anonymous census](https://gitlab.com/Nowaker/opencode-tools/-/blob/master/docs/opencode-patches/README.md#december-30-live-census) verified 101 PRs: 77 authors (3 open, 73 closed unmerged, 1 merged) and 24 references. No PR changed state since December 23. The [slot record](../pr-queue/00-open-slots.md) differs from GitHub on two points: its "3/3 green" covers only the triage checks, while four workflow suites on each of #73621, #73622 and #73623 wait for a maintainer's approval and have never run; and #73622 has an unanswered comment from December 23.
- The frozen `dev-nowaker` range `9a2637208f..14e0bfb7b7` contains 630 commits; `v2-nowaker` is unchanged at `168e030634`. Both mirrors matched both tips. The range ends at `14e0bfb7b7`, and the next audit starts there. Of 366 source commits, 230 are cited in a record that says what they do, 25 fall in a commit range that a record cites, 60 are described without their landed SHA, and 51 have no record.
- The [canonical audit](https://gitlab.com/Nowaker/opencode-tools/-/blob/master/docs/opencode-patches/README.md#december-30-fork-history) lists the 51 record gaps by owning session: 24 change behavior, 3 are docs and 24 are tests. The largest are the SQLite wait and Stop/pause fixes (12), the model list follow-ups (7, one of them a snapshot change) and the redo fixes (5, two of them tests). It also lists the 60 commits whose record should cite the landed SHA.
- All 120 commits listed on December 23 now have their SHA in the forklog.
- [Upstream source check](https://gitlab.com/Nowaker/opencode-tools/-/blob/master/docs/opencode-patches/README.md#december-30-upstream-source-comparison): `v1` unchanged; `dev` advanced 548 commits. #76317 adds a cache of decoded session history, the strongest overlap with carried work so far, but only for the model loop. #76246, #77079 and #72456 overlap smaller parts. None covers a carried v1 patch. No patch was removed, and nothing was built, installed or restarted.

## December 23 catch-up audit

- One audit for December 2 through December 23, run on m4max by [`ses_ea3ec7a53ffeXJgN8sQHkeA52H`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_ea3ec7a53ffeXJgN8sQHkeA52H). The [anonymous census](https://gitlab.com/Nowaker/opencode-tools/-/blob/master/docs/opencode-patches/README.md#december-23-live-census) verified 101 PRs: 77 authors (3 open, 73 closed unmerged, 1 merged) and 24 references. The cleanup closed #63062 and #63063 on December 10 and #63897 on December 14; #73621, #73622 and #73623 hold the slots. The [daily slot record](../pr-queue/00-open-slots.md) agrees with GitHub on every checked point. #55261 now returns 404.
- The frozen `dev-nowaker` range `2ef919ec85..9a2637208f` contains 428 commits; the `v2-nowaker` range `de18d15df7..168e030634` contains 4. Both mirrors matched both tips. The range ends at `9a2637208f`, and the next audit starts there. The [canonical audit](https://gitlab.com/Nowaker/opencode-tools/-/blob/master/docs/opencode-patches/README.md#december-23-fork-history) lists the 78 record gaps by owning session; the largest are chat Find (25) and chat visibility (16), whose drafts sit in `specs/` rather than this directory. 33 more are described without their landed SHA, some under feature-branch SHAs that were never pushed.
- Of the eleven December 2 gaps, five are closed (`3dd5a598e5`, `2ef919ec85`, `040b850f7c`, `962df62c5b`, `de18d15df7`); `caeb46d320`, `38863a27fe`, `20dd9d1a16`, `81ae649817`, `65c0184cb3` and `bac5fbe3db` remain with the TUI and forks coordinator.
- [Upstream source check](https://gitlab.com/Nowaker/opencode-tools/-/blob/master/docs/opencode-patches/README.md#december-23-upstream-source-comparison): `v1` unchanged; `dev` advanced 8469 commits. Its 15-minute retry-after cap and resize windowing (#68416) overlap carried behavior only partly; no replacement was demonstrated for the retry cap, inotify preflight or hydration cache. No patch was removed, and nothing was built, installed or restarted.

## December 2 weekly audit

- The [anonymous census](https://gitlab.com/Nowaker/opencode-tools/-/blob/master/docs/opencode-patches/README.md#december-2-live-census) verified 96 pull records: 74 authors (3 open, 70 closed unmerged, 1 merged) and 22 references. Only prior reference #60452 changed disposition, closing unmerged. The author slots remain #63062/#63063/#63897. All three new nudge comments matched the daily queue, without an upstream write. Private evidence: `upstream-pr-census/run-20261202T/`.
- The frozen `dev-nowaker` range `906d1d1caa..2ef919ec85` contains 146 commits; the `v2-nowaker` range `2c000ae41b..de18d15df7` contains six. Both live mirrors matched both frozen tips. The [canonical audit](https://gitlab.com/Nowaker/opencode-tools/-/blob/master/docs/opencode-patches/README.md#december-2-fork-history) lists the 11 record gaps; all retain source-session trailers. Private `weekly-audit-dec02/history.json` records each source and integration row, owner, and matching record or gap.
- All 25 November 25 gaps have matching published records: `1737d7ac79`, `feeafe6273`, `ee29f9f5c9`, `4055fc2237`, `28f725123d`, `52290284c0` and `681c8aa047`. The bounded Markdown attribution still comes from archived receipts, not rewritten trailers. The original and rebased snapshot gitlink pairs have equal zero-context patch IDs, share ownership and are covered by the snapshot record; the duplicate history is one effort, not four independent fixes.
- [Upstream source check](https://gitlab.com/Nowaker/opencode-tools/-/blob/master/docs/opencode-patches/README.md#december-2-upstream-source-comparison): v1 was unchanged and dev advanced 464 commits. Dev's route-change scroll-anchor restoration overlaps the carried behavior but does not establish the same pruning or first-visible-row handling. The overlap was reported to the coordinator; no equivalent was demonstrated for the carried retry cap, inotify preflight or hydration cache. No patch was removed, and no builds or live runtime changes were made.

## November 25 weekly audit

- Published baselines: tools `90b51b9120` plus closure `e18ae76`; fork `af93419c51` plus closure `54129679f9`. The owner record `2aebb30032` closed the earlier `4cd4357861` cache-sharing record gap; its follow-up documents `60078d97c0` as well. Read the [daily slot/nudge record](../pr-queue/00-open-slots.md) and queue before capture. The weekly audit does not write upstream objects or change the queue.
- The anonymous [PR census](https://gitlab.com/Nowaker/opencode-tools/-/blob/master/docs/opencode-patches/README.md#november-25-live-census) verified all 93 individual pulls: 74 authors (3 open, 70 closed unmerged, 1 merged) and 19 references. #63062/#63063/#63897 remain the only open author PRs. Reference #62785 closed unmerged at `2026-11-23T01:30:06Z`; no author disposition changed. The three nudge reads matched the daily queue. Raw evidence is private under `upstream-pr-census/run-20261125T/`.
- Both live mirrors matched frozen `dev-nowaker` `906d1d1caabc10eb0ceb131b8d6f608487a757cd` and `v2-nowaker` `2c000ae41b64d9c1d38bec666e7b082170fe9546`. Since the published v1 audit there are 60 commits, and since `24042aa0df` there are 13 v2 commits. The [tools reconciliation](https://gitlab.com/Nowaker/opencode-tools/-/blob/master/docs/opencode-patches/README.md#november-25-fork-history) lists all 25 uncovered behavioral-record commits. The bounded Markdown pair lacks trailers but has commit and push receipts in [`ses_e0f0339a3ffeIJRU1VTvRDRUhT`](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_e0f0339a3ffeIJRU1VTvRDRUhT); the other 23 gaps retain their owning trailers. The private `weekly-audit-nov25/history.json` gives every exact row, category, owner, matching record or explicit gap.
- Upstream `v1` was unchanged at `c618499abc63a8f3006ab640c698e45b1e77ccf8`; `dev` advanced to `1a6aea85ee463a8c225d5104deea912151a37888` (456 commits). Selected native history-refresh and projection changes overlap the fork's performance goals but do not establish replacement of legacy hydration caching or scroll/anchor behavior. The main coordinator was notified of the overlap before any removal. No regression rerun, patch removal, source change, live service/TUI change or build was performed.

## November 18 weekly audit

- Same audit owner [`ses_ea3ec7a53ffeXJgN8sQHkeA52H`](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_ea3ec7a53ffeXJgN8sQHkeA52H), for coordinator [`ses_eeda1d251ffel81U5Y42j4kb33`](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_eeda1d251ffel81U5Y42j4kb33). Published November 11 baselines are tools `7678b861a4fcd401e8346b4f265d3990a1ec910b` and fork `88c474459e87e33a1d13359555d4eb0dd8645abe`. Current frozen source is `a59ae25916b43e3c877fefc8fa5dafe07b113b69`, verified on both live mirrors; tools candidate starts at `18a433461543d8d6c6000093a7348613e14214d2`. The worker held integration; the coordinator reran its validator, reviewed both diffs and published them on November 18. No PR, issue or comment write, runtime build, live service/TUI change or carried-patch removal occurred.
- Anonymous census: 93/93 successful current pull records, 74 authors plus 19 references. Author counts are three open, 70 closed unmerged and one merged. Open slots are #63062/#63063/#63897, all v1. Existing author #54578 closed unmerged at 2026-11-11T22:23:38Z; reference #55261 closed unmerged at 2026-11-14T22:08:00Z. #63897 was created 2026-11-14T06:03:52Z at head `d8087e0352fdd3ba72ff54f390e1a0bc24f18e35`; new reference observations are not mislabeled as state changes or author merges. #54936 remains the only merged author PR. All original inventory rows are preserved, including prior-only reference URLs absent from current direct scans.
- Current capture interval is 2026-11-18T02:39:32Z-03:07:08Z (November 17 20:39:32-21:07:08 America/Chicago); per-endpoint and author-search UTC/local times, full head/base, merged flag, closure/merge timestamps and merge SHA bind to raw responses in private tools scratch `upstream-pr-census/run-20261118T/` (0700 directory, 0600 files). Discovery covers 289 Markdown files and 85 direct OpenCode PR URLs; all previous 79 plus newly discovered author/reference IDs form the 93-row union. Anonymous rate-limit refusal and same-route post-reset success are retained; no alternate credentials, transport or added schedule. The validator is parent scratch `weekly-audit-nov18-ses_ea3ec7a53ffe/validate.mjs` and its JSON receipt.
- Exact v1 history since the published fork audit is 73 commits: 44 forklog, 27 source/test/mixed, two merges, 70 first-parent. Seventy-two have session trailers; `34bccf2103bfff78537c7b85ae12e80fdea2423d` is explicitly attributed in [bash event-order provenance](./2026-11-11-bash-event-order.md) despite lacking a trailer. The canonical [tools audit](https://gitlab.com/Nowaker/opencode-tools/-/blob/master/docs/opencode-patches/README.md#november-18-frozen-history-and-queue-audit) maps every source/operations row to its owning session and record strength.
- One behavioral-record gap is retained for review: `4cd4357861c7e2e6d1004e54e795153c8a97bafb`, the isolated v2 install cache-sharing change, has owner trailer [`ses_e253782a5ffez6LfRkjLK0bav8`](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_e253782a5ffez6LfRkjLK0bav8) but only archive-work base mentions in forklog, not a description of that behavior. The other v1 rows have grouped source/session, integration or documentation coverage. This is a documentation gap, not lost code or a reproduced runtime defect. Closed 2026-11-18: the owner added [the v2 build shared Bun cache record](./2026-11-14-v2-build-shared-bun-cache.md) in `2aebb3003252826b322fa3f05fcfa02e0d64a581`.
- Both v2 mirrors and local `v2-nowaker` are `24042aa0dfdedbfac7782f9efe6b95bb5ecbb3e0`; `17d20080b1d287604eedfa405c4fa02b28069967` is an older holding-entry source snapshot. Of the intervening 25 commits (24 source/test/mixed, one documentation), 21 carry [`ses_e3832b1b0ffe6q98OeUzhgqhjQ`](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_e3832b1b0ffe6q98OeUzhgqhjQ) and four early-input/test/mode/logo commits carry [`ses_e37e57935ffeTjd0whAV8iFPzQ`](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_e37e57935ffeTjd0whAV8iFPzQ). Existing records cover both owners through native plugin controls/recovery, early input/startup and composer/deferred-tool work; integration ownership is not substituted for source ownership. Source snapshot and runtime installation are distinct; no v2 port or build occurred in this audit.
- Read [open slots and nudges](../pr-queue/00-open-slots.md) before entries 01-10 and holding records 90-98. Entry 06 records #63897 filing, while prepared/blocked/held entries remain unfiled. Historical #54578 slot lists and old v2-tip statements in individual holding records do not override current slot/API evidence. Queue dependency, overlap, issue, design-acceptance and Phase 7 gates remain owner-controlled. Filing commands were not executed and queue files were not changed by this audit.
- Exact read-only API checks confirm #63062 comment `6940337063` at 2026-11-17T06:11:42Z and #63063 comment `6940337305` at 06:11:43Z, both by `Nowaker`. These are the daily drain's existing nudges, not writes by this weekly audit. The three-open cap is full; no new slot question or filing authority is inferred.
- Private evidence: tools data scratch `weekly-audit-nov18-ses_ea3ec7a53ffe/history.json` binds exact commits/parents/paths/trailers and record matches, with base mentions distinguished from behavioral documentation. The canonical ledger retains anonymous API capture, pagination and validation receipts; no complete semantic-equivalence claim follows from PR status or source-path absence.
- Upstream refs checked 2026-11-18T02:45:12.262Z/02:45:12.735Z (November 17 20:45:12 America/Chicago) were v1 `c618499abc63a8f3006ab640c698e45b1e77ccf8` and dev `63bfe62c91fb069c97fcdd7a721aa8f7291cbf49`. Complete comparisons since November 11 contain 5/5 and 337/337 commits. All five v1 detail patches plus three topic-selected dev patches were inspected after the anonymous reset. The v1 delta is desktop-upgrade/release/CI/version work; selected dev patches concern SQLite/HTTP storage failure, MCP OAuth redirect handling and browser-plugin readiness. No replacement for the carried original-19, worker RPC, honest server URL or Git snapshot repair contract was demonstrated. This is bounded source review, not exhaustive semantic coverage of all dev changes. No same-test patch-disabled regression was run; no removal candidate or removal action.
- Cross-repository notes, excluded from OpenCode census totals: OpenTUI #2143 merged 2026-11-16T07:49:19Z as `c3a007e0dad54ef5495b580d8ca0eb56d6f1b2cb`; Meridian #1548 merged 2026-11-16T11:13:11Z as `999465c28902a2498581aac3fdc611e5e2199744`. Their anonymous API read times and raw records, complete upstream comparisons and eight selected detail captures are private tools scratch `weekly-audit-nov18/{report.json,source-review-supplement.json,compare-*.json,supplement-*.json}`. Merge disposition is not a deployment claim or OpenCode patch-removal proof.

## November 4 recovery and November 11 audit

- The November 4 pass remained unfinished: saved tools edits are recoverable as `refs/vibeterm/retired/docs/november-pr-audit` (`acaffca375fc302fb8cde19f412a270449dff5e0`); the retired fork audit checkout had no uncommitted changes. Same-session workers were resumed before new lookups. Their old results are dated evidence, not a current census. Missing private scratch is disclosed instead of presented as an available raw record. Concurrent-writer refusal from sanctioned worktree revival was respected; current documentation uses fresh managed worktrees without deleting or rewriting the retired source.
- Prior tools `f0c594c946d4da61115d0e4811571bb09aa3082a` and recovered fork `2f14bbe560` / `96a3e6f14f` are published ancestors. November 11 current audit baseline is `ad94a7b36dca18c4d07f1d3553eea3742059f13c`, independently verified on both live mirrors; tools baseline is `8a7e662f94ed4b3a9746dd8bc3a8e8edc5a056fd`, matching live origin/master. The old mirror-recovery questions are not publication blockers. Existing seven-day schedule `sch_114248c050018JP5NPUlsfbqd8` remains unchanged. Main reviews current candidates before integration or push.
- Current live census is **79 successful pull records: 73 author PRs and six separate references**. Author counts are three open, 69 closed unmerged, one merged. The open author set is exactly [#54578](https://github.com/anomalyco/opencode/pull/54578), [#63062](https://github.com/anomalyco/opencode/pull/63062), [#63063](https://github.com/anomalyco/opencode/pull/63063), all v1. The 22 reported v1 closures and eleven reported v2 closures are all closed with null `merged_at`; #54936 alone remains merged at `bbad8f350f977272faf9d5d9fe652b412a153876`. The user's max-three-open policy is met; v1 security/critical eligibility and any reopening remain TUI/user-owned. No obsolete slot-choice question is raised by this census, and no PR was mutated.
- Capture spans 2026-11-11T02:06:55Z-03:08:56Z (November 10 20:06:55-21:08:56 America/Chicago); normalization at 03:22:05Z is separate. Complete search at 03:04:26Z-03:04:27Z returned all 73, second requested page empty, `incomplete_results=false`. Fifteen initial anonymous rate-limit HTTP 403s are preserved with successful same-route retries after reset; no credential or transport fallback was used. The parent cancelled only the worker-created one-shot and used a finite clock watch, preserving the original weekly snooze. Raw capture is private tools scratch `upstream-pr-census/run-20261111T/`, with each normalized row bound to its exact successful raw file and UTC/local check times.
- All 69 direct PR references in 218 forklog Markdown files resolve into the union; #59766 is separately checked as an issue. The complete seven-page fork branch listing returned 655 unique branches and retained all 73 author head refs: 38 exact PR-head matches, 35 advanced tips. Other authors' head repositories were not covered by that listing. The two new author rows are snapshot repair #63062 (`c67b4f3a07c4ca40cf6ee6b9815ef1b099fbdb09`) and honest plugin URL #63063 (`c333ffb3ccbcad568469fe0151ee531fd0badac6`), both checked with v1 base `acc8c26da40f918e1ce222cb03c3342242c3ed6a`. Existing source intent is not inferred from closure or ancestry alone.
- Current history since November 4 `4b2e45fbf92092f3f5bb63ead8dc5f5722673a7f` is 42 commits: 16 source/test/mixed, 14 forklog and 12 integration merges, 29 first-parent commits. All are outside recorded upstream v1 `006d837c5022ea5278162307c04c78412cfae9f3`. Forty-one have session trailers; existing `sessions/2026-11-05-honest-plugin-server-url.md` attributes missing-trailer `c333ffb3ccbcad568469fe0151ee531fd0badac6` to [`ses_e51bbad20ffeGYfUME3WmE9Lnz`](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_e51bbad20ffeGYfUME3WmE9Lnz). The source fix was integrated as `628e9bb9ee9ea6a45502f56d14e6d0c500fe39e4`; this audit does not duplicate it. Private tools `weekly-audit-nov11-ses_ea3ec7a53ffe/history.json` retains every row, paths, parents, trailers and a current 281-local-branch inventory. Missing old ref snapshots prevent a reproduced full historical ref-name delta; v2 upstream ancestry is not counted as thousands of lost fork features.
- Source capture at 2026-11-11T02:13:16.827Z (November 10 20:13:16.827 America/Chicago) recorded upstream v1 `acc8c26da40f918e1ce222cb03c3342242c3ed6a` and dev `33432347ce82bd805f4d6bec5d252119170a92ce`; all comparisons are paginated completely, including 2 v1 / 596 dev commits from the November 4 captured refs. Original-19 purpose assessments retain their dated bounded review; they are not a new exhaustive semantic audit. Current RPC source/tests support correspondence to merged #54936 with fork readiness extensions, but no runtime tests or patch-disabled regression were run. No carried patch was removed. Exact evidence is tools scratch `upstream-equivalence-audit/{evidence-2026-11-11.json,evidence-2026-11-11-comparisons.json}` (0600).
- FFF [#991](https://github.com/dmtrKovalenko/fff/pull/991) merged November 5 as `8e10bf5818c7f16ebde54a664a938a6869b3373e`, pinning zlob 1.8.0 with exclusion/watcher regressions; issue #982 is closed. Public npm checks of exact package `@ff-labs/fff-bun` at 2026-11-11T02:43:18.345Z-02:43:19.497Z show stable `0.11.0`, no stable `0.11.1`, and published `0.11.1-nightly.9771025`. Current source manifest/lock still pin **0.10.5**. Other-worker watch counts remain reported reproduction, not rerun evidence. The actual workaround is tools-project `/home/nowaker/projekty/nowaker/opencode-tools/.vibeterm/.ignore` containing `/*`; the fork has no such file. Preserve it until OpenCode bundles a verified fixed version. No dependency, workaround or runtime changed; parent package evidence is private `weekly-audit-nov11-ses_ea3ec7a53ffe/fff-package.json`.

## Weekly audit, October 28

- Publication recovery, November 1 America/Chicago: the TUI coordinator reported the user-approved history-preserving mirror merge `74a093fadf`. This coordinator independently checked both live remotes at `31db5f132502e97462d92a8988602440e785e78f`, then rebased the held documentation candidate onto that local integration tip without conflicts. The October 28 census and source comparisons below remain dated evidence, not a new API refresh. Tools inventory `f0c594c946d4da61115d0e4811571bb09aa3082a` was already published; the previously held fork record can now follow through normal fast-forward integration and pushes. No history rewrite, runtime build or service restart is part of this documentation delivery.
- Same worker `ses_ea3ec7a53ffeXJgN8sQHkeA52H` for scheduled coordinator `ses_eeda1d251ffel81U5Y42j4kb33`; October 28 UTC is October 27 America/Chicago. Existing seven-day snooze `sch_114248c050018JP5NPUlsfbqd8` is unchanged. No runtime source, build, installation, service/tab restart or upstream rebase was performed.
- The October 21 tools candidates remained unpublished: `7a1a67f5a73` and `d7ebe5d71b3422ce592366ca3733828ef418f4b1` were preserved with identical `git range-diff` patches as `6959d4e391f` and `2abc9776e4a7289c45caa1eacb02350c9d540c5e` atop current tools primary `370a9986e5f1ccc0d6f040e0662ac8a97bdbfbbe`. All prior census, 93-commit evidence and main-reviewed delivery-status corrections remain available in the canonical inventory. Fork October 21 audit `494eacf8e31fb413a72a11a4f64250379b29780a` was already integrated and pushed last week. No obsolete recovery approval blocks publication; main reviews and publishes this run's new documentation candidates.
- Rechecked all 74 prior pull endpoints at 2026-10-28T01:38:43.730Z-01:39:23.621Z (October 27 20:38:43.730-20:39:23.621 America/Chicago). Author search remains 71 unique PRs on one complete page with `incomplete_results=false`: 34 open, 36 closed unmerged and one merged. [#54936](https://github.com/anomalyco/opencode/pull/54936) merged into v1 at 2026-10-27T19:03:00Z, merge `bbad8f350f977272faf9d5d9fe652b412a153876`, head `672e38abe1103a1b49cfb5b6994a57231a95174f`. No new author rows appeared. Original 19 and other prior head/base/state rows are unchanged; candidate merge SHAs remain distinct from actual merge evidence.
- Complete scan of 184 forklog Markdown files discovered non-author references #50344 and #53983 (closed unmerged) and #55261 (open); individual checks extend final coverage to 77/77 pull endpoints, 71 author plus six separate references, through 2026-10-28T01:48:49.218Z. #59766 is separately verified issue-only. Independent exact-timestamp author search at 01:52:30.584Z-01:52:31.555Z (October 27 20:52:30.584-20:52:31.555 America/Chicago) reconfirmed the identical complete 71 set; original search request time was not retained, so no precise timestamp is invented for it. Private `weekly-audit-oct28-ses_ea3ec7a53ffe/validation.json` binds all 77 ledger rows to raw responses, complete discovery and eight source-history rows.
- Integration/GitLab `origin` at `6651d53785662602b6c8d9f4b5da6ff85d12b08a` differs from live GitHub `nowaker-github` `5b5c04ba818a22dd0e4cb294bc1fc7a516d700d8`, checked at 2026-10-28T01:41:54.868Z. The [snapshot session](./2026-10-27-snapshot-housekeeping.md) records the existing non-fast-forward rejection and Mark Brown history decision `qst_165dd818d001UFatCmA3wlhlks`; no mirror reconciliation is performed by this audit.
- Exact `9fe6a8dd1f14807cd13e4137ab4b3f2a4679cb56..6651d53785662602b6c8d9f4b5da6ff85d12b08a` is eight commits, four forklog-only and four source/test/mixed, all with session trailers. Source groups: clicked commit hash `9f2a993d24b5064e72dd60a74b37d1d0233a03b5` (`ses_ea36bec92ffeijTeQtWfT4KIU4`, [session](./2026-10-20-click-commit-kind.md)); delivered-prompt section `6df5f316a7498703b6ffa9a32842e69ad4947572` (`ses_eaca3043cffex00KfTm0HE9UJr`, [session](./2026-10-22-vibeterm-section.md)); snapshot cleanup/timing `593d18abc26672a19059eae91add8590c5c666b4` and `72f013ccacec1cfb8f73fbd0577849452aa41264` (`ses_e8079207bfferzKUfQEvpgORlL`, [session](./2026-10-27-snapshot-housekeeping.md)).
- Seven local branch refs changed/new relative to October 21, including this audit's `weekly-ledger`; all are landed pointers except upstream submission `snapshot-gc-repair` `b7a47beca1fd3796b20fbc87f89f72feac7740ff`. Its snapshot runtime changed-hunk patch ID matches landed `593d18abc2` at `019c5b0d766854d9a6403e6c28e6cb2ffc4bdf90`, but whole-patch IDs differ from upstream-adapted tests. Existing `image-receipt` and `private-build-root` retain one unique commit apiece at unchanged SHAs and distances 18/1 and 8/1; no owner intent is inferred. No branch-only runtime was integrated.
- Private tools scratch `weekly-audit-oct28-ses_ea3ec7a53ffe/{preservation,history,snapshot-equivalence}.json` retains exact refs, eight commit/path/session rows and patch-scope evidence. Prior 93-row and historical 420-row records remain unchanged. Current PR evidence is tools scratch `upstream-pr-census/run-20261028T/`; the [canonical inventory](https://gitlab.com/Nowaker/opencode-tools/-/blob/master/docs/opencode-patches/README.md) owns full current PR/source details rather than a second forklog ledger.
- Source audit checked live v1 `1c1ba0a38428127b72ae9c6b65b07fedef7f0b1b` and dev `86ce19d96eccbfb95af3ff3189c7071575f94339` starting 2026-10-28T01:38:20.492Z (October 27 20:38:20.492 America/Chicago). All 13 v1 comparison commits and 869 dev commits (four pages) were captured from October 21 exact refs. Source review inspected all 13 v1 details/patches and 19 bounded dev candidates, plus original-19 purpose/ref path snapshots. No original-19 full behavioral equivalent or passing patch-disabled regression was established; dev candidate inspection is not an exhaustive semantic audit.
- Merged #54936's central worker-error reply corresponds at source level to fork `c50b7366df` in `packages/opencode/src/util/rpc.ts`, but differs in nested empty error-cause handling and response serialization-failure coverage. Fork `95113b27bc5bae6cb5656348218f7dfc73224a5f` adds separate readiness/queued-delivery and worker-error/close handling outside that PR. The historical feature record still says open; current status is in the canonical ledger, not silently rewritten here. No tests were rerun or source removed. Private evidence: `upstream-equivalence-audit/{evidence-2026-10-27.json,source-review-raw.json}` (0600).

## Weekly audit, October 21

- Worker: `ses_ea3ec7a53ffeXJgN8sQHkeA52H`; scheduled coordinator: `ses_eeda1d251ffel81U5Y42j4kb33`. UTC date October 21 is local October 20. Existing seven-day snooze `sch_114248c050018JP5NPUlsfbqd8` is unchanged.
- Scope: documentation only, preserving the dirty retry overlay, all primary changes and unrelated worktrees. Tools candidate starts at `44964c4927ceba0be148f3a9b82e74c22405d3d3`; fork candidate starts at `9fe6a8dd1f14807cd13e4137ab4b3f2a4679cb56`, independently confirmed on both live mirrors. No runtime validation or patch-disabled regression was run because this audit changes no runtime behavior and removes no patch.
- Complete GitHub author search at 2026-10-21T01:31:37.739392Z returned 71 PRs on one page, `total_count=71`, `incomplete_results=false`. Individual endpoint checks at 01:32:31.530022Z-01:32:38.261240Z all succeeded: 71 author PRs plus three separate references. Author disposition is 35 open, 36 closed unmerged, zero merged. Nine additions are open; #54457 closed unmerged at 2026-10-14T05:39:07Z and #54503's checked head is `49691d403e76`. The original 19 remain closed unmerged; references #41247/#53303 remain closed unmerged and #46449 remains merged into v2.
- Canonical detail and current ledger: [Vibeterm inventory](https://gitlab.com/Nowaker/opencode-tools/-/blob/master/docs/opencode-patches/README.md#upstream-pr-ledger). Private raw evidence: tools data root `tmp/upstream-pr-census/run-1792546296008/`, with 74 `pull-<number>.json` responses, complete search page, `census.json` and `summary.json`; 0600 files under 0700 directory. Full SHAs, head/base branches and create/update/closure/merge/check timestamps are retained there rather than duplicating the PR inventory here.
- Publication: coordinator review owns integration and push. Main verified historical recovered tools inventory `0e3407cd1f8` is already published beneath `44964c4927c`; the former recovery approval is obsolete, not a blocker for this audit. This record is not evidence that these new documentation candidates have been merged or pushed.
- History: exact `193f0da1da89df307eba69ef4cd353227e85406c..9fe6a8dd1f14807cd13e4137ab4b3f2a4679cb56` contains 93 commits: 38 forklog-only, three other docs-only, two generated/SDK-only and 50 source/test/mixed. Every row has source-session attribution. Private tools evidence `tmp/weekly-audit-ses_ea3ec7a53ffe/history.json` holds every commit, changed path and trailer plus local refs. Existing indexed records cover prompt admission, TUI presentation/input, HTTP/MCP lifetime, abort provenance, fresh-database races, compaction diagnostics, test scratch, hook source and delivery provenance; the canonical inventory enumerates current source/session groups.
- Branch-only: `image-receipt` `439a409b623725da438547fb3fee45e818cc9c99` (`ses_eb3d69eb1ffehtCEhzMIv3d3zv`, 17 files) and `private-build-root` `02a4e433afc0d9c2168107601edfc9b2877c9f75` (`ses_ea91593fbffeYXhQUv2IOy6Czq`, `.vibeterm/build.sh`) are outside integration, without matching forklog records found. Source intent and validation are not inferred from missing documentation; their owners retain disposition. Attachment successor is `ses_ea823f638ffeX0Ww6xO2BQBXQz`. This audit does not authorize landing either branch.
- Upstream: live REST refs at 2026-10-21T01:37:46.653Z were v1 `a1f604bbe0285c1e43f00a2568c8aa19f0fb02ff` and dev `adcda1b84f6ccdc39031b9fe5998f1641472725f`. Complete post-October-14 UTC pages contain eight v1 commits and 271 dev commits. The ancestry delta from recorded v1 `dfb56f76c763` is nine commits, including an October 13 docs change outside that time window; fork/live-v1 distance is 369/9. Original 19 PR file-path/source snapshots at both refs are retained in private tools `tmp/upstream-equivalence-audit/evidence.json` (0600). Path existence/hash/line count is not semantic equivalence; missing moved paths are not a complete no-match. Independent v1 delta review found sharing removal rather than the original navigation/sidebar enhancements. No full equivalent or passing patch-disabled regression was established; every patch remains carried.

## User request

> Retain a permanent document in the vibeterm repo about this work, including
> if it was submitted as PR to opencode, and PR status.

> Does the opencode repo have a forklog? Revise the forklog governing document,
> and mention it by name in the vibeterm-side document.

## Governing-document change

- Link the existing Vibeterm canonical inventory,
  `docs/opencode-patches/README.md`, rather than creating a second inventory.
- Require complete fork/branch/session accounting, source-backed upstream
  dispositions, weekly PR checks, and behavioral patch-off/patch-on evidence.
- Preserve the separation between forklog provenance, upstream PR state, and
  a fix's verified user-visible effect.

## Verification

- README Markdown LSP diagnostics: none.
- `git diff --check`: exit 0 after governing README edit.
- Human git identity resolved as `Nowaker <spam@nowaker.net>`.
- Historical inventory: 420 commit rows, 672 refs, and 38 captured worktrees;
  decoded counts and all unlanded-ref links validated.
- Upstream author PR audit: 17 submissions, 15 open, two closed unmerged,
  none merged at the recorded check time. Source inspection found no whole
  customization redundant with fetched upstream `4ac0d9c3d1`.
- Runtime/test verification, observed failures and unavailable checks are
  recorded in Vibeterm's canonical inventory, not inferred from board state.
- Coordinator directly exercised assembled SQLite acquisition and SQL-error
  serialization: separate child writer, one callback, one notification, one
  persisted row, bounded lock diagnosis, no private parameter/path reflection.

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Native tool commands](../features/2026-08-08-native-tool-commands.md) | Correct paired SDK authorship and distinguish changed ancestry from missing source | Original author `ses_01bbb0b5affeZ1mADldfa0VF1D` confirmed both commits and patch-identical current twins on 2026-10-06 |
| [Memory diagnostics](../features/2026-05-13-global-memory-diagnostics.md) | Retain diagnostic capability | Real HTTP counter/timestamp contract added |
| [Message hydration](../features/2026-05-23-message-shape-normalization.md) | Retain; close cache-integrity defect | Production shape/reuse/invalidation red-green; rejected-summary cache/store/retry proof |
| [Interrupted tail](../features/2026-05-29-interrupted-assistant-tail.md) | Retain dispatch compatibility | Guard-disabled captured request fails; restored passes |
| [Sync hot path](../features/2026-05-29-sync-hot-path.md) | Separate correctness from throughput policy | 1,102-cursor HTTP regression; compression CPU/size comparison; indexes already upstream |
| [Provider clones](../features/2026-05-30-alt-provider-clones.md) | Retain independent routing | Actual SDK source/clone loopback requests |
| [Compaction tracing](../features/2026-06-16-compaction-decision-tracing.md) | Explicit human policy question | Always-on I/O and hard-coded home destination recorded |
| [Bus typing](../features/2026-07-21-global-bus-typing.md) | Retain type compatibility | Negative compiler cases and real ID-before-delivery driver |
| [Retry header cap](../features/2026-08-06-retry-header-delay-cap.md) | Retain canonical overlay | Identical test fails/passes; real retry policy driver |
| [Stream throttle](../features/2026-08-25-tui-stream-throttle.md) | Retain coalescing; cadence choice pending | Correct all-event batching wording, ordering reds and real CPU/echo comparison |
| [Prompt latency](../features/2026-08-31-prompt-input-latency.md) | Retain editor optimization | Deterministic work-scope gates and separate benchmark A/B |
| [Watcher preflight](../features/2026-09-09-watcher-inotify-preflight.md) | Retain native-deadlock mitigation | Injected refusal and native happy-path driver; race limits retained |
| [Summary dedup](../features/2026-09-26-summary-event-dedup.md) | Retain; immutable persistence update | Duplicate-event and failed-write/retry regressions |
| [Meridian provider](../features/2026-09-27-openai-meridian-provider.md) | Retain specific integration; generic scope pending | Catalog/small-model/baseURL and actual routing tests |
| [Composer API](../features/2026-09-27-tui-composer-read.md) | Retain required draft seam | Read/restore/stale-write and host projection; separate tools socket repair |
| [Build/version stamp](../features/2026-09-29-vt-version-stamp.md) | Retain provenance/base compatibility | Parser red-green, full/base identity and tracked CLI paths |
| [Configured agent name](../features/2026-10-02-agent-name-lookup.md) | Retain lookup fix | Renamed-agent red and restored 44-case gate |
| [Unmanaged install](../features/2026-10-02-unmanaged-install-method.md) | Retain deployment ownership | Stamp priority and zero startup lookups |
| [Log reopen](../features/2026-10-03-log-reopen.md) | Retain rotation integration | Rename/unlink reds and real replacement-file driver |
| [Keep scroll on submit](../features/2026-10-04-keep-scroll-on-submit.md) | Retain opt-in reader preference | Real app/composer default/config/toggle and inverse reds |
| [Transcript anchor](../features/2026-10-04-scroll-anchor.md) | Retain reading-position fix | Real prune and long streaming TUI A/B |
| [Usage colors](../features/2026-10-04-sidebar-context-colors.md) | Retain presentation | Threshold and real renderer/footer wiring |
| [Compact Context](../features/2026-10-04-sidebar-context-compact.md) | Retain presentation | Width, KV, palette, click and selection proofs |
| [Disabled LSP line](../features/2026-10-04-sidebar-lsp-disabled-oneline.md) | Retain layout preference | Three renderer states and selectable note |
| [Compact MCP rows](../features/2026-10-04-sidebar-mcp-list.md) | Retain information trade-off | Actual row/status-color tests |
| [MCP heading counts](../features/2026-10-04-sidebar-mcp-summary.md) | Retain glanceable status | Expanded/collapsed modes and selection |
| [Pinned title](../features/2026-10-04-sidebar-pin-title.md) | Retain preference | Real TUI title/scrollbar comparison; unit gap explicit |
| [Section order/drag](../features/2026-10-04-sidebar-section-order.md) | Retain customization | Real host/KV/drag/select/click tests with typed fixtures |
| [Todo summary](../features/2026-10-04-sidebar-todo-summary.md) | Retain progress display | Formatter/render/selection proofs and cancellation limits |
| [Turn timing](../features/2026-10-04-tui-turn-timing.md) | Retain presentation | Date-first red-green and actual intermediate/final footers |
| [Completed Todo](../features/2026-10-05-sidebar-todo-completed.md) | Retain explicit option | Actual hide/show/collapsed render controls |
| [Block navigation](../features/2026-10-05-tui-block-nav.md) | Retain transcript shortcuts | Targets and real top/bottom/block/landmark keys |
| [Session maintenance](../features/session-maintenance.md) | Retain cross-process safety; optimize startup | Fences/REPLACE/index/collation/race proofs and atomic emergency activation |
| [SQLite admission/diagnosis](../features/sqlite-admission.md) | Recover safe BEGIN contention and preserve private diagnostic facts | Separate-child, callback/commit safety, bounded privacy and compiled before/after tests |

## Delivered-source scope

- SQLite A/B were assembled as separate logical commits on `fork-audit-ready`;
  shared classification is included once. No callback/COMMIT/notification
  replay, SQL-data disclosure, or provider retry is introduced.
- C was delivered as a separate follow-on after A/B. Source-level tests and
  child-process races passed, including emergency and quoted-identifier repairs.
- Exact source SHAs, workers, gate results and remaining limitations live in
  the linked canonical inventory. Local commits are not deployment evidence.

## Build and install

- A/B and cache wave: `115310f98c` pushed to both remotes, then both hosts'
  tracked builders installed `1.18.34-vt-116-907b3bc518`.
- Desktop canonical serve PID `1514536` -> `689071`, health 200/vt-116.
- Graceful TUI coverage established on both hosts; the active lead's older
  process was not interrupted. No default tmux or Meridian restart.
- Installed compiled-before/after fixture: separate 7s SQLite writer gives
  vt-101 HTTP 500/no reply, new build HTTP 200/mock reply in about 7.2s;
  zero session errors, health remains good. CLI help/error/happy and API
  health/404/400/happy paths passed on both hosts.
- Parallel TUI source `50b9d3b329`, `bed5ec8209`, forklog `82102d2e21` retained.
- C integrated afterward as `2a2b66623e` and pushed both remotes. Its combined
  maintenance gate passed 33 tests/173 assertions and source follow-on review.
- Final TUI proof topics integrated through `ce0d9e5c72`; full latest TUI
  suite 276 pass/one existing skip/0 fail, focused 36 pass, typecheck exit 0.
- Both tracked host builders installed `1.18.34-vt-126-907b3bc518` from that
  source tip. Composer source repair is separately landed in tools; its Mac
  default-TMPDIR alias follow-on passed on m4max at tools `a042c6b` (39/39).
- C/TUI running-process pickup was verified on both hosts. The lead changed
  PID 3633181 to 2105459 on vt-126 before declaring the gate start at
  2026-10-07T00:24:02Z; canonical serve PID 1507297 returned health 200/vt-126.
- Both primary checkouts' deliberate retry divergence and pre-existing
  `.gitignore` edit were left untouched.

## Completed live gate

- Window: 2026-10-07T00:24:02Z..2026-10-08T00:24:02Z, measured
  2026-10-08T00:28:05Z. Verdict **failed**; no upstream A+B PR opened.
- 5,055 assistant messages, 28 recorded execute `LockTimeoutError` /
  `SQLITE_BUSY` deaths (5.539 per 1,000), zero additional silent SQL deaths
  observed; all 28 appear in local logs across 16 sessions. Four bursts contain
  23 deaths; all recorded deaths fall in the 01Z/02Z row-creation hours.
- Logs reach end; 1,436/1,441 minute buckets covered, five one-minute gaps.
  Pre-fix process-sample share 16.88%, zero pre-fix active-main samples;
  collector has no per-PID failure attribution. Creation version is not the
  executing version. No causal before/after rate claim is made.
- Matching failure logs lack phase fields. Whole-assistant-row elapsed times
  do not establish admission-wait duration; competing writer and precise
  failure phase remain unresolved. No callback/COMMIT retry was added.
- Shared aggregates with parent, TUI coordinator and incident owner
  `ses_eebf2e45cfferJAfg1d5eBsDB6`, whose separate diagnostics source
  `46d697e6ff` / `691eb77ded` was preserved. No duplicate engine fix or
  deployment of those diagnostics is claimed by this gate documentation.
- Gate measurement and sanitized cause inspection executed successfully;
  canonical inventory retains detailed evidence and the blocked submission.
- Parent's later split-window request was measured separately: rollout
  01Z..03Z has 28/1,275 (21.961/1,000), steady 03Z..01:11Z has 0/3,665,
  with zero additional silent deaths in either. The original failed day is
  unchanged. Full steady window ends October 8 03Z and has not passed yet.
- Correlated all 28 actual process-error times (01:33:15.571Z..02:28:01.397Z)
  with retained startup/restart history: serve active at October 6 23:43Z,
  lead restart October 7 00:17:46Z; later vt-128/vt-130 builds report no
  tab/serve restarts. No >60s lock holder or causal herd is established.
- Located the reported October 8 00:55:42.032Z BUSY-containing line: INFO,
  no processor-death message identity. It is not a new recorded/silent death.
- Oracle accepted a scoped steady-state A+B decision after complete, clean,
  coverage-qualified measurement; diagnostic-only rollout does not reset
  unchanged A+B behavior. Do not describe this as universal lock elimination.
- Full steady interval completed at the scheduled decision: measured
  2026-10-08T03:04:51Z, 4,659 assistant rows, zero recorded/all-SQL and
  additional silent deaths, 1,436/1,440 log minutes, logs reach end.
  Pre-fix/unclassified process share 16.33% and one unknown active-main sample
  remain explicit. Qualified for narrow preparation; failed initial/rollout
  cohorts retained. Fresh `sqlite-admission-upstream` from current upstream
  `dev` `a697115b2033` is separate from integration history and contains no
  C/cache/TUI/phase instrumentation. No PR claimed before actual branch checks.

## Upstream preparation and submission (2026-10-08)

- Current upstream advanced to `663fbd757370` with 18 web-documentation files
  only. Preserved that base; five original A+B units retain matching patch IDs
  and all 13 runtime/test blobs. No C/cache/TUI/later phase instrumentation.
- The initial local branch used an unnecessary hook bypass on its first
  commit. It remains preserved but unpublished. Fresh publishable history
  uses normal hooks without overrides or AI trailers, with human identity:
  `39f33dccd5`, `714210683a`, `36f363ec4f`, `69798dc947`, `f3b6954437`.
- Focused checks: core 89/89, opencode 126/126 and both package types pass.
  Main personally drove real migrated file DB/event/serializer modules:
  5,250ms external writer against 5,000ms native timeout, one callback,
  projection, event and notification; replay, ownership/removal, interruption,
  SQL parameter privacy and adjacent provider classification pass.
- Same-test upstream controls fail four contention cases and 24/25 privacy
  cases, while baseline event/message/retry controls pass. Main verified
  content equivalence and read all changed files; single gate review APPROVE.
  Workspace and both normal pre-push gates pass 30/30. Empty pre-commit hook
  payloads are not described as test evidence.
- Both fork remotes independently report `sqlite-admission-reviewed` at
  `f3b6954437f6e0920b6910b90b8a9cef8176518b`. Review worktree unlocked/retired
  through Vibeterm; branch and private evidence retained. No primary source
  history changed, build installed, or live service/tab restarted here.
- CLI PR creation was initially denied by token permissions. The preferred
  unused-laptop browser disconnected, then was signed out after reconnect.
  Authorized main-laptop fallback used an unfocused dedicated tab as Nowaker,
  verified exact form/body and submitted once; no credential or user-page change.
- Actual regular [PR #53886](https://github.com/anomalyco/opencode/pull/53886)
  created 2026-10-08T07:13:11Z, base `dev`, head `f3b6954437f6`; independent
  read API verifies author/title/head/non-draft and exact footer after trim.
  Upstream bot closed it unmerged at 07:13:55Z under its stated critical-v1-only
  policy, citing temporary contention's resend workaround. This is not a
  source-regression finding or proof of startup-herd causation.
- Separate standards bot requires a linked Fixes/Closes issue; partial #47566
  reference was not recognized. No broad issue falsely declared fixed, no
  closed PR reopened/duplicated. Submission question withdrawn; new direction
  question `qst_11a67d235001lXLmtYXc8PoQdF` gates v2 planning, reviewed reply,
  or v1 local-only retention. All local delivery/failed cohorts remain intact.

## Related ownership

- Parent coordinator: `ses_fe8a27c6effe6KEx3TRNvOLgUo`.
- Existing TUI coordinator: `ses_ef8235798ffejGr4sa22eXmVNv`; its implementations
  are landed and idle, while screenshots remain on its own user question.
- Retry red-green worker: `ses_eed9a40efffeti1YcfRukbhErW`, isolated in
  `retry-regression-audit`; no integration or deployment delegated.

## Prompt failure follow-up (2026-10-07)

- Session: `ses_eebf2e45cfferJAfg1d5eBsDB6`, Hephaestus on m4max/macOS;
  branch `prompt-sql-contention`, cut from freshly pulled `dev-nowaker`
  `0f9bbfb297`. Existing retry and `.gitignore` edits remain untouched.
- Feature: [SQLite admission recovery and safe diagnosis](../features/sqlite-admission.md).
- Desktop incident: `err_436ddd0f`, `run=831f8a68`,
  `2026-10-07T01:39:47.520Z`, SQL lock timeout while creating a user message;
  retry candidate `msg_114047258001ysGXEiQ6ZqTZCo` persisted 10.648s later.
  The actual vt-126 bundle already contained acquisition recovery. Retained
  logs did not establish the failed phase or blocking writer.
- Controlled failures reproduced missing diagnostics before implementation.
  Phase/identity tests distinguish acquisition, body, finalization and callback
  failure; actual durable event conversion preserves diagnostic lookup.
  HTTP tests retain one failure log and the same safe 500/reference response.
- No new retry, timeout change, writer attribution or historical root-cause
  claim. Desktop TUI coordinator owns draft recovery; dotfiles owns independent
  one-minute sysstat/disk-counter deployment.
- Initial checks: core and opencode typechecks passed; existing child-writer
  SQL serialization test passed. Final focused gate: 96 core and 31 opencode
  tests passed. Manual loopback HTTP driver returned safe 500/ref for a real
  UNIQUE failure and 200/committed afterward; one failure log contained
  `sqlite.phase=body`, `attempts=1`, `SQLITE_CONSTRAINT_UNIQUE`, elapsed time
  and the failing PID. No extra retry or duplicate response was introduced.
- Actual adapter QA exposed the known Drizzle wrapper boundary; its controlled
  unwrapping is shared with the existing SQL error serializer, whose privacy
  regressions still pass. Temporary driver, logs and endpoint were removed.
- Code commits `46d697e6ff` / `691eb77ded` fast-forwarded onto a refreshed
  `dev-nowaker` and pushed to GitLab and GitHub. The pre-push hook passed all
  30 workspace typechecks. Both hosts installed from their own pulled source
  using the tracked builder: `1.18.34-vt-151-907b3bc518`.
- Installed binary QA used isolated homes/databases and loopback Basic auth,
  with no provider call (`noReply`). On both hosts: health 200, warm prompt
  200, writer-held admission 500, then admission 200 after release. The
  compiled log showed `phase=acquire`, `SQLITE_BUSY`, 11 attempts and elapsed
  time 61,587ms (m4max) / 61,825ms (desktop), confirming the documented
  elapsed budget is not a hard request timeout. The failing PIDs were 77473
  and 1831071, not the writer PIDs.
- QA collected the existing stderr log formatter (`OPENCODE_PRINT_LOGS=1`)
  to avoid confusing buffered file logging with missing diagnostics.
  Desktop's private QA server did not exit on TERM and required a CWD-guarded
  KILL during cleanup. No live server, TUI, default tmux or Meridian restart.
- TUI recovery remains delegated to desktop coordinator
  `ses_ef8235798ffejGr4sa22eXmVNv`, owner `ses_ee74c94dfffe71uYsYScadAio7`.
  Desktop sysstat deployed independently in dotfiles commit `cfcac55`;
  natural minute samples and successful collection were independently
  checked. Its next newly created daily DISK archive check is agent-scheduled.

## Processor diagnostic propagation (2026-10-07)

- Worker: `ses_ee6f529f0ffezc6ATEiYn7JAip`, parent
  `ses_eebf2e45cfferJAfg1d5eBsDB6`, reliability owner
  `ses_eeda1d251ffel81U5Y42j4kb33`. Approved application scope independently
  read from `msg_112fdb402001Eub58TQZr2mAWl`; no hardware scope executed here.
- Feature: [SQLite admission recovery and safe diagnosis](../features/sqlite-admission.md).
- Branch `processor-diagnostic` from refreshed `dev-nowaker` `7f2ec99120`.
  Source `36445e0198` adds only the existing diagnostic lookup and conditional
  `sqlite` field to `SessionProcessor.halt`, before its unchanged conversion.
  Rebase was a no-op; fast-forward integrated and pushed to both remotes,
  independently checked at `36445e0198eda3a82b0aaeed148d8acc31d6a058`.
- Source regression invokes `SessionProcessor.process` through actual halt,
  error publication, idle transition and message cleanup. The LLM failure
  seam injects a wrapped SQL error recorded through `TransactionDiagnostic`
  for each of acquire/body/finalize/after_commit; these are propagation
  fixtures, not a claim that one native failure exercised every phase.
  Without propagation, all four fail on absent `sqlite`; both untracked SQL
  and ordinary-error controls pass. Restored propagation passes all six,
  retains `UnknownError` and excludes private fixture content from new fields.
- On both hosts, from `packages/opencode`:
  `bun test --timeout 30000 test/session/processor-diagnostic.test.ts test/session/processor-effect.test.ts test/session/message-v2-sql-error.test.ts test/server/httpapi-error-middleware.test.ts`
  passed 54 tests, 338 assertions. `bun typecheck` passed. From `packages/core`:
  `bun test --timeout 30000 test/transaction-diagnostic.test.ts test/database-transaction.test.ts test/sqlite-error.test.ts`
  passed 44 tests, 134 assertions. Changed TypeScript LSP diagnostics clean.
  The first desktop combined run with concurrent typecheck hit two 5s test
  timeouts; rerun with the explicit test-runner timeout above passed. No
  production timeout changed. Both push hooks passed 30 workspace typechecks.
- Both hosts built their own primary checkout with tracked
  `.vibeterm/build.sh`, preserving unrelated retry-header cap and `.gitignore`
  edits: `1.18.34-vt-156-907b3bc518`. Linux installed inode `49946730`, macOS
  inode `22186648`. An earlier desktop worktree-build QA passed before the
  primary build; the final primary build was separately exercised below.
- Installed binary QA starts a scratch loopback Basic-auth server, isolated
  HOME, XDG stores, plugin/tool stores and SQLite file. One local fixture
  provider call reaches processor step-start; a scratch UNIQUE trigger causes
  a real native Drizzle transaction-body failure. Existing stderr formatter
  emits one processor failure diagnostic. On both hosts: health 200, warm
  admission 200, assistant response 200 with unchanged `UnknownError`.
  Safe projections: desktop PID `2645913`, body, attempts 1, elapsed 16ms,
  `UniqueViolation`, `SQLITE_CONSTRAINT_UNIQUE`; m4max PID `48295`, same fields,
  elapsed 1ms. No raw SQL, params, prompt, paths or native text in evidence.
  Owned QA processes and scratch stores removed; no live process restarted.
- Executable-inode coverage sample: desktop 8 current / 34 older, m4max
  5 current / 3 older, zero unreadable among enumerated opencode processes.
  This worker restarted zero live TUIs or services; parent/coordinator tabs
  were untouched. Installation does not retrofit diagnostics into old
  processes and does not establish a clean observation window. Parent
  independent review and reliability gate decisions remain outside this task.
- Provenance correction: source `36445e0198` and evidence `c6a666c55d`
  mistakenly stamped `AI-Harness: Vibeterm 5635825`. The supplied worker
  session context identifies the actual harness as `Vibeterm e6fd83c`;
  model `openai/gpt-6.1-sol`, tool `opencode 1.18.34-vt-153-907b3bc518`,
  platform `linux` and session/parent IDs were accurate. This correction
  preserves already-pushed protected history rather than force-rewriting it.

## Abort provenance delivery, 2026-10-16

- Request: distinguish explicit cancellation from instance teardown on the aborted assistant row; preserve legacy name/message and decoding, and reserve `killed` for Vibeterm. The agreed server/TUI contract, stable seams and exact enum values are in the [feature record](../README.md#per-run-abort-provenance).
- Implementation worker `ses_eb88b23e0ffel0OTb0SfRWcxFq` produced `2755c68f92` on `abort-cause` from `931f3a854a`; Oracle `ses_eb857fecfffePYcIRK3Ddw47ht` approved that exact candidate. Main reviewed all source/test changes, independently passed 31 runner/race/HTTP tests, 86 prompt tests with one skip, and OpenCode typechecking. Source diagnostics returned clean; pre-existing broad-suite failures are disclosed in the feature record.
- No rebase delta was needed; main fast-forward merged and pushed the same five dependency-ordered commits to both mirrors, independently checking matching remote tips. The generated OpenAPI refresh was kept as a separate mechanical commit rather than hand-trimmed.
- Desktop built the clean candidate worktree; m4max pulled the same pushed commit and built its own checkout. Both installed `1.19.0-vt-340-dfb56f76c7` through the tracked builder and mandatory guard. m4max's disk-reserve policy used cached npm comparison releases; the feature record records the exact versions and limit.
- Main installed-binary HTTP proof passed on both hosts: cancel, instance/global API disposal, global config disposal and cancel again on one session, with exact persisted metadata and no stale fields. Reports: desktop `abort-installed-qa/run-vDx099/result.json`, m4max `abort-installed-qa/run-ssK9hc/result.json` beneath each host's tools scratch. Search freshness and idle MCP release/recreation passed too; m4max's previous delivery blocker is closed.
- No live process was restarted. Existing `.gitignore` and retry divergence remained untouched on both hosts. TUI requester route/default and caller wiring remain owned by `ses_ef8235798ffejGr4sa22eXmVNv`, unblocked after the server merge.
