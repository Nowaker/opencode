# Message footers name the machine that wrote each message

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `feat/footer-machine`, `fix/footer-machine-review`, `fix/footer-machine-row-width`
- First local commit: `29d378f2ca` (landed on `dev-nowaker`; `c2eedb9de0` before its rebase)
- Current local commit(s): `29d378f2ca`, `c14135ce4b` (`d5c279dd4a` on current dev-nowaker), `f7898dda38`
- Upstream base when introduced: `006d837c50` (`github-v1.2.25` line)
- Last checked against upstream: `006d837c50` (dev-nowaker `96860eaf7e` for the review fixes)

## Original request

Damian, relayed verbatim by the fork coordinator `ses_ef8235798ffejGr4sa22eXmVNv`:

> we need dump-messages.ts and alike, and also opencode tui footers, and portal, to show the vibeterm machine that emitted given event. it will not show up in the content submitted to the AI - it's for us.

## Goals

- An assistant footer shows the Vibeterm machine that wrote the message, dim, after the model and variant: `▣ Build · Opus 5.5 · @m4max · 12s`.
- `footer.machine` in `tui.json` chooses where it shows, like every other footer element; a prompt's footer can show it too.
- The machine is the one the message was stamped with when written, never remapped to the session's current home.

## Non-goals

- Nothing reaches the model: the stamp stays out of the prompt, the model's input and anything exported to a model.
- No new stamp: the existing `vibeterm.creator` (`MachineProvenance.Message`) is read as is.

## Rationale and constraints

- A session moves between machines (takeover, transfer, failover), and the footer was the one place a reader could not tell where a turn ran.
- The label follows Vibeterm's shared rule (`messageMachineLabel` in opencode-tools `_lib/message-machine`, which the dump tools and Portal use): the machine name, else the first eight characters of `machineId`, else nothing; string fields only, and it never throws. The TUI keeps its own copy in `packages/tui/src/util/message-machine.ts` because the fork cannot import opencode-tools; `test/util/message-machine.test.ts` holds it to the same cases.
- The label is the least important footer detail: when an assistant footer would not fit on one row with it, it is left out first (`fitFooterDetails`), so it never pushes the timing or the message ID to another row. The room is the footer box's own width as laid out (`onSizeChange`, as `ToolInput` measures its rows), less its padding and the `▣  ` mark, so the transcript scrollbar and padding count.
- Default `assistant`: messages from a server Vibeterm does not run carry no stamp, so upstream's footer is unchanged there.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `29d378f2ca` | 2026-12-19 | `footer.machine` element, drawn in assistant and user footers | `TuiConfig.Footer.machine`, `footerSelections`, `messageMachine` in `packages/tui/src/util/message-machine.ts`, the `details()` list of `AssistantMessage` and the `machine` memo of `UserMessage` in `packages/tui/src/routes/session/index.tsx` |
| `c14135ce4b` | 2026-12-21 | Review fixes: type-guarded, never-throwing `messageMachine` with a parity table; `fitFooterDetails` drops the label first on a narrow row; docs say eight characters | `messageMachine`, `fitFooterDetails` in `packages/tui/src/util/message-machine.ts`; `details()` of `AssistantMessage` |
| `f7898dda38` | 2026-12-21 | The narrow-row room is the footer row as laid out, so the scrollbar counts | `footerRoom` and `FOOTER_LEAD` in `AssistantMessage`, the footer box's `onSizeChange` |

## Verification

On `f7898dda38`:

- `bun test test/util/message-machine.test.ts test/routes/session/machine-footer.test.tsx test/config.test.tsx` in `packages/tui` - 55 pass. At 45 columns, where the stamped details fit the row exactly, the label stays with the scrollbar hidden and is left out with it shown, the timing stays on the row, and a click on the model opens the model picker in both. With the old budget (`ctx.width - 6`) the scrollbar-shown case fails.
- `bun run typecheck` in `packages/tui` - exit 0; `bun test test/session/message-v2.test.ts -t "machine stamp"` in `packages/opencode` - pass.

On `d5c279dd4a`:

- `bun test test/util/message-machine.test.ts test/routes/session/machine-footer.test.tsx test/config.test.tsx` in `packages/tui` - 53 pass. The narrow-row test fails without `fitFooterDetails` (the timing wraps: `▣  Build · Model · high ·`).
- `bun run typecheck` in `packages/tui` - exit 0.
- `bun test test/session/message-v2.test.ts -t "machine stamp"` in `packages/opencode` - pass.
- Manual surface: the worktree's opencode from source, on scratch XDG directories, with four real turns of `ses_ef8235798ffejGr4sa22eXmVNv` imported (stamps kept), in a throwaway tmux socket. At 80 columns: `▣  Sisyphus - Ultraworker · claude-opus-5-5 · high · @mini · 3m 48s`. At 62 and 40 columns the label is left out and the rest wraps as upstream's footer does.

On `c2eedb9de0`:

- `bun test test/routes/session/machine-footer.test.tsx test/config.test.tsx` in `packages/tui` - 30 pass. Without the `routes/session/index.tsx` change the two footer tests fail.
- `bun test test/session/message-v2.test.ts -t "machine stamp"` in `packages/opencode` - passes: `ProviderTransform.message(toModelMessages(...))` serializes byte-identically with and without `vibeterm.creator` on both messages, and contains none of its values.

## Timeline

- 2026-12-19 [`ses_d6f3cb000ffeNoixBIG0Hi9LeH`](../sessions/2026-12-19-footer-machine.md) - initial build.
- 2026-12-21 [`ses_d6f3cb000ffeNoixBIG0Hi9LeH`](../sessions/2026-12-19-footer-machine.md) - post-hoc review fixes (FIX-FORWARD), then the row-width budget on current dev-nowaker.

## Current maintenance notes

- An upstream bump that reshapes the assistant footer's `details()` list or the user footer's metadata line must keep the `machine` entry after `variant`.
- `messageMachine` must keep matching `messageMachineLabel` in opencode-tools `_lib/message-machine/index.ts`; a change there updates the parity table in `test/util/message-machine.test.ts`.
