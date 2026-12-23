# The wait for a Meridian answer split into Meridian's stages and the model's

## Identity

- Workday: 2026-12-19 (work ran into 2026-12-20 and 2026-12-21 UTC)
- Session: [`ses_d6f263205ffesodGf9EpIPBqXf`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d6f263205ffesodGf9EpIPBqXf), worker for fork coordinator [`ses_ef8235798ffejGr4sa22eXmVNv`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_ef8235798ffejGr4sa22eXmVNv)
- Agent/platform: Sisyphus on `anthropic/claude-opus-5-5` / darwin (mini)
- Repository: `webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `meridian-timing` (light worktree on mini, retired after landing; salvage `refs/vibeterm/retired/meridian-timing`)
- Upstream base: `006d837c50` (upstream `v1`, `v1.19.5`)
- Source result commit(s): `f61f85b6e4`, `e7697f15d5`, `96860eaf7e`
- Forklog commit: this file's introducing commit

## User requests

Damian, relayed verbatim by the Meridian coordinator [`ses_fe8a27c6effe6KEx3TRNvOLgUo`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_fe8a27c6effe6KEx3TRNvOLgUo):

> i noticed such a long time tofirst byte. it was on m4max, which is getting routed through mini, and i'm traveling tight now, so maybe this is that. but maybe not, and it's model being slow. or meridian being slow, because of some locks, etc. ... i'd like to have something similar tracked in meridian telememetry, e.g. time to first byte etc. - a true one, it was actually time to get response from the model, vs time to acquire a lock or something for meridian's internals.

He saw `step 1 › request anthropic/claude-opus-5-5 › waiting for first byte 4m 45s`.

## Goals

- Every request to Meridian carries an `x-request-id` that joins opencode's busy log to Meridian's telemetry.
- Meridian's `Server-Timing` stages appear as finished spans under the attempt's `llm.wait`, beside the model's own time.
- The TUI row says `waiting for meridian` until Meridian has reported its stages, then `waiting for model`.

## Constraints and non-goals

- The id never reaches model input; the refusal marker (`x-meridian-route-refusal`) is sent exactly as before.
- The SSE bytes the AI SDK parses are unchanged.
- Meridian's side (stage timing, `Server-Timing`, the body comment) is the Meridian worker's [`ses_d6f275db8ffer82CYjzVNNdFtE`](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d6f275db8ffer82CYjzVNNdFtE), Nowaker/meridian `cd507fc4`.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `webapps/opencode` | `dev-nowaker` | `14da61dbad` | `96860eaf7e` | rebase of `meridian-timing` and fast-forward, pushed to `origin` and `nowaker-github` |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Show and record what keeps a session busy, stage by stage](../features/2026-12-17-busy-stages.md) | extended: `requestID` on spans, Meridian stage spans, `llm.model`, `llm.upstream.derived`, new TUI labels | tests below; live jsonl below |

## Other delivered work

- Contract agreed with the Meridian coordinator: summable `meridian.<stage>` entries, never-summed `meridian-info.<name>`, a `: meridian-server-timing <entries>` SSE comment before `message_start` for a Claude stream whose headers were flushed `before-upstream`, and Meridian echoing a caller's `x-request-id` of 1-128 `[A-Za-z0-9._:-]`.
- `meridianRequestIDs` on the v1 assistant message (schema and regenerated `packages/sdk/js` types; `packages/client` generation produced no changes).
- `cli.mdx` "Busy state": "Time spent in Meridian".

## Verification

- Fake Meridian over a real local `Bun.serve` in `test/session/processor-meridian.test.ts`: headers at once, headers held, headers early with the first token delayed, and a Claude stream flushed `before-upstream` with its comment. Asserts the jsonl spans, names and durations, the live stage, the id on every request and byte-identical model input. 4 pass.
- `test/provider/meridian-timing.test.ts` (parser, transport id rules, observer, comment scan with bytes unchanged across 7-byte chunks): 6 pass. `packages/tui` `test/prompt/stage.test.ts`: 6 pass.
- Heavy-run on mini: `test/busy`, the Meridian provider suites, `processor-meridian`, `llm`, `message-v2`, `pause`, `meridian-purpose`, `title-generation`, `auto-switch-v1-matrix`, `compaction-stop-http`, `retry`: 390 pass, 1 fail. The fail was `auto-switch-v1-matrix` "parks for profile pin", which pinned the old rule that a pinned request has no id; `96860eaf7e` expects one, 18/18 pass. Processor suites 30/30, TUI `test/prompt` 161/161. Typecheck `tui`, `schema` pass.
- The worktree's `opencode` typecheck failed on `src/plugin/index.ts` because `node_modules` symlinked the main checkout's, so `opencode-gitlab-auth` and `opencode-poe-auth` resolved `@opencode-ai/plugin` there. With those store entries copied locally it passes. After landing, on `dev-nowaker`: 109 pass over the five touched suites and `bun run typecheck` in `packages/opencode` passes.
- The Meridian worker's real Claude and ChatGPT samples (from `cd507fc4`) parse with nothing ignored; header plus comment sum 2001.9 ms against `meridian-info.total` 2002.3 ms.
- Live on mini, `~/.local/state/opencode/busy/7204-2.jsonl`, Claude stream `91266c9d-4386-4e8e-bb36-6b7246b4ced2` on `anthropic/claude-opus-5-5`: `llm.wait` 8553 ms, detail `meridian answered · meridian-info.flush=before-upstream · meridian-info.flush=message-start`; `meridian.lock.session-xproc` 37, `meridian.account` 5, `meridian.proxy` 8 + 50, `meridian.lock.transcript` 18, `meridian.lock.process-gate` 16, `meridian.sdk.spawn` 389, `meridian.upstream.headers` 7911, `llm.model` 4, `llm.upstream.derived` 13 ms. The `meridian.*` sum, 8434 ms, matches Meridian's total of 8435 ms.

## Build and install

- Build command: not run by this session. Builds made by other sessions after the landing contain it: `1.19.6-vt-1027-f5019b302d` on mini, `1.19.6-vt-1025-f5019b302d` on hania-arch and m4max; each binary contains the `meridian-server-timing` reader.
- Running services: none restarted.

## Commit provenance

- `f61f85b6e4` - request id on every Meridian request, `Server-Timing` spans, `llm.model`, `llm.upstream.derived`, TUI labels, schema field, docs.
- `e7697f15d5` - the `: meridian-server-timing` body comment; `before-upstream` keeps the row on Meridian.
- `96860eaf7e` - the auto-switch matrix expects an id on a pinned request.
- Required trailer: `AI-Session-ID: ses_d6f263205ffesodGf9EpIPBqXf`

```sh
git log --format='%H %(trailers:key=AI-Session-ID,valueonly)' -- \
  .vibeterm/forklog/sessions/2026-12-19-meridian-timing.md
