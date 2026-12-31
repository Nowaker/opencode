# Instant home and session prompt and early input at startup

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `provisional-prompt` (also the upstream PR head: `8b7f258af6` stage 1, `f829a6a3f7` stage 2, each including its part of the startup fix); landing branch `provisional-prompt-land`
- First local commit: `b12845f999` (cherry-pick of `0dae58048c`, the first version of stage 1)
- Current local commit(s): `b12845f999` (home), `5621b2c706` (session, cherry-pick of `620cd1e333`), `12a11e65f1` (startup fix: the diff from `620cd1e333` to `f829a6a3f7`), `8f0ab48c4b` (drag-to-copy anywhere, fork-only), `51bdd23f73` (a queued Enter is sent again, fork-only), `4f69319ce3` (a queued Enter on slash text and handed-over drafts, fork-only), `d41a10ae5e` (a queued Enter dropped by a permission, fork-only), `b2af390134`, `f601d53afc`, `927db62b82` (a second Enter, a failed command list, Escape; fork-only), `41f53a1200`, `a3d0dea5e3`, `2836e3dc4a` (kept text and forks, commands asked for again, an early Enter on a refused agent; fork-only), `0c7958c16b`, `b4f57c7528`, `bdd65a6568`, `9510ab6dff` (text that lands in another session, commands kept on failure, agent check gaps, a refused choice announced; fork-only), `0c6a8c9f20`, `974ccfd7a7`, `705e41c362` (a refusal is always shown before sending, `--continue` sends only into the latest session, an emptied command list; fork-only), `408913b4f9` (a refused choice stays announced while typing, fork-only), `82592d24a1`, `25a6f2a368` (a draft whose file event never arrives, fork-only)
- Upstream base when introduced: `ecc4916b5a` (upstream `dev`, `provisional-prompt`); `dev-nowaker` stays on `907b3bc518`
- Last checked against upstream: `dfb56f76c7` (upstream `v1`, contains `v1.19.0`)
- Upstream: issue [#53696](https://github.com/anomalyco/opencode/issues/53696), PR [#53698](https://github.com/anomalyco/opencode/pull/53698)

## Original request

Relayed by coordinator `ses_ef8235798ffejGr4sa22eXmVNv` (item 19), quoting the
user:

> additionally, as a tui feature, default on - both for regular tui, and it's
> super minimal alternative version - is to start accepting stdin as early as
> possible; basically even if it's black loading screen, the stdin will be sent
> to the prompt window (except for enter hit, enters should not perform a
> submission and be dropped; shift+enters for line breaks totally fine).
>
> and also separately, a totally new feature - opencode provisional prompt
> screen. basically like a replica of our vibeterm loading screen where we can
> start prompting FAST, without having to wait for opencode to parse all its
> configs, all agents, plugins etc.

> and prompt draft fields, both two screens, must react to mouse clicks for
> caret movement, and the field itself must implement basic terminal things
> like home, end keys, ^w, ^u etc.

The full brief also asks for a 0.2 s budget on desktop, m4max and m2pro, layout
rules shared through a constants-only module, no SQLite on the loading path, a
cache keyed by the database location, the caret kept across the handover, and
white "still loading" / red "changed" notices for Enter during loading.

## Goals

- `opencode` paints the home screen (logo, prompt with the cached agent, model,
  variant and colors, shortcuts, cwd, version, a Loading spinner) within about
  50 ms and is typable by about 70 ms.
- The prompt edits like the real one: every `input_*` keybind with `tui.json`
  overrides, word wrap, click and drag, paste, undo.
- Text, caret and selection hand over exactly to the real home prompt.
- Enter while loading queues the submit. The queued submit goes through once
  the TUI loads, but only when agent/model/variant match the cache; otherwise a
  red notice asks for Enter again.
- `--mini`, and the TUI with `startup.instant_prompt: false`, capture keys
  invisibly (`startup.early_input`), dropping an Enter typed before raw mode.
- `--session ID` and `--continue` paint the session screen the same way: the
  prompt at the bottom with the session's cached selection, a "Loading
  session…" spinner in the transcript, and the sidebar at its real width
  (cached title or the ID, the ID line, a spinner, footer path and version).
- A drag anywhere on either screen (logo, transcript, footer, sidebar) marks
  the drawn text in inverse and copies it on release through OSC 52 and the
  native clipboard, like the loaded TUI; a drag inside the prompt copies its
  selection.

## Non-goals

- `--prompt` and `--fork` still start as before.
- With `--continue` the session is unknown until load, so the sidebar title
  appears then.
- Project-level `tui.json` files are not read by the loading screen; they apply
  once the TUI loads.

## Rationale and constraints

- The main thread cannot service stdin while it evaluates the CLI's module
  graph (0.3-1.7 s blocked on desktop), so a worker thread reads and paints
  keys until the renderer takes over.
- The component tree renders nothing until the SDK, sync and theme providers
  load. The renderer phase therefore draws the frame from a box on the
  renderer root, not from a component.
- The cache sits beside the resolved database (`<db>.tui-startup.json`), so
  `OPENCODE_DB`, data directories and channels never share it; the loading path
  never opens SQLite.
- Draft persistence stays in Vibeterm (item 16): the early text is claimed in
  the prompt's `onMount`, before `handoff.ready`, so a restored orphan draft
  never overwrites it.
- Rejected: reading stdin on the main thread between imports. Measured key
  latency was 0.6-1.7 s.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `7272a87dfe`, `891356683f`, `caaa941cfc`, `342ca91e58`, `426e22f1e3`, `d931db2f3d`, `2663ebc944` | 2026-12-26 | The first text of a draft Vibeterm hands over is not sent before Vibeterm has confirmed or replaced it, whatever tries to send it: Enter, the composer, a plugin or a menu command. A final text that comes after a permission is still taken if nobody touched the prompt, and refused when the agent, model or variant was changed since the draft came. Every handed-over draft whose Enter was not taken says so, also while the session retries. The wait ends after two minutes (`ses_d6dd076b5ffeeAyAwaXUKx2Iwk`). Carried over to `ed794d2a3f` on 2026-12-30 | `awaitsCommit()` and `clock()` in `packages/tui/src/instant/startup-draft.ts`; `startupUnconfirmed()`, `appliedProfile`, `StashedStartup.selection` and `startupNoticeView()` in `component/prompt/index.tsx`; `StartupNotice.unconfirmed`, `.interrupted` and `startupNoticeShort` in `layout.ts`; `test/instant/startup-draft.test.ts`, `test/component/prompt-startup-draft.test.ts` |
| `d1f7648f36` | 2026-12-31 | A leader key pressed on the instant screen, such as `ctrl+x m`, queues its command for when the TUI has loaded, as a click there does, if it opens a list or changes what is shown; any other is not run, and the line says so. An Enter pressed first is sent first, and one pressed after a command or a click is not kept. Before, the letter was typed into the prompt (`ses_d6dd076b5ffeeAyAwaXUKx2Iwk`) | `afterLeader()` and `leaderUntil` in `packages/tui/src/instant/session.ts`; `leaderBindings()` in `instant/editor.ts`; `CommandMap` in `config/keybind-definitions.ts`; `test/instant/session.test.ts` |
| `2ff8e8d43f`, `3fe4ca9c2a` | 2026-12-31 | When Vibeterm's final text is missing or was refused, the line about the older text says that newer text may be in Drafts, instead of asking for Enter (`ses_d6dd076b5ffeeAyAwaXUKx2Iwk`) | `abandoned(refused)` of `watchStartupDraft()` in `packages/tui/src/instant/startup-draft.ts` |
| `16221c3315` | 2026-12-31 | A first text of a handed-over draft stays held when it moves to another session or to the home screen, and when something was pasted to it before a permission came; Vibeterm gets its answer there too (`ses_d6dd076b5ffeeAyAwaXUKx2Iwk`) | `movedDraft`, `heldDraft()` and `StashedStartup.held` in `packages/tui/src/component/prompt/index.tsx`; `test/component/prompt-startup-draft.test.ts` |
| `97159689f2` | 2026-12-31 | The hold on such a text goes over to the merged one when a prompt the server turned down is put above it. Back in its own session after a look at another one, an unchanged text takes the final one again. While a fork's own message keeps the text out of the box, Vibeterm gets its answer, and the text tells of the newer one later (`ses_d6dd076b5ffeeAyAwaXUKx2Iwk`) | `heldStartup()`, `holdStartup()`, `moved` and `passing` in `packages/tui/src/component/prompt/index.tsx`; `test/component/prompt-startup-draft.test.ts` |
| `82592d24a1`, `25a6f2a368` | 2026-12-23 | A draft handed over by Vibeterm is taken also when macOS reports no file event: the request file is looked at every 200 ms until the handover ends or its directory is gone. Before, "wait in OpenCode" could keep the text and never send its Enter. Tests wait for the outcome instead of a turn count | `packages/tui/src/instant/startup-draft.ts`; `packages/tui/test/instant/startup-draft.test.ts` |
| `408913b4f9` | 2026-12-23 | The notice that a handed-over choice is not available stays until the prompt is sent, instead of going away on the next key | `startupTextChanged()` in `component/prompt/index.tsx` |
| `0c6a8c9f20`, `974ccfd7a7`, `705e41c362` | 2026-12-23 | An Enter skips the agent check only once the refusal of a handed-over choice was shown, also after a permission or Escape; with `--continue` the text waits until the latest session is known and is unsent anywhere else; a command list emptied by another workspace's failure does not count as loaded | `refusalShown` in `component/prompt/index.tsx`; `continueIn()` and `continuedSession()` in `instant/index.ts`, called from `openStartupSession()` in `app.tsx`; `commandReads` in `context/sync.tsx`; `test/cli/cmd/tui/sync-commands.test.tsx` |
| `0c7958c16b`, `b4f57c7528`, `bdd65a6568`, `9510ab6dff` | 2026-12-22 | Text typed for a session that then fails to open is not sent into a new one; `--continue` keeps it for the latest session; a mounted, empty prompt takes text when the startup screen expires; text already shown survives a fork; a failed command request keeps the loaded list; an early Enter is checked in every case; a draft whose agent or model is not available says so without an Enter too | `typedFor()`, `ContinuePlaceholder` and `onUnclaimed()` in `instant/index.ts`; `takeInstant()`, `keptStartup`, `startupPickUnknown()` in `component/prompt/index.tsx`; `commandReads` in `context/sync.tsx`; `StartupNotice.unavailable`; `test/instant/unclaimed.test.ts` |
| `41f53a1200`, `a3d0dea5e3`, `2836e3dc4a` | 2026-12-22 | Kept startup text goes only to an empty prompt, never over a forked one, and says when it was typed for another session; Enter on slash text loads a failed command list again; an Enter pressed before a handed-over draft's agent, model and variant were applied is still checked against them | `occupied` in `claim()` in `instant/index.ts`; `startupFrom`, `landedNotice()` and `queueMountedEnter()` in `component/prompt/index.tsx`; `loadCommands()` and `command_status` in `context/sync.tsx`; `StartupNotice.elsewhere` |
| `b2af390134`, `f601d53afc`, `927db62b82` | 2026-12-22 | A second Enter while a session loads stays queued, so it keeps the agent and model check; a command list the server failed to send is told from an empty one; the waiting Enter's Escape binding is off while the prompt is disabled | `queueStartupEnter()`, `startupNeedsCommands` and the Escape `useBindings` in `component/prompt/index.tsx`; `command_status` in `context/sync.tsx` |
| `d41a10ae5e` | 2026-12-22 | A permission or question that takes the prompt away leaves the text with "Not submitted: press Enter to send it"; a handed-over draft keeps its options; text no prompt claimed within 10 s waits for the first prompt that mounts instead of being thrown away | `StashedStartup`, `stashStartup()` and `interruptStartup()` in `component/prompt/index.tsx`; `unclaimed` in `claim()` and `expireUnclaimed()` in `instant/index.ts`; `StartupNotice.interrupted`; the permission tests in `test/component/prompt-startup-draft.test.ts` |
| `4f69319ce3` | 2026-12-22 | A queued Enter on slash text, a mention or a handed-over draft ends in a sent prompt, a run command or a message. Taken-over text does not open the popup until it is edited; a lone `/name` runs its command, or says there is none; slash text waits up to 15 s for the server's commands; a command does not run on a draft with prompt options; Escape takes the Enter back | `queueStartupEnter()`, `refuseStartupCommand()`, `startupCommand()`, `startupCommandsPending` and the `onContentChange` condition in `component/prompt/index.tsx`; `StartupNotice.options`, `.commands` and `.unknown` in `layout.ts`; `test/component/prompt-startup-draft.test.ts` |
| `51bdd23f73` | 2026-12-22 | An Enter queued on the instant screen is sent again. Since `1fb843478b` the text the real prompt took over counted as an edit, which cancels a queued Enter | `lastText` in `mountStartup()` in `component/prompt/index.tsx`; the last test in `test/component/prompt-startup-draft.test.ts` |
| `cd20699edb` | 2026-12-21 | What is typed on the instant screens is handed to a module Vibeterm names, so a draft survives a kill before the real prompt is up. Without such a module nothing changes (`ses_d6dd076b5ffeeAyAwaXUKx2Iwk`) | `open()` and `createInstantDraftCheckpoint` in `packages/tui/src/instant/checkpoint.ts`; `src/instant/checkpoint.test.ts` |
| `1fb843478b` | 2026-12-20 | A draft Vibeterm hands over stays editable while OpenCode starts: an offer and a commit file, answered with a receipt, carry the text, caret, profile and prompt options from the loading screen to the instant and then the real prompt (`ses_d6dd076b5ffeeAyAwaXUKx2Iwk`) | `StartupDraft`, `transfer()` and `watchStartupDraft()` in `packages/tui/src/instant/startup-draft.ts`; `mountStartup()` in `component/prompt/index.tsx`; `test/instant/startup-draft.test.ts` |
| `ade311f3d9` | 2026-12-19 | While an Enter is sending a draft handed over at startup, a late change to that draft is refused as a conflict, and a second Enter does not send it twice (`ses_d6dd076b5ffeeAyAwaXUKx2Iwk`) | `startupSubmission` in `component/prompt/index.tsx`; the three "mounted draft dispatches once" cases in `test/component/prompt-startup-draft.test.ts` |
| `8f0ab48c4b` | 2026-10-14 | A drag anywhere on the instant screens marks the drawn cells and copies them on release; a prompt drag copies its selection; a key clears the mark | `pointer()` and the `host.copy` parameter of `create()` in `packages/tui/src/instant/session.ts`; `Mark`, `markedText` and the inverse overlay in `render()` in `instant/frame.ts`; the copy hosts in `instant/worker.ts` (OSC 52 through the locked `write()`) and `instant/index.ts` (`Clipboard.write`); `osc52`/`copyNative` in `packages/tui/src/clipboard.ts`; the drag tests in `test/instant/session.test.ts` |
| `12a11e65f1` | 2026-10-06 | A damaged startup cache or a small pane no longer breaks startup: `read()` keeps only fields of the expected type, `boot.ts` starts without the instant prompt if starting it throws, and a spinner off the pane's grid is not animated | `read()` and its field readers in `packages/tui/src/instant/cache.ts` (`THEME_KEYS`, `Data.theme: Partial<Theme>`); the `InstantPrompt.start()` guard in `packages/opencode/src/boot.ts`; canvas `spin()` in `instant/frame.ts`; `test/instant/cache.test.ts` and the pane-size sweep in `test/instant/session.test.ts` |
| `5621b2c706` | 2026-10-06 | Session screen for `-s`/`-c`; per-session cache entries; sidebar rule and session/sidebar padding in `layout.ts` | `classify()` `session` mode and `readKv()` in `packages/tui/src/instant/index.ts`; `sessionLayout`/`paintSession` in `instant/frame.ts`; `TuiLayout.Session`, `Sidebar`, `sessionSidebarVisible`, `sessionContentWidth`, `sidebarShowsSessionId` in `layout.ts`, read by `routes/session/index.tsx`, `routes/session/sidebar.tsx` and `feature-plugins/sidebar/footer.tsx`; `sessions` in `instant/cache.ts`; session branch of the startup-notice effect in `component/prompt/index.tsx`; `test/instant/classify.test.ts` |
| `b12845f999` | 2026-10-06 | Instant home prompt, early input, startup cache, `startup.*` settings | `packages/opencode/src/boot.ts` and `script/build.ts` entrypoints (`OPENCODE_INSTANT_WORKER_PATH`); `packages/tui/src/instant/*`; `InstantPrompt.handover()` before `createCliRenderer` in `packages/tui/src/app.tsx` and `src/cli/cmd/run/runtime.lifecycle.ts`; `InstantPrompt.claim()` in `Prompt` `onMount` and `footer.prompt.tsx` `bind`; `component/instant-screen.ts`; `packages/tui/src/layout.ts`; `config/keybind-definitions.ts`; `core/src/global-path.ts`; `core/src/database/location.ts`; `Startup` in `config/index.tsx`; `test/instant/*` |

## Verification

- `bun typecheck` in `packages/core`, `packages/tui`, `packages/opencode` on
  `provisional-prompt-land`; `bun test` in `packages/tui`: 317 pass, 0 fail.
- `test/instant/editor.test.ts` runs every editing action from every caret
  position through the instant editor and opentui's `TextareaRenderable` and
  requires identical text, caret and selection; also wrap and caret placement.
- Manual surface, isolated `XDG_*` and tool/plugin data dirs, throwaway tmux
  socket `iso19`:
  - Instant frame vs loaded TUI: identical rows and colors with a warm cache.
    On a cold cache the frame lacks the model line and the prompt's bottom
    edge, but its rows are aligned.
  - `hello world`, three Left keys, `X`, a click on the second cell and `Y`
    before load show `hYello woXrld`, and the caret carries over; `Z` after
    load gives `hYZello woXrld`.
  - Enter during load: the white notice, then a submit after load. With the
    cache edited to another model: the red notice, then a submit on Enter
    again.
  - Ctrl+C on an empty prompt during load exits with `icanon echo` restored.
  - `--help`, `models`, a missing project directory, `--mini` (caret kept)
    and `startup.instant_prompt: false` all behave as described.
  - The process exits when its tmux server is killed at any time from 0.1 to
    20 s after launch.
- Time to typable (pty harness `tmp/latency.py` in the worktree, plus
  opencode-idle-bench `ttp --pure`):
  - desktop (load ~27): 114 ms median, against 4778 ms for `1.18.34-vt-136`
  - m2pro: 72-74 ms, 139 ms on a fresh data dir
  - m4max: 71-73 ms, 131 ms on a fresh data dir

  Keystroke-to-screen (`capture-pane` polling) is about 10 ms median, worst
  83-138 ms, at the handover.
- Session screen (`5621b2c706`), isolated socket `iso19b`, session from the
  scratch DB:
  - 160x45 (sidebar): rows of the instant frame and the loaded screen agree
    on the prompt, status row, sidebar title, ID line and footer; only the
    transcript and sidebar contents differ (spinners vs loaded). Cursor
    `5,38` in both. With `sidebar.session_id: false` the ID line is absent
    on both sides.
  - 120x40 (no sidebar): only the transcript row differs; cursor `5,33` in
    both.
  - Enter during load with `-s`: the white notice on the right of the status
    row, then the prompt is sent into that session. With the session's cached
    model edited: the red notice in the same place.
  - `bun test` in `packages/tui` on the landing branch: 322 pass, 0 fail.
- Time to typable for an existing session (typing starts once the pane is on
  the alternate screen; `tmp/session-ttp.py`, `--pure`, scratch DB):

  | host | `-s` before | `-s` after | `-c` before | `-c` after |
  |---|---|---|---|---|
  | desktop (idle-bench `ttp`, load ~30) | 5998 ms median | 115 ms median | 5545 ms median | 160 ms median |
  | m2pro | 2665-3466 ms | 68-138 ms | 2163-2542 ms | 71-75 ms |
  | m4max | 2162-3062 ms | 46-52 ms | 1762-2538 ms | 49-53 ms |

  Time until the session's text is visible is unchanged (2.4-3.9 s on the
  Macs, both builds).
