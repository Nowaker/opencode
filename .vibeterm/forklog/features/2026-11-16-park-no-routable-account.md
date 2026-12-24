# Park a step Meridian refuses for lack of a routable Claude account

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `park-no-routable`
- First local commit: `54423dac1b`
- Current local commit(s): `54423dac1b`, `02caa6450b`, `81ae649817`, `e1590604d9`, `e498e21af2`, `011a1a68f7`, `d564a7224a`, `c1d71c07b7`, `c2f908bddf`, `48ccd9ac81`
- Upstream base when introduced: `006d837c50` (upstream `v1`, `v1.19.5`)
- Last checked against upstream: `006d837c50`

## Original request

Relayed by coordinator [`ses_ef8235798ffejGr4sa22eXmVNv`](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_ef8235798ffejGr4sa22eXmVNv) after the 2026-11-16 20:12-20:22Z incident (28 desktop sessions ended with "Provider API error (HTTP 500) - Claude Max rate limit reached"):

> 1. An error with that code or prefix, in the recorded body or the message, must not end the turn. Park it: pause the session at that step using the fork's existing pause feature (SessionPause; /pause, vibeterm_pause_turn), with the error text as the pause reason, so the TUI shows PAUSED and the reason.
> 2. On unpause, retry the SAME model step: the same request, no resubmit of the user prompt. Drop any partial output from the failed stream. Every other error behaves exactly as today. Keep it resumable across a restart of the tab if the pause feature already persists.

## Goals

- Meridian's terminal refusal (code `no_routable_account`, or message prefix `No routable Claude account: `) never ends a turn and is never retried by `SessionRetry`.
- The refused assistant message and its partial output are deleted; the session is paused with `source: {kind: "api", client: "no_routable_account"}`, `reason` = the refusal message verbatim, and `error` = the structured refusal (`code`, `message`, `incident_id`, `request_id`, `reset_at`, `profiles`, `api_error`).
- Unpause rebuilds the identical request from the unchanged history. The pause survives a process restart because it lives in `session.metadata.pause`.
- The TUI paused footer shows the reason.

## Non-goals

- No change to any other error or retry behavior, including plain `rate_limit_error` without the refusal code/prefix.
- No automatic unpause; Vibeterm's collector (part D) decides when to unpause or move sessions.
- A compaction summary refused this way still fails as before; it is not a step to run again.

## Route-aware park (2026-11-19)

Relayed by the Meridian coordinator [`ses_fe8a27c6effe6KEx3TRNvOLgUo`](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_fe8a27c6effe6KEx3TRNvOLgUo) after [`ses_e13fbe595ffeLpn236oxJ7OIZe`](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_e13fbe595ffeLpn236oxJ7OIZe) held two prompts on `anthropic-meridian/n-dh-c2/claude-mythos-5-2` behind a park on `anthropic-cybersec/claude-opus-5-5`:

> if i pick mythos on specific account n-dn-c2, which i know HAS allotment, it must NOT pause the turn UNLESS the model actually rejects serving the request.

- The park records the refused step's route as `pause.error.model` (`SessionPauseEvent.Refusal.model`, optional).
- A prompt admitted into a refusal park that names another provider or model is not held and lifts the park (`expectedPauseAt`); a prompt on the refused route is still held; an inherited park (`root`) is left to its ancestor.
- A refused step whose session already has a newer prompt on another route parks nothing: the step is dropped and the loop answers that prompt, with turn-end holding skipped for that step.

## Native v1 cross-provider switching (Phase 1)

