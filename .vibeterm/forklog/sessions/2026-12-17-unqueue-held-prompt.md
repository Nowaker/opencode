# Unqueue a prompt held behind another profile's turn

## Identity

- Workday: 2026-12-17
- Session: `ses_ef8235798ffejGr4sa22eXmVNv`
- Agent/platform: `Sisyphus - ultraworker` (anthropic/claude-opus-5-5 high) / darwin (m4max)
- Repository: `vibeterm/opencode` fork
- Integration branch: `dev-nowaker`
- Development branch(es): `fix/unqueue-held-prompt`
- Upstream base: `dev-nowaker` `d7c6684563`
- Source result commit(s): `2e6f5b28a5`
- Forklog commit: this file's introducing commit

## User requests

> trying to unqeue: msg_28641f4d7001487E7Mp3nB2MtX
>
> > Not unqueued: This prompt is not queued behind a running turn
>
> maybe because it's queued as anthropic but current turn is gpt.
> it shouldn't matter. it's queued, so unqueue it.

## Goals

- Every prompt the TUI badges QUEUED behind a running turn can be unqueued, whatever profile it waits with and whenever the turn started.

## Constraints and non-goals

- Oracle review of the first cut (`e9ab0a1e82`) found two races the old start-time check had hidden: a stale history read across runs, and `/compact` summarizing a held prompt after unqueue removed it. Both are closed in `2e6f5b28a5`. The second review found a third: a prompt sent just after an idle `/compact`'s marker is summarized but the summary's parent is the marker, so after a pause/unpause it looked unread; a summary now answers everything older than itself.

- Unqueue still never deletes a prompt a step has read or compacted-away history.
- Still requires a running turn in this process; idle sessions use Delete/Send now.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| opencode fork | `fix/unqueue-held-prompt` | `d7c6684563` | `2e6f5b28a5` | commit |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Unqueue a prompt waiting behind the running turn](../features/2026-10-10-tui-unqueue-prompt.md) | changed | `MessageV2.answered` tests 4/4; `prompt.test.ts -t unqueue` 5/5 plus a turn_end mid-turn compaction regression that fails without the reservation; unqueue/answered/compact/queued filter 37/37 across `prompt.test.ts` and `message-v2.test.ts`; `approved-action` + `httpapi-session` unqueue 2/2; `tsgo --noEmit` in packages/opencode clean |

## Other delivered work

- None.
