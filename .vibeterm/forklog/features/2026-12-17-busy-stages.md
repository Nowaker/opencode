# Show and record what keeps a session busy, stage by stage

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `turn-stages` (worktree off `dev-nowaker`)
- First local commit: `806dec6687`
- Current local commit(s): `806dec6687`, `36e200a8e3`, `b3eddebf90`, `1f483f87e2`, `645b30883a`, `bed8cd9b85`, `9c6fe1d903`, `7d9d696ef8`, `f61f85b6e4`, `e7697f15d5`, `96860eaf7e`, `d40ccedef6`, `47db412ca7`
- Upstream base when introduced: `006d837c50` (upstream `v1`, `v1.19.5`)
- Last checked against upstream: `006d837c50`
- Upstream: none yet. Fork-only.

## Original request

Damian, relayed verbatim by coordinator `ses_d797831efffeXjbIxgnRvQ39Nn`:

> ses_da82d52cfffeNfgRENYutNhXxD on m1pro is also stuck in a similar way. spinner spinning, no ouput, nobody's to know its status. i think we really need something more than just `[spinner] esc interrupt`; past that there must be a description of what is happening eg opencode snaphost happening, or this happening, or tool call, or message sent to AI, awaiting response, or fucking something, whatever; something is going on, we dont know what, and we must learn what it's doing. sure, tracing by spans would discose more, but maybe the first step is just indentifying what those spans would be and start exposing the steps/stages of prompt processing, so at least the user knows where it's stuck. and evaluate how to implement some per-step stats, or how to store it, so there's some debugability to it.

> it;s a visiblity problem. compaction trigger adds `--------- compaction ----------` into the output but absolutely nothing was printed afterwards. agsin, we don't even know the stage of prompt processing it's stuck in. is it snapshot? is it creating the prompt to be sent to the ai? is it transmission of that prompt? is ai actually thinking? we fucking don't know. so i think we have to get real instumentation into here, not a profiler level, but identifying every logical section of the procesing (including nesting, e.g. part of 'prompt processing' includes everfything after i hit enter in tui, it has to do some prep work 'prep' stag, like snapshots -> 'snapshot', then something else, and so on, then there's prompt building, which probably means reading msggids, then calling plugin 1, plugin 2, and so on, on them, getting it ready, then it's sending, submitting, then waiting for the first byte of response body, then streaming, etc.)  can't go without it. implement this.

> let's make it our goal to KNOW what exactly keeps a process BUSY at any point in time. expose that info to the user in the interface, plus stuck-detector would definitely want to know this too. expose in vibeterm history database, whatever/however it's kept, eg. vt dashboard, how it knows all that info, i don't care, but it keeps good metrics long term. we need to be able to see the averages over time, but most importantly, we need to be able to see what the process is doing RIGHT NOW, and what it was doing previously, its last steps especially, last x minutes, last x messages, but minimum like last 3 turns

## Goals

- Every logical piece of work an opencode process does is a named, nested span (`component.operation` with a detail and the session it serves).
- A busy session's `session.status` carries its stage: the path from its outermost open work to the innermost, plus what runs beside it.
- The TUI shows that stage beside the spinner with the innermost work's elapsed time.
- `GET /global/busy` and a per-process state file expose every open span, each session's stage, recent finished work and event-loop lag, so a portless TUI can be read by Vibeterm's stuck detector.
- Every finished span is appended to a per-process log, so a session's last turns can be replayed as timed trees and the collector can keep long-term aggregates.
- A blocked event loop is blamed on the work that held the thread (a slow SQLite statement or the span that finished as the block ended), not on the work waiting behind it.

## Non-goals

- Profiler-level tracing of every `Effect.fn`.
- Any write to `opencode.db` per span.
- A CPU profiler for everything: JavaScriptCore's sampler runs at 10 ms only to name the code behind a block (`645b30883a`); a block is still only known once it ends, because the recorder runs on the blocked thread.

## Rationale and constraints

