# The model, agent and command lists of a folder are kept, whichever answer comes first

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `location-lists-kept` (on `6b432bee62`)
- First local commit: `8d6edcfeb3`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: `f5019b302d`; its `v1` has the same lines
- Upstream: none, needs the user's word

## Original request

The forks coordinator [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu), after a finding by `ses_d4ebc600dffe03jwiQ5DQurx9l`:

> "undefined is not an object (evaluating 'current[part]')", 353 times a day, in packages/tui/src/context/data.tsx:482-545. A model or provider list is stored for a folder whose entry was never created; only location.refresh (line 472) creates it.

## Release note

- The TUI no longer drops the list of models, providers, agents, commands, integrations, references or skills of a folder when that list arrives before the folder itself is known.

## Rationale and constraints

- At start the lists are requested beside `location.refresh`, and a `catalog.updated` event refreshes them for any folder. A list that came first threw and was lost until the next refresh.
- Solid's `setStore("location", key, { model })` merges into the entry or stores a new one. By path (`key, "model", list`) it throws without an entry. An array inside the object replaces the old one.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `8d6edcfeb3` | 2026-12-28 | All seven lists are stored as an object | `result.location.*.refresh` in `packages/tui/src/context/data.tsx` |
| — | 2026-12-30 | One function stores all lists. They no longer load at the start ([lists on demand](./2026-12-30-lists-on-demand.md)) | `storeLists` in `packages/tui/src/context/data.tsx` |

## Verification

- `packages/tui/test/cli/tui/data.test.tsx`, "keeps the lists of a folder whose location was never refreshed".
- Not reproduced in a real tab.

## Timeline

- 2026-12-28 `ses_d63b75b4fffe55RYk6tGVpL6ds` - initial build.
- 2026-12-30 [`ses_d44198eccffeHD7UZV7P2p4dkU`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d44198eccffeHD7UZV7P2p4dkU) - one function for all lists.
