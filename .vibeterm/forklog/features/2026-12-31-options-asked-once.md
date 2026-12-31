# An open session asks for its options only when one may have changed

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `options-asked-once` (on `de8c800ac8`)
- First local commit: `7c0ca77abb`
- Current local commit(s): `7c0ca77abb`, `ffe404ac39`, `1a2fc3eb15`
- Upstream base when introduced: `f5019b302d` (upstream `v1`)
- Upstream: nothing to file. The session options and the per-session auto-switch exist only in this fork.

## Release note

- An open tab uses less processor time while the AI works: it no longer reads the advanced options again at every step.

## Original request

The m4max cost coordinator [`ses_da82d52cfffeNfgRENYutNhXxD`](https://portal.vibeterm.m1pro.ts.nowaker.net/session/ses_da82d52cfffeNfgRENYutNhXxD), 2026-12-31:

> please measure the CPU of ONE such read on mini [...] If it is 0.1 s or more, build the fix: a tab keeps the answer instead of asking the same again, and a changed option must still take effect at once.

## Rationale and constraints

- One read costs 297 ms of CPU on mini (median of ten, scratch database, real settings). The open tabs there asked at most 16.6 times a minute.
- Cause: each `session.updated` fetches the auto-switch status, which puts a new object in the store. `on(() => status?.revision)` runs again for a new object even if the number is the same.
- An open session reads its options at its start, when the advanced options are opened, after a save, after a reconnect to the engine, when a turn ends, and when one of these values changes: title, directory and what is saved under `metadata.vibeterm` on the row; owner, preference and state of the auto-switch with those of the automatic return. The first answer about the row or the auto-switch counts as a change.
- The end of a turn is the safety net: a default or a rule changed in the settings shows by then, without a list that has to be complete. While the session is idle such a change waits for the next turn or for the advanced options to be opened.
- The auto-switch revision doesn't count: it also rises when a turn moves to another route and back. The saves that check it keep using it.
- While this tab saves an option its reads wait, and one follows. Before, a read could show the old value and drop the answer of the save.
- Not used: an exact engine event for the end of a turn. That read is a net; with a queued prompt that starts at once it comes a turn later.
- Under `metadata.vibeterm` the records of a running turn are left out by name (`NoOption`). A new key counts as an option until it is named there: that costs a read too many, never a stale option.
- An option another program saves straight into the row shows with the next update of the row, as before.
- Not changed: once the owner has answered with the saved spawn model or the subtask models, that detail is asked again only when the advanced options are opened. Another tab's change to it stays unseen on the prompt line until then, as before this branch.
- The comparison takes 0.84 ms (median, desktop at load 30) for the largest row metadata found, 102,000 characters of notes. Not measured on mini.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `7c0ca77abb` | 2026-12-31 | values compared instead of objects | `savedOptions` and `switchValues` in `packages/tui/src/component/prompt/index.tsx`, `savedOptionValues` in `prompt-options.ts` |
| `ffe404ac39` | 2026-12-31 | title, directory, owner, reconnect and the end of a turn; one effect for all | `rowValues` and `switchValues` in `packages/tui/src/component/prompt/index.tsx` |
| `1a2fc3eb15` | 2026-12-31 | choices instead of the revision, reads wait for this tab's saves, first answers count, no leftover listener | `holdOptionReads` in `packages/tui/src/component/prompt/index.tsx` |

## Verification

- `packages/tui/test/routes/session/auto-switch.test.tsx`: updates that change no option cause no read; a saved priority, a changed rule, a new revision and a removed priority cause one each. It fails without the change and without either half of it.
- The same file: a new title, directory, owner and saved choice, each alone, and a reconnect cause one read each; what another tab saved shows with its new value; a changed setting shows when the turn ends and causes no read before. Each of the six turns red without its part of the change.
- A real OpenCode in a terminal with a plugin that counts the reads, one turn with six bash calls (Linux): 10 reads in the session before, 1 with `7c0ca77abb`, 2 with both commits, at the start and at the end of the turn (two runs). On `03e522eab3`: 8 before, 2 merged with this branch (two runs).
- `1a2fc3eb15`: a turn that claims another route and comes back causes no read; an update during a save waits and the save's answer stays; an owner that answers late causes one read; after a permission request a reconnect causes one read, not two. All four are red on `6f9e6451f6`. The same turn as above: 3 reads, two at the opening and one at its end, also merged with `03e522eab3`.
- `7c0ca77abb` with all of `packages/tui`, on a desktop at load 80: 2480 pass, 3 fail at their limit of 5 s (one in `clipboard.test.ts`, two in `app-lifecycle.test.tsx`). Alone the three pass, 3 of 3 with the change and 2 of 2 without. Both files are green with a limit of 60 s.
- `packages/opencode/test/cli/tui`: 100 pass, 0 fail. On Linux only.

## Timeline

- 2026-12-31 [`ses_d44198eccffeHD7UZV7P2p4dkU`](https://portal.vibeterm.nas.ts.nowaker.net/session/ses_d44198eccffeHD7UZV7P2p4dkU) - introduced.
- 2026-12-31 [`ses_d44198eccffeHD7UZV7P2p4dkU`](https://portal.vibeterm.nas.ts.nowaker.net/session/ses_d44198eccffeHD7UZV7P2p4dkU) - `ffe404ac39` after the review by `ses_d325018adffe`: what the prompt line shows could stay old.
- 2026-12-31 [`ses_d44198eccffeHD7UZV7P2p4dkU`](https://portal.vibeterm.nas.ts.nowaker.net/session/ses_d44198eccffeHD7UZV7P2p4dkU) - `1a2fc3eb15` after the second review by `ses_d325018adffe`.
