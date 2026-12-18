# Show and record what keeps a session busy, stage by stage

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `turn-stages` (worktree off `dev-nowaker`)
- First local commit: `806dec6687`
- Current local commit(s): `806dec6687`
- Upstream base when introduced: `006d837c50` (upstream `v1`, `v1.19.5`)
- Last checked against upstream: `006d837c50`
- Upstream: none yet. Fork-only until the shape settles (slices 2 and 3 pending).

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

## Non-goals

- Profiler-level tracing of every `Effect.fn`.
- Any write to `opencode.db` per span.
- Slice 2 (a finished-span log and a `vibeterm-busy` reader) and slice 3 (collector aggregates and a dashboard page) are planned separately and not part of this commit.

## Rationale and constraints

- Evidence: on m4max (2026-12-17/18) `ses_db3847fb5ffejnoEK26vSvBe4c` spent 14 minutes in snapshots and history reads behind a bare spinner, and `ses_ef8235798ffejGr4sa22eXmVNv` showed nothing for minutes while compaction ran its plugin hooks before the summary row existed. Native samples put the server thread in synchronous `sqlite3_step`, so history reads needed spans and row/byte counts, not only git and LLM.
- Opening and closing a span is a `Map` operation. Listeners hear about changed sessions at most every 250 ms. The state file is written by rename at most once a second while work is open, and not at all while idle. Nothing is written to the database.
- Nesting follows a `Context.Reference` (`Busy.Current`). A turn points later work at its current step through `Busy.focus`. Promise code (AI SDK tool execution, plugin hooks) passes its parent explicitly. Work with no parent joins its session's newest open work.
- HTTP spans are `background` and `quiet`, so a client polling a busy session never replaces its stage. A request that only waits for the turn it started is left out of `also`.
- A `retry` status is never republished for a stage change, because consumers count each retry status as an attempt (the pause suite caught this).

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `806dec6687` | 2026-12-17 | span registry, instrumentation, `stage` on `session.status`, TUI line, `/global/busy`, state file, docs | `packages/opencode/src/busy/index.ts` (`Busy.enter/exit/swap/focus/track/within/stage/snapshot/listen`); `Stage`/`StageNode` in `packages/schema/src/session-status-event.ts`; `SessionStatus` `decorate`/`strip` and the `Busy.listen` republish in `session/status.ts`; spans in `session/prompt.ts` (`session.turn` in `drive`, `session.step` in `runLoop`, `prompt.admit`, `prompt.tools`, `prompt.build`, `pause.wait`), `session/processor.ts` (`llm.request` per attempt, `setPhase` for `llm.wait/reasoning/text/tool-input`, `tool.run` in the `observeTool` wrapper, `retry.wait`, `snapshot.wait` in `settle`), `session/message-v2.ts` (`session.history`, `history.scan`, `history.page`, `dataBytes`/`ReadCost`), `snapshot/index.ts` (`snapshot.track`/`patch`, `snapshot.git` in `timedLocked`), `session/compaction.ts` (`compaction.run`, `compaction.select`), `plugin/index.ts` (`plugin.hook`/`plugin.event` with `pluginNames`), `permission/index.ts`, `question/index.ts`, `middleware/busy.ts` (`http.request`); `global.busy` endpoint; `formatStage` in `packages/tui/src/prompt/stage.ts` and the stage box in `component/prompt/index.tsx`; `OPENCODE_BUSY_STATE`, `OPENCODE_BUSY_STATE_DIR` in `cli.mdx` |

The Vibeterm consumer is opencode-tools `64cef96`: `_lib/vibeterm-status/busy-stage.ts` reads the state files and `computeHybridStatusEvidence` returns `busyStage`, shown in the title bar's `[info]`.

## Verification

Reported by `ses_d796085acffep5eLopLOaiGt75`; see its [session record](../sessions/2026-12-17-busy-stages.md).

## Timeline

- 2026-12-17 [`ses_d796085acffep5eLopLOaiGt75`](../sessions/2026-12-17-busy-stages.md) - slice 1 (live stage): registry, instrumentation, status field, TUI line, `/global/busy`, state file; opencode-tools stuck-detector evidence.

## Current maintenance notes

- After a schema change to `Stage`, rerun `./packages/sdk/js/script/build.ts`; `packages/client` generation produced no changes for this feature.
- `test/session/live-events-processor.test.ts` compares the busy status with `toMatchObject`, since it now carries `stage`.
- Span names are a wire vocabulary: the TUI's `LABELS` in `prompt/stage.ts` and Vibeterm's readers key on them. Rename one only together with both.

### Upstream integration checklist

- Locate every seam listed under Changes; upstream changes to `runLoop`, `SessionProcessor.process`, `Plugin.trigger`, `MessageV2.scanNewest/page` and `Snapshot.timedLocked` need their spans carried over.
- Run `bun run test test/busy test/session/prompt.test.ts -t "busy stage"` in `packages/opencode` and `bun test test/prompt/stage.test.ts` in `packages/tui`.
- Run `bun typecheck` in `packages/opencode` and `packages/tui`.

## Supersession or removal

- Not applicable; status is active.