- Source `1398232d02` adds one owner-fenced automatic Claude-to-GPT attempt at an exact, attested refusal, with a durable claim and a narrow portable-history projection. The preferred route is not overwritten. Native TUI controls expose the preferred, serving, and next routes; return requires a clean idle boundary, new admission, and fresh exact allowance. GPT-origin switching and native v2 are not part of this phase.
- The first `0422` isolated OMO Junior inherit run parked before any availability or GPT request: `route-ineligible`, saved Claude Opus `high`, and no alternate disclosure. The capture did not record the actual outbound effort, newest visible input, pending permissions, or turn-start candidate snapshot. Later passes do not establish the historical root cause.
- Three separately controlled real-owner Junior scenarios reproduced that same safe external result: `source-wire` when saved effort was `high` but the Claude POST carried `low`; `source-admission` when a newer genuine same-route `noReply` message arrived while refusal was held (the same ignored notice did not block); `target-catalog-or-agent` when no candidate was eligible at turn start, even if the current owner status saw restored routes before the refusal. A preference CAS during refusal instead reached the probe and failed the dispatch fence; it is not a match.
- The [rollout coordinator](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_e043139c8ffefHb1ufDvWhIfc8) explicitly accepted the unexplained historical park for Phase 1. No safety gate was disabled or weakened.

### Diagnose another park

From the owner host, substitute the affected session ID. The owner writes at Info level by default and flushes asynchronously; read after the record is flushed. Only share the matching sanitized message, not surrounding provider logs.

```sh
session_id=ses_REPLACE_ME
rg --no-heading -F 'auto-switch stopped before alternate' "${XDG_DATA_HOME:-$HOME/.local/share}/opencode/log/opencode.log" | rg -F -- "$session_id"
```

The record carries `sessionID`, `step`, `gate`, and public `reason`, not request contents, credentials, or account IDs. `source-admission` also covers a pending request for permission or stale run/pause/input state; it is not proof a newer message arrived. `target-catalog-or-agent` includes an empty original candidate snapshot, missing model/variant, or unqualified agent. For an isolated reproduction, retain separately the actual outbound effort/model, initial candidate count, latest visible message ID, pending-permission boolean, and owner epoch/revision. Avoid capturing prompt text, credentials, and full wire bodies.

When the stop reaches `target-request-fence`, `fencePredicate` identifies the first refusal and is also kept in the engine's bounded in-memory blocked record. It distinguishes history/request projection from the dispatch guard, latest-input checks at each stage, agent authorization, owner/session availability, revision drift, disabled policy, route removal, and a refusal inside the durable claim (invalid input, expired readiness, or rejected state/revision). The public reason and durable claim are unchanged.

## Native v1 cross-provider switching (Phase 2)

- GPT-origin refusals can now continue on a policy-approved Claude route when trusted pre-inference refusal evidence and fresh exact allowance agree. The same step continues once without rerunning completed tools or changing the saved preference. When enabled, return waits for a fresh submission after clean idle and restores the exact preferred route. See the [Phase 2 session record](../sessions/2026-11-25-cross-provider-switch-phase-two.md) for stable seams, tests and deployment evidence.

- For ordinary unpinned Claude work, Meridian can attest that managed policy blocked the entire request pool before inference, even if it cannot attest pool-wide quota exhaustion. OpenCode accepts `managed_pool_blocked` only with Meridian's response marker on the exact refusal. An old Meridian's unmarked quota proof still works; a refusal without proof still parks. A refusal after a request with an uncertain outcome does not authorize replay on GPT. The isolated engine cases live in `packages/opencode/test/session/auto-switch-v1-matrix.test.ts`. Landed 2026-12-20 as `d564a7224a` (`ses_d6c8c0018ffelAwHmo3PaeMyrv`).

- A session on `anthropic-restricted` switches to GPT like any other Claude session (`81ae649817`). Vibeterm generates this provider, and Meridian serves it only from accounts without Cyber Verification access. Before, `routeProvider` did not know the provider, so auto-switch built no candidate for it and a session whose restricted accounts were spent never moved to GPT.
- `anthropic-cybersec` does not switch. GPT refuses security work, so a switch would trade a wait for a refusal. Nothing recorded the earlier omission as deliberate; `81ae649817` made it a decision, with a code comment and a test.

## Tier park (2026-12-23)

Asked for by Damian through the Meridian coordinator [`ses_fe8a27c6effe6KEx3TRNvOLgUo`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_fe8a27c6effe6KEx3TRNvOLgUo): "P0 {anthropic,openai}-unrestricted/ provider".

