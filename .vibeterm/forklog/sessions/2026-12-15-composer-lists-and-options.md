# Composer list editing and the prompt-options row

## Identity

- Workday: 2026-12-15
- Session: `ses_d849b992bffe2FC072MkunShB3`
- Agent/platform: `Sisyphus - ultraworker` (anthropic/claude-opus-5-5) / opencode on the mini (darwin)
- Repository: `~/projects/webapps/opencode` on the mini (cloned for this session from `git@gitlab.com:Nowaker/opencode.git`)
- Integration branch: `dev-nowaker`
- Development branch(es): `feat/composer-lists-and-options`
- Upstream base: `006d837c50` (merge-base with `github/v1`); branch cut from `dev-nowaker` `0976097edf`, rebased onto `per-turn-options` `ff4a1ac08c`
- Source result commit(s): `b71ecc5e78`, `f7daa1fea9`, `a5eeb2b953`, `2147e4b273`
- Forklog commit: this file's introducing commit

## User requests

Damian's two requests, relayed verbatim by fork coordinator `ses_ef8235798ffejGr4sa22eXmVNv`, are quoted in the two feature records below.

## Goals

- List continuation, marker backspace, tab/shift+tab nesting and selection indent, with tab still cycling agents outside a list context.
- The collapsed "Priority and auto-switch" row on the session and home prompts, submitting through the per-turn `promptOptions` input.

## Constraints and non-goals

- No push to `dev-nowaker`, no install over a live binary, no live opencode data or config, no Vibeterm tab restarts.
- The engine per-turn input, the composer preset API and the opencode-tools bridge belong to ses_d8872c791ffe (`per-turn-options`); this session dropped its own parallel engine and preset build and rebased onto theirs.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| opencode fork | `feat/composer-lists-and-options` | `0976097edf` | this file's commit | rebased onto `per-turn-options`, four commits plus this forklog |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Markdown list editing in the prompt](../features/2026-12-15-prompt-list-editing.md) | introduced | `test/component/prompt-lists.test.tsx`, tmux captures |
| [Priority and auto-switch behind an advanced prompt row](../features/2026-12-15-prompt-options-row.md) | introduced | `test/component/prompt-options.test.ts`, `test/routes/session/auto-switch.test.tsx`, tmux captures |

## Other delivered work

- Created the mini's fork checkout and told setup & doctor `ses_f018f02fdffeRMgHyFr1qOP8YU`.

## Verification

- See the two feature records. Pre-existing failures seen on the mini with and without these commits (not caused here): packages/opencode `test/server/httpapi-listen`, `httpapi-provider`, `httpapi-pty`, `httpapi-v2-pty`, `message-history`, `message-history-boundary`, `test/session/approved-action`, `auto-switch-inheritance`, `snapshot-preflight` (one test each, two in v2-pty).

## Build and install

- Build command: not run (`.vibeterm/build.sh` not used; the TUI ran from source).
- Installed artifact: not installed.
- Running services: not applicable.

## Commit provenance

- `b71ecc5e78`, `f7daa1fea9`, `a5eeb2b953`, `2147e4b273`
- Required trailer: `AI-Session-ID: ses_d849b992bffe2FC072MkunShB3`

```sh
git log --format='%H %(trailers:key=AI-Session-ID,valueonly)' -- \
  .vibeterm/forklog/sessions/2026-12-15-composer-lists-and-options.md
```

## Historical evidence carried forward

- None.

## Unknowns and blocked verification

- Damian's confirmation of the tab rule (asked by the coordinator) is pending.
- Not installed on any host; not merged into `dev-nowaker`.
