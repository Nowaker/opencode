# A delivered prompt runs on its own or the session's profile

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `delivered-route`
- First local commit: `76fe8179d4`
- Current local commit(s): `76fe8179d4`, `aff13c832e`, `8752c941b3`
- Upstream base when introduced: `006d837c50` (upstream `v1`, `v1.19.5`)
- Last checked against upstream: `006d837c50`
- Upstream: none.

## Original request

Fork coordinator [`ses_ef8235798ffejGr4sa22eXmVNv`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_ef8235798ffejGr4sa22eXmVNv), quoting the Meridian coordinator:

> So the turn uses some per-session route, kept across process restarts and replaced only by a TUI-originated submit, instead of the stored user message's model.

> (1) find that route's source and make delivered turns use the stored user message's agent/model; (2) add a regression test where a session last typed-to on GPT receives a delivered Claude prompt and runs Claude.

> A pending compaction should follow the session's current route, or be superseded by it, instead of keeping a dead route forever.

The coordinator's ruling on the two kinds of machine input:

> (a) An explicit per-prompt profile: a vibeterm_prompt_session or schedule with agent/model/variant (a profile_override / agent_override / model_override in its metadata). Its own stamp wins for that turn. That's what the sender asked for, and admission already wrote it to the session row.
> (b) Everything else: plain deliveries, OMO background-task notices, bash-exit and other derived notices. These follow the session row, never their own possibly stale stamp and never the newest typed prompt.

## Goals

- A delivery with its own agent, model or variant runs on it, whatever the person last typed, in both directions (GPT to Claude and Claude to GPT).
- Plain deliveries and derived notices (OMO, bash) run on the session's chosen profile, the session row.
- A person's waiting prompt still goes first, and machine input waiting with it is answered on its profile.
- A pending automatic compaction runs and continues on the session's chosen profile, not on the stamp it was created with.
- A model-only Claude delivery to a Hephaestus session runs as Sisyphus instead of being refused.

## Non-goals

- The TUI's own agent and model picker; a typed prompt still uses it.
- Manual `/compact`: it keeps the profile the person chose when they typed it.

## Rationale and constraints

- `7e6023c7fc`, `c5e23e9e7f` and `7702ae2ce9` (2026-12-17/18) made queued machine input take the profile of the newest prompt a person had typed, so that OMO and bash notices stamped with an old GPT profile could not reopen GPT turns. Every Vibeterm delivery is machine input too, so all of them ran on the last typed profile: Claude deliveries ran on GPT in `ses_d887e9c9affe` (mini) and `ses_db3847fb5ffe` (m4max), and a GPT wake ran on Claude in `ses_ef8235798ffe`. A typed prompt seemed to fix it only because it became the newest typed prompt.
- The engine cannot see whether a delivery's agent and model were explicit: the inbox fills a plain delivery's from the session row before it submits (`opencode-vibeterm-spawn-plugin/src/control-ops.ts`, `sessionProfile`). A delivery whose stamp differs from the newest input that wrote the row before it is therefore an explicit choice; one that matches is plain and follows the row. With that earlier input compacted away, the row decides.
- Derived input (`OMO_INTERNAL_INITIATOR`) never writes the row since `7702ae2ce9`, so the row cannot be moved by a stale notice stamp.
- A turn opened by plain or derived input keeps the profile the row had when it started, reconstructed from the newest row-writing input before its first step; reading the live row would switch an open tool chain mid-turn when a later delivery changes it (the 2026-12-18 problem `06e4ddbb5d` fixed).
- OMO's `no-hephaestus-non-gpt` hook throws in `chat.message` for Hephaestus with a non-GPT model. A model-only override inherits the session's agent, so a Claude override to a Hephaestus session was refused at admission (`dlv_000000000001nvsOXLuZ62Mzub`). The engine now maps it to Sisyphus before the hook runs, the mirror of `AutoSwitch.gptCounterpart`.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `76fe8179d4` | 2026-12-19 | machine input runs on its own stamp only when it chose a profile; plain and derived input follow the session row; pending automatic compactions follow the row | `projectTurnHistory` and `choseProfile` in `packages/opencode/src/session/prompt.ts`; `route` in `SessionCompaction.process` (`packages/opencode/src/session/compaction.ts`); tests in `packages/opencode/test/session/prompt.test.ts` ("a delivered prompt runs on its own", "a plain delivery follows the session's chosen", "a pending automatic compaction runs and continues") |
| `aff13c832e` | 2026-12-19 | a non-GPT prompt to Hephaestus runs as Sisyphus | `AutoSwitch.claudeCounterpart` (`packages/opencode/src/session/auto-switch.ts`) and its use in `createUserMessage`; tests `gpt-primary.test.ts`, `gpt-primary-http.test.ts` |
| `8752c941b3` | 2026-12-19 | derived input (OMO's marked prompts and notices) still never moves a profile the session row has, but fills a missing agent or model from its own stamp, so a task child gets a profile and plain deliveries and bash-exit notices to it route instead of being refused | `chosen` in `createUserMessage` (`packages/opencode/src/session/prompt.ts`); test "a subagent whose prompts all come from OMO takes its profile from them, and a later notice never moves it" in `test/session/prompt.test.ts` |

## Verification

See the [session record](../sessions/2026-12-19-delivered-prompt-profile.md).

## Timeline

- 2026-12-19 [`ses_d721526c6ffeaXmV9lPCDxrq2x`](../sessions/2026-12-19-delivered-prompt-profile.md) - initial build; vt-885 on mini, hania-arch and m4max.
- 2026-12-19 [`ses_d71ec0aeeffey7ILFyfdD3I4Q5`](../sessions/2026-12-19-next-turn-override.md) - merged with the one-turn profile: `choseProfile` counts a one-turn input as chosen and `wroteRow` skips it as the row's writer (`e3cec4d1ec`, tests `f30aed97c4`, `801830b4e0`).
- 2026-12-19 [`ses_d721526c6ffeaXmV9lPCDxrq2x`](../sessions/2026-12-19-delivered-prompt-profile.md) - OMO task children had no agent on their row (all 36 children of `ses_d8830dca4ffe` on m4max), so deliveries to them failed model-unroutable and their bash-exit notices were refused; derived input now fills missing row fields (`8752c941b3`).

## Current maintenance notes

- `private/next-turn-override-dev` (hania-arch, engine merge `0cf2f68a12`) adds one-turn profiles (`promptOptions`, `MessageV2.isOneTurn`) that do not write the session row. Merging it conflicts textually on `const agentName` in `createUserMessage`; semantically, `choseProfile`'s earlier-input lookup and the active-turn reconstruction in `projectTurnHistory` must skip one-turn messages, because those never wrote the row.