- Evidence: on m4max (2026-12-17/18) `ses_db3847fb5ffejnoEK26vSvBe4c` spent 14 minutes in snapshots and history reads behind a bare spinner, and `ses_ef8235798ffejGr4sa22eXmVNv` showed nothing for minutes while compaction ran its plugin hooks before the summary row existed. Native samples put the server thread in synchronous `sqlite3_step`, so history reads needed spans and row/byte counts, not only git and LLM.
- Opening and closing a span is a `Map` operation. Listeners hear about changed sessions at most every 250 ms. The state file is written by rename at most once a second while work is open, and not at all while idle. Nothing is written to the database.
- Nesting follows a `Context.Reference` (`Busy.Current`). A turn points later work at its current step through `Busy.focus`. Promise code (AI SDK tool execution, plugin hooks) passes its parent explicitly. Work with no parent joins its session's newest open work.
- HTTP spans are `background` and `quiet`, so a client polling a busy session never replaces its stage. A request that only waits for the turn it started is left out of `also`.
- A `retry` status is never republished for a stage change, because consumers count each retry status as an attempt (the pause suite caught this).
- The finished-span log is flushed once a second and rotates at 8 MB, keeping one `.1.jsonl`. Spans under 5 ms are logged too; the collector counts them into buckets instead of keeping rows.
- Blocking attribution came from m4max `ses_db3847fb5ffe` on 2026-12-18 02:53Z: `vibeterm-busy now` showed 62-69 s of event-loop lag while an innocent `plugin.hook experimental.chat.system.transform · opencode-agents-md-ancestors-plugin` span looked guilty for 54 s. `SlowStatement` times statements where `WriteHold` already wraps them, so it adds one `performance.now()` pair per statement.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `806dec6687` | 2026-12-17 | span registry, instrumentation, `stage` on `session.status`, TUI line, `/global/busy`, state file, docs | `packages/opencode/src/busy/index.ts` (`Busy.enter/exit/swap/focus/track/within/stage/snapshot/listen`); `Stage`/`StageNode` in `packages/schema/src/session-status-event.ts`; `SessionStatus` `decorate`/`strip` and the `Busy.listen` republish in `session/status.ts`; spans in `session/prompt.ts` (`session.turn` in `drive`, `session.step` in `runLoop`, `prompt.admit`, `prompt.tools`, `prompt.build`, `pause.wait`), `session/processor.ts` (`llm.request` per attempt, `setPhase` for `llm.wait/reasoning/text/tool-input`, `tool.run` in the `observeTool` wrapper, `retry.wait`, `snapshot.wait` in `settle`), `session/message-v2.ts` (`session.history`, `history.scan`, `history.page`, `dataBytes`/`ReadCost`), `snapshot/index.ts` (`snapshot.track`/`patch`, `snapshot.git` in `timedLocked`), `session/compaction.ts` (`compaction.run`, `compaction.select`), `plugin/index.ts` (`plugin.hook`/`plugin.event` with `pluginNames`), `permission/index.ts`, `question/index.ts`, `middleware/busy.ts` (`http.request`); `global.busy` endpoint; `formatStage` in `packages/tui/src/prompt/stage.ts` and the stage box in `component/prompt/index.tsx`; `OPENCODE_BUSY_STATE`, `OPENCODE_BUSY_STATE_DIR` in `cli.mdx` |

