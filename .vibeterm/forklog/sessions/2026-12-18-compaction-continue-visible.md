# Show the hidden auto-compaction continuation prompt and the profile it runs on

## Identity

- Workday: 2026-12-18
- Session: [`ses_d743347c3ffeDyDeXOkB6meTGG`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d743347c3ffeDyDeXOkB6meTGG)
- Agent/platform: `Sisyphus` on `anthropic/claude-opus-5-5` / darwin (mini)
- Repository: `/Volumes/projects/webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `compaction-continue-visible` (landed); `abort-ends-continuation` (built for a pending decision, not landed)
- Upstream base: `006d837c50` (upstream `v1`, `v1.19.5`)
- Source result commit(s): `102d4e4f38`
- Forklog commit: this file's introducing commit

## User requests

Damian, relayed by coordinator [`ses_d797831efffeXjbIxgnRvQ39Nn`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d797831efffeXjbIxgnRvQ39Nn):

> it;s a visiblity problem. compaction trigger adds `--------- compaction ----------` into the output but absolutely nothing was printed afterwards. agsin, we don't even know the stage of prompt processing it's stuck in.

> how are continuations involved here? why are they not visible to tthe user? if it's an automatic promtp from somewhere, why do i not see it?

## Goals

- Show the automatic post-compaction continuation in the TUI with the agent and model it runs on.
- Separately, prepare (unlanded) the variant where a person's abort ends a compaction's continuation, pending Damian's decision.

## Constraints and non-goals

- Build and install on the mini only; the coordinator rolls out to m4max.
- Portal is reported on, not changed.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `vibeterm/opencode` (origin), `Nowaker/opencode` (nowaker-github) | `dev-nowaker` | `05963eae7c` | `102d4e4f38` | fast-forward of `compaction-continue-visible` |
| `vibeterm/opencode` (origin) | `abort-ends-continuation` | - | branch only | built for a pending decision; not on `dev-nowaker` |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [The TUI shows the prompt an automatic compaction continues with](../features/2026-12-18-compaction-continue-visible.md) | new | `compaction-continue.test.tsx`; PTY check |

## Other delivered work

- Portal (`~/projects/webapps/portal` at `9806a97d`), read only: `getMessageContent` in `apps/web/src/lib/message-text.ts` keeps synthetic text parts, so Portal already shows the continuation text, as an ordinary user bubble with nothing marking it automatic. Not checked in a browser.

## Verification

- `bun test test/routes/session/compaction-continue.test.tsx` in `packages/tui`: passes; with the `src` change stashed it times out waiting for the continuation line. The scenario streams a compaction summary while the session is busy, so the continuation is `queued` by `promptDeliveries`; the frame shows `auto-continue after compaction · Hephaestus · Model · high`, no `QUEUED`, and no other synthetic note.
- `transcript-filter.test.ts`, `prompt-delivery.test.ts`, `transcript-filter-dialog.test.tsx`: 31 pass, 0 fail.
- `bun typecheck` in `packages/tui`: clean.
- Manual surface: the worktree's `opencode serve` and `opencode attach` in a throwaway tmux socket with scratch `XDG_*`, `OPENCODE_TOOLS_DATA_DIR` and `OPENCODE_PLUGINS_DATA_DIR`. A session seeded through `POST /session/:id/message` with `noReply` (a typed prompt, a `compaction_continue` part on `plan` / `test/model` / `high`, and a plain synthetic note) showed `auto-continue after compaction · Plan · Scratch Model · high` with the prompt text beneath; the plain note stayed hidden.

## Build and install

- Build command: `OPENCODE_SRC=<compaction-continue-visible worktree at 102d4e4f38> OPENCODE_INSTALL=~/projects/nowaker/opencode-build/bin/opencode .vibeterm/build.sh` (the primary checkout's install lacks `vite`; a retried `bun install --frozen-lockfile` in the worktree fixed it there). v1 database guard gate passed.
- Installed on the mini: `1.19.5-vt-877-006d837c50` at `~/projects/nowaker/opencode-build/bin/opencode` (inode 49383190, the target of `~/.local/bin/opencode`) and the same file at `~/projects/webapps/opencode-build/bin/opencode` (inode 49383247); sha256 `d6f8f05cf814c996...`; retry-header cap marker present; `.vibeterm/smoke.sh`: `SMOKE OK`.
- Not installed on m4max; no serve unit or tab restarted.

## Commit provenance

- `102d4e4f38` - fix(tui): show the prompt an automatic compaction continues with
- Required trailer: `AI-Session-ID: ses_d743347c3ffeDyDeXOkB6meTGG`

## Unknowns and blocked verification

- The `abort-ends-continuation` branch result is reported to the coordinator, not recorded here; whoever lands it records it.
- Portal rendering was checked by reading code only.
