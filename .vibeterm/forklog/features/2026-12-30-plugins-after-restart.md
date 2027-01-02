# Plugins work again after Restart on the crash screen

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `plugins-after-restart`
- First local commit: `576e60aa7b`
- Current local commit(s): `576e60aa7b`, `e4bb7c7066`, `00769c08d2`
- Upstream base when introduced: `f5019b302d` (upstream `v1`)
- Last checked against upstream: not checked

## Release note

- After a crash, Restart also starts your plugins again, so the tab keeps its side bar, takes prompts from other sessions and keeps saving what you type.

## Original request

None from a person. Found while checking what happens to unsent text after a crash.

## Goals

- Restart ends every plugin with the screens it was started on and starts it once on the new ones.
- What a plugin registered goes with it, also when its cleanup hangs or it registers something after its end. Nothing is listed twice.

## Non-goals

- A plugin's own state isn't kept. A plugin that wants to go on where it was keeps that at the top level of its module, which lives as long as the process.

## Rationale and constraints

- Restart builds the screens anew, but the plugins stayed on those that had crashed. Their prompt was gone for good, so the tab looked alive and no plugin could reach it.
- OpenTUI keeps one slot registry per renderer and takes no other context for it, so that context follows the current API.
- opencode-tools must be able to start twice in one process before this ships: `5fe59c4d74` there goes live first.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `576e60aa7b` | 2026-12-30 | Plugins are ended with the crashed screens and started again on the new ones | `packages/opencode/src/plugin/tui/runtime.ts`, `packages/tui/src/app.tsx`, `packages/tui/src/plugin/slots.tsx` |
| `e4bb7c7066` | 2026-12-30 | A plugin's registrations are removed also when its cleanup hangs, or when it registers late | `packages/opencode/src/plugin/tui/runtime.ts` |
| `00769c08d2` | 2026-12-30 | A sound pack registered late doesn't take the new start's place | the same |

## Verification

- `packages/opencode/test/cli/tui/plugin-restart-runtime.test.ts`, `plugin-lifecycle.test.ts`.
- In real Vibeterm tabs: see the [session record](../sessions/2026-12-30-plugins-after-restart.md).

## Timeline

- 2026-12-30 [`ses_d68025cadffeGgP6I9MAZi391s`](../sessions/2026-12-30-plugins-after-restart.md) - written, and checked in real tabs on hania-arch.
