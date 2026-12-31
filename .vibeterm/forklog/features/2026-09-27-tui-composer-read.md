# TUI composer read and part-preserving replace

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `feat/tui-composer-read` (worktree
  `/home/nowaker/projekty/webapps/opencode-composer-read`)
- First local commit: `2638af5a71`
- Current local commit(s): `2638af5a71`
- Upstream base when introduced: `2406400f0` (upstream `dev`, contains `v1.18.32`)
- Last checked against upstream: `dfb56f76c7` (upstream `v1`, contains `v1.19.0`)

## Original request

Spawned by coordinator `ses_f19c07ea0ffe0BXye8vomz4ZzU`:

> Text typed into OpenCode's NATIVE TUI prompt/composer must be recoverable
> after the opencode process dies abnormally (OOM kill, `kill -9`, tmux crash,
> reboot), for both an existing session and a brand-new session that has never
> submitted anything (no session row yet).

## Goals

- A TUI plugin can read the composer's text, parts and mode cheaply enough to
  poll, so it can keep an unsent draft on disk.
- A plugin can put a saved draft back whole, including pasted-block and file
  parts, through the existing guarded `replace()`.

## Non-goals

- OpenCode itself persists nothing. Where drafts are stored, when they are
  restored, and how a sessionless composer is identified stay in the vibeterm
  route plugin (`opencode-tools/opencode-vibeterm-route-plugin/draft-keeper.ts`).

## Rationale and constraints

- The composer lives only in memory (`packages/tui/src/component/prompt/index.tsx`
  `store.prompt`). Measured 2026-09-27 on the installed build with isolated
  homes: after `kill -9`, no file held the typed text and a relaunched TUI came
  up empty, for a home composer and a `-s` composer.
- `api.prompt.snapshot()` carries only SHA-256 digests and counts, so a plugin
  could not learn the text; `replace()` always wrote `parts: []`, so a restore
  would bring back a `[Pasted ~N lines]` placeholder with nothing behind it.
- Rejected: fork-internal persistence into OpenCode's state dir. Several home
  TUIs share one state dir, a sessionless composer has no key OpenCode owns,
  and restoring one needs vibeterm's tab knowledge anyway.
- The new request field is `promptParts`, not `parts`: callers build requests
  by spreading a snapshot, whose `parts` is a count.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `2638af5a71` | 2026-09-27 | `api.prompt.read()` returns input, parts, mode, generation, revision, readiness, `reason`, session ID; `replace()` accepts `promptParts` and accepts only an exact readback of text and parts | `packages/plugin/src/tui-prompt.ts` `TuiComposerDraft`, `TuiComposerApi`; `packages/tui/src/plugin/prompt-control.ts` `createPromptControl`; `packages/tui/test/prompt-control.test.ts` |
