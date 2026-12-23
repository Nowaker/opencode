# Priority and auto-switch behind an advanced prompt row

## Identity

- Status: active; its inline expansion is superseded by [the advanced options modal](./2026-12-16-advanced-options-modal.md)
- Integration branch: `dev-nowaker`
- Development branch(es): `feat/composer-lists-and-options`, on top of `per-turn-options` (`829eff0f75`, `ff4a1ac08c`, worker [`ses_d8872c791ffehsT555OVZ9EzO3`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d8872c791ffehsT555OVZ9EzO3))
- First local commit: `b71ecc5e78`
- Current local commit(s): `b71ecc5e78`, `f7daa1fea9`, `a5eeb2b953`, `60a7a326c1`
- Same patches on the first-parent line, rebased and closed by `5431bf25e8`: `800e4d20e9` (`829eff0f75`), `ab07d2c582` (`ff4a1ac08c`), `3204f42a62` (`b71ecc5e78`), `3e04275479` (`f7daa1fea9`), `e736808383` (`a5eeb2b953`). The older copies came in with the merge `8fd2416534`.
- Upstream base when introduced: `006d837c50` (merge-base with `github/v1`)
- Last checked against upstream: `006d837c50`

## Original request

> tui also needs the same - currently Auto-switch: Offby rule·Auto-return: Offdefault show directly in prompt area, hide this and priority behind advanced. this also needs t be present in new session prompt, including vt prompt screen (before real tui loads). default values always vt settings configurable.

(Damian, relayed verbatim by fork coordinator [`ses_ef8235798ffejGr4sa22eXmVNv`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_ef8235798ffejGr4sa22eXmVNv).)

## Goals

- The prompt's always-visible "Auto-switch: … · Auto-return: …" text gives way to a collapsed `▸ Priority and auto-switch (advanced · ctrl+o)` row on the session and home prompts; collapsed, it names what differs from the defaults (`P0 · auto-switch off`).
- Opened, it offers Priority (P0 to P3, Now) and this turn's Auto-switch and Auto-return (Session, Inherit, On, Off; Inherit, On, Off on the home prompt), with the session's own state and toggle at the end of each switch row.
- The next submit sends the choice as `promptOptions`, which the engine applies to that turn only (`per-turn-options`); the row then resets.
- The default priority is tui.json `prompt.default_priority`, which Vibeterm enforces from `prompts.defaultPriority`.

## Non-goals

- The engine field and the composer preset API are `per-turn-options` (ses_d8872c791ffe), not this feature.
- Vibeterm's own pre-TUI loading screen paints its row itself (opencode-tools, ses_d8872c791ffe); this feature only paints the fork's instant frame.

## Rationale and constraints

- The row has its own line under the agent/model row: inline in that row, Yoga laid its text over the model name on a 75-column home prompt.
- `TuiLayout.Prompt.optionsRows` counts the row in `promptChromeRows`, so the instant frame and the real TUI size the prompt the same.
- A composer preset (`replace` with `promptOptions`) fills the visible row at once instead of being held invisibly for the next submit, so later edits keep it and the person sees and can change it.
- ctrl+o is bound only while the prompt input has focus; the model dialog keeps its own ctrl+o (`model_cybersec`).
- A compaction in the middle of a turn copies the turn's `promptOptions` to the replayed or continuation user message, so the continued turn keeps its choice.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `b71ecc5e78` | 2026-12-15 | compaction carries `promptOptions` on replay and continuation | `SessionCompaction` `process` in `packages/opencode/src/session/compaction.ts`; `test/session/compaction.test.ts` |
| `f7daa1fea9` | 2026-12-15 | the row, dialog, `prompt.default_priority`, keybind `prompt_options`, preset fills the row, `read()` reports it, instant frame row | `component/prompt/prompt-options.ts`; `component/dialog-prompt-options.tsx`; `TuiLayout.Prompt.optionsRows`; `instant/frame.ts` `paintPrompt`; `TuiComposerDraft.promptOptions` |
| `a5eeb2b953` | 2026-12-15 | auto-switch route tests open the row | `test/routes/session/auto-switch.test.tsx` |
| `60a7a326c1` | 2026-12-19 | layers that target the prompt textarea and share a condition share one layer (options, paste, raw paste, undo/redo/ctrl+u; history previous/next): each layer adds a `destroyed` listener to its target, and 12 passed Node's limit of 10, printing MaxListenersExceededWarning over the composer | the merged `useBindings` calls in `packages/tui/src/component/prompt/index.tsx`; `test/component/prompt-textarea-listeners.test.tsx` |

## Verification

- packages/opencode `bun test test/session/compaction.test.ts` - the two extended tests red without the fix, green with it.
- packages/tui `bun test` (whole package) - 1184 pass, 1 skip after `a5eeb2b953`; `test/routes/home-layout.test.tsx` and `test/instant` 65 pass; `bun typecheck` clean in tui, plugin and opencode.
- Manual surface: TUI from source (scratch XDG, throwaway tmux socket). Home prompt at 80×24: instant frame and loaded TUI draw the same seven prompt rows. At 100×30: ctrl+o opens the rows, clicks choose `P0 urgent` and auto-switch `Off`, ctrl+o collapses to `▸ Priority and auto-switch P0 · auto-switch off (advanced · ctrl+o)`; submitting stored `promptOptions` `{"priority":"P0","autoSwitch":"off"}` on the user message, the session's saved auto-switch stayed unset, and the row reset. In a session the rows show `Session Inherit On Off session: unavailable` (no policy module in the scratch run).
- Not run live: a Vibeterm composer preset through the bridge (covered by `test/prompt-control.test.ts`).

## Timeline

- 2026-12-15 [`ses_d849b992bffe2FC072MkunShB3`](../sessions/2026-12-15-composer-lists-and-options.md) - initial build on `feat/composer-lists-and-options`, not merged or installed.
- 2026-12-19 [`ses_d704963e6ffeyPsW2cERRgHmTq`](../sessions/2026-12-19-next-turn-landing.md) - the re-ported `composer-lists-rebased` rebased onto `3d96a94cf1` and landed on `dev-nowaker` as `5431bf25e8`.
- 2026-12-19 [`ses_d721526c6ffeaXmV9lPCDxrq2x`](../sessions/2026-12-19-delivered-prompt-profile.md) - textarea listener count 12 -> 8 (`60a7a326c1`); vt-911 on hania-arch and m4max.

## Current maintenance notes

- The default priority's single source is Vibeterm's `prompts.defaultPriority`, enforced into `opencodeTui.prompt.default_priority` by Vibeterm (ses_d8872c791ffe).
- The fork's instant frame and Vibeterm's loading screen paint the same collapsed row; a layout change here goes to both.