```

## Historical evidence carried forward

- None.

## Unknowns and blocked verification

- For a Claude stream Meridian's `meridian.upstream.headers` is CLI init to `message_start`, which is mostly Anthropic's own wait (7911 ms in the live sample), yet it is a summable `meridian.*` stage, so the live row says `waiting for meridian` through it and `llm.model` is only the few ms after `message_start`. The jsonl names the stage, so the split is readable after the fact; the live label follows the agreed contract.
- `meridian-info.upstream.ttft`, sent just before the first content delta, can arrive after `llm.wait` has closed and is then missing from the jsonl (it was present in the live sample); it stays in Meridian's telemetry under the same id.

## Follow-up 2026-12-22

- Meridian `feeba507` sends an `upstream-start` comment at CLI init, so the live row says `waiting for model` during Anthropic's wait. This settles the first item under Unknowns for Claude streams; opencode needed no change. ChatGPT headers still go out at first output, so that row stays `waiting for meridian`.
- Live check on mini, turns since 06:43Z that carried an `upstream-start` flush: 1,593. Stage sums match `meridian-info.total` in 1,592; the other is 14 ms short (entries under 1 ms are not logged). In 1,442 the headers reached opencode within 5 ms of that comment: Vibeterm's Meridian proxy (`_lib/meridian-proxy/dispatch.ts` in opencode-tools) returns a stream body from `Bun.serve`, which holds headers until the first chunk. The proxy fix belongs to `ses_d634c916cffelCGNLEEpEU1WH9`.
- `d40ccedef6` - each batch used to end at its arrival, so those two overlapped in the log. Batches are now laid out when the wait ends, each ending at its arrival or where the next one began, whichever is earlier.
- `47db412ca7` - the gate failed twice in `test/busy/blocked.test.ts` on a starved mini: a statement meant to take 3 s ran past the 30 s limit (76 s), and a "short" one filled most of its block. With a 10x statement the old test fails the same way and the new one passes.
- Verification on the rebased commits: Meridian files 56 pass, `test/busy` 12 pass, `processor-effect` 20 pass; `packages/opencode` typecheck: pass, on `3cbc45c7cf`; landing then rebased both commits over eight commits that touch only TUI and `opencode run` display code, without another run.
- Known limit: on a retried attempt the second attempt's Meridian stages fall inside `llm.model`, because Meridian sends nothing when the retry starts.
- Not built or installed by this session.
