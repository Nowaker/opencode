# Delivered prompts ran on the last typed profile

## Identity

- Workday: 2026-12-19
- Session: [`ses_d721526c6ffeaXmV9lPCDxrq2x`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d721526c6ffeaXmV9lPCDxrq2x)
- Agent/platform: `Sisyphus - ultraworker` on `anthropic/claude-opus-5-5` / darwin (mini), heavy steps on hania-arch
- Repository: `webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `delivered-route` (mini), `reverse-swap-variant` (hania-arch)
- Upstream base: `006d837c50` (upstream `v1`, `v1.19.5`)
- Source result commit(s): `76fe8179d4`, `aff13c832e`, `0f755efb2f`
- Forklog commit: this file's introducing commit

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
