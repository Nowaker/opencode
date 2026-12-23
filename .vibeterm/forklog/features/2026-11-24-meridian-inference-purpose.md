# Attribute OpenCode v1 inference purpose to Meridian

## Identity

- Status: active; opt-in.
- Integration branch: `dev-nowaker`; development branch: `meridian-purpose-v1`.
- Upstream base when introduced: `006d837c5022ea5278162307c04c78412cfae9f3` (`v1.19.5`). Upstream equivalence was not assessed in this audit.
- Landed producer: [`3dd5a598e52dce5310850918d432c221b26e537f`](https://gitlab.com/Nowaker/opencode/-/commit/3dd5a598e52dce5310850918d432c221b26e537f).
- Follow-ups on `dev-nowaker`: `38863a27fe`, `20dd9d1a16`, `65c0184cb3`. No upstream PR is recorded for any of them; the headers are specific to Meridian.

## Why

Meridian needs to distinguish a user's chat from background model calls for attribution without guessing intent from the model or request body. OpenCode already knows why it is making each call. It supplies that purpose without changing routing, refusal handling, or existing session affinity.

## Behavior and stable seams

- `SessionPrompt` marks chat, child sessions (`subagent`), and title generation; `SessionCompaction` marks real compaction inference; `Agent.generate` marks standalone generation as `helper`. Snapshot-only `SessionSummary` makes no model request and is not tagged.
- `Provider.getLanguage`, `LLM`, and `LLMNativeRuntime` carry attribution per request. `packages/opencode/src/provider/meridian-attribution.ts` adds `x-meridian-client: opencode/<build version>` and `x-meridian-purpose` at the final fetch. It adds `x-meridian-session` only for a valid owning session ID when recognized affinity headers are absent; it leaves the affinity headers and `x-meridian-source` alone.
- Startup opt-in is `VIBETERM_MERIDIAN_ATTRIBUTION_ENDPOINTS`. Only exact, canonical, explicitly configured model POST URLs match. Tagged requests do not follow redirects; OAuth, rewriting custom fetches, and nonmatching requests get no new headers. For cleartext loopback, the guard leaves a proxied request unchanged unless the ambient proxy configuration has a recognized Bun bypass. It checks ASCII separators rather than JavaScript Unicode trimming.
- A Claude base URL without `/v1` works. `@ai-sdk/anthropic` posts to `<base>/messages`, so `http://meridian-proxy.localhost:3450` gives a bare `/messages` URL, which Meridian serves. The endpoint list accepts it, and it counts as an Anthropic endpoint: `x-session-id` is not session affinity there and does not hold back the fallback `x-meridian-session`.
- One invalid entry still empties the whole endpoint list. That is why an engine must accept a URL form before the launcher publishes it.
- `x-meridian-device` names the machine, such as `desktop`, so a Meridian that also serves another machine's traffic can tell the two apart. The value comes from `VIBETERM_MERIDIAN_ATTRIBUTION_DEVICE`, read once at startup, and must match `[a-z0-9-]{1,63}`. A tagged request always drops an inherited device header; a missing or invalid value sends none.

## Changes after the first landing

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `38863a27fe` | 2026-11-25 | The endpoint list accepts a path ending in a bare `/messages`. Before, publishing the URL the Claude SDK really calls would have switched attribution off for every route, GPT included | `modelPath`, `wrapFetch` in `packages/opencode/src/provider/meridian-attribution.ts` |
| `20dd9d1a16` | 2026-11-25 | A base URL without a path matches the list. Before, the match looked up `http://host:3450//messages` and never found it, so Claude requests went out untagged while GPT requests, whose base ends in `/v1`, were tagged | `matchesBase` (now through `matchesList`) in the same file |
| `65c0184cb3` | 2026-11-25 | Trusted requests carry the machine's short name as `x-meridian-device` | `device`, `wrapFetch` in the same file |

All three are covered by `packages/opencode/test/provider/meridian-attribution.test.ts`.

## Verification of the follow-ups

Reported by [`ses_ef8235798ffejGr4sa22eXmVNv`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_ef8235798ffejGr4sa22eXmVNv), with the live counts from the Meridian coordinator's reading of desktop's collector:

- `38863a27fe`: the attribution file passed 22 of 22 on a rerun; the first run had one test-hook timeout under heavy load. The other two focused files passed 46 of 46, typecheck clean. No run of the new test on the old code is recorded. Installed on desktop as vt-610. Claude was still untagged there: 12 of 12 requests from new tabs.
- `20dd9d1a16`: the new test failed on the old code for both bases without a path, then the file passed 27 of 27, the other two files 46 of 46, typecheck clean. An isolated opencode against a loopback recorder sent its title and chat requests untagged on vt-610 and tagged from the fixed source. Live on desktop vt-611: 72 requests from new tabs tagged (62 Claude, 10 GPT), none untagged.
- `65c0184cb3`: all four new cases failed on the old code, then 77 pass, 0 fail, typecheck clean. Live on desktop vt-617: 159 Claude and 46 GPT requests, all from tabs launched with the variable, carried `desktop`. Five without a device came from a process launched before the launcher change. m4max got vt-617 in the [2026-11-26 install](../sessions/2026-11-26-native-install.md).

## Timeline

- 2026-11-24 to 2026-11-25: source implementation and proxy guard by [`ses_def23f99cffes1fqIM3I24ry09`](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_def23f99cffes1fqIM3I24ry09); producer landed as `3dd5a598e5`.
- 2026-11-25: [`ses_ef8235798ffejGr4sa22eXmVNv`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_ef8235798ffejGr4sa22eXmVNv) fixed untagged Claude requests (`38863a27fe`, `20dd9d1a16`) and added the device header (`65c0184cb3`), all on reports and requests from the Meridian coordinator.
- 2026-12-02: [audit readback and historical verification](../sessions/2026-12-02-meridian-inference-purpose.md). The later [OMO prompt-origin work](../sessions/2026-11-27-meridian-prompt-origin.md) is recorded separately.

## Current maintenance notes

- Later commits kept all three follow-ups. `31050fb624` lets OMO's work name its own client. `3d96a94cf1` added a separate endpoint list for cybersec preservation that uses the same parser and base match, so a change to either now affects both lists.
- opencode-tools owns the values: `aeaa8003d` publishes the URL each provider's SDK really posts to, and `5a38f07da` sets the device, only together with a non-empty endpoint list.
- The native v2 counterparts are `d0c1935697` (bare `/messages`) and `bbbaf4ecdd` (device) on `v2-nowaker`.
