# A chat.message hook refuses one prompt as PromptAdmissionError

## Identity

- Workday: 2026-12-11
- Session: `ses_d993c49b7ffeFf3svUruAdx0Xz`, spawned by [`ses_dcc2432ceffet1z6qURrnekH5M`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_dcc2432ceffet1z6qURrnekH5M) (m1pro)
- Agent/platform: `Sisyphus` (anthropic/claude-opus-5-5) / `linux` (hania-arch)
- Repository: `~/projects/webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `chat-message-prompt-refusal`
- Upstream base: `006d837c50` (upstream `v1`, `v1.19.5`)
- Source result commit(s): `5adb691d96`
- Forklog commit: this file's introducing commit

## User requests

> GOAL: a plugin's `chat.message` hook can refuse ONE prompt, visibly, before it is stored. [...] Commit on a feature branch cut from dev-nowaker [...] Do NOT merge into dev-nowaker, do NOT build/install the binary on any host, and do NOT open an upstream PR: the coordinator decides landing.

> please also make sure that when the chat.message hook throws `{ promptRefusal: true, message }`, the fork's owner-control deliver endpoint [...] answers with admissionRejected true, and `reason` exactly equal to the error's message [...] with no prefix and no stack.

## Goals

- Typed per-prompt refusal on every prompt route, with the hook's message and nothing stored.
- TUI draft kept and the message shown.
- Owner-control `/deliver` reports a permanent refusal with the plain message.

## Constraints and non-goals

- Not merged into `dev-nowaker`, not built or installed, no upstream PR.
- The owner-control listener is opencode-tools code; it was exercised, not changed.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `~/projects/webapps/opencode` | `chat-message-prompt-refusal` (GitHub and `gitlab.com:vibeterm/opencode`) | `015c3a223e` | `5adb691d96` | commit |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [A chat.message hook can refuse one prompt](../features/2026-12-11-chat-message-prompt-refusal.md) | added: `5adb691d96` | `prompt-admission.test.ts`, `prompt-refusal.test.tsx` |

## Verification

- Baseline on `015c3a223e`: `prompt_async` already answered `400 PromptAdmissionError` with the hook's message; `/message` answered `500 {"name":"UnknownError","data":{"message":"Unexpected server error. Check server logs for details."}}`; the TUI restored the draft with "Not sent (Unexpected server error. Check server logs for details.) - restored to the prompt".
- After: `/message` answers `400 {"name":"PromptAdmissionError","data":{"message":"prompt not sent: ENOSPC writing continuation claim","possiblyAccepted":false}}`; the TUI shows "Not sent (prompt not sent: ENOSPC writing continuation claim) - restored to the prompt" with text and pasted parts restored.
- `bun run test test/server/prompt-admission.test.ts -t "promptRefusal|plain Error|async prompt rejects a throwing"` - 4 pass (timeouts raised locally; host bootstrap ~90s per fixture server).
- Regression: server suites httpapi-public-openapi 21/0, httpapi-sdk 18/0, sdk-error-shape 2/0, httpapi-promptasync-context 2/0, session-abort 1/0, prompt-admission 10/0 (400s timeouts). httpapi-session 52/1 and approved-action 9/1 fail identically on unchanged `dev-nowaker`. pause.test.ts 61/10 in the worktree also fails 60/11 there with the source change stashed (partial worktree install), 71/0 in the main checkout. TUI: prompt-refusal, prompt-archive, prompt-execution-home, prompt/admission 34/0.
- `bun typecheck` in `packages/opencode` and `packages/tui` - clean.
- Owner control (real opencode-tools `makeV1Ops`, `routeControlRequest`, `deliverViaControl`, `createRefusalTracker`): wake-now `/deliver` -> `422 {"ok":false,"error":"prompt not sent: ENOSPC writing continuation claim","admissionRejected":true}`; noReply `/deliver` -> `422` without `admissionRejected` because opencode-tools `readResult` only maps `prompt_async`.

## Build and install

- Build command: not run
- Installed artifact: not installed
- Running services: not applicable

## Commit provenance

- `5adb691d96` - feature commit
- Required trailer: `AI-Session-ID: ses_d993c49b7ffeFf3svUruAdx0Xz`

## Unknowns and blocked verification

- noReply owner-control deliveries need opencode-tools `control-result.ts` `readResult` to accept `PromptAdmissionError` for `"prompt"` too.
