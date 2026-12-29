# A chat.message hook can refuse one prompt

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `chat-message-prompt-refusal`, `fix/tui-transcript-visibility`, `fix/refused-prompt-in-chat`
- First local commit: `5adb691d96`
- Current local commit(s): `433a43f06e` (`cb12fd20b7` rebased), `719efa3b94` (replaces `44b67d0bba`), `4a841a91c8`, `b2b67af99e`, `700e4dafcf`, `bd806f40e9`
- Upstream base when introduced: `006d837c50` (upstream `v1`, `v1.19.5`), on `dev-nowaker` `015c3a223e`
- Last checked against upstream: `006d837c50`

## Original request

Requested by worker [`ses_dcc2432ceffet1z6qURrnekH5M`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_dcc2432ceffet1z6qURrnekH5M) (m1pro, Vibeterm continuation journal round 10) for coordinator [`ses_db3847fb5ffejnoEK26vSvBe4c`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_db3847fb5ffejnoEK26vSvBe4c):

> GOAL: a plugin's `chat.message` hook can refuse ONE prompt, visibly, before it is stored. The Vibeterm spawn plugin will throw, from `chat.message`, an Error whose own property `promptRefusal === true` and whose `message` is the user-facing text, e.g. "prompt not sent: ENOSPC writing continuation claim". [...] Coordinator requirements: refuse only that prompt (no session-wide state, no retry loop), TUI and Portal show "prompt not sent: <errno> writing continuation claim", and the draft stays in the composer; through Vibeterm's delivery inbox it must be a permanent visible refusal.

Damian, 2026-12-14, verbatim: "tui improvement (maybe affects portal also): cannot just be a stupid error message telling me to check the logs. need an actual error in the chat log so the user can see what the issue is. an error message in opencode log would only be acceptable for real exceptions. not deliberate blocks like from omo." His case: a session set to Hephaestus + Claude Opus 5.5; OMO refused both sends and OpenCode showed "Unexpected server error."

## Goals

- A `chat.message` hook error with its own `promptRefusal: true` becomes `SessionPrompt.AdmissionRejected` carrying the error's message, before anything is stored.
- `prompt_async`, `/message`, `/command` and `/init` answer `400 {"name":"PromptAdmissionError","data":{"message":<message>,"possiblyAccepted":false}}`.
- No `session.error` is published for the refusal, so Vibeterm's engine-refusal tracker does not replace the reason with a prefixed stack.
- The TUI composer gets the draft back and shows the message.
- The transcript keeps a **Not sent** box where the prompt or slash command would have been, in the look of a [failed turn](./2026-12-25-turn-error-card.md), under the Errors choice, for the last 20 refusals of the process (`719efa3b94`). A deliberate refusal shows its whole message; an unexpected error gets the failed turn's words and **details**.
- The box and the automatic return of the draft need proof that nothing was stored: a refusal the server gives beforehand (`refused` of `serverAnswer`), or for a prompt an answer of OpenCode's own followed by a lookup that misses. The server's answers are known by name and status together, so what a proxy sends never counts. Anything else is unconfirmed (`4a841a91c8`, `b2b67af99e`).
- A message found without the text part it was sent with reads ALREADY STORED: no resend, and **Restore text** gives the draft back.
- A reason is kept up to 4,000 characters, and the cut is marked.
- Oh My OpenAgent's `HephaestusRequiresGptError`, and a prompt its `UserPromptSubmit` hooks block, carry their own `promptRefusal: true` (OMO `2040a5d63e`, branch `fix/prompt-refusal-reason`).

## Non-goals

- Other hook errors keep today's behavior: `prompt_async` 400 with the error message and a `session.error` carrying `Cause.pretty`; synchronous routes 500 `UnknownError`.
- No session-wide state and no retry.
- Telling the person on another screen that a refused text waits in its session, or keeping it when the tab closes.
- A refusal undoes nothing that ran before it: the shell parts of a slash command's template, and hooks of plugins loaded earlier.

## Rationale and constraints