- Startup fix (`12a11e65f1`): the same tests with only one behavior disabled,
  on tree `12a11e65f1`, from `packages/tui`:
  - `bun test test/instant/cache.test.ts` with the pre-fix `read()` body:
    exit 1, 2 of 3 fail (wrong-typed fields come back unfiltered); restored:
    3 pass.
  - `bun test test/instant/session.test.ts -t "every terminal size"` (home and
    session screens, idle and with a queued Enter, widths 1-160 by heights
    1-45) without the `spin()` guard: exit 1, `TypeError: undefined is not an
    object (evaluating 'frame.grid[at.y][at.x]')`; restored: pass.
  - Landing branch: `bun typecheck` clean in `packages/core`, `packages/tui`
    and `packages/opencode`; `bun test` in `packages/tui` 326 pass, 0 fail.
- Startup repro (`tmp/repro-startup.sh` in the `provisional-prompt` worktree:
  isolated data dir, provider pointed at a closed port, text and Enter typed
  during load, checked 15 s later): `1.18.34-vt-146` exits on a cached agent
  without `label` (`TypeError: undefined is not an object (evaluating 's of
  d')`) and on a numeric theme color (`t.cache.theme.text.slice is not a
  function`); `1.18.34-vt-148` keeps running in all 12 cases (ten damaged
  caches, an 80x10 home and a 44x20 session pane) on desktop and in the 5
  cases run on m4max.

