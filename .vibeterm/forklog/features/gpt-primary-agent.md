# GPT turns requested as Sisyphus run as Hephaestus

In OpenCode v1, a primary prompt requesting Sisyphus on an OpenAI route runs as Hephaestus - Deep Agent on the requested model and effort. Sisyphus on Claude and named specialist or worker agents are unchanged. This also covers GPT models on the legacy OpenAI Meridian route. Landed as `8bb0d55fc4`.

The prompt service applies the rule after plugins can supply a delivered profile and before writing a new user prompt or an explicit resume selection. The step loop applies the same rule to the selected profile, including older rows and queued machine input that follows a stored profile. The assistant row and its transcript footer show the actual agent, not the requested one. Existing prompt history is not rewritten.

The [December 18 session record](../sessions/2026-12-18-gpt-primary-agent.md) records the isolated engine checks.

The reverse direction also holds: a prompt naming a non-GPT model for Hephaestus runs as Sisyphus (`AutoSwitch.claudeCounterpart`, `aff13c832e`), so a model-only Claude delivery to a Hephaestus session is no longer refused by OMO's `no-hephaestus-non-gpt` hook. The reverse auto-switch persona swap (Hephaestus on Sol to Sisyphus on Opus) accepts Sol at any variant; its source model and its whole target, Sisyphus's registered Opus and variant, are still checked, and a forward swap still starts from Sisyphus's registered variant (`authorizeAgent` in `packages/opencode/src/session/auto-switch.ts`, `0f755efb2f`).

- 2026-12-19 [`ses_d721526c6ffeaXmV9lPCDxrq2x`](../sessions/2026-12-19-delivered-prompt-profile.md) - Claude counterpart for Hephaestus; reverse swap from Sol at medium and high; vt-885.
