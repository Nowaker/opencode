# A slash command with a space after it runs

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `slash-typed-out`
- First local commit: `3fd833b9ca`
- Current local commit(s): `3fd833b9ca`
- Upstream base when introduced: `f5019b302d` (upstream `v1`)
- Last checked against upstream: not checked
- Upstream: none.

## Original request

Damian, on the off switch for login codes, 2026-12-26 at 12:57Z:

> also tui and portal pseudo-/slash command, with no params, simplest, calls the thing that shuts it off.

`/stop-login-codes` with a space after it went to the model as text and stopped nothing. The login codes lead counts the command as finished only with this fix installed.

## Goals

- A command of the TUI that is the whole prompt runs on Enter as if picked in the popup, also when the popup is closed by a space after it or never opened for a paste.
- Nothing of it reaches the model.

## Non-goals

- A command followed by words: that is still a prompt.
- A name no command has: with a space after it, it is still sent.
- Text that nobody typed Enter for: `api.prompt.submit`, the HTTP submit event and `--prompt` still send it. A plugin that submits `/abort ` must not abort a session.

## Rationale and constraints

- The lookup is the one that already ran a lone `/name` pressed while OpenCode was loading (`4f69319ce3`), now shared by both.
- A command of the server or project with that name comes first: picking its row in the popup leaves exactly `/name `. A TUI alias counts only once the server's commands are loaded. An Enter pressed while loading keeps the older order, the TUI's own name first.
- The submit answers `false` after running a command, as `/cybersec` does. `true` would clear the dialog the command just opened.
- A prompt with attachments is sent as before.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `3fd833b9ca` | 2026-12-26 | `submitInner` runs `ownCommand()` | `packages/tui/src/component/prompt/index.tsx` |

## Verification

- `prompt-slash-typed-out.test.tsx`: 10 pass; without the change to `src` 4 fail.
- Neighbouring files, 0 fail: `prompt-startup-draft` 63, `instant/startup-draft` 9, `cybersec` 9, `prompt-admission-guard` 10, `prompt-execution-home` 14, `prompt-typing` 13, `prompt-undo` 3, `prompt-seal` 3. `tsgo --noEmit` in `packages/tui` clean.
- The first version (`b79ebb5f3d`), in a real OpenCode under tmux with stores of its own and a stand-in model: `/stop-login-codes ` typed and pasted stopped the codes once each and sent nothing. The installed 1.19.6-vt-1398 sent both to the model and stopped nothing.

## Timeline

- 2026-12-26 [`ses_d54834531ffe9d0wGLrckjGqYw`](https://portal.vibeterm.nas.ts.nowaker.net/session/ses_d54834531ffe9d0wGLrckjGqYw) - initial build.
- 2026-12-29 the same session - changes from the outside review [`ses_d44db86beffe6Ti9yjD6PMbowz`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d44db86beffe6Ti9yjD6PMbowz): only a typed Enter, `false` after a command, the server's names first.