| `fe286c02ed` | 2026-11-18 | The interactive native composer exposes count-only `observeTyping`; `read().draftID` and `replace({ draftID })` preserve explicitly restored identity, and prompt/slash submit waits for plugin storage of the intent with the exact outgoing message ID. | `packages/plugin/src/tui-prompt.ts`, `packages/tui/src/component/prompt/typing.ts`, `packages/tui/test/component/prompt-typing.test.tsx` |
| [`830bf1d14d`](https://github.com/Nowaker/opencode/commit/830bf1d14dc5b6459082f54d48d79cdf2ff45437) | 2026-11-19 | Deleting the last text from the native composer records the deletion, then emits `cleared` for that draft. The next edit starts a new UUID. Previously a full-selection Backspace emptied the visible composer but reused the old UUID, making two drafts look like one. This changes count-only telemetry, not prompt history or draft recovery. | `packages/tui/src/component/prompt/typing.ts` (`createComposerTyping().capture`); `packages/tui/test/component/prompt-typing.test.tsx` (full-selection deletion regression) |
| the commit that adds this row | 2026-12-31 | While plugins shut down with the TUI, `read()` returns what the composer held as the TUI closed, not ready and with `reason: "unmounted"`. `970829d790` meant to give them that text, but only a plugin that read it in the very same step got it: the real plugin host waits first, and by then the composer is off the screen. `snapshot()` is unchanged. Tried in a real tab from source: empty in 3 of 3 closed tabs before; the typed text in 3 of 3 closed tabs and 3 of 3 SIGHUPs after | `onClose` of `createPromptControl` in `packages/tui/src/plugin/prompt-control.ts`, `adapters.tsx`; "... a plugin shutting down still finds the unsent text" in `packages/tui/test/app-lifecycle.test.tsx` |

## Verification

- `bun test test/prompt-control.test.ts` (packages/tui) - 20 pass.
- `bun test test/cli/tui/plugin-composer.test.ts` (packages/opencode) - 1 pass.
- `bunx tsc --noEmit -p .` (packages/tui) - only the 11 pre-existing
  `dialog-move-session.tsx` errors.
- Installed binary byte-identical to the build of `2638af5a71`.
- Manual surface, via `opencode-tools` `native-drafts.e2e.test.ts` against the
  installed binary: drafts with a pasted part survive `kill -9` and a dead tmux
  server for a session tab and a sessionless tab, and are never submitted.

## Timeline

- 2026-11-19 [full-deletion draft boundary](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_e0ec4a79affeAzulh14tlAN545) - The full-selection Backspace regression failed before the fix because no `cleared` event followed the five-character deletion. After the fix the typing suite passed 13 tests (68 assertions), including a new ID on the next edit; the TUI typecheck and both pre-push gates passed. On desktop, the canonical build installed `1.19.5-vt-568-006d837c50` after the migration guard passed. The separate real-PTY restore-and-submit test passed 268 assertions on that binary; it was not a separate full-deletion test. No existing user tab was restarted for this change. Mac runtime coverage and upstream disposition were not verified for this fix.

- 2026-11-18 [durable draft typing](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_e0ec4a79affeAzulh14tlAN545) - Native observer tests passed (12 tests, 63 assertions) and the TUI package typecheck passed. Vibeterm owns durable storage, replication, and admission confirmation. The existing bounded Up/Down prompt recall is unchanged.

- 2026-10-06 [`ses_eec44ad14ffeownfvFKtEeqk4N`](../sessions/2026-10-06-tui-composer-caret.md) -
  extended by [the composer caret](./2026-10-06-tui-composer-caret.md):
  `read().caret` and `replace({ caret })`; re-verified by the native-drafts e2e.

- 2026-10-06 [`ses_eeda1d251ffel81U5Y42j4kb33`](../sessions/fork-audit.md) -
  verify read/parts/stale-write and host projection coverage, reconcile original
  sessions, and flag the separate tools socket-path repair in the inventory.

- 2026-09-27 [`ses_f19bcd194ffecw7EE6UaCiWdxI`](../sessions/2026-09-27-tui-composer-read.md) -
  introduced, built and installed. Evidence: `2638af5a71`, linked session.
- 2026-09-30 [`ses_f0f108c6dffeMymgpAsLy9LESM`](../sessions/2026-09-30-upstream-1.18.33.md) -
  rebased unchanged onto upstream `dev`
  `2fa3363c92` (contains `v1.18.33`). Evidence: that session's gates.
- 2026-10-04 [`ses_ef81db9cdffe5vRz7Y2HqCmvNs`](../sessions/2026-10-04-upstream-1.18.34.md) -
  rebased unchanged onto upstream `dev`
  `907b3bc518` (contains `v1.18.34`). Evidence: that session's gates.
- 2026-10-11 [`ses_ed5f9f826ffeno6fI51rL96d5Q`](../sessions/2026-10-11-upstream-v1-19.md) -
  rebased unchanged onto upstream `v1` `dfb56f76c7` (`v1.19.0`).
  Evidence: patch-identical in `git range-diff`; that session's gates.

## Current maintenance notes

- Builds on the content-guarded composer (`7946757514`); an upstream bump must
  keep `createPromptControl` and the `PromptRef.handoff` revision it reads.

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
