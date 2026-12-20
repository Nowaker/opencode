# A TUI plugin sets the composer's agent, model and variant

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `tui-set-profile`
- First local commit: `34abf7d68b`
- Current local commit(s): `34abf7d68b`
- Upstream base when introduced: `006d837c50` (upstream `v1`, `v1.19.5`)
- Last checked against upstream: `006d837c50`

## Original request

Damian, quoted by the TUI-plumbing coordinator [`ses_d887e9c9affebQndlW8hi6e2s4`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d887e9c9affebQndlW8hi6e2s4):

> session loading screen takes a very long time to let me see the agent the session will use. and switching it is impossible (i think). speed it up. make it show up as fast as possible ... and make tab/shift-tab switch agents. make it FAST. it can use cached values. it doesn't have to be PERFECT. agent/model/variant changeable.

The coordinator's ask to the fork:

> a TUI plugin API that sets agent, model and variant directly, for example `api.prompt.replace({ text, agent, model, variant })` or a sibling `api.prompt.setProfile(...)`, so the loader can apply any model, not only the ones on the recent list, without driving keys.

## Goals

- A plugin sets the composer's agent, model and variant, any subset, with the same effect as the TUI's agent, model and variant pickers: the next prompt runs on them and model.json remembers them the same way.
- Invalid input is refused with a typed reason and changes nothing.
- A capability flag lets a client detect support.

## Non-goals

- Per-turn overrides. The next-turn work (`next-turn-admission`) owns one-prompt options through `replace({ promptOptions })`; this sets the standing pick.
- The opencode-tools composer bridge route; opencode-tools adds it.

## Rationale and constraints

- Vibeterm's loader applied a choice by pressing Tab, F2 and ctrl+t in the staged pane until the identity row matched, so it could only reach models on the recent list.
- A sibling `setProfile` instead of an extended `replace`: the profile is not draft content and needs no text compare-and-set, and `replace` is already extended by the next-turn branch.
- Every field is checked before any is set, so a refusal never leaves a half-applied profile.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `34abf7d68b` | 2026-12-19 | `api.prompt.profile()`, `api.prompt.setProfile()`, `api.prompt.setsProfile` | `TuiComposerProfile*` in `packages/plugin/src/tui-prompt.ts`; `createPromptProfile` in `packages/tui/src/plugin/prompt-profile.ts`; `local.model.valid`/`forAgent`/`variants` in `packages/tui/src/context/local.tsx` |

## Verification

- `bun test test/routes/session/set-profile.test.tsx` (packages/tui, hania-arch) - 3 pass: a set profile is what the next typed prompt runs on; an unknown model, a variant the model lacks, a subagent, another session and a malformed model are refused and change nothing; a subset leaves the other fields alone.
- `bun test test/routes/session/adopt-latest-selection.test.tsx test/prompt-control.test.ts` - pass (48 with the new file).
- `bun typecheck` in packages/tui and packages/plugin - clean.

## Timeline

- 2026-12-19 [`ses_d71ca1954ffedZzhSVJ2S6IdlL`](../sessions/2026-12-19-tui-set-profile.md) - initial build.
- 2026-12-19 [`ses_d71ec0aeeffey7ILFyfdD3I4Q5`](../sessions/2026-12-19-next-turn-override.md) - `profile()` and `setProfile()` report a pending next-turn override as `nextTurn` and leave it alone (`98a9ff2a69`).

## Current maintenance notes

- An upstream bump must keep `local.agent.set`, `local.model.set(..., { recent: true })` and `local.model.variant.set` as the pickers' setters; `setProfile` calls them so its effect stays equal to a pick by key.
