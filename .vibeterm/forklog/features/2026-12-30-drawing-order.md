# What has the highest zIndex is drawn on top, also beside an empty `<Show>`

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `logo-behind-menu` (on `menu-keeps-item`, `3b2bf4d26c`)
- First local commit: `0001d1cd49`
- Current local commit(s): `0001d1cd49`, `eeec90b82e`
- Upstream base when introduced: `f5019b302d` (upstream `v1`)
- Last checked against upstream: not checked
- Upstream: none. The defect is in OpenTUI 0.4.5 and needs the user's word before anything is sent there.

## Release note

- The logo on the home screen no longer covers the `/` and `@` menus.

## Original request

The forks coordinator [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu), 2026-12-30:

> THE LOGO OVER THE / AND @ MENUS on the home screen: yours, P2, people see it every day. Test first, with the drawing order as the thing under test; if the cause is in OpenTUI, a patch in our patches folder is fine

## Rationale and constraints

- OpenTUI sorts the children of an element by `zIndex` and draws them in that order. A `<Show>` that shows nothing leaves a placeholder among them that has no `zIndex`. Every comparison with `undefined` is false, so the sort took the placeholder as equal to both its neighbors, and an element behind it could stay after one with a higher `zIndex`.
- On the home screen the prompt has `zIndex` 1000 and holds the menus. The logo was mounted beside such a placeholder, so it was drawn after them.
- The same order decides which element gets a click, so a click on a covered row went to the logo.
- A missing `zIndex` now counts as 0, which is what every other element without one has.
- A toast had no `zIndex` either and stood above the home prompt only because of the wrong order. With the right one an open menu covered it, so an error could go by unseen. Toasts have 2000 now: above the prompt, below dialogs (3000).

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `0001d1cd49` | 2026-12-30 | a missing `zIndex` counts as 0 | `ensureZIndexSorted` of `Renderable` in both chunks of `patches/@opentui%2Fcore@0.4.5.patch` |
| `eeec90b82e` | 2026-12-30 | a toast is drawn above the home prompt and its menus | `zIndex` in `Toast`, `packages/tui/src/ui/toast.tsx` |

## Verification

- `test/ui/drawing-order.test.tsx`: the drawing order and the clicks beside an empty `<Show>`, and the home screen with the `/` and `@` menus open over the logo. Both fail without the patch.
- Manual surface: `opencode attach` on the desktop, 140 by 45. Both menus covered the logo completely, and it was back when they closed.
- All of `packages/tui`: 2,424 pass, 0 fail.
- The complete run found that `test/app-lifecycle.test.tsx` left the text "hi" to the next prompt in the same process. It clears it now.

- `eeec90b82e`: a long message with the `/` menu open at 80 by 24, which fails without it. All of `packages/tui`: 2,425 pass, 0 fail. In a real tab on the desktop, an error at the start stood whole over the open menu.
- The reviewer drew every pair of siblings in the complete suite with both orders. Where they overlap, only the home prompt changed.

## Timeline

- 2026-12-30 [`ses_d44198eccffeHD7UZV7P2p4dkU`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d44198eccffeHD7UZV7P2p4dkU) - introduced. The same day, after the review by `ses_d3a0adb81ffeHTKcNzq6lvIRc6`: `eeec90b82e`.

## Current maintenance notes

- An OpenTUI bump must keep the change or bring its own; `test/ui/drawing-order.test.tsx` fails otherwise.
