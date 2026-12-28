# Side bar headings select as text, and sections move by a grip or with ctrl

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `sidebar-drag-grip` (on `d564a7224a`, three commits), then `sidebar-headings` (the same three on `6b432bee62`, and the focus fix)
- First local commit: `67782bbe68`, rebased as `bf21b8243b`
- Current local commit(s): `bf21b8243b`, `088f9b0181`, `95653b48ec`, `fdb9fab9a5`, `ffa74df48f`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: `f5019b302d`

## Original request

> let's disable this stupid limitation. always allow selecting anything anywhere. including clickable elements like model, variant. doesn't matter. all selectable, always.

`msg_27c6dc5c3001pCw25IqJkq9ch0`, 2026-12-16. For the one place left, the headings, he ticked two answers of `qst_2915bdfaa001qheWS1JUuuoH96` on 2026-12-21: "Select on headings" (reordering moves to a small grip next to each heading) and "Reorder with a modifier" (a plain drag selects, ctrl moves the section).

## Release note

- A drag on a side bar heading selects its text, as everywhere else. To move a section, drag the `⠿` at the right of its heading, or hold ctrl (printed `fn` on the Macs) and drag the heading.

## Rationale and constraints

- One gesture cannot both select and move, so the plain drag selects and the claimed ones move. A press claims the gesture on the heading row only, with ctrl or on the grip.
- The grip stands in the gutter the side bar already had, so headings and counts keep their place. It is not selectable and never copied.
- opentui answers ctrl and a press with extending the selection. Its patch now offers that press to `onSelectionPress` of what is under the pointer, which only a side bar section sets, and extends the selection when none takes it. An ordinary `onMouseDown` never hears it: the first version sent it one, and a ctrl press on the ✕ of the Getting started card closed the card.
- Losing the terminal's focus drops the move. opentui marks the gesture aborted on focus loss, but still sends the release as a drop to whatever is under the pointer, so the side bar forgets the pressed section itself. Closing the side bar, or opening another session, while a section is held drops the move too and releases the pointer.
- No setting: it replaces a gesture and adds no display to choose.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `bf21b8243b` | 2026-12-20 | a mouse handler can claim a ctrl press that would extend a selection | `processSingleMouseEvent` and the public `setCapturedRenderable` in `patches/@opentui%2Fcore@0.4.5.patch` |
| `088f9b0181` | 2026-12-20 | headings select, grip and ctrl move | `wrap` in `packages/tui/src/plugin/slots.tsx`; `onHeaderClick` in `packages/tui/src/feature-plugins/sidebar/click.ts` |
| `95653b48ec` | 2026-12-20 | docs | `packages/web/src/content/docs/tui.mdx` |
| `fdb9fab9a5` | 2026-12-28 | a drag that loses focus moves nothing | `cancel` in `slots.tsx` |
| `ffa74df48f` | 2026-12-28 | a ctrl press reaches only a registered gesture; closing the side bar drops a held section | `onSelectionPress` in the opentui patch; `grab` in `slots.tsx` |

## Verification

- The focus test in `test/plugin/slots.test.tsx` failed for the grip and for ctrl before the fix (order became `mcp, context`) and passes after it; `bun typecheck` in `packages/tui` is clean.
- Manual surface, on the NAS from source in a throwaway tmux at 120 and 60 columns: dragging over "Todo" put `Todo` in the tmux clipboard and moved nothing; a ctrl drag that lost focus on the way moved nothing; the same drag without it moved Todo below the LSP line. The key was sent as the terminal's ctrl bit, not pressed on a Mac keyboard.

## Timeline

- 2026-12-28 [`ses_d43c188a8ffenV6GHXnJLYDvMh`](https://portal.vibeterm.nas.ts.nowaker.net/session/ses_d43c188a8ffenV6GHXnJLYDvMh) - rebase, focus fix.
- 2026-12-20 [`ses_d8364b653ffeU6MN25LS7fs6oS`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d8364b653ffeU6MN25LS7fs6oS) - introduce; the coordinator's review sent back the focus fault.

## Current maintenance notes

- An opentui bump has to keep the ctrl hunk in both chunks of the patch, bun and node.
