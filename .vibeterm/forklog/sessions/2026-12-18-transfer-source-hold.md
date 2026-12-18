# 2026-12-18 transfer source hold

- Session: [`ses_d789c9231ffeLgP68TWSu4B2CY`](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d789c9231ffeLgP68TWSu4B2CY)
- Integration: `dev-nowaker`; worktree: `fix/transfer-source-hold`; base: `97af98800e`.
- Feature: [A Vibeterm transfer's source hold refuses every history write](../features/2026-12-18-transfer-source-hold.md).

Paired with opencode-tools branch `fix/transfer-engine-free-source-window`, which sets the hold once the transfer's pause is observed and again at carry, and lifts it inside the flip write and at rollback before the pause release.

`bun test test/server/transfer-source-hold.test.ts` 2/2 (fails without the fix: the held revert answers 200). `test/server/message-history.test.ts`, `test/session/session.test.ts`, `test/session/machine-provenance.test.ts`, `test/session/revert-compact.test.ts`, `test/server/httpapi-public-openapi.test.ts`: 85 pass, 0 fail. `bunx tsgo --noEmit` clean in `packages/opencode` and `packages/schema`.
