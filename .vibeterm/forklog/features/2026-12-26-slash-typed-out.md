# A slash command with a space after it runs

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `slash-typed-out`
- First local commit: `3fd833b9ca`
- Current local commit(s): `3fd833b9ca`, `76f68d19b3` and the one that adds this line (its SHA is in the next forklog change)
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
- Until the server's commands are known, an Enter on text that names a TUI command waits for them, because the project may have one of that name: "Reading commands…" in the footer, at most 5 s. An edit, Escape or a dialog takes the Enter back, also a dialog that is closed again before the answer. Without an answer nothing runs, nothing is sent and the text stays; the next Enter asks the server again. A row picked in the popup does not wait.
- What the Enter made of the text holds through a dialog ("Send anyway", an archived session): a command registered or loaded since does not take the text over.
- A command typed out and run by Enter resets the priority and the other options chosen for that prompt, `/cybersec` included. One picked in the popup leaves them for the next prompt, as before.
- An Enter counts only for the draft it was pressed on: of two fast ones, the second does not send what the command put in the prompt.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `3fd833b9ca` | 2026-12-26 | `submitInner` runs `ownCommand()` | `packages/tui/src/component/prompt/index.tsx` |
| `76f68d19b3` | 2026-12-29 | `commandNamesKnown()` waits for the server's commands; `decided` in `PromptSubmission`; `usePromptUp()`; `onSubmit` compares the draft | `packages/tui/src/component/prompt/index.tsx`, `packages/tui/src/layout.ts` |
| this one | 2026-12-29 | The wait ends as soon as a dialog opens or the prompt is taken away | `commandNamesKnown()` in `packages/tui/src/component/prompt/index.tsx` |

## Verification

- `prompt-slash-typed-out.test.tsx`: 19 pass; with `src` of `3fd833b9ca` the 8 added for `76f68d19b3` fail, with that of `76f68d19b3` the last one.
- Neighbouring files, 0 fail: `prompt-startup-draft` 63, `instant/startup-draft` 9, `cybersec` 9, `prompt-admission-guard` 10, `prompt-execution-home` 14, `prompt-typing` 13, `prompt-undo` 3, `prompt-seal` 3. `tsgo --noEmit` in `packages/tui` clean.
- Each version up to `76f68d19b3` (`b79ebb5f3d`, `3fd833b9ca` and that one), in a real OpenCode under tmux with stores of its own and a stand-in model: `/stop-login-codes`, picked in the popup by its whole name and by a part of it, typed with a space after it and pasted, stopped the codes once each and sent nothing. The installed 1.19.6-vt-1398 sent both to the model and stopped nothing.

## Timeline

- 2026-12-26 [`ses_d54834531ffe9d0wGLrckjGqYw`](https://portal.vibeterm.nas.ts.nowaker.net/session/ses_d54834531ffe9d0wGLrckjGqYw) - initial build.
- 2026-12-29 the same session - changes from the outside review [`ses_d44db86beffe6Ti9yjD6PMbowz`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d44db86beffe6Ti9yjD6PMbowz): only a typed Enter, `false` after a command, the server's names first; then the wait for the server's commands, the first decision kept, the options reset, one Enter for one draft.
