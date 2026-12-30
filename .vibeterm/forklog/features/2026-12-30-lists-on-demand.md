# The TUI loads lists when somebody needs them, not at every start

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `lists-on-demand` (on `9d54ab71f0`), `menu-keeps-item` (on `fc47228218`)
- First local commit: `92148e05a8`
- Current local commit(s): `92148e05a8`, `c2bcbf9118`
- Upstream base when introduced: `f5019b302d` (upstream `v1`)
- Last checked against upstream: not checked
- Upstream: none, needs the user's word

## Release note

- A new tab needs about a quarter less CPU to start, and a prompt sent right away is answered sooner. The references in the `@` menu and the list of providers to connect now load the first time you open them.
- When commands arrive while the `/` menu is open, the cursor stays on the command it was moved to. Before, Enter could run another one.

## Original request

The user, about mini:

> computee i pegged on mini because we have 23 tabs ... p0 now - find out why

> all i want to ensure it is saving compute

Ordered by [`ses_da82d52cfffeNfgRENYutNhXxD`](https://portal.vibeterm.m1pro.ts.nowaker.net/session/ses_da82d52cfffeNfgRENYutNhXxD) after a CPU profile of a starting tab.

## Goals

- A start asks for none of the eight v2 lists (location, agent, command, integration, model, provider, reference, skill) and not for `GET /provider` and `GET /provider/auth`.
- The first `@` loads the references, and opening the connect dialog loads the providers and their sign-in methods. Both say that they are loading, fill in without another key, and typing goes on meanwhile.
- A failed load is tried again at the next opening and never counts as an empty list.
- Two askers at once share one request. A change event reads again only what was read before.

## Non-goals

- `GET /config/providers`, which the prompt and the model picker need, stays part of the start.
- The seven v2 lists other than the references have no reader. Their code stays.

## Rationale and constraints

- The server builds the v2 lists from every known provider and model, and answering the model and provider lists made it report "integration updated", so each start asked for both four times. `GET /provider` is several megabytes, and the comment beside it said that only the connect dialog reads it.
- Readers checked: `useData` is used by `prompt/autocomplete.tsx` alone, `provider_next` and `provider_auth` by `dialog-provider.tsx` alone, which the model picker shares while no provider is connected. Plugins get `sync.data.provider`, another list. OMO and Vibeterm's plugins ask the server themselves.
- The default folder used to come from `GET /api/location`. It now comes with the first answer to a request that names no folder.
- Providers and sign-in methods are both awaited before either is shown. With the providers alone, a quick Enter would offer an API key to a provider that has other ways to sign in. If only the methods fail, the providers are listed and the dialog says that something is missing.
- References and the server's commands can arrive while the menu is open. The cursor stays on the item it was moved to. Commands are padded to the longest name, so they are compared without the padding: a longer name that arrived late had left the cursor on `/abort` instead of `/agents`.
- A read that fails after a change came in is made again at once, so an open dialog recovers by itself.
- `ses_d3f533dc5ffeJXfMq5aVbOdK3I` had removed the v2 model and provider lists on its own branch (`bc3fdc2f1b`). This change replaces that commit.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `92148e05a8` | 2026-12-30 | lists load on demand | `createOnDemand` in `packages/tui/src/util/on-demand.ts`; `defaultReferences`, `refreshLoaded` and `storeLists` in `context/data.tsx`; `providers` in `context/sync.tsx`; `DialogProvider`; `referenceNote` in `prompt/autocomplete.tsx` |
| `c2bcbf9118` | 2026-12-30 | the cursor of both menus keeps its item; what is missing is named; a failed read after a change is made again | the effect on `options` in `prompt/autocomplete.tsx`; `popularProviders` in `dialog-model.tsx` |

## Verification

- `test/util/on-demand.test.ts`, `test/component/lists-on-demand.test.tsx` and `test/cli/tui/data.test.tsx` in `packages/tui`. The new cases fail without the change, except the one that connects a provider, which holds what worked before.
- All of `packages/tui`: 2,401 pass, 0 fail. `bun typecheck` there: exit 0.
- CPU of the OpenCode process from its start to 30 s after the prompt is ready, on z97, with the real plugin list, four starts of each build in turn:

| | `9d54ab71f0` | `92148e05a8` |
|---|---|---|
| idle tab, mean (single starts) | 17.8 s (16.6, 16.8, 17.5, 20.3) | 12.7 s (11.0, 11.5, 11.5, 16.8) |
| tab with one prompt, mean (single starts) | 22.5 s (21.6, 22.2, 22.9, 23.2) | 19.4 s (18.9, 19.2, 19.6, 20.1) |
| prompt ready to answer drawn, mean | 4.7 s | 2.8 s |

  The highest figure of both idle rows is from the same round. The prompt was answered by a fake model on the same machine.
- Manual surface: a real tab with this build on z97, without network, with Vibeterm's and OMO's plugins and one configured reference. No list request 3 s after the prompt was ready. `@` said "Loading references…" and listed the reference 0.07 s later; the second `@` asked nothing. `/connect` said "Loading providers…" and showed Groq after 1 s, with the filter typed meanwhile kept. After a made-up API key, Groq's models were in the picker 1.3 s later.
- `c2bcbf9118`: the four new cases fail without it. All of `packages/tui`: 2,422 pass, 0 fail.
- Manual surface for `c2bcbf9118`: `opencode attach` on the desktop, through a proxy that cut the connection for one list. `@`, the providers and the sign-in methods each said what was missing, and the next opening filled the list. With `/command` held back, the cursor stayed on `/debug` when a longer command arrived.

## Known gap

- On the home screen the logo is drawn over the menus, so it can cover part of a line, also of these messages. That is older than this change.

## Timeline

- 2026-12-30 [`ses_d44198eccffeHD7UZV7P2p4dkU`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d44198eccffeHD7UZV7P2p4dkU) - introduced. The same day, after the review by `ses_d3a0adb81ffeHTKcNzq6lvIRc6`: `c2bcbf9118`.

## Current maintenance notes

- An upstream bump can bring a new reader of one of the seven v2 lists. Nothing loads them, so it has to ask, as the `@` menu does with `load`.
- `test/component/lists-on-demand.test.tsx`, "a start asks for none of the lists", fails when a merge brings the requests back.