- `Plugin.trigger` awaits hooks through `OwnerQuiescence.promise` (`Effect.promise`), so a hook rejection is a defect. `prompt()`'s onExit already turned an unstored defect into `AdmissionRejected` for `prompt_async`, but the handler still published `session.error` with a stack, and the synchronous routes answered 500.
- The contract is the error's own property, not a class: opencode-tools' `ContinuationClaimError` sets it.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `5adb691d96` (`cb12fd20b7` on `fix/tui-transcript-visibility`) | 2026-12-11 | `promptRefusal` defect from `chat.message` becomes `AdmissionRejected`; synchronous prompt routes map it to `PromptAdmissionError`; SDK regenerated; plugin docs | `SessionPrompt.createUserMessage` (`isPromptRefusal`), `SessionError.mapPromptRequest`, `session.prompt`/`session.command`/`session.init` error lists, `packages/sdk/js/src/v2/gen/types.gen.ts` |
| `719efa3b94` | 2026-12-28 | The **Not sent** box, for prompts and slash commands; docs "Prompts that were not sent" | `serverAnswer`, `refuse()` and `refusals()` in `packages/tui/src/prompt/admission.tsx`; `keepRefusal` in `component/prompt/index.tsx`; `RefusedPrompt`, `ErrorBox` and the `refused` memo in `routes/session/index.tsx`; `test/routes/session/refused-prompt.test.tsx` |
| `4a841a91c8` | 2026-12-28 | What counts as proof that nothing was stored; an unreadable or too large image is refused with its reason; a kept answer holds named fields only | `serverAnswer` and `reconcile` in `packages/tui/src/prompt/admission.tsx`; `actionUnknown` in `component/prompt/index.tsx`; `mapPromptRequest` |
| `b2b67af99e` | 2026-12-28 | Answers recognized by name and status; no resend of a stored message; the cut is marked | `ANSWERS`, `REFUSALS` and `stored` in `packages/tui/src/prompt/admission.tsx`; `restoreUnconfirmed` in `component/prompt/index.tsx` |
| `700e4dafcf` | 2026-12-28 | A failed slash or shell command waits for the prompt of its session; text typed on another screen survives a draft that comes back | `FailedRun`, `failRun` and `takeFailedRuns` in `packages/tui/src/prompt/admission.tsx`; `sendRun`, `runFailed` and the two effects after the mount in `component/prompt/index.tsx`; `test/component/prompt-command-return.test.tsx` |
| `bd806f40e9` | 2026-12-28 | Text that joins other text in the prompt is always a message: commands and shell lines go below, as typed; several keep their order | `mergeFailedPrompt` with `place` and `runs` in `packages/tui/src/prompt/merge.ts`; `giveBack`, `giveBackAll`, `isServerCommand` in `component/prompt/index.tsx` |
| `44b67d0bba` (not merged, replaced) | 2026-12-14 | NOT SENT transcript row for a definitely refused prompt; docs "When a prompt fails to send"; time behind `entry_details.refusal_time` (`371b6449b6`) | `createPromptAdmission` `refusals()` / `release()` in `packages/tui/src/prompt/admission.tsx`; `RefusedPrompt` and `refused` memo in `routes/session/index.tsx`; `test/component/prompt-preview.test.tsx` "a prompt a plugin refused" |

Oh My OpenAgent: `7420ba8b01` on `hephaestus-prompt-refusal` (cut from OMO `dev-nowaker` `d2fe93e157`) adds `promptRefusal = true` to `HephaestusRequiresGptError` (`packages/omo-opencode/src/hooks/no-hephaestus-non-gpt/hook.ts`).

## Verification

- `bun run test test/server/prompt-admission.test.ts -t "promptRefusal|plain Error|async prompt rejects a throwing"` - 4 pass, 0 fail (timeouts raised locally to 400s for this host's ~90s fixture bootstrap; committed file keeps 60s).
- `bun run test test/component/prompt-refusal.test.tsx` (tui) - 1 pass.
- `bun typecheck` in `packages/opencode` and `packages/tui` - clean.
- Real owner-control run (opencode-tools `makeV1Ops` + `routeControlRequest` + `deliverViaControl`, engine-refusal tracker fed from `/event`): wake-now delivery `/deliver` -> `422 {"ok":false,"error":"prompt not sent: ENOSPC writing continuation claim","admissionRejected":true}`; on `015c3a223e` the same delivery gave `the session's OpenCode refused the prompt: Error: prompt not sent: ... at chat.message (...)`.
- 2026-12-14 on `fix/tui-transcript-visibility`: `prompt-admission.test.ts -t "promptRefusal|plain Error|async prompt rejects a throwing"` 4 pass (400s timeouts); `prompt-refusal.test.tsx` 1 pass; `prompt-preview.test.tsx` 16 pass, the new refusal-row test red before `44b67d0bba` (frame had only the toast); OMO `no-hephaestus-non-gpt/index.test.ts` 5 pass, red before `7420ba8b01` (`promptRefusal` absent); `bun typecheck` in `packages/tui` clean.
- 2026-12-14 real TUI from source (scratch XDG, throwaway tmux socket, a plugin throwing the Hephaestus error with `promptRefusal`): the transcript shows `NOT SENT 10:01 PM · draft returned to the prompt` followed by `Hephaestus requires a GPT-family model (got claude-opus-5-5). Use Sisyphus for non-GPT models.`; a plain `TypeError` from the same hook shows `Unexpected server error. Check server logs for details.`

## Timeline

- 2026-12-11 [`ses_d993c49b7ffeFf3svUruAdx0Xz`](../sessions/2026-12-11-chat-message-prompt-refusal.md) - initial build on `chat-message-prompt-refusal`. Evidence: `5adb691d96`.
- 2026-12-14 [`ses_d885410d8ffel83H6dWMFM5Kqc`](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d885410d8ffel83H6dWMFM5Kqc) - cherry-picked onto `fix/tui-transcript-visibility`, the transcript's NOT SENT row, OMO's Hephaestus refusal marked as a prompt refusal. Evidence: `cb12fd20b7`, `44b67d0bba`, OMO `7420ba8b01`.
- 2026-12-28 [`ses_d447e4b30ffeFTfT1bGTN6ZwN7`](../sessions/2026-12-28-refused-prompt-in-chat.md) - rebased, and one look with a failed turn. Evidence: `433a43f06e`, `719efa3b94`, `4a841a91c8` and `b2b67af99e` after the review, `700e4dafcf` and `bd806f40e9` for commands after a session switch, OMO `2040a5d63e`.

## Current maintenance notes

- After changing the endpoint error lists, run `./packages/sdk/js/script/build.ts`; `packages/client` `bun run generate` had no diff.
- `test/server/prompt-admission.test.ts` fixtures pay a fresh in-process npm install of `@opencode-ai/plugin` per server (`src/config/config.ts` `npmSvc.install`); on a loaded host this exceeds the 60s per-test timeouts.