- `anthropic-unrestricted`, `openai-unrestricted`, `anthropic-prioritized` and `openai-prioritized` each ask for one tier of accounts through `/loaner-tiers/v1`. An empty tier (HTTP 503, `reason: tier_empty`, header `x-meridian-loaner-tier-refusal: tier_empty`, from the trusted address) parks the session with code and pause source `loaner_tier_unavailable`. `pause.error.model` also carries the `variant`.
- Any other error on these providers never parks as `no_routable_account`; it fails or retries like any provider error.
- The inbox's route guard compares provider and model only, because opencode-tools leaves the variant out of it.
- Known limits: an OpenCode older than `48ccd9ac81` cannot decode this park, so it does not treat the session as paused. A compaction summary refused this way fails, as with the other park.
- A summary of the wire contract is in opencode-tools `_lib/meridian/README.md`.

## Rationale and constraints

- Inside a 200 stream, `@ai-sdk/anthropic` parses the SSE error frame with a zod schema `{type, error:{type, message}}` that strips unknown keys, so only the message reaches opencode. Hence the prefix fallback, and the incident is read from the message's trailing `(incident inc_<ms>_<seq>)` token, which Meridian added to the contract for this reason. A pre-stream HTTP 429 keeps the full body.
- A malformed Meridian field is left out rather than copied, so the stored pause stays decodable.
- `reset_at: null` is stored as an omitted field, because the SDK generator drops `null` from `NullOr`.
- `SessionProcessor.Result` was not widened: the processor answers `stop` and exposes `Handle.refusal`, so compaction's pass-through of `Result` is unchanged.
- A subagent that parks waits for unpause (as for an inherited pause), because its parent's task tool is still running it.
- If the session was already paused when the refusal arrived, the existing pause is kept as is.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `48ccd9ac81` | 2026-12-23 | An empty Meridian tier parks the step with its provider, model and variant | `loanerTier`, `routeURLs` in `meridian-endpoints.ts`; `TierEmpty`, `wrapFetch` in `meridian-routing.ts`; `Handle.tierRefusedBeforeInference` in `processor.ts`; `park` in `prompt.ts`; `routeMatches` in `auto-switch-admission.ts`; `Refusal` in `session-pause-event.ts`; `test/session/tier-park-wire.test.ts` |
| `14da61dbad` | 2026-12-21 | A switch stopped at `target-request-fence` records which check refused it first (`ses_d6c8c0018ffelAwHmo3PaeMyrv`) | `fencePredicate` in `auto-switch.ts` and `prompt.ts`; `test/session/auto-switch-v1-matrix.test.ts` |
| `c1d71c07b7`, `c2f908bddf` | 2026-12-21 | How long a route may take to say it is available is part of the routing trust. The default stays 1.5 s; the auto-switch tests allow 60 s, because a late answer on a busy machine changed which provider they used | `TrustConfig.availabilityTimeoutMs` in `packages/opencode/src/provider/meridian-routing.ts` |
| `e498e21af2` | 2026-12-10 | The park's pause reason is a sentence saying opencode paused the session and why, with Meridian's message kept at the end; the automatic switch's parks share one sentence that carries the block cause | `parkReason`, `switchParkReason` in `pause.ts`; the `pause()` calls in `park` and `runLoop` in `prompt.ts`; `parkAndUnpause` in `pause.test.ts` |
| `e1590604d9` | 2026-12-09 | The park keeps the provider error's name and HTTP status instead of the whole error (response body, headers, message), and each profile's id, reason and resets_at; about 4.8 KB per park on m4max, read by nothing but re-parsed on every change of the row. Older pauses still decode | `errorSummary`, `profileSummary` in `SessionPause.refusal` (`pause.ts`); `Refusal.api_error` description in `session-pause-event.ts`; `pause-refusal.test.ts` |
| `81ae649817` | 2026-11-25 | `anthropic-restricted` counts as a Claude route for auto-switch; `anthropic-cybersec` stays out on purpose | `routeProvider`, in `provider/meridian-routing.ts` when written and in `provider/meridian-endpoints.ts` since `70670dfde3`; `test/provider/meridian-routing.test.ts` |
| `02caa6450b` | 2026-11-19 | A refusal park holds only its own route | `liftedByRoute`, `promptOnAnotherRoute`, `dropRefused`, `park({route})` in `prompt.ts`; `Refusal.model` in `session-pause-event.ts`; `SessionPauseRefusal.model` in the SDK; two route tests in `test/session/pause.test.ts` |
| `54423dac1b` | 2026-11-16 | Detect the refusal, skip retry, drop the step, pause with reason and refusal, show reason in the footer | `SessionPause.refusal`, `REFUSAL_CODE`, `REFUSAL_PREFIX`, `noticeText({parked})` in `packages/opencode/src/session/pause.ts`; `Handle.refusal` and the `Effect.retry({ while })` guard in `processor.ts`; `park` and the `"park"` outcome in `runLoop` in `prompt.ts`; `SessionPauseEvent.Refusal` and `Info.error` in `packages/schema/src/session-pause-event.ts`; `SessionPauseRefusal` in `packages/sdk/js/src/v2/gen/types.gen.ts`; paused footer in `packages/tui/src/component/prompt/index.tsx`; `test/session/pause-refusal.test.ts`, refusal cases in `test/session/pause.test.ts` |

