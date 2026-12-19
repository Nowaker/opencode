# Cap the session prompt at half the transcript column

## Identity

- Workday: 2026-12-14
- Session: `ses_d88ff35ffffeucFPkBaG8sf3wd` (subagent of coordinator `ses_ef8235798ffejGr4sa22eXmVNv`)
- Agent/platform: Sisyphus-Junior, `anthropic/claude-opus-5-5` / darwin (m4max)
- Repository: `Nowaker/opencode` fork
- Integration branch: `dev-nowaker`
- Development branch(es): `fix/composer-max-height`, cut from `dev-nowaker` `689343f493`
- Upstream base: `006d837c50` (tree equals `v1.19.5`)
- Source result commit(s): `6b8445ba1c` (amended from `6367bb3e7a`/`6cc47a718f`/`b27448229f`/`1ddf56430d`/`580840e31f`/`0443f047e3`/`3b987f10da` after six Oracle reviews; rebased onto `dev-nowaker` `81a873069e`)
- Forklog commit: this file's introducing commit

## User requests

Relayed by coordinator `ses_ef8235798ffejGr4sa22eXmVNv`:

> Fix the opencode fork TUI composer. A long prompt grows without limit until the transcript is hidden entirely. Once it reaches the window height, typing glitches: the text no longer renders and only the block cursor moves along the last line. There's also no way to scroll within the prompt.

## Goals

- The session prompt is capped at a share of the window that leaves the transcript visible, with a sane minimum.
- The caret line stays visible while typing; the prompt scrolls with arrow keys and the mouse wheel; rendering stays correct past the cap.
- On a short terminal the transcript keeps at least four rows of real content (INBOX and SUBMITTING rows stay visible): the composer shrinks below its six-row floor down to one text row and drops its padding rows.
- The mouse wheel over the composer scrolls its view only and never moves the caret.

## Constraints and non-goals

- No build or install, no push (`dev-nowaker` push hold), no live data/config, no tab restarts.
- The home screen prompt is unchanged: it has no transcript to keep visible.

## Upstream finding

- Upstream `v1` caps the textarea at `prompt.max_height ?? max(6, terminal/3)`: `packages/tui/src/component/prompt/index.tsx:1345` (`maxHeight` memo) and `:1375-1376` on `upstream/v1` `c618499abc`. Upstream `dev` hard-codes `max(6, terminal/3)` with no config: same file `:1856`, `:1972-1973`.
- The fork kept that default in `TuiLayout.promptRows` (`packages/tui/src/layout.ts`, `Prompt.minMaxHeight`/`maxHeightRatio`) and did not lose it. It honors a configured `prompt.max_height` up to `sessionPromptSpace`, the whole transcript column. The user's `tui.json` sets `prompt.max_height: 999`, so the prompt filled the column and hid every message. Restoring upstream alone would not help: upstream also honors 999, and without the fork's clamp it overflows the screen.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `Nowaker/opencode` | `fix/composer-max-height` | `689343f493` | `6367bb3e7a` | commit |
| `Nowaker/opencode` | `fix/composer-max-height` | `6367bb3e7a` | `b27448229f` | rebase onto `b3eddebf90`, `1f483f87e2`, then `7702ae2ce9`; amend for Oracle review |
| `Nowaker/opencode` | `fix/composer-max-height` | `b27448229f` | `1ddf56430d` | rebase onto `7cf8549a78`, then `94ca5be96d`; amend for Oracle review round 2 |
| `Nowaker/opencode` | `fix/composer-max-height` | `1ddf56430d` | `580840e31f` | rebase onto `a493f103a5`, then `e69afdeffe`, then `678e478a7d`; amend for Oracle review round 3 |
| `Nowaker/opencode` | `fix/composer-max-height` | `580840e31f` | `0443f047e3` | amend for Oracle review round 4 and the copy-fidelity gate; rebase onto `3d9fac879f` |
| `Nowaker/opencode` | `fix/composer-max-height` | `0443f047e3` | `3b987f10da` | amend for Oracle review round 5 |
| `Nowaker/opencode` | `fix/composer-max-height` | `3b987f10da` | `6b8445ba1c` | amend for Oracle review round 6; rebase onto `81a873069e` |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Prompt start height, percentage sizes and home screen layout](../features/2026-10-12-home-screen-layout.md) | changed: session prompt limit, short-terminal transcript floor, wheel keeps the caret | `6b8445ba1c`, tests and capture below |

