# Buttons that filter the side bar's to-dos

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `todo-filter-buttons` (on `6b432bee62`)
- First local commit: `4fa578f5b1`
- Current local commit(s): `4fa578f5b1`, `b64d111ee3`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: `f5019b302d`

## Original request

> `[arrow] Todo 5+1/42        [ ] [•] [✓]` <- display, right aligned, icon-buttons, that toggle these items from the todo list. red and green (maybe those not bright/high contrast ones) to indicate the state of the filter. Auto-switch: On  is very nice green, use that one. and use pink-ish for disabled.

`msg_28271fe550011yE6ErqgI0zIH8`, 2026-12-17. The same message asks for a floating side bar, which has a branch of its own.

## Release note

- The Todo heading in the side bar has three buttons, `[ ] [•] [✓]`. Click one to hide or show the open, current or completed to-dos.

## Rationale and constraints

- `sidebar.todo_filter`, off by default as stock opencode has no such buttons; Vibeterm turns it on.
- The colors are the theme's success and error, the green the prompt shows "Auto-switch: On" in and a soft red in the default theme.
- A cancelled to-do is drawn as `[ ]`, so the `[ ]` button covers it.
- The counts in the heading keep covering every to-do, so a filter never looks like finished work.
- What is hidden is one choice for all sessions, in kv.json under `sidebar_todo_hidden`. With the setting off it has no effect: nothing on screen could bring the to-dos back.
- No buttons on a collapsed list, or on one of two items or fewer, which has no arrow either. Such a short list shows every to-do; the choice stays saved for longer ones.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `4fa578f5b1` | 2026-12-28 | the buttons and `sidebar.todo_filter` | `View` in `packages/tui/src/feature-plugins/sidebar/todo.tsx`; `Sidebar` in `packages/tui/src/config/index.tsx` |
| `b64d111ee3` | 2026-12-28 | a list without the buttons is never filtered | `buttons` in `todo.tsx` |

## Verification

- The new test in `test/feature-plugins/sidebar-sections.test.tsx` failed before the change; all 45 tests of `test/feature-plugins` pass after it. `bun typecheck` in `packages/tui` is clean.
- `c8f36502f3` (2026-12-28), test only: that test reads the Todo heading as it is drawn, because the grip of [side bar headings](./2026-12-20-sidebar-heading-selection.md) takes the heading's last column.
- Manual surface, from source on the NAS in a throwaway tmux at 160, 120 and 60 columns: a click on `[✓]` left the three open to-dos and turned the button red, a click on `[ ]` left the current one.

## Timeline

- 2026-12-28 [`ses_d43c188a8ffenV6GHXnJLYDvMh`](https://portal.vibeterm.nas.ts.nowaker.net/session/ses_d43c188a8ffenV6GHXnJLYDvMh) - introduce.