## Verification

Session [`ses_e19b13eecffe6sjiKlzQOQXiNl`](../sessions/2026-11-16-park-no-routable-account.md):

- Red first: the two park tests failed on the unchanged source (the refusal was retried: 2 step requests instead of 1); the two unchanged-behavior tests passed there.
- `bun test test/session/pause.test.ts test/session/pause-refusal.test.ts` (packages/opencode) - 41 pass, 0 fail.
- Wider: pause, pause-refusal, prompt, processor-effect, processor-diagnostic, retry, live-events-retry, live-events-processor, compaction, message-v2, httpapi-session - 389 pass, 2 skip, 1 fail. The one failure (`unarchive records the tui actor ...`, 5s timeout) also fails on the base checkout under load.
- `bun typecheck` clean in opencode, tui, sdk/js, client; SDK and client generators re-run as a no-op.
- Real TUI on throwaway tmux socket `park-e2e` against a scripted Anthropic Messages endpoint: pre-stream 429 parked (PAUSED, reason with incident `inc_1794870000000_1`); `/unpause` sent the same request, which the endpoint refused in-stream after partial text, parked again with `inc_1794870000000_2`, partial text never shown or stored; restart of the TUI with `-s` still showed the park; `/unpause` answered "Recovered after unpause." All three turn requests carried identical `messages`. Evidence: `.vibeterm/tmp/park-e2e-evidence/` (pane captures, requests.jsonl, server.ts, run.sh).

## Timeline