## Timeline

- 2026-12-31 [`ses_d6dd076b5ffeeAyAwaXUKx2Iwk`](../sessions/2026-12-31-leader-key-while-loading.md) - `d1f7648f36`: a leader key pressed on the instant screen runs its command once the TUI has loaded.
- 2026-12-26 [`ses_d6dd076b5ffeeAyAwaXUKx2Iwk`](../sessions/2026-12-26-handed-over-draft-first-text.md) - `7272a87dfe` to `2663ebc944`: the first text of a handed-over draft is not sent before it is confirmed.
- 2026-12-24 [`ses_d68025cadffeGgP6I9MAZi391s`](../sessions/2026-12-24-pauses-picks-status-row.md)
  - `82592d24a1`, `25a6f2a368`: a missed file event no longer loses the Enter. Known limit: with OpenCode busy for over 1.5 s at the commit, the text stays unsent without a message.
- 2026-10-06
  [`ses_eebf9a83fffeIQQwW9gVFo5jaO`](../sessions/2026-10-06-tui-instant-prompt.md)
  - `b12845f999`: introduce; upstream issue #53696 and PR #53698; build and
    install on desktop and m4max (`1.18.34-vt-144-907b3bc518`).
  - `5621b2c706`: session screen for `-s`/`-c` (PR #53698 second commit);
    build and install on desktop and m4max (`1.18.34-vt-146-907b3bc518`).
  - `12a11e65f1`: keep a damaged startup cache or a small pane from breaking
    startup (PR #53698 commits rebuilt as `8b7f258af6` and `f829a6a3f7`);
    build and install on desktop and m4max (`1.18.34-vt-148-907b3bc518`).
- 2026-10-11 [`ses_ed5f9f826ffeno6fI51rL96d5Q`](../sessions/2026-10-11-upstream-v1-19.md) -
  rebased onto upstream `v1` `dfb56f76c7` (`v1.19.0`). Conflict with v1's
  `/update` notice: `App` sits inside `UpdateNotificationProvider`, and the
  home route keeps the `TuiLayout` geometry plus v1's `logoWidth` and
  `<UpdateNotification>` row, which renders nothing for an unmanaged build,
  so the instant frame still matches. Evidence: TUI suite, that session.
- 2026-10-12 [`ses_ece469f46ffeIkbDfxO1jJY6D6`](../sessions/2026-10-12-home-screen-layout.md) -
  the frame follows [the home screen layout settings](./2026-10-12-home-screen-layout.md):
  `promptGeometry` takes the prompt's `space` and `TuiLayout.promptRows`,
  `layout` stacks the home column with `TuiLayout.homeStack`, `config.ts`
  reads `prompt.min_height`, percentages and `home.*`, and `index.ts` reads
  kv.json's `tips_hidden` for the home screen too. Evidence: `7a377b7324`,
  the TUI/frame parity cases in `test/routes/home-layout.test.tsx`.
- 2026-10-12 [`ses_ece4671adffe4Y4d8Yv35NSjXh`](../sessions/2026-10-12-v1-v2-patch-rig.md) -
  rig run: PR head `provisional-prompt` conflicts on `v1.19.0` (predates it; `dev-nowaker` carries the rebased commits); v2 port cost L. See the [matrix](../README.md#tui-patches-on-v1-and-v2).
- 2026-10-14 [`ses_eebf9a83fffeIQQwW9gVFo5jaO`](../sessions/2026-10-14-instant-drag-copy.md) -
  `8f0ab48c4b`: drag-to-copy anywhere on the instant screens, not only in the
  prompt (fork-only; not part of PR #53698). Evidence: drag tests in
  `test/instant/session.test.ts` red/green, PTY drags in the worker phase and
  the renderer gap; build and install on desktop and m4max.
- 2026-12-22 [`ses_d68025cadffeGgP6I9MAZi391s`](../sessions/2026-12-22-home-enter-unsent.md) -
  `51bdd23f73`: send a queued Enter again after `1fb843478b`. `4f69319ce3`:
  slash text, mentions and Vibeterm's two-step drafts. `d41a10ae5e`: an Enter
  or text dropped while a permission is pending. `b2af390134`, `f601d53afc`, `927db62b82`: a second
  Enter, a failed command list, Escape. `41f53a1200`, `a3d0dea5e3`,
  `2836e3dc4a`: the second review of that round. `0c7958c16b` to `9510ab6dff`:
  the third. `0c6a8c9f20`, `974ccfd7a7`, `705e41c362`: the fourth. `82592d24a1`:
  a draft whose file event never arrives.
- 2026-12-25 [`ses_d68025cadffeGgP6I9MAZi391s`](../sessions/2026-12-25-enter-means-the-command.md) - branches `popup-submit` and `startup-draft-followups`, tested and reviewed, waiting for landing.

## Current maintenance notes

- Any code that puts text into the prompt while it mounts must set `lastText`
  with it. Otherwise `startupTextChanged()` counts it as an edit and silently
  cancels a queued Enter.
- An open autocomplete popup blocks a queued Enter. Anything new that opens it
  must leave taken-over text alone until the person edits it.

- Anything new that can send the prompt must ask `startupUnconfirmed()` first. Otherwise it can send a text the person has already changed on Vibeterm's loading screen.
- Known limit: when a permission is on screen exactly as the last keys go over, the older text comes back into the prompt, only the loading screen's line says that the last keys are under Drafts, and Enter then sends the older text. Only keys typed during the swap itself are affected.

- Drop the fork commit once PR #53698 (or an equivalent) is in upstream `dev`.
- An upstream bump must check the following:
  - `createCliRenderer` options in `app.tsx` and `runtime.lifecycle.ts` still
    let `handover()` run first and `prependInputHandler` feed the instant
    editor.
  - opentui's `TextareaRenderable` actions still match: the
    `test/instant/editor.test.ts` parity test fails if they drift.
  - The home layout in `routes/home.tsx`, the session layout in
    `routes/session`, the sidebar and its footer plugin, the `Prompt` box
    structure and the home footer/tips plugins still read `layout.ts`.
  - The fork's `sidebar.session_id`/`pin_title` sidebar keeps reading
    `TuiLayout.sidebarShowsSessionId` (the landing merged both).
- Vibeterm skips its own new-session loader (opencode-tools `0b281fa`) and
  existing-session loader (`9d3bd0e`) when the binary carries these screens
  (item 19b, `ses_eeadda349ffep0Jwwis5g1DJXi`). It finds them by scanning the
  binary for "OpenCode still loading, will submit shortly" and "Loading
  session…" (stored in the bundle as `Loading session\u2026`): rewording the
  first brings both loaders back, rewording the second the existing-session
  one.
- Known limitation: in session mode with the white notice showing, a pane
  narrower than about 50 columns wraps the cwd one character per row and
  pushes the prompt off screen. The loaded TUI's status row breaks the same
  way at that width.

### Upstream integration checklist

- Locate each stable seam in the new upstream tree.
- Classify the customization as preserved, conflicted, superseded, or removed.
- Reverse any deliberate uncommitted patch before merging, then reapply its
  canonical patch afterward.
- Regenerate derived clients or schemas instead of editing generated files.
- Run the feature's focused tests and affected package typechecks.
- Build through the host's canonical installer and verify the installed binary.
- Confirm protected services kept the same PID and start timestamp.
- Link a new timeline row to the current session record.
- Update `Last checked against upstream`.
