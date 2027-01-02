---
ai_authors:
  - session: ses_d2a5d4ff8ffe7w9ud3ljyncIFD
    model: openai/gpt-6.2-sol
    variant: medium
    agent: Hephaestus - Deep Agent
    machine: desktop
    tool: opencode (Vibeterm)
    role: analysis and forklog
    date: 2027-01-02
  - session: ses_d2a5ca495ffeRrncIt3mjThEPV
    model: openai/gpt-6.2-sol
    variant: low
    agent: Sisyphus-Junior
    machine: desktop
    tool: opencode (Vibeterm)
    role: Meridian forwarding trace
  - session: ses_d2a5abf92ffe1sGY7uJ8VSNcgp
    model: openai/gpt-6.2-sol
    variant: low
    agent: Sisyphus-Junior
    machine: desktop
    tool: opencode (Vibeterm)
    role: wire regression and baseline
  - session: ses_d2a56d383ffeOb2jmcPqD3gtE5
    model: openai/gpt-6.2-sol
    variant: low
    agent: Sisyphus-Junior
    machine: desktop
    tool: opencode (Vibeterm)
    role: replay implementation
  - session: ses_d2a5cdf29ffeeMjz732nzNwTMJ
    model: anthropic/claude-opus-5-6
    agent: plan
    machine: desktop
    tool: opencode (Vibeterm)
    role: replay boundary analysis
  - session: ses_d2a489edeffev7Uj2QJkYMWr2l
    model: openai/gpt-6.2-sol
    variant: low
    agent: Sisyphus-Junior
    machine: desktop
    tool: opencode (Vibeterm)
    role: fork and undo database verification
  - session: ses_d2a4eb979fferMXGTnFYTdcwe5
    model: openai/gpt-6.2-sol
    variant: medium
    agent: oracle
    machine: desktop
    tool: opencode (Vibeterm)
    role: independent replay review
---

# GPT keeps the tools it found in an earlier step

## Identity

- Workday: 2027-01-02
- Session: [OpenCode fork work](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_d2a5d4ff8ffe7w9ud3ljyncIFD)
- Repository: `vibeterm/opencode`; review branch: `stored-search-replay`; integration target: `dev-nowaker`. Earlier review commits `ac8400d009`, `0c7df79c82`, and `b57ecb261e` remain on their own branches.
- Review base: `6fcdde15ce0a4ffab3529915c23203fe7ec792d6`. The source and this review record travel in the same signed commit per the handoff request.

## Request

> sessions search the same tool up to 15 times and pay for it each time. Fix with a red test, next OpenCode build

## Feature

[Tool deferral](../features/2026-11-07-tool-deferral-hook.md): OpenCode kept the hosted search call but projected its saved result as text. Version 3.0.88 of `@ai-sdk/openai` then omitted the output on stateless requests. The candidate adds the original stored JSON result only when its provider output ID is unique, its nonempty declarations still agree with the current permitted deferred tools, and the same OpenAI SDK model is using `store: false`.

Every other request keeps the parent wire shape, including any lone search call. That covers legacy rows without an original output ID, compacted or malformed results, changed or missing definitions, model switches, and `store: true`. The result ID is carried separately from provider metadata, so native requests cannot see it. Preserving the parent shape keeps the original context around encrypted reasoning.

Replay is all or none for a finished assistant step. It uses the existing stored step end and a normal assistant finish (`stop` or `tool-calls`), with no error, retry, or abort. No raw SSE tap or completion marker is added. A completed response can contain an incomplete search item; as accepted in review, it may replay only if its saved original ID and whole tool list pass the same checks. One uncertain search keeps every search in that step on the parent path. Earlier rows with the original output ID can qualify without a migration.

Meridian's `src/proxy/chatgpt/body.ts:63–101` forces `store: false` without walking `input`; `src/proxy/backends/chatgpt.ts:614,790–802` serializes and forwards it. No Meridian change is needed for these items to reach its ChatGPT upstream.

“Full session” still copies raw history, including an open undo's tail; any search replay in the copy is limited to that request's current permissions and tools.

## Verification

- `bun run test test/session/hosted-tool-search-replay.test.ts` from `packages/opencode`: before the fix, 0 passed, 1 failed, 8 assertions. Both hosted search calls were present in each real SDK request to a loopback server; both search outputs were absent.
- Fallback requests are checked against parent request body digests, including two searches in one step with only one eligible result. The same searches split into separate finished steps replay only the eligible one. A real SDK retry after HTTP 503 sends an identical body and completes successfully.
- The processor loopback suite streams search and ordinary tool events through the real session processor into SQLite. It checks ordered replay beside encrypted reasoning and a local function, call-only fallback for incomplete or failed enclosing responses, and replay of a whole matching result in a normally completed step even when the provider marked the child incomplete.
- Simplified revision: 20 focused tests passed with 87 assertions, including 16 request/parity cases and four streamed processor cases. All 13 fallback cases passed against the captured parent body digests. OpenCode package typecheck passed.
- The database fixture verifies that a full fork preserves provider IDs while assigning new local IDs, and that a fork cut before the search and an applied ordinary undo exclude it from active history.
- The earlier additive candidate passed four real requests pinned to `s-n-vk5-gpt` through Meridian dev. All returned HTTP 200; the model used the fixture result without repeating the search. Requests two and three read 2,887 and 3,065 cached input tokens, respectively. The first live follow-up on the guarded revision returned HTTP 200, two searches, and a dependent call but no confirmed encrypted reasoning; it was not a provider refusal.
- The earlier high-effort live follow-up passed both real requests on the same telemetry-confirmed seat. The first streamed genuine encrypted reasoning before two completed hosted searches and a provider-issued function call. The second sent that reasoning, both original search output IDs, and the harmless function result in order. It returned the exact result with no new search or tool call and read 2,979 of 3,688 cached input tokens. Both returned HTTP 200. The simplified revision preserves that wire shape; no additional live requests were made.
- No release build, installation, integration push, or restart.
