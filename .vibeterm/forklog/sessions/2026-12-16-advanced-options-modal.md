# The prompt's advanced options modal

## Identity

- Workday: 2026-12-16
- Session: `ses_d8364b730ffe2xuuSleKn2rg0g`
- Agent/platform: `Sisyphus - ultraworker` (anthropic/claude-opus-5-5) / opencode on the mini (darwin)
- Repository: `~/projects/webapps/opencode` on the mini
- Integration branch: `dev-nowaker`
- Development branch(es): `feat/advanced-options-modal`
- Upstream base: `006d837c50` (merge-base with `github/v1`); branch cut from `feat/composer-lists-and-options` `d32c877e15`
- Source result commit(s): `337b619c7f`
- Forklog commit: this file's introducing commit

## User requests

Damian's request, relayed verbatim by fork coordinator `ses_ef8235798ffejGr4sa22eXmVNv`, is quoted in the feature record below.

## Goals

- Replace the inline prompt-options expansion with a modal holding this prompt's and this session's options, each with its resolved default and source, backed by the opencode-tools catalog Portal also reads.

## Constraints and non-goals

- No push to `dev-nowaker`, no install over a live binary, no live opencode data or config, no Vibeterm tab restarts.
- Model rows are read-only pending Damian's answer on what changing them means.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| opencode fork | `feat/advanced-options-modal` | `d32c877e15` | this file's commit | new branch, one feature commit plus this forklog |
| opencode-tools | `master` | `bcf5e189c` | `68ca9e778` | `_lib/session-options` and vibeterm-api's options routes landed |
| opencode-tools | `feat/session-options-tui` | `68ca9e778` | `1ba363912` | route plugin options source; not landed yet |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [The prompt's advanced options modal](../features/2026-12-16-advanced-options-modal.md) | introduced | `test/component/prompt-options.test.ts`, `test/routes/session/auto-switch.test.tsx`, `test/cli/tui/plugin-lifecycle.test.ts`, tmux captures |
| [Priority and auto-switch behind an advanced prompt row](../features/2026-12-15-prompt-options-row.md) | superseded (its inline expansion) | as above |
