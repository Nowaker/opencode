# The prompt's advanced options modal

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): original `feat/advanced-options-modal`, on top of `feat/composer-lists-and-options` (`d32c877e15`); follow-up `advanced-control` (held for paired review)
- First local commit: `337b619c7f`
- Current local commit(s): `337b619c7f`, `c5058cf705`, `0dda70bd65`, `ff5c914eb9`, `4cd2bb6e45`, `f720f54381`, `3f52d74317`, `d4d0555eb3`, `3a80414158`, `bb8b0a0636`, `bb5537905d`, `3d9604b558`, `42a37de8b5`, `5d99c2f3ad`, `b283bf4f91`
- Upstream base when introduced: `006d837c50` (merge-base with `github/v1`)
- Last checked against upstream: `006d837c50`
- Supersedes: [Priority and auto-switch behind an advanced prompt row](./2026-12-15-prompt-options-row.md) (its inline expansion; the per-turn options it sends are unchanged)

## Original request

> ```
> Auto-switch: On·Auto-return: On
> ```
> we need this, and other settings, behind advanced modal or something, because it will only keep increasing.
>
> options behind modal:
>
> - model auto-switch & auto-return - showing resolved system defaults, e.g. we do default on, except for coordinator tag
> - default subtask model - showing the default - what sisyphus junior is set to in omo pins, here gpt 6.2 sol xhigh; ability to change
> - default spawn model (showing "inherit - Sisyphus · anthropic/claude-opus-5-5" / "inherit - Heph . openai/sol) - because that's what we do, right? vtss results in inherited agent+model, or what?
> - ...think of anything else?
>
> same thing needs to be passed to portal. currently, one icon opens two checkboxes for auto/switch and auto/return; that surface should get larger and contain the other ones too.

(Damian, 2026-12-15 ~21:40Z, relayed verbatim by fork coordinator [`ses_ef8235798ffejGr4sa22eXmVNv`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_ef8235798ffejGr4sa22eXmVNv).)

> esc in ^o menu does not always mean go back - but it should. it often just closes the whole thing.

> \> As the settings say
> it should say what the settings say in dimmed color maybe; i like how in later example, we showed rule name that matched.

(Damian, 2026-12-28 01:27Z and 01:33Z, relayed verbatim by the Meridian coordinator [`ses_fe8a27c6effe6KEx3TRNvOLgUo`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_fe8a27c6effe6KEx3TRNvOLgUo).)

## Goals

- ctrl+o (`prompt_options`), `/prompt-options`, or a click on a one-line summary opens a modal instead of expanding rows inline.
- **This prompt**: Priority, Auto-switch, Auto-return for the next prompt, sent as `promptOptions` as before.
- **This session** (only in a session): rows from a TUI plugin's options source (`api.sessionOptions.register`), each with its value and where it comes from. Vibeterm's route plugin supplies saved auto-switch and auto-return (`Off · rule: [coordinator] title`), session priority (writable), subtask model (Sisyphus-Junior pin, category pins in a read-only view) and spawn model (`inherit · <agent> · <pin model variant>`). Without a source, the engine's own auto-switch state fills the auto-switch and auto-return rows, so stock opencode keeps the session toggles.
- **New session** (home prompt): the rows a host lists for the session the prompt will start (subtask and spawn model).
- The summary names only what differs from the defaults, the session's own changes after the prompt's: `▸ Advanced: P0 · auto-switch off · session priority low (ctrl+o)`. tui.json `prompt.options_summary` (`changed` default, `always`, `never`) decides when it shows; stock opencode with nothing changed draws no row, as upstream does.

## Non-goals

- No fleet-pin editing, category/provider policy editing, or changes to the parent session's own model. The standing model defaults are per-session and apply only where the child tool would otherwise inherit its ordinary default.
- The catalog, its resolver and vibeterm-api's `/vibeterm/session/{id}/options` live in opencode-tools (`_lib/session-options`, `68ca9e778`; route plugin source `3d35b6bc1`, `1ba363912`).
- Vibeterm's loading screen paints its own summary (opencode-tools, `ses_d8872c791ffe`), with the same wording.

## Rationale and constraints

- A modal, not more inline rows: the list is expected to grow (Damian), and the prompt keeps one row at most.
- The host's catalog row wins over the engine's own auto-switch row: it names the rule or default behind the value. Writes to auto-switch and auto-return still go through the engine route (`autoSwitch.set`).
- Session rows are read when the session changes, when the modal opens, after a write and after an auto-switch revision change, never on a keypress; Vibeterm resolves them in a worker.
- Session items in the summary say `session` first, so `session auto-switch off` never reads like the prompt's own `auto-switch off`.
- The plugin runtime builds each plugin's API from an explicit field list, so `sessionOptions` is scoped there like `blocks`: unloading a plugin unregisters its source.
- The modal uses the large dialog and truncates a value to the room its longest label leaves, so `Spawn model` never shrinks to `Spa`.
- `TuiLayout.promptChromeRows` takes the summary's row count (0 or 1), so the instant frame and the TUI size the prompt alike with and without it.

- Escape goes one step back in every menu under the modal, to the row it was opened from with the search typed there, and closes the modal from its own list; ctrl+c closes everything. A dialog names its step back as the third argument of `dialog.replace`, and Escape and a click on the `esc` label take it. A dialog that names none closes as before, so nothing outside the modal changes, and plugins' `api.ui.dialog.replace` does not offer it. A finished choice returns to the list without the search.
- A next-turn choice is saved by the session's owner, which can take a while. Its answer opens a screen only if the dialog the choice was made in is still the open one (`write` in `dialog-next-turn.tsx`); the save itself always goes on, and a refusal is always shown, with the session's title once another one is open. The menu and everything opened from it close when another session is shown (`ui/session-dialog.tsx`).
- A choice may carry a `detail`, shown dimmed behind its label: what a choice that follows something else comes to now. On the highlighted row it stays weaker too (`dimDescription` of a `DialogSelect` option, which other dialogs do not set): never bold, and faded towards the row's color by up to 40%, as far as it keeps a contrast of 3:1, our own limit for dimming (`weakerText`). In 9 of the 66 theme and mode pairs the row's own text is at or below about 3:1, so there only the weight differs. The host words it; without one nothing is shown. Vibeterm fills it from opencode-tools `_lib/session-options`.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `337b619c7f` | 2026-12-16 | modal, summary line, `prompt.options_summary`, `api.sessionOptions`, engine session rows, scoped runtime field, instant frame and layout | `component/dialog-prompt-options.tsx` `DialogAdvancedOptions`; `component/prompt/prompt-options.ts` `advancedRows`, `optionsSummary`, `withEngineSessionRows`; `TuiSessionOptionsSource` in `packages/plugin/src/tui.ts`; `TuiLayout.optionsSummaryRows`; `opencode/src/plugin/tui/runtime.ts` scoped API |
| `c5058cf705` | 2026-12-25 | Advanced moves from a row of its own to the right end of the agent/model line, `≡ Advanced P0 · auto-switch off ctrl+o`: dimmed name, key in the text color, changes in the warning color. It gives up its width before anything else on the line | `component/prompt/advanced-line.tsx` `AdvancedLine`; `advancedLine` in `prompt-options.ts`, which replaces `optionsSummary`; `paintPrompt` in `instant/frame.ts`; `TuiLayout.optionsSummaryRows` is gone |
| `0dda70bd65` | 2026-12-25 | the Spawn model editor, Escape one screen back, `ctrl+o` from the loading screen on | `component/dialog-session-model-default.tsx`; `readyModelDefaults` in `prompt-options.ts`; `advancedKeys` in `instant/session.ts` |
| `ff5c914eb9` | 2026-12-25 | the read-only Spawn row of a tab too old for the owner's answer says `Restart this tab to edit` | the read-only view in `component/dialog-prompt-options.tsx`, from the reason `older-engine`, which opencode-tools' `parseSessionOptionsReply` leaves in place of an answer it cannot read safely |
| `4cd2bb6e45` | 2026-12-25 | the engine's half of subtask models per row: a tool that opts in can ask for the session's pick for a category or a named agent, and the plugin that offers the picks gets the `task` tool's own list of rows | `taskModelDefault` and `taskModelRows` in `packages/plugin/src/tool.ts`; `taskModelDefaults` and `experimental.task.modelPick.resolve` in `packages/plugin/src/index.ts`; `pickingTask` in `opencode/src/plugin/index.ts`; `fromPlugin` in `tool/registry.ts` |
| `f720f54381` | 2026-12-25 | the Subtask models menu: a row per category and named agent, set one by one, by table or all at once, saved at once; the prompt line counts the picks | `component/dialog-subtask-models.tsx`; `createSubtaskModels` in `component/prompt/subtask-models.ts`; `readSubtaskModels` and `writeSubtaskModels` of `TuiSessionOptionsSource` in `packages/plugin/src/tui.ts`; `test/fixture/dialog.tsx`, taken out of the Spawn editor's test |
| `3f52d74317` | 2026-12-25 | a subtask pick is saved against the epoch and revision of the list it was chosen from; the hook gets its own name, so neither version takes the other's question; a select dialog keeps at least one row in a terminal of 12 lines | `seen` of `SubtaskModelsChoice` in `component/prompt/subtask-models.ts`; `experimental.task.modelPick.resolve` in `packages/plugin/src/index.ts`; `ui/dialog-select.tsx` |
| `d4d0555eb3` | 2026-12-25 | a list one line high shows its selected row, not the heading over it. In a terminal of 12 lines a grouped list filled its only line with the first group's name | `scrollToSelection` in `ui/dialog-select.tsx`; `test/component/dialog-select-low.test.tsx` |
| `3d9604b558` | 2026-12-28 | every list selects its first match as the filter changes. Before, Enter within a tick of typing was lost or took another match, so a fast pick could save the wrong model | the filter effect of `DialogSelect` in `ui/dialog-select.tsx` |
| `42a37de8b5` | 2026-12-29 | every list scrolls to its selected row once it has a layout. Before, a list opened right after a frame did so too early and stayed at the top: in a low terminal the selected row was hidden, and the current model could be off the screen | `scrollToSelection` in `ui/dialog-select.tsx` |
| `3a80414158` | 2026-12-28 | Escape goes one step back; a choice's `detail` | `back` in `ui/dialog.tsx`; `pick`, `reopen` in `component/dialog-prompt-options.tsx`, `reopen` in `dialog-next-turn.tsx`; `choices[].detail` of `TuiSessionOptionRow` |
| `bb8b0a0636` | 2026-12-28 | after the first review: a late answer to a next-turn choice opens no menu once its dialog is gone; a step back keeps the typed search; a `detail` stays weaker on the highlighted row; the home prompt's folder | `write` in `dialog-next-turn.tsx`; `supportsHomeDirectory` of `TuiSessionOptionsSource`; `dimDescription` in `ui/dialog-select.tsx` |
| `bb5537905d` | 2026-12-28 | after the second review: the home prompt's options go by the folder the submit uses; the menu closes when another session is shown, and a late refusal names its session | `newSessionDirectory`; `ui/session-dialog.tsx` |
| `5d99c2f3ad` | 2026-12-29 | a read-only model row says when its tab is not answering, wraps a detail too long for its line, and the Spawn model editor is wide and says what `[coordinator]` sessions start on | `blocked`, `wrap` and `COORDINATOR_SESSIONS` (opencode-tools' label, change both together) in `component/dialog-prompt-options.tsx`; `coordinators` in `component/dialog-session-model-default.tsx` |

## Verification

- packages/tui: `test/component/prompt-options.test.ts` 8 pass; `test/routes/session/auto-switch.test.tsx` 9 pass (session toggles driven through the modal); `test/routes/home-layout.test.tsx`, `test/instant/session.test.ts`, `test/layout.test.ts` 50 pass (instant/TUI parity with and without the summary); whole package `bun test` 1212 pass, 1 skip, 0 fail.
- packages/opencode: `test/cli/tui/plugin-lifecycle.test.ts` 5 pass (a plugin's options source reaches the host and is unregistered on unload).
- `bun typecheck` clean in tui, plugin and opencode.
- Real TUI from source (scratch XDG, `OPENCODE_DB=opencode-local.db`, scratch Vibeterm settings and data dirs, throwaway tmux socket, route plugin from opencode-tools `feat/session-options-tui`, `prompt.options_summary: "always"`), 110×34:
  - Home: `▸ Advanced options (ctrl+o)`; ctrl+o shows This prompt (`P1 high · default`, `Inherit · On`, `Inherit · On`) and New session (`openai/gpt-6.2-sol xhigh · Sisyphus-Junior pin`, `inherit · build · fake/m1`). Choosing P0 shows `P0 urgent`; Escape leaves `▸ Advanced: P0 (ctrl+o)`; submitting stored `promptOptions` `{"priority":"P0"}` on the user message, and the summary reset.
  - Session titled `[coordinator] demo`: This session shows `Auto-switch Off · rule: [coordinator] title`, `Auto-return On · default`, `Session priority Normal · default`, subtask and spawn rows. Choosing Low wrote `{"value":"low","source":"explicit","revision":1}` to the scratch session's metadata; the row reads `Low · this session` and the summary `▸ Advanced: session priority low (ctrl+o)`. The Subtask model row opens a read-only view listing the Junior pin and every category pin.
  - Stock (no plugin, no `options_summary`): no summary row; ctrl+o shows This prompt and the engine's own `Auto-switch Off · by rule`, `Auto-return Off · default`.
- A `MaxListenersExceededWarning` on `PromptTextareaRenderable` at startup appears on `feat/composer-lists-and-options` too, so it predates this feature.

- `d4d0555eb3` adds `test/component/dialog-select-low.test.tsx`: a grouped list one line high shows each selected row. No result is stated.
- `7069dfa393` (2026-12-28), test only: the instant home line names Advanced only with `options_summary: "always"`, so `test/instant/session.test.ts` no longer expects it while nothing was changed. The expectation came along with the Spawn editor by mistake and had never been run.
- `71e4efb632` (2026-12-28), test only: a model chosen by hand marks the next prompt only (`adopt-latest-selection.test.tsx`), and auto-switch is asked again after the host saved a session option (`auto-switch.test.tsx`). Both sit where `next-build` and the options branches changed the same lines, and neither had a test.

- Escape and details, 2026-12-28: `test/routes/session/advanced-options.test.tsx` drives the whole app through all seven rows, the three next-turn pickers, ctrl+c, a click on `esc`, a plugin's dialog without a step back, and the dimmed details. Its four cases and the changed next-turn case fail on `e351c93275`: https://github.com/Nowaker/opencode/actions/runs/52258892552. The whole tui suite, 1750 pass, 1 skip, 0 fail, `plugin-lifecycle.test.ts` 6 pass, types of `tui`, `plugin` and `opencode` clean: https://github.com/Nowaker/opencode/actions/runs/52258876542. `auto-switch.test.tsx` typed before the search field had focus and failed 3 of 5 runs on `e351c93275`; it waits now, 5 of 5 pass. Tried in a real terminal from source with Vibeterm's route plugin, a fake model and scratch data

## Timeline

- 2026-12-16 [`ses_d8364b730ffe2xuuSleKn2rg0g`](../sessions/2026-12-16-advanced-options-modal.md) - built on `feat/advanced-options-modal`, not merged into `dev-nowaker` or installed.
- 2026-12-19 [`ses_d704963e6ffeyPsW2cERRgHmTq`](../sessions/2026-12-19-next-turn-landing.md) - landed on `dev-nowaker` inside `next-turn-admission`; dropped the false "Vibeterm sets 'always'" for `prompt.options_summary` (`26ea86eb47`).
- 2026-12-19 [`ses_d71ec0aeeffey7ILFyfdD3I4Q5`](../sessions/2026-12-19-next-turn-override.md) - Next turn row under **This session** (`27ddabfae0` by `ses_d7330b9d8ffeRL5ZlHL0O4iIuk`, wired to the engine by `078e45c8ea`).
- 2026-12-28 [`ses_d4b714b1cffeSeSjHxXuOKHhQg`](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d4b714b1cffeSeSjHxXuOKHhQg) - Escape goes back, choices say what they come to.

- 2026-12-25 `ses_d8364b730ffe2xuuSleKn2rg0g` - Damian: "move it to the same line as the model provider line, aligned right. rename to: [glyph] Advanced ctrl+o. make consistent with other places in opencode where name is dimmed, and shortcut is white."

- 2026-12-25 `ses_d8364b730ffe2xuuSleKn2rg0g` - Spawn split from Subtask and joined with the prompt line (`session-spawn-model-default`). Not typechecked or tested yet when this was written.

- 2026-12-25 [`ses_d8364b730ffe2xuuSleKn2rg0g`](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_d8364b730ffe2xuuSleKn2rg0g) - a list one line high shows its selected row (`d4d0555eb3`).

## Follow-ups

Candidate rows for **This session**, noted and not built yet (TUI-plumbing coordinator `ses_d887e9c9affebQndlW8hi6e2s4`, 2026-12-16): cybersec preservation per session (today a palette entry, `/cybersec`); delivery wake policy at the working-session cap (wake or wait for a slot; vibeterm-api already serves `/vibeterm/session/{id}/delivery-wake-policy`); the session's auto-approve; the compaction model. Each one is a catalog row in opencode-tools `_lib/session-options` and needs no modal change.

### Writable spawn default and nested Escape

Damian, 2026-12-21: “of note is that ctrl+o -> spawn model shows read only now. who is in charge of it, your or opencode & omo fork coordinator? whoever that is, this is now P0 - full support as per original defined scope.” He also asked that Escape return to the previous level in a nested menu instead of closing Advanced.

**Spawn** is on `session-spawn-model-default`. The current owner's catalog adds structured saved and resolved profiles and guarded writes with an owner epoch and revision; the row stays read-only with an older opencode-tools or an unavailable owner. Save and Inherit return to the selected Advanced row. Escape in a picker returns to its parent, keeping the unsaved choice until the editor itself is closed.

Since 2026-12-29 (`b283bf4f91`) the variant list says "auto-switch stays off" at "Model's default" for a ChatGPT model only: a Claude session without an effort can switch since `3c9f018351`, where it counts as medium.

**Subtask** is split off (2026-12-25). Damian chose to pick per row, category or named agent, instead of one model for all, so the single Subtask editor and the `experimental.task.modelDefault.resolve` hook behind it are not released. They stay on `advanced-control-model-defaults-r3` (`8ee3cce551`), where the per-row version starts.

**Subtask models per row** (`subtask-models-per-row`, from 2026-12-25). Version 2 of the call: it names a category or an agent and answers with a model and a variant, never an agent, because a pick doesn't change who does the work. Every tool that opts in gets it, not only `task`: OMO also starts agents from `call_omo_agent` and `look_at`. The rows come from OMO's `task` tool at run time, so no list is kept here. Version 1 was never released. The hook has a name of its own, `experimental.task.modelPick.resolve`: this engine never asks opencode-tools' version 1 hook (`experimental.task.modelDefault.resolve`), and an engine that still asks that one gets version 1's answer. OMO's half is with `ses_d66e99fd0ffe66DO4aM1bhMGhJ`.

The menu takes the place of the host's read-only `session.subtaskModel` row only while the owner's answer (`extensions.subtaskModels`) is ready, so an older OMO, opencode-tools or tab keeps the read-only row. A choice is written against the epoch and revision of the list it was made from, never a newer one that arrived meanwhile, and the revision also stands for which rows were listed, so All rows cannot miss one; a refused one saves nothing, says so and shows the state the refusal carried. The forks coordinator approved the layout from a sketch on 2026-12-25; Damian chose "per row" and has not seen it yet. The menu keeps one list row and one line of notes in a terminal of 12 lines. Not typechecked or tested yet when this was written.

**Sending the model's default by name is split off** (2026-12-25), to [its own change](./2026-12-25-default-by-name.md). The Spawn editor does not need it: Vibeterm names a saved Model's default itself when it spawns.

The home prompt tells the folder its session will start in, as the submit decides it (`newSessionDirectory`), to a source that declares `supportsHomeDirectory`, as Vibeterm's does. For a worktree still to be made there is no folder, and Auto-switch says nothing of what it comes to. The Spawn editor and the Subtask models menu use the same folder and the same step back (`back` of `dialog.replace`); its own Escape binding per menu is gone.

## Current maintenance notes

- `AdvancedLine` draws in `renderAfter`, from the width of the frame being drawn. A measured width in a signal would leave the first frame, right after the instant screen, without it.
- `≡` is in CP437, so the Linux console draws it and there is no second glyph to choose.
- Vibeterm enforces `prompt.options_summary: "always"` once this lands on `dev-nowaker` and the knob catalog is regenerated: `ses_d8872c791ffehsT555OVZ9EzO3` adds it, with its Focus decision, in the same regeneration commit as `prompt.default_priority` (opencode-tools `feat/tui-default-priority`). Until then the key is unknown to the catalog and nothing writes it.
- The row keys and wire shape are opencode-tools `_lib/session-options`. The optional model-defaults detail is negotiated independently of legacy reads and writes, and a home directory is sent only to a source that advertises it.
- The glyph per changed option of `advanced-control-model-defaults-r3` was dropped for the words of `AdvancedLine`. A saved spawn model is only named there, because its value would take most of the line.
- An owner's catalog may still list a Subtask default under `modelDefaults`. `readyModelDefaults` leaves it out; only `subtaskModels` makes that row editable.
