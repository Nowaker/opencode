# A short side bar floats over the chat

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `floating-sidebar` (on `6b432bee62`)
- First local commit: `26d0b1b8fa`
- Current local commit(s): `26d0b1b8fa`, `cb03f69c50`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: `f5019b302d`

## Original request

> opencode sidebar: for sidebars whose content of title + sesid + todos + mcps (whether collapsed or expanded), if that content would take LESS space than viewport height minus prompt height, le'ts introduce a floating mode or something, while the sidebar is floating. the default width of the content should then be assumed to be as if there is no sidebar, and as if sidebar just floats. it just floats arond it. if you have sestitle+sesid+collapsed mcps, todos, etc. then you'll see much more.

`msg_28271fe550011yE6ErqgI0zIH8`, 2026-12-17.

## Release note

- `sidebar.float`: a side bar short enough to end above the prompt lies over the top right corner, and the chat and the prompt use the whole width.

## Rationale and constraints

- Off by default. Whether Vibeterm turns it on waits for Damian's look at the pictures: since 2026-12-25 `rightSidebar.keepOpen` keeps the tab at one width, and a side bar that outgrows its place docks and redraws the chat narrower.
- It is the same `Sidebar` component in the same place of the tree; only its height and position change, so its scroll place and folded sections stay.
- It decides with the rows of an empty prompt. A prompt that grows takes rows from the floating side bar, which then scrolls. Docking on it would redraw the chat while he types.
- The chat does not wrap around it: text would wrap anew on every scrolled row. Long lines run under the side bar until they scroll below it.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `26d0b1b8fa` | 2026-12-28 | `sidebar.float` | `sidebarFloats` in `packages/tui/src/routes/session/index.tsx`; `Sidebar` in `routes/session/sidebar.tsx`; `sessionPromptMinRows` in `packages/tui/src/layout.ts` |
| `cb03f69c50` | 2026-12-28 | an empty side bar counts as measured | `contentRows` in `routes/session/sidebar.tsx` |

## Verification

- `test/routes/session/sidebar-float.test.tsx`, 4 pass: a short side bar floats and a growing prompt does not dock it, a long one docks, without the setting it docks, one with nothing between title and footer floats. `bun typecheck` in `packages/tui` is clean.
- Manual surface, from source on the NAS in a throwaway tmux at 200, 160 and 60 columns. At 60 the side bar is an overlay as before.

## Timeline

- 2026-12-28 [`ses_d43c188a8ffenV6GHXnJLYDvMh`](https://portal.vibeterm.nas.ts.nowaker.net/session/ses_d43c188a8ffenV6GHXnJLYDvMh) - introduce.

## Current maintenance notes

- opentui reports an empty box as one row high, so an empty side bar is measured one row too tall.
- Known gap: the startup screen (`instant/frame.ts`) draws the prompt beside a docked side bar, so with `sidebar.float` on, the prompt widens once when the session has loaded.
- 2026-12-29, trial on `sidebar-float-wrap`, not landed: the chat wraps around the floating side bar, block by block (`util/float-wrap.ts`). With 500 real messages nothing runs under the side bar and nothing below a changing block moves. A scroll step costs 2 to 10 times the docked side bar's at the median and 2 to 15 times in the slowest 5% (five runs of 200 steps each way), because about one step in five changes a block's width, and OpenTUI then lays out the whole chat, and again in the next frame for the resized text. Without that second layout the slowest 5% stay far above twice the docked side bar's, so the trial ended here.
- Known gap of `sidebar-float-wrap`: a tool call and its output are two blocks, so a box that reaches past the side bar is narrow above and wide below.
