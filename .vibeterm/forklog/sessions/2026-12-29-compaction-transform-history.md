# Transform requested historical prompts during v1 compaction

- Development branch: `fix/compaction-transform-history`, based on `3220680687`.
- Session: [`ses_d3f2fb603ffepbcmOtR2oQ3Hi3`](https://portal.vibeterm.nas.ts.nowaker.net/session/ses_d3f2fb603ffepbcmOtR2oQ3Hi3). Tools consumer: [`ses_d3fa93bdeffeUg4cxNyISRQBru`](https://portal.vibeterm.nas.ts.nowaker.net/session/ses_d3fa93bdeffeUg4cxNyISRQBru).
- Feature: [Let the compacting hook project the prior summary](../features/2026-10-18-compacting-hook-summary.md).

`PluginInput.transformHistoricalPrompts === 1` advertises the v1 capability. `experimental.session.compacting` gets the optional in-process callback `transformHistoricalPrompts(ids)`. It makes normal message-ID reads scoped to the current session, accepts only stored user messages, and projects final same-ID text parts after `experimental.chat.messages.transform`. Missing rows are omitted; removed or invalidated parts yield an explicit empty result. Plugins work on clones. The callback shares the memoized head transform across all requests in this compaction; provider retries also reuse that head. There is no public HTTP, protocol, or generated SDK change. V2 uses a separate compaction path and does not advertise this capability.

Verification: the regression first failed because the callback was absent. The isolated v1 runtime then loaded two real plugins and verified registration order, masking a synthetic marker in the middle of 20 KiB on first and repeated compaction, projecting the same ID only once per compaction, rejecting unrelated IDs and changed part identity, and preserving stored text. Four compaction/stop/completion suites: 101 pass, 1 skip. Both package typechecks passed. No push, landing, installation, live database use, or restart.
