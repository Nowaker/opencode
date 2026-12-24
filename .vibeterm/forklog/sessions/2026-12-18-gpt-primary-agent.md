# 2026-12-18 GPT primary-agent enforcement

- Session: [`ses_d779a933cffeIyhodehBhjwq11`](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d779a933cffeIyhodehBhjwq11)
- Integration: `dev-nowaker`; worktree: `fix/gpt-turns-run-as-hephaestus`; upstream merge base: `006d837c5022ea5278162307c04c78412cfae9f3`. Source: `8bb0d55fc4`.
- Feature: [GPT turns requested as Sisyphus run as Hephaestus](../features/gpt-primary-agent.md).

> and every time gpt model is used, agent shoild be hephaestus, not sisyphu.

The enforcement belongs to the OpenCode v1 prompt loop; Vibeterm's transport, automatic failover policy, and OMO worker category pins do not change. No existing session was woken to test it, and the bulk saved-model update was not repeated.

`bun run test test/session/gpt-primary.test.ts test/session/gpt-primary-http.test.ts` passed 14 tests. A real scratch-XDG OpenCode server sent the configured Hephaestus instructions and unchanged `high` effort to a loopback GPT fixture. SQLite assistant `msg_28884ee630015xcFt4rkG6Yr4o` recorded `Hephaestus - Deep Agent`, `openai/gpt-6.2-sol`, `high`, and `stop`. The Claude control stored Sisyphus, and an OMO notice also ran as Hephaestus when it inherited a pre-fix Sisyphus + GPT session profile. The smoke did not connect to a live model account.