## Verification

- `bun test test/layout.test.ts` (packages/tui) - 9 pass, 0 fail.
- `bun test test/routes/home-layout.test.tsx` - 24 pass, 0 fail, including instant-frame parity for the session prompt with `max_height: 999` and `"50%"`.
- `bun run typecheck` in packages/tui - exit 0.
- Manual surface: source TUI (`bun run ./src/boot.ts` in packages/opencode) on throwaway tmux socket `composer-qa`, 120x40, scratch `XDG_*`/tool/plugin dirs, `OPENCODE_DISABLE_PROJECT_CONFIG=1`, `tui.json` copying the live `prompt.max_height: 999`.
  - Before the fix: 51 typed lines took all 33 text rows (screen rows 3-35); the transcript was gone.
  - After: a 200-line bracketed paste (raw, `ctrl+x` then paste) shows lines 187-200 in screen rows 21-34; the transcript ("hello there", the API error, the assistant header) stays in rows 1-10.
  - Typing 16 words at the cap: the caret column advanced with each word on row 34 and the text rendered with it; at the wrap the viewport scrolled one row and the caret moved to column 14 of the new line.
  - 60 `Up` presses moved the view to lines 144-158 with the caret on row 23. Ten SGR wheel-up events showed lines 134-148, and five wheel-down events moved the top row to line 139; the transcript stayed visible throughout.
- Oracle review of `6cc47a718f` (relayed by coordinator `ses_ef8235798ffejGr4sa22eXmVNv`), quoted:

  > BLOCKING - packages/tui/src/layout.ts:183-193: The six-text-row floor takes priority over leaving room for the transcript. With `max_height: 999`, I resized a session with a 200-line draft to 100x9: the composer still accepted input, but the transcript's one remaining row was blank. At 100x14 it showed only a border, with neither INBOX nor SUBMITTING visible.
  >
  > FOLLOW-UP - packages/tui/src/component/prompt/index.tsx:2591: The textarea's wheel handler moves the insertion point as well as the viewport. Three wheel-up events moved the caret from line 200 to 195 without a click; subsequent typing edited line 195.

