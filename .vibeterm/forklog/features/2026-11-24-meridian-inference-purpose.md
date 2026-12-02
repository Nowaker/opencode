# Attribute OpenCode v1 inference purpose to Meridian

## Identity

- Status: active; opt-in.
- Integration branch: `dev-nowaker`; development branch: `meridian-purpose-v1`.
- Upstream base when introduced: `006d837c5022ea5278162307c04c78412cfae9f3` (`v1.19.5`). Upstream equivalence was not assessed in this audit.
- Landed producer: [`3dd5a598e52dce5310850918d432c221b26e537f`](https://gitlab.com/Nowaker/opencode/-/commit/3dd5a598e52dce5310850918d432c221b26e537f).

## Why

Meridian needs to distinguish a user's chat from background model calls for attribution without guessing intent from the model or request body. OpenCode already knows why it is making each call. It supplies that purpose without changing routing, refusal handling, or existing session affinity.

## Behavior and stable seams

- `SessionPrompt` marks chat, child sessions (`subagent`), and title generation; `SessionCompaction` marks real compaction inference; `Agent.generate` marks standalone generation as `helper`. Snapshot-only `SessionSummary` makes no model request and is not tagged.
- `Provider.getLanguage`, `LLM`, and `LLMNativeRuntime` carry attribution per request. `packages/opencode/src/provider/meridian-attribution.ts` adds `x-meridian-client: opencode/<build version>` and `x-meridian-purpose` at the final fetch. It adds `x-meridian-session` only for a valid owning session ID when recognized affinity headers are absent; it leaves the affinity headers and `x-meridian-source` alone.
- Startup opt-in is `VIBETERM_MERIDIAN_ATTRIBUTION_ENDPOINTS`. Only exact, canonical, explicitly configured model POST URLs match. Tagged requests do not follow redirects; OAuth, rewriting custom fetches, and nonmatching requests get no new headers. For cleartext loopback, the guard leaves a proxied request unchanged unless the ambient proxy configuration has a recognized Bun bypass. It checks ASCII separators rather than JavaScript Unicode trimming.

## Timeline

- 2026-11-24 to 2026-11-25: source implementation and proxy guard by [`ses_def23f99cffes1fqIM3I24ry09`](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_def23f99cffes1fqIM3I24ry09); producer landed as `3dd5a598e5`.
- 2026-12-02: [audit readback and historical verification](../sessions/2026-12-02-meridian-inference-purpose.md). The later [OMO prompt-origin work](../sessions/2026-11-27-meridian-prompt-origin.md) is recorded separately.
