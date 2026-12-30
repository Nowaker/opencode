# A Meridian capture model never becomes the model a new session starts on

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `debug-not-recent`
- First local commit: `ff4af67679`
- Current local commit(s): `ff4af67679`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: not checked

## Release note

- Picking a debug model (`anthropic-debug/<model>`, `openai-debug/<model>`) no longer makes it the model that later sessions and agents without a model of their own start on. They start on the model you used before it. The tab you picked it in stays on it, and the model picker lists it as always.

## Original request

The Meridian coordinator ([`ses_fe8a27c6effe6KEx3TRNvOLgUo`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_fe8a27c6effe6KEx3TRNvOLgUo)), 2026-12-30:

> Please write the fork part yourself (P3, the session transfer goes first): in the OpenCode fork, a debug pick must never become the default for a session or agent that names no model, neither in the TUI (packages/tui/src/context/local.tsx) nor on the server (Provider.defaultModel). Keep it visible in the picker's recent list if that is easy, and skip it only where the list is read as a default.

The fork coordinator ([`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu)), the same day:

> My wish for the fork half: a debug model is never stored in recent at all, instead of being skipped when it is read.

## Goals

- A model whose requests carry `x-meridian-debug: capture` is never written to `model.json`'s `recent`, by a pick or by cycling favorites.
- So neither the TUI's fallback model nor the server's `Provider.defaultModel`, which both take the first valid entry of `recent`, can start a session on it.

## Non-goals

- The picker's recent group no longer shows a capture model after it was picked; it stays listed under its provider.
- `Provider.defaultModel` itself is unchanged: it only reads the list.

## Rationale and constraints

- Vibeterm generates the debug providers (`opencode-tools` `_lib/meridian-profile-models` `debugModels`). Meridian answers each of their turns with the path of a file it wrote the request to; nothing reaches the provider. A session that started on one by default would answer nothing real.
- Vibeterm sets no top-level `model`, so `recent[0]` is the default for every session and agent without a pin.
- The marker is the request header itself, the one thing that makes the model answer nothing real, rather than a list of provider ids. The fork already carries Meridian code (`packages/opencode/src/provider/meridian-attribution.ts`).
- Skipping the model where `recent` is read was rejected in favour of never storing it, at the fork coordinator's wish: one writer instead of several readers, Vibeterm's included.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `ff4af67679` | 2026-12-30 | `recentModels` leaves `recent` unchanged for a capture model; `capturesOnly` reads a model's headers | `capturesOnly`, `recentModels` and `remembered` in `packages/tui/src/context/local.tsx` |

## Verification

- `bun test test/context/local.test.ts` in `packages/tui` - 3 pass (new: a capture model is never stored, the model before it stays first).
- `bun typecheck` in `packages/tui` - clean.
- Manual surface: a TUI started from the branch with scratch XDG directories and a throwaway tmux socket, `recent` seeded with `plain/alpha-model`. Picking the capture model left `recent` as `[alpha]`; picking `charlie` gave `[charlie, alpha]`; picking the capture model again left `[charlie, alpha]`. The picking tab showed the capture model; a new TUI on the same state started on Charlie. The same run on unchanged `dev-nowaker` stored the capture model and started the new session on it.

## Timeline

- 2026-12-30 [A capture model is never stored in recents](../sessions/2026-12-30-capture-model-not-recent.md) - [`ses_d634c17e0fferRhd91KgXTAE6Z`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d634c17e0fferRhd91KgXTAE6Z) wrote `ff4af67679`.

## Current maintenance notes

- An upstream change to how `local.tsx` writes `recent` (a new writer, a renamed `recentModels`) must keep passing the capture check; `local.test.ts` holds it.
- If upstream ever stores `recent` server-side, the same check belongs there.
- Vibeterm's `opencode-tools` `d9c1ca6f1d` documents this; its readers of `model.json` (`agents-models-ls`, the loader, the delivery catalog) read `recent` as OpenCode does and need no change.