- Fix for the blocking finding: `sessionPromptLimit` never leaves the transcript fewer than `Session.transcriptMinRows` (4); `sessionCompact` drops the prompt's padding rows and the column gap when four transcript rows and a full-chrome one-text-row prompt do not fit (9 rows: compact; 14 rows: full chrome, 3 text rows).
- Fix for the follow-up: OpenTUI 0.4.5's native editor re-centres the view on the caret before every frame, so `PromptTextareaRenderable` parks the caret while the wheel holds the view (cursor hidden, `cursorOffset` reports the parked caret, next key/paste restores it first; a click or other caret move places it anew).
- `bun test test/routes/session/short-terminal.test.tsx` - 4 pass: at 9 and 14 rows with `max_height: 999` and a 200-line draft, an INBOX note and a SUBMITTING prompt (badge and body) sit above the composer's caret line and status row. With the five layout files reverted to `6cc47a718f`'s versions: 0 pass, 4 fail.
- `bun test test/component/prompt-wheel.test.tsx` - 1 pass: three wheel-ups over a 200-line draft hide line 200, `api.prompt.read().caret` stays `{ offset: draft.length }`, and a typed `Z` lands at the end of line 200. With `textarea.ts` reverted: fail (caret moved).
- Also passing on round 1's tree: `test/layout.test.ts` 9, `test/routes/home-layout.test.tsx` 24, `prompt-typing` + `prompt-paste` 29, `prompt-footer` + `prompt-preview` 22, `prompt-undo` + `prompt-placeholder-delete` 7, `provenance-actions` + `instant/config` 5; `bun run typecheck` in packages/tui exit 0.
- Manual surface (source TUI, throwaway socket `composer-qa2`, `OPENCODE_DISABLE_MODELS_FETCH=1` because the scratch cache has no models.dev copy): with the 200-line paste, 100x30 shows lines 193-200 under the transcript; 100x14 keeps "hello there" and the assistant header above a composer with line 200; 100x9 goes compact and keeps three transcript rows above it (the fake API's retry status wrapped to two rows, taking the fourth). Three SGR wheel-ups at 100x30 moved the view to lines 190-198 with the terminal cursor hidden (`cursor_flag=0`); typing `Z` appended to line 200 and brought it back into view.
- The original "text stops rendering, only the block cursor moves" glitch did not reproduce at 120x40 or 50x30 on the pre-fix source. It is attributed to the prompt sitting at the column edge. TBD whether it recurs with the cap in place.

- Oracle review round 2 of `b27448229f` (relayed by coordinator `ses_ef8235798ffejGr4sa22eXmVNv`), quoted:

  > BLOCKING - packages/tui/src/component/prompt/autocomplete.tsx:459-462, 651-656, 765: Type `/sa` on the first line of a long draft, wheel down over the composer, then click `/sample` in the open menu. `hide()` reads the native `logicalCursor` at the scrolled position, not the parked caret. In my repro it deleted five lines of draft text.
  >
  > BLOCKING - packages/tui/src/layout.ts:191-209, packages/tui/src/component/prompt/index.tsx:2562-2575: The compact threshold assumes one status row; the one-text-row minimum then overrides the measured budget when chrome wraps. At 100x9 a two-line retry footer hid the SUBMITTING body; at 42x9 it hid the entire transcript.
  >
  > FOLLOW-UP - packages/tui/src/component/prompt/textarea.ts:106-123: A wheel-up on a one-line `abc` draft hides the caret even though nothing scrolls. Park only when the viewport moves.
  >
  > FOLLOW-UP - routes/session/index.tsx:1707-1710: resizing across the compact threshold gives 1-2 intermediate frames with <4 transcript rows, then stabilizes.

- Fixes: `logicalCursor` and `deleteRange` restore the parked caret before reading or editing (covers autocomplete hide/complete, mention lookup and every other native-caret reader); a wheel step that cannot move the view parks nothing; the prompt's box is capped at `limit` and clips what wraps past it, and in compact mode the agent/model row and status row are held to one row and the auto-switch detail rows are omitted (the instant frame clamps its status row the same way); the session route caps the measured column at the terminal height so the frame after a shrink uses the new height.
- `bun test test/component/prompt-wheel.test.tsx` - 3 pass: the 200-line wheel test (cursor hidden while parked, shown again after a key); a wheel over a one-line `abc` draft leaves the cursor shown and in place; `/sa` on the first line of a 201-line draft, five wheel-downs, then a click on `/sample` gives `/sample \n` plus the whole draft. With `textarea.ts` reverted to round 1: the last two fail.
- `bun test test/routes/session/short-terminal.test.tsx` - 13 pass: INBOX and SUBMITTING stay above the caret line and the composer's bottom edge at 100x9, 100x14 and 42x9, each with and without a wrapping retry footer, and on every frame of a 100x30 to 100x9 shrink. With `component/prompt/index.tsx` and `routes/session/index.tsx` at round 1: 100x9 with retry and three 42x9 cases fail; without the column cap the shrink test fails.
- Also passing on round 2's tree: `layout` + `home-layout` 33, `prompt-typing` + `prompt-paste` 29, `prompt-footer` + `prompt-preview` 22, `prompt-undo` + `prompt-placeholder-delete` 7, `prompt-mention` + `prompt-paste-dialog` 26, `provenance-actions` + `instant/config` 5, `instant/session` + `instant/editor` 21; `bun run typecheck` in packages/tui exit 0.

- Oracle review round 3 of `1ddf56430d` (relayed by coordinator `ses_ef8235798ffejGr4sa22eXmVNv`), quoted:

  > BLOCKING - packages/tui/src/component/prompt/index.tsx:2564-2577, 2592-2593: With a 200-line draft and `max_height: 999`, resize 100x24 → 100x8 → 100x24. The textarea settles at 10 rows instead of 7; the footer disappears, and typing `Z` updates line 200 without displaying it. `measureChrome()` subtracts the textarea height from the **already capped** outer box, so it keeps undercounting chrome after the resize. Measure the chrome independently of the cap, and test both directions across the compact threshold. At 100x7 the same layout puts the bottom border over the only text row; drop nonessential chrome before it can cover the editor.
  >
  > FOLLOW-UP - index.tsx:2836-2841, 2875-2904: At 42x9, an 84-character retry message lost its actionable tail. Clicking the visible text did nothing: expansion is gated on `message.length > 120`, not whether the footer clipped it. Make clipped retry messages open the full error.

- Fixes: the prompt measures its agent/model row, auto-switch rows and status row each on its own, unclamped, and `TuiLayout.promptChrome(limit, rows)` picks the chrome from those and the limit alone: full, compact, then without the bottom edge, the agent/model row and the status row in that order, so one text row stays uncovered. `sessionCompact` became `sessionPromptGap` (the column gives up its gap first). The instant frame uses the same `promptChrome` and paints only what it keeps. OpenTUI ignores an undefined `height`/`overflow`, so a chrome row that grows back sets `"auto"`/`"visible"` explicitly. A retry message opens in full on a click whenever it is cut short or reworded, runs past the status row's right edge, or wraps past a compact prompt's one row.
- `bun test test/routes/session/short-terminal.test.tsx` - 18 pass, including the round-3 cases: 100x24 → 100x8 → 100x24 and 100x24 → 100x7 → 100x24 with a 200-line draft come back to the fresh 24-row frame exactly (7 draft rows, status row shown), and a typed `Z` shows on line 200 with the status row; at 100x7 the edge never covers the `draft line 200` row and typed text shows; at 42x9 an 82-character retry message (cut at 80) and a 49-character one (wrapped past the compact row) both open the `Retry Error` dialog with the full text on a click. With `packages/tui/src` at round 2: all five round-3 cases fail.
- `test/layout.test.ts` - 10 pass, including the drop order at limits 6/4/3/2/1, wrapped chrome needing more room, and one text row at session heights 9, 8, 7 and 6.
- Also passing on round 3's tree before the final rebase (`packages/tui`, two files per run): `layout` + `home-layout` 34, `prompt-wheel` + `short-terminal` 21, `prompt-typing` + `prompt-paste` 29, `prompt-footer` + `prompt-preview` 22, `prompt-undo` + `prompt-placeholder-delete` 7, `prompt-mention` + `prompt-paste-dialog` 26, `instant/session` + `instant/editor` 21, `provenance-actions` + `instant/config` 5; `bun run typecheck` exit 0.
- `e69afdeffe` (fleet target builds) left `packages/opencode` failing typecheck (`test/fixture/target-build.test.ts:13`, TS2769), which failed the workspace pre-push hook. Its fix landed on `dev-nowaker` as `678e478a7d`; this session's duplicate `d129f34390` was dropped and its branch deleted. Rebasing onto `678e478a7d` conflicted in one line with `45f50a011c` (drag selection from any cell): the retry footer keeps both that commit's `isClick(event)` guard and this fix's `ref` for clip detection.
- On round 3's final tree (`580840e31f`), after `bun install --frozen-lockfile` to apply the OpenTUI patch `dev-nowaker` changed (its `pointerClick` backs `isClick`): `layout` + `short-terminal` 28 pass, including both 42x9 retry clicks; `bun run typecheck` in packages/tui exit 0.
- Round 4 (relayed by coordinator `ses_ef8235798ffejGr4sa22eXmVNv`): Oracle accepted `1e52a77265` with follow-ups, but the landing tree failed Damian's copy-fidelity gate when run as `bun test test/routes/session/copy-selection.test.tsx test/component/prompt-wheel.test.tsx`: both "a wheel turn during a drag from the text/margin copies every line" tests, `expect(received).toBeGreaterThan(53)`, received 53. Run alone, `copy-selection` passed 17/17. Cause: test isolation, not the wheel handling. The composer's draft outlives a test file within one `bun test` process, and `prompt-wheel`'s `/sample` test left its 201-line draft there. In the next file the composer was 18 rows tall, so the drag test's wheel at row 20 hit the composer's box (`box-81`) instead of the code block, and the transcript did not scroll. A probe showed the draft (`"/sample \ndraft line 001..."`, 3008 characters) at the start of the copy test. During the drag itself the wheel hit the transcript's `CodeRenderable`; the textarea never received it. `withPrompt` (`test/fixture/prompt-app.ts`) clearing the draft on entry with ctrl+c did not clear that state, so it now also clears the draft on exit through `api.prompt.replace`.
- Oracle follow-up, quoted:

  > packages/tui/src/component/prompt/index.tsx:2568-2584, 2823: Auto-switch detail rows retain their last measured height while unmounted. With an alternate model active, 100x13 showed `Return to preferred`; narrowing to 42x13 and widening back to 100x13 left the detail and button hidden, even though they fit again. Keep measuring those rows while compact, or invalidate their cached height when width changes.

- Fix: the cached auto-switch height is kept only at the width it was measured at; at another width it counts as 0 until the rows are shown and measured again. `test/routes/session/auto-switch.test.tsx` "an alternate's rows a narrow screen squeezed out come back when it widens again": 100x13 shows `Return to preferred`; at 60x13 only those rows wrap, so they are measured wrapped and the prompt goes compact; back at 100x13 they show again. Without the fix it times out waiting for the rows back at 100x13 (twice); with it, it passes (twice). At 42 columns the agent row wraps first, so the stale cache never forms there.
- Before the rebase onto `3d9fac879f` (which touches no TUI file), after `bun install --frozen-lockfile`: `copy-selection` + `prompt-wheel` 20 pass (twice), `layout` + `short-terminal` 28, `auto-switch` + `home-layout` 34, `prompt-footer` + `prompt-typing` 20; `bun run typecheck` in packages/tui exit 0.
- On `0443f047e3`'s tree, after `bun install --frozen-lockfile`: `copy-selection` + `prompt-wheel` 20 pass, `layout` + `short-terminal` 28, `auto-switch` + `home-layout` 34; `bun run typecheck` in packages/tui exit 0.
- Round 5: Oracle rejected `0443f047e3`, quoted:

  > BLOCKING - test/fixture/prompt-app.ts:189-196: "The cleanup fixes the reported leak, but breaks an existing test. prompt-seal.test.tsx:83 deliberately ends with `ls` in shell mode. `prompt.replace` (src/plugin/prompt-control.ts:178) rejects non-ready snapshots, including shell mode, so teardown throws before `app.exit`. Clear the draft in the wheel test that leaves it, where the composer is ready. Rerun seal alone and copy-selection + prompt-wheel together."
  >
  > FOLLOW-UP - copy-selection.test.tsx:244-266: "The leaked draft changed what occupied row 20, not where a wheel over visible transcript text went. Once drawn, the transcript and composer are siblings; a transcript hit cannot bubble into the composer. There is a real transient exception: resize clears the hit grid (forks/opentui packages/native/src/renderer.zig:859), and a miss falls back to the focused composer (packages/core/src/renderer.ts:3607). Use a visible listing cell for setup and add a tall-draft case."
  >
  > FOLLOW-UP - src/component/prompt/index.tsx:2575-2596: "Width invalidation fixes the stale-width case, but assuming zero rows can briefly show full chrome at a width that still needs compact, causing a jump or clipped footer. The outer cap and clipping prevent transcript overlap. The resize test checks eventual visibility, not intermediate frames."

- Fixes: the round-4 `withPrompt` teardown clear is reverted; the `prompt-wheel` `/sample` test clears its own draft while the composer is ready (a fresh `correlationId`, since `replace` answers a reused one as a retry). `copy-selection`'s drag-with-wheel setup scrolls over a listing cell read off the rendered frame, asserts the transcript moved, and runs a second time under a 40-line draft (which it clears afterwards). A compact prompt no longer unmounts its auto-switch rows: they stay laid out, absolutely positioned in a box of height 0 with `overflow: hidden` (out of view and out of the hit grid), and are measured at every width, so the prompt stays compact until they fit and shows them once they do; the width cache is gone.
- `auto-switch.test.tsx` "an alternate's rows a narrow screen squeezed out come back when it widens again" now records every frame from each resize through three renders past it: at 56x13 no frame shows `Using sol` and each keeps `ctrl+p commands`; widening to 100x13, every frame keeps the status row and any frame with `Using sol` also has `Return to preferred`. With `component/prompt/index.tsx` at `0443f047e3` it fails twice (a 56-column frame with full chrome and the wrapped auto-switch row drawn over the status row); with the fix it passes twice.
- Not addressed (out of scope, noted per the coordinator): a resize clears OpenTUI's hit grid until the next render, and a wheel that misses falls back to the focused composer (forks/opentui `packages/native/src/renderer.zig:859`, `packages/core/src/renderer.ts:3607`).
- On `3b987f10da`'s tree, after `bun install --frozen-lockfile`: `prompt-seal` alone 3 pass; `copy-selection` + `prompt-wheel` 22 pass; `auto-switch` + `layout` 20 pass; `short-terminal` + `home-layout` 42 pass; `bun run typecheck` in packages/tui exit 0.
- Round 6: Oracle rejected `3b987f10da`, quoted:

  > BLOCKING - src/component/prompt/index.tsx:2825-2866: "Zero Yoga height is not a zero-row clip. OpenTUI 0.4.5 clamps renderable height to one and uses it for drawing and hit clipping. The edge/footer can mask pixels and pointer hits in the tested frames, but drag selection walks geometric bounds, not the clip or hit grid, so it can copy hidden labels. The rows aren't focusable; I found no separate screen-reader tree. Keep the measurement subtree offscreen and nonselectable while compact, then test a drag across the footer."
  >
  > FOLLOW-UP - test/routes/session/auto-switch.test.tsx:112-145: "The new test covers compact-to-compact and widening, but not the first full-to-compact frame. Measurement runs after layout, so record that initial narrowing too. There's no per-key measurement hook; the mounted subtree does add layout and render work."

- Fixes: while compact, the auto-switch measurement box is absolutely positioned at `top: Prompt.offscreenTop` (-10000) at the text's width, and every `<text>` in it sets `selectable={!compact}`, so drawing, hit testing and `walkSelectableRenderables` (which walks geometric bounds) never reach it. Rows measured at another terminal width are stale until the frame after the resize measures them, so the prompt takes `TuiLayout.compactPromptChrome(limit)` (the compact drop order, which needs no measure) until then; that removed a 56-column full-chrome frame with the wrapped auto-switch row drawn over the status row on the first narrowing.
- `auto-switch.test.tsx`: the resize test records every frame from 100x13 to 56x13 (the first full-to-compact transition) and from 56x13 back to 100x13, waiting on `renderer.idle()` until no new frame is drawn rather than a fixed number of frames (a frame request with nothing new to draw draws none, which hung a fixed-count wait). New test "a drag across a compact prompt's footer copies none of the auto-switch rows it leaves out": at 56x13 it drags from the agent row to past the end of the status row; the copy has `Auto-switch: On` and `ctrl+p commands` and no `Using sol`, `Return to preferred` or `preferred`. With `src/component/prompt/index.tsx` and `src/layout.ts` at `3b987f10da` both tests fail (the copy was `Build · Model Test · Auto-switch: On\nUsing sol xhigh (preferred:      Return to `; the resize test caught the 56-column full-chrome frame); with the fix both pass (twice).
- On `6b8445ba1c`'s tree, after `bun install --frozen-lockfile` (dev-nowaker changed the OpenTUI patch): `prompt-seal` alone 3 pass; `copy-selection` + `prompt-wheel` 22; `auto-switch` + `layout` 21; `short-terminal` + `home-layout` 42; `sidebar-copy-selection` + `compaction-continue` 5; `bun run typecheck` in packages/tui exit 0.

## Build and install

- Build command: not run (fork builds happen only on the mini).
- Installed artifact: not installed.
- Running services: not applicable.

## Commit provenance

- `6b8445ba1c` - source change, signed.
- Required trailer: `AI-Session-ID: ses_d88ff35ffffeucFPkBaG8sf3wd`

## Unknowns and blocked verification

- Landing on `dev-nowaker`, push and install wait for the coordinator after the push hold lifts.
