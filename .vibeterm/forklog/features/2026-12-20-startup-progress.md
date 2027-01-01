# The loading screen names the startup work that is running

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `TBD`
- First local commit: `9fe27cce66`
- Current local commit(s): `9fe27cce66`, `7054b84848`, `db8d0f9d74`, `b37deddadd`, `e945b6adff`
- Upstream base when introduced: `f5019b302d` (upstream `v1`)
- Last checked against upstream: `f5019b302d`
- Upstream: none. v1 only.

## Original request

TBD - the prompt was not looked up for this record. Reconstructed goal: while a session opens, show which step it is waiting for.

## Goals

- With tui.json `startup.progress` on, the loading notice names the running steps and how long each has taken, from the first frame until the home screen or session can be used.
- It ends when a usable frame has been drawn, or when startup fails or is closed. Later steps do not bring it back.

## Non-goals

- Off by default in OpenCode; `tui.mdx` says Vibeterm turns it on.
- `opencode --mini` shows no progress.
- Plugins appear by number, not by name.

## Rationale and constraints

- `OPENCODE_STARTUP_PROGRESS=1` or `0` overrides tui.json. The setting is read from the global tui.json, or the one `OPENCODE_TUI_CONFIG` or `OPENCODE_CONFIG_DIR` selects, not from a project's own.
- The server records steps only for the directory the TUI was opened in, so another instance booting in the same process does not appear.
- An editable instant prompt is not a usable frame. A session counts as usable once its history is loaded and that frame was drawn.
- The notice shows the two newest running steps and `+N more`, refreshed every 250 ms, cut to the space it has. On the home screen it stays between the directory and the version in the footer.
- Finished steps are also recorded as `performance` measures, `opencode.startup.0` to `.63`, with the outcome.
- `VIBETERM_STARTUP_PROGRESS_FILE` names an absolute path where the TUI keeps the current line for a loading screen outside OpenCode. The variable is removed from the environment at boot. The file is replaced atomically, holds one line of at most 512 bytes, and is deleted when startup ends. A write that fails never stops startup.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `9fe27cce66` | 2026-12-20 | The server worker reports reading configuration and each plugin's resolve, import, apply and config hook | `StartupProgress` in `packages/opencode/src/project/startup-progress.ts`; `track` calls in `plugin/index.ts` and `project/bootstrap.ts`; `progress` in `plugin/loader.ts` |
| `7054b84848` | 2026-12-20 | `startup.progress`; the TUI adds its own steps and draws them on the instant screen and in the loading notice; docs | `createStartupProgress` in `packages/tui/src/context/startup-progress.ts`; `InstantPrompt.setStartupProgress`; `StartupLoading`; `Startup.progress` in `packages/tui/src/config/index.tsx` |
| `db8d0f9d74` | 2026-12-20 | One end per startup: usable, failed or closed. A failed history read, fork, plugin load or `--continue` without a session ends it as failed | `settle` in `startup-progress.ts`; `startupTarget` and `startupRouteReady` in `packages/tui/src/app.tsx` |
| `b37deddadd` | 2026-12-20 | The progress file; the time the instant prompt became editable comes from its worker; argument and directory errors end progress | `packages/opencode/src/cli/tui/startup-summary.ts`; `markEditable` in `packages/tui/src/instant/index.ts`; `enableStartupProgress` in `packages/opencode/src/cli/tui/worker.ts` |
| `e945b6adff` | 2026-12-21 | A long step no longer runs over the directory and version on the home screen | `paintHome` in `packages/tui/src/instant/frame.ts` |

## Verification

The commits state no test results. The tests they add:

- `packages/opencode/test/project/startup-progress.test.ts`: paired steps with outcomes, only for the opened directory, nothing after the end.
- `packages/opencode/test/plugin/loader-shared.test.ts`: steps of a plugin that loads on the second try.
- `packages/opencode/test/cli/tui/startup-summary.test.ts`: the progress file's size limit, replacement and removal.
- `packages/tui/test/startup-progress.test.ts`, `test/instant/session.test.ts` and `test/instant/config.test.ts`: the three endings, the drawn line without moving the prompt, and the setting against the variable.

Later, `9f98fb1c30` (2026-12-28), test only: `packages/opencode/test/plugin/auth-override.test.ts` looks for `Reflect.apply`, which calls a plugin's config hook since `9fe27cce66`. Each hook is still isolated: without `Effect.ignore` the test fails.

## Timeline

- 2026-12-20 [`ses_d696c5c56ffe1i9ucGvssPZfHr`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d696c5c56ffe1i9ucGvssPZfHr) - introduced. The commits carry a review trailer for `ses_ef8235798ffejGr4sa22eXmVNv`.
- 2026-12-21 same session - home footer fix (`e945b6adff`).

## Current maintenance notes

- Related: [instant home and session prompt](./2026-10-06-tui-instant-prompt.md), whose frame draws the line.
- Vibeterm's loading screen reads the progress file on an opencode-tools branch (`e327f2b04`). On 2026-12-23 that was not on its `master`.
- A new slow step in the TUI's startup has to be wrapped in `progress.start` or `progress.track`, or the notice does not name it.
