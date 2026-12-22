# Delivered prompts ran on the last typed profile

## Identity

- Workday: 2026-12-19
- Session: [`ses_d721526c6ffeaXmV9lPCDxrq2x`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d721526c6ffeaXmV9lPCDxrq2x)
- Agent/platform: `Sisyphus - ultraworker` on `anthropic/claude-opus-5-5` / darwin (mini), heavy steps on hania-arch
- Repository: `webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `delivered-route` (mini), `reverse-swap-variant`, `red-session-tests`, `owner-admission`, `session-update-agent` (hania-arch)
- Upstream base: `006d837c50` (upstream `v1`, `v1.19.5`)
- Source result commit(s): `76fe8179d4`, `aff13c832e`, `0f755efb2f`; later the same workday `181a682ffa`, `60490bd46c`, `07f983c2ec`, `3d96a94cf1`, `8891b92495`, `2da61ad02c`, `c700047152`, `91b7565815`, `60a7a326c1`, `27fe0e082e`, `8752c941b3`
- Forklog commit: `482805e2b4` (introducing), `b7f6f35295` ("Later the same workday"), and the commit that adds "Evening of the same workday"; each earlier one was already pushed

## User requests

Fork coordinator [`ses_ef8235798ffejGr4sa22eXmVNv`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_ef8235798ffejGr4sa22eXmVNv), quoting the reports:

> A per-prompt model/agent override from vibeterm_prompt_session doesn't change what the turn runs on, on mini or hania.

> (1) find that route's source and make delivered turns use the stored user message's agent/model; (2) add a regression test where a session last typed-to on GPT receives a delivered Claude prompt and runs Claude.

> A pending compaction should follow the session's current route, or be superseded by it, instead of keeping a dead route forever.

> check whether admission should validate the requested agent+model pair against the agent the turn will actually use, so a model-only Claude override on a Hephaestus session maps to the Claude counterpart instead of refusing.

Follow-up from the same coordinator:

> Decision: relax only the source-side variant equality, and only for the reverse persona swap (Hephaestus to Sisyphus, GPT to Claude). Keep the source model check and the whole target-side check, so Sisyphus still lands exactly on its registered Opus high. Forward Claude-to-GPT swaps keep their current check.

## Goals

- Delivered prompts run on their explicit profile, plain deliveries and derived notices on the session row, never on the newest typed prompt.
- A pending automatic compaction follows the session row.
- A model-only Claude delivery to a Hephaestus session runs as Sisyphus.
- Sol at medium or high may take the reverse auto-switch to Sisyphus on Opus high.

## Constraints and non-goals

- No merge of `private/next-turn-override-dev`.
- From 11:25Z: no QA on mini's live Vibeterm socket or live database. The real check ran once on hania-arch in one throwaway session.
- From 11:43Z: mini below its disk floor, so heavy steps ran on hania-arch.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `webapps/opencode` (origin, nowaker-github) | `dev-nowaker` | `026b02c034` | `0f755efb2f` | fast-forward with three fix commits |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [A delivered prompt runs on its own or the session's profile](../features/2026-12-19-delivered-prompt-profile.md) | new | `prompt.test.ts`, hania-arch real check |
| [GPT turns requested as Sisyphus run as Hephaestus](../features/gpt-primary-agent.md) | extended: Claude counterpart, reverse-swap source variant | `gpt-primary.test.ts`, `gpt-primary-http.test.ts`, `auto-switch-authorize.test.ts` |
| [Approved queued action](../features/2026-11-28-approved-action.md) | fixed: receipt answered with the waiting prompt (`181a682ffa`) | `approved-action.test.ts` 10/10 alone |
| [Tool call time limit](../features/2026-10-11-tool-call-time-limit.md) | fixed: owner admission released when the limit ends a call (`07f983c2ec`) | `prompt.test.ts` new assertion red before the fix |
| [Per-session cybersec preservation](../features/2026-11-28-session-cybersec-preservation.md) | changed: own preservation allowlist (`3d96a94cf1`) | `meridian-dispatch.test.ts`, `meridian-preservation-wire.test.ts`, `auto-switch-v1-matrix.test.ts` |
| [Follow the latest selection / model-only PATCH](../features/2026-11-18-follow-latest-selection.md) | extended: `agent` with `model` through PATCH (`8891b92495`) | `httpapi-session.test.ts` 4 new, red before |
| [A delivered prompt runs on its own or the session's profile](../features/2026-12-19-delivered-prompt-profile.md) | extended: OMO's prompts fill a task child's missing profile (`8752c941b3`) | `prompt.test.ts` new test, red before |
| [Approved queued action](../features/2026-11-28-approved-action.md) | test waits bounded (`91b7565815`) | 10 x 10/10 at load 37-56 |
| [Priority and auto-switch behind an advanced prompt row](../features/2026-12-15-prompt-options-row.md) | fixed: textarea listener limit (`60a7a326c1`) | `prompt-textarea-listeners.test.tsx`, red at 12 |
| [A running TUI never writes outside its renderer](../features/2026-12-19-tui-stray-output.md) | new (`27fe0e082e`) | real TUI in tmux, red before |

## Other delivered work

- Root cause: `projectTurnHistory` (`packages/opencode/src/session/prompt.ts`) projected every queued machine input, including all Vibeterm deliveries, onto the newest typed prompt's profile (`c5e23e9e7f`, `7702ae2ce9`). Proof on mini: `msg_28dcca4c5001` (delivered, stamped Sisyphus/claude-opus-5-5) ran Hephaestus/gpt-6.2-sol because the newest typed row was `msg_28d87ed41001` (09:00:25Z, Hephaestus/gpt-6.2-sol).
- The fork coordinator's failed deliveries `dlv_0000000000011I3W6qYUc10986`, `dlv_0000000000018NG6Rcg7S2zJEL` and `dlv_0000000000012ddLpwYCrnOZUk` share the compaction cause: auto-compaction `msg_28dacada3001`, stamped Hephaestus/GPT, ran ahead of every delivery and failed nine times between 09:41 and 10:35Z, so none of them got a reply.

## Verification

- `bun run test test/session/prompt.test.ts` (packages/opencode) - 135 pass. The five new route tests fail on the pre-fix source and pass with it.
- `bun run test test/session/gpt-primary.test.ts test/session/gpt-primary-http.test.ts` - 21 pass. The new HTTP case fails without the agent mapping.
- `bun run test test/session/auto-switch-authorize.test.ts` (hania-arch) - Sol medium and high failed before `0f755efb2f`, all pass after. The other auto-switch suites pass, except the existing "public create and fork-as-child report a fenced parent as a conflict".
- `bun run test test/session` - 10 failures, the same 10 on unchanged `026b02c034`.
- `bun typecheck` (packages/opencode) - clean; the pre-push `bun turbo typecheck` - 30/30.
- Real check on hania-arch, throwaway [`ses_d71d3e071ffepRKZPPmsBmik95`](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d71d3e071ffepRKZPPmsBmik95), closed and archived afterwards. A typed Opus prompt (`msg_28e2cc793001`) was answered on Opus. An explicit Sonnet delivery (`msg_28e2db8e1001`, `dlv_000000000001ofru1kM7Mr6aFg`) ran on Sonnet (`msg_28e2de7fd001`, `profileApplied: true`). A plain delivery (`msg_28e2e87cf001`) ran on Sonnet from the session row (`msg_28e2ecdf8001`). GPT and Claude could not be paired: every ChatGPT account was spent, so a typed GPT prompt is parked and never answered.

## Build and install

- Build command: `.vibeterm/build.sh` on each host; mini also with `OPENCODE_INSTALL=/Volumes/projects/nowaker/opencode-build/bin/opencode`, the path its Vibeterm launches.
- Installed artifact: `1.19.5-vt-885-006d837c50` on mini (both paths), hania-arch and m4max.
- Running services: none restarted; existing tabs keep their binary until their own restart.

## Commit provenance

- `76fe8179d4` - delivered prompt and pending compaction routes
- `aff13c832e` - Claude counterpart for Hephaestus
- `0f755efb2f` - reverse swap source variant
- Required trailer: `AI-Session-ID: ses_d721526c6ffeaXmV9lPCDxrq2x`

## Unknowns and blocked verification

- An empty tab spawned by `vibeterm_spawn_session` whose session is created by its first typed prompt is not recognized as holding that session: `vibeterm_close_tab` reports "no tab holds" it, and a delivery to it (`dlv_000000000001M1bK45wpWMubpC`, hania-arch) stayed `accepted` with no attempt until the session was archived. Reported to the fork coordinator; not fixed here.
- The ten red session tests on unchanged `dev-nowaker` were left for their owners.

## Later the same workday

Requests from the fork coordinator [`ses_ef8235798ffejGr4sa22eXmVNv`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_ef8235798ffejGr4sa22eXmVNv), verbatim where they decided the work:

> 1. Leaked owner admission: go with (a). The tool limit already treats the call as ended, so OwnerQuiescence must release its admission when the awaiting fiber is interrupted, not when the tool's promise settles.

> 3. prompt.test.ts timeouts: yes, seed node_modules + package-lock in test/preload.ts as gpt-primary-http.test.ts does. Run the config test files first to prove none relies on the install, then land. The remaining 16-21 s under load is CPU, not a race; leave the budget alone.

> P2 fork request from ses_d714bce06ffeug3tRGIgzq0BC9@m1pro (Meridian worker), verbatim ask: "let UpdatePayload accept `agent` (it must be given together with `model`), applied through sessions.setAgentModel with the same model-only semantics: no activity-time change, an `x-vibeterm-session-model: 1`-style receipt (or a new header) so a caller can tell an engine that applied it, and a refusal for an agent the registry doesn't have."

> P3: the order-dependent prompt.test.ts case ("a prompt sent before an abort is not sent by the aborted turn, and the next run reads it", 68e4a9e291): make it set up its own state so it passes alone

From the Meridian coordinator [`ses_fe8a27c6effe6KEx3TRNvOLgUo`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_fe8a27c6effe6KEx3TRNvOLgUo):

> Take (i), separate allowlists. The attribution headers fall under a privacy setting; the preservation header is a routing-safety preference and must not depend on it.

| Commit | Change |
|---|---|
| `181a682ffa` | an approved action's receipt is machine input in `isMachineInput`, answered with the prompt it waits beside |
| `60490bd46c` | `auto-switch-inheritance.test.ts` expects the documented execution-home 409 body for a fenced parent (stale since `f14672180c`) |
| `07f983c2ec` | `OwnerQuiescence.toolCall` releases a tool call's admission when its limit ends the call; `OwnerQuiescence.promise` unchanged, because the fixture scenario "interruption cannot hide still-executing asynchronous preparation" (`bd2840ad04`) needs preparation to keep holding |
| `3d96a94cf1` | cybersec preservation on its own allowlist `VIBETERM_MERIDIAN_PRESERVATION_ENDPOINTS`, with opencode-tools `47c865c`; absent env keeps every earlier answer, so a mixed-version fleet never newly blocks |
| `8891b92495` | PATCH /session/{id} takes `agent` with `model`; receipt `x-vibeterm-session-agent: 1`; SDK and `packages/sdk/openapi.json` regenerated (a second generator run is a no-op) |
| `2da61ad02c` | three `prompt.test.ts` tests pass alone: the abort case pins only what the aborted turn sent and that the prompt is read once; "loop sets status to busy then idle" waits for busy; it and "finalizes assistant when cancelled before processor creation completes" get 30 s |
| `c700047152` | `test/preload.ts` seeds `node_modules` and a `package-lock.json` naming `@opencode-ai/plugin` in the global config directory |

Verification (packages/opencode, hania-arch unless noted):

- prompt + approved-action 145/145 after `07f983c2ec`; pause + tools 99/99; owner-quiescence + prompt-title 7/7.
- Meridian: meridian-dispatch (strict 5 cases, fallback 2), meridian-preservation-wire (the `claude-wrong-path` row unchanged), auto-switch-v1-matrix managed-route cases in a child process, meridian-routing, meridian-attribution, meridian-purpose, processor-meridian, cybersec-preservation, httpapi-cybersec-preservation, llm, llm-native(+recorded): all pass, rerun after rebasing.
- httpapi-session 68/68 and gpt-primary(+http) 21/21 after `8891b92495`.
- prompt.test.ts 135/135 twice after `2da61ad02c`, and once more with the seed; each fixed test passes alone.
- Seed: config 121/121 and tui 36/36 with and without it (they use `NpmTest.noop`); without it a prompt test leaves the global config directory with no `node_modules` (the background install started and never finished), with it the install is skipped; "loop sets status to busy then idle" 17 s plain vs 9 s seeded, one run each.
- `bun typecheck` clean after each commit; the pre-push `bun turbo typecheck` passed on every push.
- Installed `1.19.5-vt-895-006d837c50` (through `3d96a94cf1`) on hania-arch and m4max, then `1.19.5-vt-905-006d837c50` (through `8891b92495`) on mini (both paths), hania-arch and m4max. m4max built only after `HIDIdleTime` showed 1020 s without input. No service was restarted. `2da61ad02c` and `c700047152` are test-only and not installed separately.

Unknowns and follow-ups:

- `approved-action.test.ts` fails 2-5 of 10 on hania-arch at load average 40-70, with and without the seed, always on its 2 s `pollWithTimeout` waits; reported to the fork coordinator, not changed.
- Author FYIs were retried once and still could not be delivered: [`ses_dde7563d0ffe7pjO6soUkm9FzD`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_dde7563d0ffe7pjO6soUkm9FzD) and [`ses_e0f55aee0ffezAhA3jDsdP7ppH`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_e0f55aee0ffezAhA3jDsdP7ppH) ("could not verify home"); [`ses_d9d37d7e5ffeYw0M6HO3TeS2SY`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d9d37d7e5ffeYw0M6HO3TeS2SY) and the opencode-tools author [`ses_d779d02c0ffe78oLOP7uf9D8Xr`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d779d02c0ffe78oLOP7uf9D8Xr) ("session not found"; m4max and hania-arch discovery timed out). Skipped as the coordinator ruled.

## Evening of the same workday

Requests from the fork coordinator, verbatim where they decided the work:

> Yes, fix approved-action.test.ts, but fix the waits rather than only raising the budget. Where a wait has a real signal (the session status going busy or idle, the receipt row being written, the gate being reached), subscribe to it before the trigger and await it with a bounded timeout. Only where no event exists, raise the pollWithTimeout budget the way the prompt tests' was raised.

> the installed TUI (1.19.5-vt-909 on m2pro, reported by ses_d9cf14c37ffe in its demo tab ses_d6f81116fffe) prints "MaxListenersExceededWarning: ... 11 destroyed listeners added to [PromptTextareaRenderable]" to stderr, and it shows over the composer area on screen.

> TASK 1 (P2): a running opencode TUI never writes text to the terminal outside its renderer.

> Report from ses_d8830dca4fferxkaOBkOeYwYKp (m4max), verbatim: "Vibeterm routing failure on m4max: dlv_0000000000018WpkfYXP6ij6kk to active OMO child ses_d6f081250ffetkCSjliBt6qds1 failed model-unroutable ('first prompt requires positively empty message history; no defaults were guessed'). Also missed child bash completions on earlier bg_a88e797f and bg_e20e3b3f: both workers timed out after 120min of inactivity even though their mini job artifacts were already written and verified independently."

| Commit | Change |
|---|---|
| `91b7565815` | test-only: approved-action waits share a 20 s `signalTimeout`; they already awaited signals registered before their trigger, `ownerIdle` is the only poll because `OwnerQuiescence` publishes no change |
| `60a7a326c1` | not a leak: each keymap layer targeting the prompt textarea adds one `destroyed` listener, and the fork had 12; layers sharing a condition now share one layer (8) |
| `27fe0e082e` | `StrayOutput`: warnings, console lines and stray writes from the TUI and its worker go to `output.jsonl`, never the terminal; worker error toast |
| `8752c941b3` | OMO's derived prompts fill a task child's missing row agent/model; one cause for the model-unroutable deliveries and the refused bash-exit notices (`bash_exit_notice.failed` "the session stores no agent or model", spawn-plugin log 2026-12-19T07:07:26Z, `bash_28d20094c001`) |

Verification (hania-arch unless noted):

- approved-action.test.ts run 10 times at load 37-56: 10/10 each.
- TUI component, cli, prompt and keymap suites 431/431 and instant 41/41 after `60a7a326c1`.
- `stray-output.test.ts`: a real TUI on a throwaway tmux socket, both threads emitting a warning, a console.error and a stderr write; red before (three markers on screen), green after with all six in the log. `test/cli/tui` 81 pass, 3 fail, all three also failing on unchanged `dev-nowaker` at that load.
- prompt 137/137, next-turn + gpt-primary 27/27, gpt-primary-http + approved-action 11/11, pause + auto-switch matrix 102/102 after `8752c941b3`.
- m4max on vt-1014 (2026-12-21, includes `8752c941b3`): 753 task children created since its install all have an agent; a throwaway OMO child ([`ses_d64ac200dffemUh2gHXCgoTgSl`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d64ac200dffemUh2gHXCgoTgSl)) ran a background bash job on mini, its exit notice `dlv_00000000000152mqJ0iwugBS9I` was sent at once and the child answered it; archived afterwards.

Installs: vt-911 (`60a7a326c1`) on hania-arch and m4max; vt-952 (`27fe0e082e`) and vt-959 (`8752c941b3`) on hania-arch; m4max skipped twice for `HIDIdleTime` 0, later installed by another session (vt-1014); mini waited for disk space.