- 2026-12-23 [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu) - tier park `48ccd9ac81`, ported from the retired worktree `fix/meridian-exact-tier-parking`. A real source server parks on the empty tier and answers after unpause, for both providers. The guard case fails without the fix.
- 2026-12-17 [Bind the switch to the managed Meridian data route](../sessions/2026-12-17-meridian-route-trust.md): `70670dfde3` accepts the exact canonical proxy route, supports a separate GPT instance, and preserves the same Claude routing preference with telemetry off. Isolated runtime verified; host pickup is separate.
- 2026-12-11 [Fence inherited pauses and their notices](../sessions/2026-12-11-pause-child-fence.md): a provider refusal parks only descendants with active runs, including active grandchildren behind idle parents. An explicit pause still fences the whole tree.
- 2026-12-10 [Pause reasons as sentences](../sessions/2026-12-10-pause-reason-sentences.md) - [`ses_da68dd812ffehONKsx2weCsnSp`](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_da68dd812ffehONKsx2weCsnSp): Damian could not tell what a bare reason meant in the paused footer; `e498e21af2` makes every engine-written reason say who paused and why. Needs opencode-tools `5e7d075`, whose readers find Meridian's prefix anywhere in the reason.
- 2026-12-09 [Slim refusal record](../sessions/2026-12-09-pause-orphans-slim-refusal.md) - [`ses_da68dd812ffehONKsx2weCsnSp`](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_da68dd812ffehONKsx2weCsnSp): `e1590604d9`; only `error.code` and `error.model` have readers (fork `liftedByRoute`, opencode-tools `delivery-inbox/v1-parked-start.ts`, `session-pause/record.ts`).
- 2026-11-25 [`ses_ef8235798ffejGr4sa22eXmVNv`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_ef8235798ffejGr4sa22eXmVNv) - `anthropic-restricted` joins auto-switch, `81ae649817`, asked for by the Meridian coordinator with the new provider. Evidence: the new `meridian-routing.test.ts` had 1 pass and 1 fail before the change and 2 pass after; the related auto-switch, processor-meridian, transcript and clone-routing suites 77 pass, 0 fail; typecheck clean; installed on desktop as vt-616. No live switch of a restricted session to GPT was found on record.
- 2026-11-22 [Phase 2 and follow-ups](../sessions/2026-11-25-cross-provider-switch-phase-two.md) - GPT-origin same-step continuation and exact idle return landed at `936fbe45d2`, with the reverse-family routing matrix and guarded installs on both hosts.
- 2026-11-20 [Phase 1 switch and guarded rollout](../sessions/2026-11-20-cross-provider-switch.md) - exact Claude-origin phase only; three independent safe-gate reproductions, historical Junior attribution unproven, coordinator-approved rollout.
- 2026-11-19 [Manual unpause uses the composer selection](../sessions/2026-11-19-unpause-composer.md) - explicitly retry the waiting prompt on another route, including when the old route's refusal arrives as a pending step drains.
- 2026-11-19 [`ses_e0d56ddd9ffessGDbwhaZsBHiv`](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_e0d56ddd9ffessGDbwhaZsBHiv) - route-aware park `02caa6450b`: red first (both route tests failed on `76888120c7`), then `pause.test.ts` + `pause-refusal.test.ts` 46/46, `prompt-admission.test.ts` + `prompt.test.ts` 111/111, typecheck clean, SDK regenerated. Installed `1.19.5-vt-559-006d837c50` on desktop and m4max. Live on desktop: [`ses_e0cedca36ffeqHVJ3glFUVHpmT`](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_e0cedca36ffeqHVJ3glFUVHpmT) parked on `anthropic-cybersec/claude-opus-5-5` with `error.model` recorded; a prompt on `anthropic-meridian/n-dh-c2/claude-mythos-5-2` lifted it within a second (`/unpause`, `client: prompt`) and reached Meridian on `profile=n-dh-c2`.

- 2026-11-16 [`ses_e19b13eecffe6sjiKlzQOQXiNl`](../sessions/2026-11-16-park-no-routable-account.md) - initial build; installed on desktop as `1.19.5-vt-518-006d837c50`; m4max runs it in `1.19.5-vt-521-006d837c50`, built by `ses_e1d8f706fffe` from `f171dd4d50`.

## Current maintenance notes

- Contract owner: Meridian coordinator [`ses_fe8a27c6effe6KEx3TRNvOLgUo`](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_fe8a27c6effe6KEx3TRNvOLgUo). Field names are fixed; changes go through it.
- If `@ai-sdk/anthropic` starts passing the full SSE error object, the body path already handles it; the prefix fallback can stay.
- The `anthropic-restricted` switch needs both companions. opencode-tools `_lib/auto-switch-policy` (`902b1ad32`) gives the provider the same GPT alternates as `anthropic` and treats an account-pinned id as pinned. Meridian (`af85f0b6`) attests `quota_exhausted` over the restricted accounts only; without that attestation the session parks.
- `70670dfde3` kept the rule and tightened it: the availability probe for `anthropic-restricted` sends `x-meridian-require: restricted`, and on the managed route the inference request must carry it too. Keep `routeProvider` and those two checks together on a bump.
- Depends on [session pause](./2026-11-14-session-pause.md); a v2 port needs the same seam.
