# The chat says why a prompt was not sent

## Identity

- Workday: 2026-12-28
- Session: `ses_d447e4b30ffeFTfT1bGTN6ZwN7`
- Agent/platform: Sisyphus - ultraworker / Linux (nas)
- Repository: `~/projects/webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `fix/refused-prompt-in-chat`, `fix/command-text-follows-session` on top of it; Oh My OpenAgent `fix/prompt-refusal-reason`
- Upstream base: `f5019b302d`
- Source result commit(s): `d4830bb835`, `433a43f06e`, `719efa3b94`, `4a841a91c8`, `b2b67af99e`, `700e4dafcf`, `bd806f40e9`; Oh My OpenAgent `2040a5d63e`
- Forklog commit: this file's introducing commit

## User requests

Damian, 2026-12-15 (`msg_27762a646001EVPuVFQHrfjeMx`), relayed verbatim by the forks coordinator, [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu):

> tui improvement (maybe affects portal also): cannot just be a stupid error message telling me to check the logs. need an actual error in the chat log so the user can see what the issue is. an error message in opencode log would only be acceptable for real exceptions. not deliberate blocks like from omo.

The coordinator: "one look for both, not two" (a refused prompt and a failed turn), and "An unread card or a refused prompt must not hide the text the person typed."

## Work

- `d4830bb835` is the accepted patch of [`ses_d53094934ffelXtLzkvjBJnk5j`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d53094934ffelXtLzkvjBJnk5j) (sha256 `3e54e96f4fef...`), its tests run here for the first time. One test clicked a label that wraps at 50 columns; it is 60 wide now.
- `433a43f06e` is `cb12fd20b7` rebased, with the SDK types generated anew.
- `719efa3b94` replaces `44b67d0bba`: that one drew a box of its own and missed slash commands.
- OMO `2040a5d63e` takes `7420ba8b01` and also marks a prompt that a `UserPromptSubmit` hook blocks.

## Review

The outside review of `5d74281cd6` found, fixed in `4a841a91c8`:

- A stored prompt could get a lasting "Not sent" box: when its row was found under another text part ID, or after a proxy's 408 and one lookup that missed.
- Slash and shell commands got the box after any status below 500, with no lookup at all.
- `plugins.mdx` promised that a refusal changes nothing. It does not undo a template's shell parts or earlier hooks.
- **details** kept every field a server answered with.

The forks coordinator found in `4a841a91c8`, fixed in `b2b67af99e`: a 408 with a body like OpenCode's own still counted as its answer; a message found under another text part could be resent; the cut of a long reason was not said.

Follow-up, asked for by the coordinator, `700e4dafcf` on `fix/command-text-follows-session`: when a slash or shell command was refused after another screen had been opened, its text was lost with an unhandled "EditBuffer is destroyed". It now waits for the prompt of its session, as a refused prompt does. While at it: a refused draft of any kind that came back dropped what had been typed on the other screen; both stay now.

The review of `008ed47d23` found, fixed in `bd806f40e9`: a command that came back stood above the text already in the prompt, so Enter ran it with that text among its arguments, and a shell line lost its `!`. It goes below now, as it was typed, and what the prompt then holds is always sent as a message. Found on the way:

- A refused prompt that joined a shell line still being typed left the prompt in shell mode, so Enter ran both in the shell.
- Two commands that come back to an empty prompt would run the first with the second in its arguments. The text on top gets a `--` line above it when it would run.
- Several refused prompts came back in reverse order.

Limits, accepted by the coordinator: nobody is told on the other screen that a text waits, and closing the tab loses it.

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [A failed turn says what went wrong](../features/2026-12-25-turn-error-card.md) | added: `d4830bb835` | `turn-error.test.tsx`, `turn-errors.test.ts`, real tab |
| [A chat.message hook can refuse one prompt](../features/2026-12-11-chat-message-prompt-refusal.md) | added: `433a43f06e`, `719efa3b94` | `prompt-admission.test.ts`, `refused-prompt.test.tsx`, real tab |

## Verification

- `bd806f40e9`: the whole `packages/tui` suite 1796 pass, 1 skip, 0 fail; typecheck clean; its tests, which press Enter after the join and check the request, failed before it. In the same real tab the command comes back below the text from the home screen, and Enter sends both as one message.
- `700e4dafcf`: the whole `packages/tui` suite 1791 pass, 1 skip, 0 fail; typecheck clean; its five tests failed before it. Real tab from source at 120x40 with Oh My OpenAgent's TUI plugin and a plugin that refuses a slash command after 6 seconds, with the home screen opened and typed on meanwhile. Back in the session, `9ebf9d3d3b` shows only what was typed on the home screen; with the fix the command stands above it and the chat says why it was not sent.
- `packages/tui`: `bun typecheck` clean; the whole suite 1774 pass, 1 skip, 1 fail. The failure, "the auto-return toggle saves its own preference and keeps the draft", timed out on a loaded machine and passes alone, three times out of three. After it only the wording of the box's second line changed; its tests and those around it pass (31).
- `packages/opencode`: `prompt-admission.test.ts` 14 pass, `plugin-lifecycle.test.ts` 7 pass; typecheck clean there and in `packages/plugin`.
- The five tests of `refused-prompt.test.tsx` failed before `719efa3b94`.
- Oh My OpenAgent: the hook tests 126 pass; the new one failed before the change; `packages/omo-opencode` typecheck clean.
- `4a841a91c8`: the whole `packages/tui` suite 1782 pass, 1 skip, 1 fail; the failing test answered with a body OpenCode never sends, and passes with a real refusal. `prompt-admission.test.ts` 15 pass, typechecks clean. Eight tests and the image test failed before it.
- `b2b67af99e`: the whole `packages/tui` suite 1784 pass, 1 skip, 2 fail. The two, in `app-lifecycle.test.tsx`, time out at their 5 seconds on this machine at a load above 60, alone too, and on `fix/prompt-keeps-chat-visible` as well. With a limit of 20 seconds both branches pass 4 of 4. Typecheck clean.
- Real tab on a throwaway tmux socket with scratch directories, the TUI run from this branch's source with opencode-tools `1ff470f68`: a turn the model refused, a prompt refused by OMO's own Hephaestus hook and a plugin that crashed show in one look at 120x40 and 60x40. The refused text is in the prompt, and **details** opens the stored error with its `ref`.

## Build and install

- Not built: the check ran from source.
- Installed artifact: not installed
