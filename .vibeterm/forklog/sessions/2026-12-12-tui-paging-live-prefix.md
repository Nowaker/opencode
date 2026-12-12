# Preserve an unfinished live prefix when revealing TUI history

## Identity

- Workday: 2026-12-12 (America/Chicago).
- Implementation: [OpenCode TUI memory root cause](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d97931f9affeId4jplKLWf9f7W). Integration: [OpenCode fork worker](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d9c42428affeUTFs9PY7ACBJPE). Independent review: [Signed history paging replay](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d955ff7ebffeCzZPxhMWQzk2Ak).
- Branch: `prune-detached-parts` into `dev-nowaker`. The original signed checkpoint `574000195988d044e1739c31fd27644d01226104` was rebased onto the idle-proof release `efd067f3c0718e32c3afadf295d4b9933e55e039` as signed `25dd20ae5e780803bfd4c75fa04b7cc2d2be6753`. Range-diff and both changed files were identical.

## Change

- `packages/tui/src/context/sync.tsx` records live text or reasoning changes for a session only while its hidden-page request is pending. On a newly revealed row, it copies only the text for a matching part ID, type, and start time when neither copy is finished and the persisted text is empty. Persisted completion, metadata, sibling parts, visible messages, and page count and order retain their existing behavior.
- This changes TUI paging reconciliation only. It does not change the server history cache, public schema, or initial hydration and retry policy.

## Verification and integration

- Exact signed `25dd20ae5e` replay: `bun run test test/cli/cmd/tui/sync-hidden-messages.test.tsx` and `bun run typecheck` in `packages/tui` under the normal heavy-run lane. The mounted TUI sync provider ran 12 tests and 38 assertions with no failures, including an in-flight page interrupted by a live prefix and a control where completed persisted content wins. Evidence: `tool_26a9e66570015x35H39rvq7ylX` on hania-arch.
- Independent read-only review approved the exact patch and QA. Reasoning, identity mismatch, and failed or concurrent loads were source-reviewed, not separate executed rows. A live part already completed before a stale empty page still follows the prior snapshot policy.
- GitLab `vibeterm/opencode` and GitHub `Nowaker/opencode` both received the feature branch before the coordinator authorized their `dev-nowaker` fast-forwards to `25dd20ae5e`. Verified remote receipts: `tool_26aa3e4a1001teOkWt3TK4VjXJ` and `tool_26aa5fa86001O4vz5hMEy3QqJf`. No upstream submission or TUI restart.

## Related feature

- [Show and load the messages a long session hides](../features/2026-10-06-tui-history-crop.md).
