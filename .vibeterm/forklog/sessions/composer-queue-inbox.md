# Show queued composer drafts as INBOX in the transcript

- Workday: 2026-12-14. Session: [`ses_d9cf14c37ffeGoNc1ysfvb0XqB`](https://portal.vibeterm.m2pro.ts.nowaker.net/session/ses_d9cf14c37ffeGoNc1ysfvb0XqB).
- Branch: `composer-queue-inbox`, based on `dev-nowaker` at `689343f493cbf52e4c1af4bc87f5f87536eb52f0`. Landed source: `89382a5a35` (canonical delivery classification), `a9da232d3e` (rendering and tests). Tested before landing as `c7ea57a4d86a3c8de842a57f48db992df3d3dc5c` and `8d9e1a4145cbe871ee9527cb9ecbe568dc767675`.
- Reported behavior: a draft already queued without starting a turn appeared with its raw API delivery fields and no INBOX badge. The native TUI now uses the existing badge and provenance section. Draft bytes, persisted messages, and wake behavior are unchanged. This is separate from the [Tools shortcut reliability landing](https://gitlab.com/Nowaker/opencode-tools/-/commit/815b2c20534ae8028f5a19ac39119c38580cd8f6) and the Portal display fix.
- Exact check: nwkr-mini run `8d9e1a4145cbe871ee9527cb9ecbe568dc767675.OcFJkBYN`, exit `0`, 34 tests across five files, 178 assertions, TUI typecheck exit `0`. The full transcript-row fixture checked the unread badge, visible draft, metadata expansion and collapse, and badge removal after a reply. Component tests checked exact whitespace, unbound historical records, and copying metadata. The detached checkout was removed; the receipt is retained in `~/gates/runs/8d9e1a4145cbe871ee9527cb9ecbe568dc767675.OcFJkBYN/log` on Mini.
- This session did not install a build or restart a live tab. Release and installed demonstration are separate from the isolated gate.

Feature: [PAUSED and INBOX badges on held deliveries](../features/2026-11-16-held-delivery-badges.md).
