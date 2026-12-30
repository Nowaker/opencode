# The notice of /pause, /unpause and /discard says whether a person's key was proven

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `tui-pause-origin`, on `tui-human-origin`
- First local commit: "feat(tui): say whether a person paused or unpaused in the TUI"
- Current local commit(s): that one
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: not checked. Pausing exists only in the fork.

## Original request

Asked for by `ses_d658bbe3bffef19g62OukQWrpK` (activity recording) for `ses_e25d8108dffe`, approved by the forks coordinator. On 2026-12-19 two "Unpaused by the user (TUI)" notices came while the user was asleep and became 13 minutes of booked time. Who typed them is not known.

## Release note

- A pause notice now says "in the TUI" instead of "by the user (TUI)", because an agent can type there too. Its metadata says whether a person's key or click was proven.

## Rationale and constraints

- `human` and `untrusted` are measurements, `unknown` is the lack of one. A reader must not take `unknown` for "not a person": on a tmux without input provenance every action is `unknown`.
- `untrusted` is written only when every byte that could belong to the key lies in untrusted records and the count between the two fences agrees. Typing through another tmux is `untrusted` too, so it is no proof of a script.
- A pause action goes out at the key press and nothing waits for its measurement: a pause that waited up to 500 ms for tmux could let the next step start. The notice is written with `unknown` and gets its origin afterwards.
- Only the notice of that very action changes, found by the message and part ID the engine gave it, and only its `origin`. The text stays, and the model never reads a notice.
- The engine writes the field, and only on the notice. The TUI sends what it measured over the worker's message port; an `origin` in the body is ignored. The stored pause keeps its source, by which other code matches it, and an unproven pause still outranks a program's (`byPerson`).

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| "say whether a person paused or unpaused in the TUI" | 2026-12-26 | Origin of TUI pause actions | `recordOrigin` and `notice` in `packages/opencode/src/session/prompt.ts`; `pauseOrigin` in `packages/opencode/src/cli/tui/worker.ts` and `createWorkerFetch` in `packages/opencode/src/cli/cmd/tui.ts`; `describe` in `packages/opencode/src/session/pause.ts`; `pauseAction` and `mayPause` in `packages/tui/src/component/prompt/index.tsx`; `click` in `packages/tui/src/prompt/human-submission.ts` |

## Current maintenance notes

- The opening fence is asked for as soon as the input starts with "/", because `/pause` comes before any pause. An Enter that overtakes the fence stays `unknown`, and so does a command run from the palette or by its own key binding.
- Only the slash command and the button pass their key or click. `useCommandSlashes` marks the first with `SLASH_COMMAND` as the command's payload; the Enter in the palette picks a command from a list and proves nothing about the pause.
- The late change is a part write, so it advances the session's event sequence. An `/unpause` with `expectedPauseAt` or `expectedPauseSource` that is being prepared at that moment gets `409 PauseChangedError`, as with any other write.
- An action still being measured when the TUI exits keeps `unknown`.

## Timeline

- 2026-12-26 [`ses_d644e47fbffeoYPEUjH01JQU0q`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d644e47fbffeoYPEUjH01JQU0q) - written.
