# 2026-12-18 per-plugin SDK clients made Vibeterm refuse every question answer

## Identity

- Workday: 2026-12-18
- Session: `ses_d753eecc6ffeciIlh4MuXxhkbG` on the-destroyer-sawyer (Mark's Mac), spawned by `ses_d7545c4a6ffejxXGycsdST28vk`
- Agent/platform: opencode Sisyphus, `anthropic/claude-opus-5-5` / darwin
- Repository: `~/projects/opencode` (origin GitHub `Nowaker/opencode`; also pushed to GitLab `Nowaker/opencode`)
- Integration branch: `dev-nowaker`
- Development branch(es): `shared-plugin-client` (worktree off `dev-nowaker` at `97af98800e`)
- Upstream base: `006d837c50` (upstream `v1`, `v1.19.5`)
- Source result commit(s): `bed8cd9b85`
- Forklog commit: this file's introducing commit

## User requests

Relayed by `ses_d7545c4a6ffejxXGycsdST28vk` for Mark:

> Goal: find out why answers to Vibeterm `question` tool questions no longer reach the session that asked, and fix the cause. Mark says this has been happening a lot lately.

## Goals

- Reproduce the lost answer and name where it stops and which commit caused it.
- Fix the cause and verify that answers reach a tab again as a user message.

## Constraints and non-goals

- Do not redeliver Mark's stuck question `qst_28abbdca20011ey7e5MnuqXg1s` (already answered in chat).
- Keep the rest of `b3eddebf90` (the `prompt.system`, `prompt.messages`, `llm.language`, `llm.prepare` spans).

## Findings

- Every refused answer has a `question_authority_receipt` row with `state=failed` and `tab @N refused: configured OMO has no compatible loaded continuation consumer for this client`; the answer stays a draft (`intent_ms` set, `submitted_ms` null). On this Mac, six answers to session tabs failed this way from 05:20 to 12:00; collector answers, which no tab admits, still went through.
- The refusal is opencode-tools `opencode-vibeterm-spawn-plugin/src/authority-admission.ts:52`: OMO is configured, but `globalThis.__vibetermContinuationConsumersV1` (a WeakMap keyed by client, filled by OMO's `registerContinuationConsumer(input.client)` in `packages/omo-opencode/src/testing/create-plugin-module.ts:415`) has no entry for the spawn plugin's `input.client`.
- `b3eddebf90` replaced the instance's one `client` with `clientFor(caller)`, a new `createOpencodeClient` per plugin, so the two plugins' clients are different objects. It is fork commit 846; the first build here that carries it is vt-863, installed 2026-12-18 02:33 PST.
- Reproduced on vt-869 from a scratch session: a Questions-pane press (draft, `writePaneReplyEnvelope`, `question-reply.ts`) on `qst_28ac9379a001ZSKKLbknd2rSWe` failed with the same refusal from tab @420.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `opencode` | `dev-nowaker` | `97af98800e` | `bed8cd9b85` | fast-forward push of `shared-plugin-client` to GitHub and GitLab |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Show and record what keeps a session busy, stage by stage](../features/2026-12-17-busy-stages.md) | changed: plugin caller tag withdrawn, one SDK client per instance | `test/plugin/shared-client.test.ts` |

## Verification

- `bun test test/plugin/shared-client.test.ts` - 1 pass; on the previous `src` it fails at the `toBe` identity assertion.
- `bun test` of `test/plugin/shared-client`, `server-url`, `trigger`, `loader-shared`, `shared`, `live-events`, `workspace-adapter` - 59 pass, 0 fail.
- `bun typecheck` in `packages/opencode` - exit 0.
- Live, on vt-870: a fresh session (`ses_d752c4ea8ffeBzK08NRgkNof0Y`, tab @488) asked a question; the Questions pane's own code (`QuestionPane` key handling, hold and submit) answered "Gamma"; receipt `delivered`, user message `msg_28ad450fa001p1bhIGJde4vIDH`, the session replied `RECEIVED: Gamma`.
- Live, on vt-870: Portal's reply body (`POST /vibeterm/question/reply`, what Portal's proxy forwards) answered "Epsilon" for `ses_d752b3067ffeq0A3qzvQsPy5tF`; receipt `delivered`, user message `msg_28ad75f82001azj9pyQ9vrGwMM`, reply `RECEIVED: Epsilon`.
- The repro tab @420, restarted onto vt-870, accepted the answer it had refused (receipt `delivered` 12:31:03, user message `msg_28ad9dff4001vYe8Ma2Px7LbyT`).

## Build and install

- Build command: `OPENCODE_SRC=<shared-plugin-client worktree> bun heavy-run.ts --priority high -- bash .vibeterm/build.sh` (worktree at `bed8cd9b85`, same tree as `dev-nowaker`).
- v2 migration guard gate: PASSED.
- Installed on the-destroyer-sawyer: `1.19.5-vt-870-006d837c50` at `~/projects/opencode-build/bin/opencode`; previous binary archived as `opencode.prev-1797625409` (vt-869).
- `.vibeterm/smoke.sh` on the installed binary: `SMOKE OK`.
- Running tabs: the four idle tabs still on vt-868/vt-869 (@12, @18, @351, @420) were restarted onto vt-870 (verdicts `respawned: true`). Not installed on m4max, desktop or the mini by this session.

## Commit provenance

- `bed8cd9b85` - fix(plugin): give every plugin of an instance the same SDK client
- Required trailer: `AI-Session-ID: ses_d753eecc6ffeciIlh4MuXxhkbG`

## Unknowns and blocked verification

- A click in Portal's web UI was not verified: this Mac has no dedicated AI browser profile, and a disposable headless Chromium signed in with a QA admission reached the session page but did not find the question. Portal's backend path was verified as above.
- Per-plugin HTTP attribution, the purpose of the withdrawn caller tag, has no replacement yet.
