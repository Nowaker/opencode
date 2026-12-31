# Request-only chat tail hook

- Workday: 2026-12-31
- Session: [`ses_d33877316ffeTV7ntBPN0imcJE`](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_d33877316ffeTV7ntBPN0imcJE)
- Agent/platform: Sisyphus-Junior / Linux desktop
- Repository: `webapps/opencode`
- Development branch: `feat-request-tail-reminder-hook`, based on `cbe21c0fecd` (`origin/after-saturday`)
- Source result: worktree patch; the parent owns integration, signing, and installation.

> Engine appends a separate request-only item after tool results, narrowly branded [vibeterm] (dedupe prefix if needed), never stored, not title/small/compaction or final-step assistant prefill.

Added the [chat request tail hook](../features/2026-12-31-chat-request-tail.md) without changing route admission or transcript storage. The regression ran red against the loopback matrix before implementation: the refused OpenAI request ended at the expected tool result but lacked the reminder. No live provider or installation was used.
