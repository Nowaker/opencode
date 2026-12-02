# V1 Meridian inference-purpose audit readback

## Identity

- Workday: 2026-12-02. Audit and source-work session: [`ses_def23f99cffes1fqIM3I24ry09`](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_def23f99cffes1fqIM3I24ry09). Audit coordinator: [`ses_eeda1d251ffel81U5Y42j4kb33`](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_eeda1d251ffel81U5Y42j4kb33).
- Source branch: `meridian-purpose-v1`; integration: `dev-nowaker`; upstream base: `006d837c5022ea5278162307c04c78412cfae9f3` (`v1.19.5`). Audit branch: `forklog-meridian-purpose`.
- [V1 Meridian inference-purpose feature](../features/2026-11-24-meridian-inference-purpose.md): this record covers only [`3dd5a598e52dce5310850918d432c221b26e537f`](https://gitlab.com/Nowaker/opencode/-/commit/3dd5a598e52dce5310850918d432c221b26e537f). No v2, OMO, or launcher changes are covered here.

## Verification and limits

- November 25, desktop Bun `1.4.4`, from `packages/opencode`: `bun run test test/provider/meridian-attribution.test.ts test/session/meridian-purpose.test.ts test/session/processor-meridian.test.ts` gave **67 pass, 0 fail, 312 assertions**. `bun typecheck` exited 0 (`tsgo --noEmit`). December 2 readback found no diff under `packages/opencode` between the tested candidate `267ca412f18e596133a4ef64d196838bfb8648dc` and the landed commit.
- The source-process fixture used disposable HOME/XDG directories, synthetic auth, and loopback listeners. It checked concurrent title/chat, child inference, manual compaction, standalone helper generation, and no tags on direct or custom-fetch-rewritten requests. The two-listener regression checked that ambient and explicit cleartext proxies received no new attribution headers, while exact and wildcard bypasses kept the direct request tagged. Before the guard, the intermediary received all three attribution headers.
- The experimental native v1 branch was typechecked, not independently exercised by the source-process fixture. These receipts do not establish activation, installed-binary behavior, or live-provider behavior. This audit did not rerun tests, build, install, or change runtime settings.