| `36e200a8e3` | 2026-12-17 | finished-span log | `Busy` log writer in `busy/index.ts` (`<pid>[-<thread>].jsonl`, rotation to `.1.jsonl`) |
| `b3eddebf90` | 2026-12-17 | sub-spans and plugin caller tag | `prompt.system`, `prompt.messages` in `session/prompt.ts`; `llm.language`, `llm.prepare` in `session/llm.ts`; `Busy.CALLER_HEADER` (`x-opencode-caller`) sent by each plugin's SDK client in `plugin/index.ts` and read by `middleware/busy.ts` |
| `1f483f87e2` | 2026-12-17 | blocking attribution | `packages/core/src/database/slow-statement.ts` (`SlowStatement.observe/threshold/time`, `OPENCODE_SQLITE_SLOW_MS`, default 100) wrapped around `hold(...)` in `sqlite.bun.ts`/`sqlite.node.ts`; `sqlite.query` spans, `loop.blocked`, `blame`, `blocks` and `Stage.blocked` in `busy/index.ts`; `StageBlock` in `session-status-event.ts`; `blocks` on `GlobalBusy`; the TUI's ` · blocked Xs by …` suffix in `prompt/stage.ts` |
| `645b30883a` | 2026-12-17 | a block is named by the code that held the thread: JavaScriptCore stacks sampled at 10 ms while the writer ticks (drained each tick, so a block's tick holds its samples), a promise hook's synchronous part of 100 ms or more recorded as `js.sync` and blamed with certainty, quiet spans (plugin event hooks) never credited for a block they waited through; fork builds keep identifiers so sampled frames carry names | `blame`, `describeSamples`, `frame`, `held` and the profiler start/drain in `state.start`/`tick` of `packages/opencode/src/busy/index.ts`; `OPENCODE_BUSY_PROFILE=0`; the `bun:jsc` `samplingProfilerStackTraces` declaration there; `minify` in `packages/opencode/script/build.ts`; tests in `test/busy/blocked.test.ts` |
| `bed8cd9b85` | 2026-12-18 | plugin caller tag withdrawn: every plugin of an instance gets one SDK client again, because OMO and Vibeterm find each other's continuation registrations by that client's identity; HTTP spans name the caller's user agent, as before `b3eddebf90` | the shared `client`, `input` and `omoInput` in `packages/opencode/src/plugin/index.ts`; `CALLER_HEADER` removed from `busy/index.ts` and `middleware/busy.ts`; `test/plugin/shared-client.test.ts` |
| `9c6fe1d903` | 2026-12-18 | a block's window starts when the writer's tick was due, not at its previous run, so a statement that ended before the thread was held is not blamed; sampled stacks keep four frames | `tick`'s `blocked(now - lag, ...)` and `describeSamples` in `busy/index.ts` |
| `7d9d696ef8` | 2026-12-18 | a slow statement or `js.sync` span is blamed only for a block it filled at least half of; otherwise the sampled stacks name the block, followed by `· also <chain> for N ms` | `blame` in `busy/index.ts`; test `does not blame a short slow statement ...` in `test/busy/blocked.test.ts` |
| `f61f85b6e4` | 2026-12-19 | every Meridian request carries `x-request-id` (recorded as `requestID` on `llm.request` and in the assistant's `meridianRequestIDs`); Meridian's `Server-Timing` becomes `meridian.<stage>` and `meridian-info.<name>` spans under `llm.wait`, plus `llm.model` and `llm.upstream.derived`; TUI `waiting for meridian` / `waiting for model` | `Span.requestID`, `ALWAYS_RECENT` in `busy/index.ts`; `packages/opencode/src/provider/meridian-timing.ts` (`parse`, `watch`, `observe`); `MeridianTiming.observe` around the fetch in `provider/provider.ts` `timeoutFetch` and `session/llm/native-runtime.ts`; the id rule in `wrapFetch` of `provider/meridian-routing.ts`; `StreamInput.requestID` and the header in `session/llm.ts`; `observeMeridian` and `setPhase` in `session/processor.ts`; `meridianRequestIDs` in `packages/schema/src/v1/session.ts` and `buildAssistantInfo`; `llm.wait`/`llm.model` labels in `packages/tui/src/prompt/stage.ts` |
| `e7697f15d5` | 2026-12-19 | a Claude stream's `: meridian-server-timing` SSE comment is read as the body passes, bytes unchanged; after a `before-upstream` flush the wait stays Meridian's until it arrives | `comments` in `provider/meridian-timing.ts`; `take`/`answered` in `observeMeridian` |
| `d40ccedef6` | 2026-12-22 | Meridian's timing batches are laid out once the wait ends, backward from the last, so a header that arrives together with the first comment (a proxy holding headers until the first body chunk) no longer overlaps it; sums, `llm.model` and labels unchanged | `layMeridian` in `session/processor.ts`; test `lays out header and comment stages without overlap ...` in `test/session/processor-meridian.test.ts` |
| `47db412ca7` | 2026-12-22 | the blocking-attribution tests no longer depend on how fast the host runs SQLite | `LOADED_HOST` and the scaled hold in `test/busy/blocked.test.ts` |
| `37da293887` | 2027-01-01 | an HTTP span names the client a request says it is in `x-opencode-client`, before the user agent: the TUI's own requests read `· tui`, and one without any name came through the client all plugins share | `requestDetail` in `middleware/busy.ts`; `test/server/httpapi-busy-caller.test.ts` |

The Vibeterm consumer is opencode-tools `64cef96`: `_lib/vibeterm-status/busy-stage.ts` reads the state files and `computeHybridStatusEvidence` returns `busyStage`, shown in the title bar's `[info]`. Later opencode-tools commits: `b2a5aee`/`8924e04` (stage on vibeterm-api statuses), `aac1da7` (`vibeterm-busy now|history`), `ce34cf7` (blocked culprit in `vibeterm-busy now`, `[info]` and vibeterm-api), `6082699` (collector step `busy logs`: `busy_span`, `busy_span_10m`, `busy_span_1h`), `2c6dc93`/`bcb6739`/`4932a11` (dashboard stage 20 "Busy", `GET /api/busy`).

## Verification

Reported by `ses_d796085acffep5eLopLOaiGt75`; see its [session record](../sessions/2026-12-17-busy-stages.md).

## Timeline

- 2026-12-17 [`ses_d796085acffep5eLopLOaiGt75`](../sessions/2026-12-17-busy-stages.md) - slice 1 (live stage): registry, instrumentation, status field, TUI line, `/global/busy`, state file; opencode-tools stuck-detector evidence.
- 2026-12-17 [`ses_d796085acffep5eLopLOaiGt75`](../sessions/2026-12-17-busy-stages.md) - slice 2 (finished-span log, `vibeterm-busy`), 2b (sub-spans, plugin caller tag), blocking attribution, slice 3 (collector aggregates, dashboard Busy page).
- 2026-12-17 [`ses_d783573cbffeOwpaBMyBIiu08i`](../sessions/2026-12-17-history-read-cost.md) - `SlowStatement.observe(observer, minimumMs)`; `history.page`/`history.scan` details add `(N read X MB)` for the rows whose JSON was read (Vibeterm groups these spans with an empty key, so aggregates are unchanged).
- 2026-12-17 [`ses_d776daa89ffeZOpD6q3Pw5bKdg`](../sessions/2026-12-17-status-block.md) - blame no longer credits the plugin event hooks that waited through a block (1,851 m4max blocks, 3,942 s, were blamed on `plugin.event session.status · internal`); sampled stacks and `js.sync` name the holder.
- 2026-12-18 [`ses_d753eecc6ffeciIlh4MuXxhkbG`](../sessions/2026-12-18-shared-plugin-client.md) - the per-plugin SDK client of `b3eddebf90` made Vibeterm refuse every answer to a session tab's question; `bed8cd9b85` restores one client per instance and drops the caller tag.
- 2026-12-18 [`ses_d776daa89ffeZOpD6q3Pw5bKdg`](../sessions/2026-12-18-write-on-read.md) - block window and four sampled frames; the vt-863 sampled blame named `observe@index.ts` (opencode-tools' write-hold wrapper) and the `update session` boot write.
- 2026-12-18 [`ses_d776daa89ffeZOpD6q3Pw5bKdg`](../sessions/2026-12-18-write-on-read.md#follow-up-statement-blame-share) - statement blame only for a block it mostly filled (on vt-876/878, 271 of 310 statement-blamed blocks had it run under a fifth of the block).
- 2026-12-19 [`ses_d6f263205ffesodGf9EpIPBqXf`](../sessions/2026-12-19-meridian-timing.md) - the wait for a Meridian answer split into Meridian's stages (`meridian.*` from `Server-Timing` and the Claude stream comment) and the model's (`llm.model`), joined to Meridian's telemetry by `requestID`.
- 2026-12-22 [`ses_d6f263205ffesodGf9EpIPBqXf`](../sessions/2026-12-19-meridian-timing.md#follow-up-2026-12-22) - live check of 1,593 turns, then the batch layout fix and the host-speed fix for the blocking tests.
- 2027-01-01 [`ses_d797831efffeXjbIxgnRvQ39Nn`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d797831efffeXjbIxgnRvQ39Nn) - caller name from `x-opencode-client`, because 72,164 of 87,924 history pages in three days on m4max named nobody. Seen in a TUI run from source: `GET /config · tui`.

## Current maintenance notes

- After a schema change to `Stage`, rerun `./packages/sdk/js/script/build.ts`; `packages/client` generation produced no changes for this feature.
- `test/session/live-events-processor.test.ts` compares the busy status with `toMatchObject`, since it now carries `stage`.
- `meridian.*`, `meridian-info.*`, `llm.model` and `llm.upstream.derived` follow the Server-Timing contract with Meridian (Nowaker/meridian `cd507fc4`); `meridian.*` entries are summed, `meridian-info.*` never. Change either side only together with the other.
- Span names are a wire vocabulary: the TUI's `LABELS` in `prompt/stage.ts` and Vibeterm's readers key on them. Rename one only together with both.
- Every plugin of an instance must receive the same `client` object: OMO registers its continuation consumer in `__vibetermContinuationConsumersV1` (a WeakMap keyed by client) and Vibeterm's question admission looks it up by its own client. Attributing HTTP calls per plugin needs a mechanism that keeps one client; `test/plugin/shared-client.test.ts` fails otherwise.

### Upstream integration checklist

- Locate every seam listed under Changes; upstream changes to `runLoop`, `SessionProcessor.process`, `Plugin.trigger`, `MessageV2.scanNewest/page` and `Snapshot.timedLocked` need their spans carried over.
- `SlowStatement.time` must keep wrapping every bun:sqlite statement; an upstream change to `sqlite.bun.ts`/`sqlite.node.ts` `run`/`runValues` needs it carried over beside `WriteHold`.
- Run `bun run test test/busy test/session/prompt.test.ts -t "busy stage"`, `test/provider/meridian-timing.test.ts` and `test/session/processor-meridian.test.ts` in `packages/opencode`, `bun test test/database-write-hold.test.ts` in `packages/core` and `bun test test/prompt/stage.test.ts` in `packages/tui`.
- Run `bun typecheck` in `packages/core`, `packages/schema`, `packages/opencode` and `packages/tui`.

## Supersession or removal

- Not applicable; status is active.
