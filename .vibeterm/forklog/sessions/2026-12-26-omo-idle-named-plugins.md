# File plugins named by their package count as "not OMO"

## Identity

- Workday: 2026-12-26
- Session: [`ses_d5e55efceffef1l36Z15xNi4ay`](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d5e55efceffef1l36Z15xNi4ay)
- Agent/platform: `Sisyphus - ultraworker` on `anthropic/claude-opus-5-6` / linux (hania-arch)
- Repository: `webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `fix/omo-idle-named-plugins`, on `e351c93275`; rebased onto `3220680687` on 2026-12-29
- Upstream base: `f5019b302d`
- Source result commit(s): `1f95584c73`
- Forklog commit: this file's introducing commit

## Goals

- Vibeterm's collector could restart no idle tab on mini: 826 of 826 attempts on 2026-12-25 were refused with "engine did not grant a sealed background work proof".

## Features touched

- [Cooperative owner retirement](../features/2026-10-11-owner-retirement.md), after [its idle proof](2026-12-12-omo-owner-idle-proof.md).

## What changed

- `idleIdentity` read a file plugin's nearest `package.json` but used its name only to recognise OMO. A plugin with any other name and no module `id` stayed `unknown`, and one unknown plugin keeps the instance's slot from ever becoming ready. Meridian's plugin and two of Vibeterm's were such plugins, so no process that loaded them could be proven idle. A name now counts as "other", as it already did for npm plugins. A plugin without an id that no `package.json` names stays `unknown`.
- `acquireOmoIdle()` says why it refuses: `reason` on `unknown` names the plugin or the missing report, and on `busy` lists the counts ("1 running task, 2 monitors"). Ordinary `acquire()` and the HTTP API are unchanged.
- Later, on 2026-12-29, `b8dea9bc0d` reworded one of these counts: "OMO operation" instead of "OMO start in progress".

## Verification

- `test/fixtures/plugin-omo-retirement.ts named-callable` reproduces the refusal on the old `plugin/index.ts` and passes with the change. The `unidentified`, `legacy`, `mixed` and `symlinked-legacy` cases still refuse.

## Build and install

- Not built. A running tab gets it at its next start.
