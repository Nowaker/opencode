# A running plugin or MCP call spins, and a queued prompt names what it waits for

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `running-tool-visible`
- First local commit: `fdef87999a`
- Current local commit(s): `fdef87999a`
- Upstream base when introduced: `f5019b302d` (upstream `v1`)
- Last checked against upstream: `f5019b302d`

## Original request

Damian, passed on by the forks coordinator at 2026-12-26T00:40Z:

> there, my prompt - "actually, don't dismiss" - sat queeud for a good 30-60s , maybe even up to 2 minutes. i did not notice anything being in progress, like any bash or monitor or something. they were just QUEUED and weren't being picked up. m4max isn't even loaded. 20-50%, very low. i have a suspicion something else was holding it - or there were some bash calls that were holding but not showing that they are still inprogress. unfortunately, i don't remember what was showing in the bottom in progress status because i didn't look there.

## Goals

- A call to a tool without its own renderer shows the bash call's spinner until it has finished, inline and as a block, and nothing on the inline row moves when it finishes. A call that waits for permission does not spin, also behind another request.
- Only a call in the newest step of a session that is not idle spins or counts its time. One that a killed OpenCode left as running stands still, whatever the tool. A subagent in the background follows its own session.
- A prompt queued for five seconds says what runs in front of it: `waits for second_brain_find, 1m 12s`, with `+2` for further calls. A subagent and a compaction are named the same way. It stays on the row of the badge and is cut off where the chat is too narrow.

## Non-goals

- Cutting a slow call short when a prompt arrives.
- The bottom status row, which already names the running tool from the engine's stage.

## Rationale and constraints

- The prompt in the report waited for a `second_brain_find` call; the next step read it 0.1 s after that call ended. The row had drawn `⚙`, the finished icon, the whole time.
- The names come from the newest step's stored parts, so nothing new is sent or stored. They are looked up, and the shared second clock held, only while a prompt is queued.
- A session that another OpenCode process is working on is idle in this one, so its calls stand still here although they run there. Such a chat is not live here in anything else either.
- With `queued_prompts: "turn_end"`, or for a prompt on another model, the prompt waits for the whole turn; its footer still names only the call running now.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `fdef87999a` | 2026-12-25 | spinner on running generic calls; the queued footer names the running work; `tui.mdx` | `turnWork`, `queueWait` (`packages/tui/src/routes/session/prompt-delivery.ts`); `GenericTool`, `InlineToolRow`'s `spinner="icon"`, `BlockTool`'s `spinner` and `UserMessage`'s `waits` (`index.tsx`) |
| the commit that added this row | 2026-12-29 | after an outside review: no spinner on a call that waits for permission | `useAsksPermission` (`index.tsx`) |
| the commit that added this row | 2026-12-29 | the review's follow-ups: no spinner on a call left over from a killed process, one text for a block's title, `waits for` never adds a row | `liveStep` and `live` of the session context, `toolFooter`, the title of `BlockTool`, the footer of `UserMessage` (`index.tsx`) |

## Verification

- `bun test` in `packages/tui`: `running-tool` 4 pass, each failing without the change; `queued-prompt-order` and `inline-tool-wrap-snapshot` 35 pass.
- Manual surface: before and after frames of the real TUI on a test renderer; not tried in a real tab before landing.

## Timeline

- 2026-12-25 [`ses_d8364b730ffe2xuuSleKn2rg0g`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d8364b730ffe2xuuSleKn2rg0g) - initial build; corrected on 2026-12-29 after an outside review.

## Follow-ups

- With timestamps off, **[ actions ]** joins a block's title row when the call ends and can wrap a long name in a narrow chat.

## Current maintenance notes

- A new way to draw a running tool call keeps its spinner until `state.status` leaves `pending` and `running`, but for the time `useAsksPermission` says it waits for permission, and only while `ctx.live(part)`.
