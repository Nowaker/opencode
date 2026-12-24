# 19 - Start each directory's location services once (v1)

Status: READY ONCE ITS ISSUE IS OPEN AND THE FORK FIX HAS HAD A CLEAN DAY LIVE, NOT FILED. Reproduced on stock `v1` `c618499abc` on 2026-12-22 (below). No upstream issue describes this bug, so open the issue drafted below first, when this entry is next to file and a slot is free, then replace `#ISSUE` in the PR body with its number. Slot state: [00-open-slots](00-open-slots.md).

- Target: `anomalyco/opencode:v1`, base `c618499abc` (`v1.19.6`). Head: `Nowaker:share-location-services`, [`df5ebd2b10`](https://github.com/Nowaker/opencode/commit/df5ebd2b10), one commit, 4 files.
- Fork counterpart: `35c1e88150` on `fff-on-demand`, not yet on `dev-nowaker`; update this line with the landed SHA. The other two commits of that branch (start the file finder on first search, rescan on demand instead of watching) are not part of this candidate.
- Author: [`ses_d63614081ffe82fwaUbRl4Y8KI`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63614081ffe82fwaUbRl4Y8KI). Review: [`ses_d61841398ffe1scAMeYcCbaEFz`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d61841398ffe1scAMeYcCbaEFz), for the fork coordinator [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu).
- Issue and PR search 2026-12-22 (`booting location services`, `location services twice`, `LocationServiceMap`, `plugins loaded twice`): nothing on `v1` for this. [#70982](https://github.com/anomalyco/opencode/pull/70982) is open against `dev` and resolves symlinks in v2's map key; it doesn't overlap.
- OpenCode 2 (`dev`) builds one map in `packages/core/src/effect/app-node-builder.ts`, and its map already has a canonical key. The bug is not expected there, but that was read from the source, not tested.

## Reproduction on stock v1 (2026-12-22, mini)

The branch's two test files on unmodified `v1` `c618499abc` source, run with `--timeout 60000`:

| Source | `packages/core`: `test/location-layer.test.ts` | `packages/opencode`: `test/server/httpapi-v2-pty.test.ts` |
|---|---|---|
| stock | "reuses cached services for constructed and decoded location refs" fails | "shares one set of location services with the v1 PTY routes" fails: `/api/pty` returns `[]` |
| only the key change | pass | fails |
| only the routes change | fails | fails |
| both | pass | pass |

Three existing terminal tests also fail intermittently on mini under load (load average 65-138), with and without the fix. Each was run 24 times per side, alternating:

| Test | Stock `v1` failed | With the fix failed |
|---|---|---|
| `httpapi-pty`: "hides exited sessions on the legacy surface" | 22 of 24 | 23 of 24 |
| `httpapi-v2-pty`: "applies plugin shell environment before forced PTY values" | 12 of 24 | 15 of 24 |
| `httpapi-v2-pty`: "serves location-wrapped PTY routes and retains exited sessions" | 8 of 24 | 8 of 24 |

Rerun both files on a quiet machine before filing.

## Upstream issue (open before filing; bug-report form)

Title: `v1: every open directory starts its location services twice`

```markdown
### Description

On OpenCode 1, each open directory starts two sets of location services: two file finders with their file watchers, two filesystem watchers and two sets of plugins. An idle TUI pays for both, which is noticeable in a large repository that other processes keep writing to.

The two sets also don't see each other. A terminal created with `POST /pty` is missing from `GET /api/pty` for the same directory.

There are two causes, and each is enough on its own:

- `createRoutes` builds a location service map of its own, while `Agent` and `SystemPrompt` use the shared `locationServiceMapLayer` (since #34625).
- The map compares location refs by their keys, so `{ directory }` and `{ directory, workspaceID: undefined }` count as different locations.

Expected: one set of location services per directory.

### Plugins

None.

### OpenCode version

1.19.6 (`v1` at c618499abc)

### Steps to reproduce

1. Start OpenCode with a `references` entry in its config, so that `Agent` loads the directory's location services at startup.
2. Search its log for `booting location services`: the line appears twice for the same directory.
3. Or create a terminal with `POST /pty`, then call `GET /api/pty` with the same `x-opencode-directory`: the list is empty.

### Operating System

macOS

### Terminal

Not terminal-specific.
```

## Title

`fix(opencode): start each directory's location services once`

## Upstream body

<!-- BEGIN PR BODY -->
### Issue for this PR

Fixes #ISSUE

### Type of change

- [x] Bug fix
- [ ] New feature
- [ ] Refactor / code improvement
- [ ] Documentation

### What does this PR do?

Every open directory starts its location services twice: two file finders, two filesystem watchers and two sets of plugins. An idle TUI uses CPU and memory for both, and a terminal created through `/pty` doesn't show up in `/api/pty`.

After this change each directory has one set of location services:

- The HTTP routes use the shared `locationServiceMapLayer`, like `Agent` and `SystemPrompt`, instead of building a map of their own.
- The map treats a location without a workspace the same whether `workspaceID` is missing or `undefined`. Locations in different workspaces stay separate.

One behavior to know about: disposing an instance now also ends that directory's `/api/pty` terminals that have no socket attached, as it already did for those created through `/pty`. An attached one keeps running until its socket closes, but it can't be reconnected.

### How did you verify your code works?

- `packages/core/test/location-layer.test.ts` checks that both forms of the location get the same services.
- `packages/opencode/test/server/httpapi-v2-pty.test.ts` creates a terminal through `/pty` and finds it in `/api/pty`.
- Both fail on unmodified `v1` and pass with the fix. Applying only one half of the fix leaves one of them failing.

### Screenshots / recordings

Not a UI change.

### Checklist

- [x] I have tested my changes locally
- [x] I have not included unrelated changes in this PR

This PR is AI generated, but under direct supervision and on request of @Nowaker.
<!-- END PR BODY -->

Before filing: open the issue above and put its number in place of `#ISSUE`, recheck upstream `v1` and a free slot, and verify the branch still merges cleanly.
