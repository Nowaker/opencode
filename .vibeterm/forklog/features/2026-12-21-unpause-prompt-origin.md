# The notice of an unpause by a prompt says whether a person or a machine sent it

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `api-prompt-origin`, then `tui-human-origin` on `e351c93275`
- First local commit: "fix(opencode): record proven origin on API prompt unpause notices"
- Current local commit(s): the seven commits from that one to "fix(tui): wait on exit until a prompt being sent is stored", and "fix(opencode): a part sent over the API cannot claim who lifted a pause"
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: not checked. Pausing exists only in the fork.

## Original request

> What's still missing is only the origin of `source.kind=api, client=prompt` ('Unpaused by the API (prompt)'). Was it a person's prompt from Portal or TUI, or an agent's vtps or a scheduled wake? Add that distinction (human-submitted prompt vs machine delivery, from the existing delivery/content-class marking) to the API source. Keep the existing fields; no other change is needed.

## Release note

- "Unpaused by the API (prompt)" records in its metadata whether a person or a machine sent the prompt, when that is proven.
- Leaving the TUI right after Enter no longer risks losing the prompt.

## Non-goals

- No guess: without proof the field is absent. The prompt's text and its role are never evidence.
- Prompts sent from Portal stay unknown.

## Rationale and constraints

- **Machine:** the Vibeterm inbox sends a one-time value in the header `x-vibeterm-inbox-prompt-attempt`. The engine hands it to the `chat.message` hook of the plugin in its own process, which answers "machine" only for the attempt it made itself. Matching by message ID alone was rejected: any client can name an ID. The header is redacted in traces.
- **Human:** the TUI proves that tmux wrote the submitting key from an attached terminal, and tells the engine beside the request, over the worker's message port. No header, field or plugin can claim it, and the prompt and part-update routes drop an origin that an incoming part's metadata claims. An edit of a real notice keeps the origin it has. With `--port` there is no such channel, so the origin stays unknown.
- The proof needs a tmux that keeps input provenance (Nowaker/tmux, `docs/input-provenance.md`). On any other tmux nothing is written to the terminal and the origin stays unknown.
- tmux writes one fence when a session shows as paused and one after the key. Both sides must have counted the same bytes in between, or an injected or lost byte would shift the count onto someone else's key.
- Only the submitting key counts: text an agent wrote and a person submitted is "human".

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| "record proven origin", "bind pause origin", "redact the inbox prompt attempt header" | 2026-12-21 | Machine origin | `InboxPromptAttempt`, `runAdmitted` and `releaseAdmitted` in `packages/opencode/src/session/prompt.ts`; `NoticeSource` in `packages/schema/src/session-pause-event.ts` |
| "accept a TUI-proven human submission" | 2026-12-22 | The channel beside the request | `HumanSubmission` in `prompt.ts`; `rpc.fetch` in `packages/opencode/src/cli/tui/worker.ts` |
| "prove that a person's key submitted a prompt" | 2026-12-22 | The proof, and fences taken out of pastes | `packages/tui/src/prompt/human-submission.ts`; `onPaste` in `packages/tui/src/component/prompt/index.tsx` |
| "a part sent over the API cannot claim who lifted a pause" | 2026-12-25 | Forged origins dropped | `withoutClaimedOrigin` in `packages/opencode/src/session/pause.ts` |
| "wait on exit until a prompt being sent is stored" | 2026-12-23 | Exit waits up to two seconds | `stored` in `packages/tui/src/prompt/admission.tsx`; `promptsStored` in `packages/tui/src/app.tsx` |

## Current maintenance notes

- The wait on exit is a finalizer that runs after the plugins' (`app.tsx`). As a step before them it let the tree be disposed first: the session epilogue was gone when `run` read it, and a plugin saving the unsent text found an empty prompt.
- The strip sits in the HTTP handlers, not in `createUserMessage`: the engine writes its own notices through the same `prompt` call, so a strip there would remove the real origin.
- A prompt still waiting for its proof when the TUI exits is stored without an origin. The session may still be paused when it is reopened.
- A fence that tmux has already accepted when an editor or ctrl+z takes the terminal reaches that program as stray text. It holds no Enter, so nothing is run.
- OpenTUI's parser drops the first part of a fence when a read ends inside it and the TUI is then busy for over 20 ms; the rest is typed into the prompt. The fix belongs in OpenTUI: keep waiting while the pending bytes start with `ESC ]9997;`.
- Over ssh, tmux recognizes an outer tmux by its environment, its TERM or its answer to the version query. The first bytes after attaching can still count when only the last applies, and another program that types cannot be told from a person.
- `createUserMessage` returns the origin it proved, and only `releaseAdmitted` uses it, for the notice. If a prompt sent again after the session gave it another ID (`retryMoved`) lifts a pause, its notice has no origin.
- An enter that startup held back and sent later has no key, so its origin stays unknown.

## Timeline

- 2026-12-21 [`ses_d644e47fbffeoYPEUjH01JQU0q`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d644e47fbffeoYPEUjH01JQU0q) - written, reviewed 2026-12-22 and 2026-12-23, rebased 2026-12-25, 2026-12-29 and 2026-12-30.
